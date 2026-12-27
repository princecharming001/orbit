import type { InboxListResponse, ReplyItem } from '@orbit/core/server/api';
import { HttpError } from '../db.ts';
import { findPerson, nameOf } from '../network/find.ts';
import { cut, day, joined, line, THEIRS_NOTE, theirs } from '../text.ts';
import { type Call, tool } from '../tool.ts';
import { timeZoneOf } from '../when.ts';

interface Args {
  person?: string;
  show?: 'recent' | 'replies' | 'unread';
  search?: string;
  channel?: 'all' | 'email' | 'linkedin';
  days?: number;
  limit?: number;
}
interface Msg {
  id: string;
  threadId: string;
  provider: string;
  direction: string;
  subject?: string | null;
  bodyText?: string | null;
  snippet?: string | null;
  sentAt: string;
  isAutomated?: boolean;
}
interface History {
  threads: { id: string; subject?: string | null; provider: string }[];
  messages: Msg[];
  events: { title?: string | null; startAt: string; status?: string | null }[];
}

/** What the student cannot read right now, and what fixes it. */
export function connectNote(c: Call, r: InboxListResponse): string {
  const fix = `${c.deps.appUrl}/settings`;
  return joined(
    r.email === 'needs_reauth' &&
      `Google needs the student to sign in again before Orbit can read email: ${fix}`,
    r.email === 'not_connected' && `Email is not connected. The student can connect it at ${fix}`,
    r.email === 'error' && 'Email could not be read this time.',
    r.linkedin === 'not_connected' && `LinkedIn is not connected. The student can connect it at ${fix}`,
  );
}

async function withPerson(c: Call, a: Args) {
  const { person: p } = await findPerson(c, a.person!);
  let h = await c.route<History>('/people/history', { personId: p.id });
  const provider = a.channel === 'email' ? 'gmail' : a.channel === 'linkedin' ? 'linkedin' : undefined;
  const since = a.days ? new Date(c.now().getTime() - a.days * 86_400_000).toISOString() : undefined;
  const words = a.search?.toLowerCase();
  const limit = Math.min(a.limit ?? 10, 40);
  const pick = (x: History) =>
    x.messages
      .filter(
        (m) =>
          (!provider || m.provider === provider) &&
          (!since || m.sentAt >= since) &&
          (!words || `${m.subject ?? ''} ${m.bodyText ?? m.snippet ?? ''}`.toLowerCase().includes(words)),
      )
      .slice(0, limit);
  let shown = pick(h);
  // older email is kept without its text; it is read from Gmail again when someone asks to see it, as in the app
  const empty = [
    ...new Set(shown.filter((m) => m.provider === 'gmail' && !m.bodyText).map((m) => m.threadId)),
  ].slice(0, 5);
  if (empty.length) {
    const filled = await c
      .route<{ filled: number }>('/messages/fill', { threadIds: empty })
      .catch(() => ({ filled: 0 }));
    if (filled.filled) {
      h = await c.route<History>('/people/history', { personId: p.id });
      shown = pick(h);
    }
  }
  const now = c.now();
  const tz = await timeZoneOf(c);
  if (!shown.length)
    return {
      text: `No messages with ${nameOf(p)}${words || since || provider ? ' that fit' : ''} in Orbit.`,
    };
  const each = Math.max(300, Math.floor(12_000 / shown.length));
  const met = h.events.filter((e) => e.status !== 'cancelled').slice(0, 5);
  return {
    text: joined(
      `${shown.length} newest of ${h.messages.length} messages with ${nameOf(p)} (id ${p.id}), newest first:`,
      ...shown.map((m) =>
        joined(
          `${m.direction === 'out' ? 'The student' : nameOf(p)}, ${day(m.sentAt, now, tz)}, ${m.provider === 'gmail' ? 'email' : 'LinkedIn'}${m.subject ? `, "${line(m.subject, 100)}"` : ''} (message id ${m.id})`,
          m.direction === 'out'
            ? cut(m.bodyText ?? m.snippet ?? '(no text kept)', each)
            : theirs(m.bodyText ?? m.snippet ?? '(no text kept)', each),
        ),
      ),
      met.length > 0 &&
        `Meetings: ${met.map((e) => `${line(e.title, 80) || 'untitled'} (${day(e.startAt, now, tz)})`).join('; ')}`,
      THEIRS_NOTE,
    ),
  };
}

async function replies(c: Call, channel: Args['channel']) {
  const all = (await c.route<{ replies: ReplyItem[] }>('/replies/list')).replies;
  const rs =
    channel && channel !== 'all'
      ? all.filter((r) => (r.channel === 'linkedin') === (channel === 'linkedin'))
      : all;
  const now = c.now();
  const tz = await timeZoneOf(c);
  if (!rs.length) return { text: 'No replies to the student in the last 30 days.' };
  return {
    text: joined(
      `${rs.length} ${rs.length === 1 ? 'person has' : 'people have'} replied in the last 30 days, newest first:`,
      ...rs
        .slice(0, 20)
        .map((r) =>
          joined(
            `- ${line(r.personName, 80)}${r.company ? `, ${line(r.company, 60)}` : ''}, ${day(r.receivedAt, now, tz)}, ${r.channel === 'linkedin' ? 'LinkedIn' : 'email'}, reads as ${String(r.replyClass).replace(/_/g, ' ')}${r.draftId ? ', an answer is drafted' : ', not answered in Orbit'} (${r.personId ? `person id ${r.personId}, ` : ''}message id ${r.messageId})`,
            theirs(r.question ? `${r.snippet}\nAsks: ${r.question}` : r.snippet, 300),
          ),
        ),
      THEIRS_NOTE,
    ),
  };
}

export const readMessages = tool<Args>({
  name: 'read_messages',
  title: 'Read messages',
  description:
    "Read the student's email and LinkedIn messages. With person: the conversation with them, in full. Without: the inbox (show recent or unread), or who replied to the student's outreach (show replies). To answer a message, pass its message id to get_writing_context.",
  input: {
    type: 'object',
    properties: {
      person: { type: 'string', maxLength: 120, description: 'Their name or id.' },
      show: {
        type: 'string',
        enum: ['recent', 'replies', 'unread'],
        description: 'Without a person: recent (default), unread, or replies to outreach.',
      },
      search: { type: 'string', maxLength: 200, description: 'Only messages with these words.' },
      channel: { type: 'string', enum: ['all', 'email', 'linkedin'], description: 'Default all.' },
      days: {
        type: 'integer',
        minimum: 1,
        maximum: 3650,
        description: 'How far back. The inbox: 7 by default, 30 at most.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 40,
        description: 'How many. Default 10 with a person, 15 for the inbox.',
      },
    },
    additionalProperties: false,
  },
  scope: 'read',
  needs: ['reading_email'],
  hints: { readOnly: true },
  async run(c, a) {
    if (await c.paused('linkedin')) {
      if (a.channel === 'linkedin')
        throw new HttpError(503, 'switched_off', 'LinkedIn from here is paused for the moment.');
      a = { ...a, channel: 'email' };
    }
    if (a.person) return withPerson(c, a);
    if (a.show === 'replies') return replies(c, a.channel);
    const r = await c.route<InboxListResponse>('/inbox/list', {
      channel: a.channel ?? 'all',
      days: Math.min(a.days ?? 7, 30),
      limit: a.limit ?? 15,
      ...(a.show === 'unread' ? { unreadOnly: true } : {}),
      ...(a.search ? { query: a.search } : {}),
    });
    const now = c.now();
    const tz = await timeZoneOf(c);
    const note = connectNote(c, r);
    if (!r.items.length) return { text: joined('No conversations fit.', note) };
    return {
      text: joined(
        `${r.items.length} conversations, newest first:`,
        ...r.items.map((i) =>
          joined(
            `- ${line(i.fromName, 80)}, ${day(i.receivedAt, now, tz)}, ${i.channel === 'linkedin' ? 'LinkedIn' : 'email'}${i.unread ? ', unread' : ''}${i.replyToYou ? ', a reply to the student' : ''}${i.personId ? ` (person id ${i.personId})` : ''}`,
            theirs(joined(i.subject && line(i.subject, 120), line(i.snippet, 240)), 400),
          ),
        ),
        note,
        'Pass a person to read a conversation in full.',
        THEIRS_NOTE,
      ),
    };
  },
});
