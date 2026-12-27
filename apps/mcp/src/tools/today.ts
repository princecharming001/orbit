import type { ReplyItem } from '@orbit/core/server/api';
import { personCard } from '../cards/people.ts';
import { todayCards } from '../network/brief.ts';
import { nameOf, roleOf } from '../network/find.ts';
import { day, joined, line, THEIRS_NOTE, theirs } from '../text.ts';
import { tool } from '../tool.ts';
import { timeZoneOf } from '../when.ts';

/** What each card asks of the student, in the app's words. */
const DO: Record<string, string> = {
  new_outreach: 'First message',
  follow_up_bump: 'Follow up',
  schedule_propose: 'Offer times',
  schedule_confirm: 'Confirm a time',
  thank_you: 'Thank them',
  nurture_checkin: 'Check in',
  reconnect: 'Reconnect',
  congratulate: 'Congratulate them',
  ask_referral: 'Ask for a referral',
  intro_request: 'Ask for the introduction',
  report_back: 'Tell them how it went',
  action_item_reminder: 'Reminder',
  prep_brief: 'Prepare for the call',
  warm_up_engage: 'Warm up',
  confirm_stage: 'Confirm where things stand',
};

const when = (d: Date, tz: string | undefined) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz,
  }).format(d);

export const getToday = tool<Record<string, never>>({
  name: 'get_today',
  title: "Get today's plan",
  description:
    'What needs the student today, the same as Orbit\'s Today page: who to write to and why, replies waiting, reminders due, calls today and tomorrow, and messages not sent yet. Start here for "what should I do" or "who should I follow up with".',
  input: { type: 'object', properties: {}, additionalProperties: false },
  scope: 'read',
  hints: { readOnly: true },
  card: 'people',
  async run(c) {
    const now = c.now();
    const uid = c.userId;
    const w = await c.world();
    const at = now.toISOString();
    const [cards, { replies }, reminders, meetings, drafts, tz] = await Promise.all([
      todayCards(c.db, uid, w, now),
      c.route<{ replies: ReplyItem[] }>('/replies/list'),
      c.db.sql<{ id: string; text: string; due_at: Date | null; person_id: string | null }>`
        select id, text, due_at, person_id from orbit.action_items
         where user_id = ${uid}::uuid and status = 'open' and deleted_at is null
           and (due_at is null or due_at < ${at}::timestamptz + interval '2 days')
         order by due_at nulls last limit 8`,
      c.db.sql<{ title: string | null; start_at: Date; attendee_person_ids: string[] }>`
        select title, start_at, attendee_person_ids from orbit.calendar_events
         where user_id = ${uid}::uuid and status is distinct from 'cancelled'
           and end_at > ${at}::timestamptz and start_at < ${at}::timestamptz + interval '36 hours'
           and cardinality(attendee_person_ids) > 0
         order by start_at limit 6`,
      c.db.sql<{ id: string; person_id: string | null; kind: string; status: string; send_at: Date | null }>`
        select id, person_id, kind, status, send_at from orbit.drafts
         where user_id = ${uid}::uuid and status in ('draft', 'approved', 'scheduled', 'failed')
         order by updated_at desc limit 8`,
      timeZoneOf(c),
    ]);
    const who = (id: string | null | undefined) => {
      const p = id ? w.people.get(id) : undefined;
      return p ? `${nameOf(p)} (id ${p.id})` : undefined;
    };
    const [noMail, noLinkedin] = await Promise.all([c.paused('reading_email'), c.paused('linkedin')]);
    const waiting = replies
      .filter((r) => !r.draftId && !r.answer && !(noLinkedin && r.channel === 'linkedin'))
      .slice(0, 6);
    const shown = cards.slice(0, 8);
    const empty = !shown.length && !waiting.length && !reminders.length && !meetings.length && !drafts.length;
    return {
      text: joined(
        empty &&
          'Nothing is due today. To move forward, look at get_goals, then use search_people to pick who to write to first.',
        shown.length > 0 && 'Suggested today, most important first:',
        ...shown.map((k) => {
          const p = k.personId ? w.people.get(k.personId) : undefined;
          return `- ${DO[k.kind] ?? k.kind.replace(/_/g, ' ')}${p ? `: ${nameOf(p)}, ${roleOf(p, w) || 'no job on file'} (id ${p.id})` : ''}. ${line(k.reason, 200)}${k.draftId ? ` A draft is ready (draft id ${k.draftId}).` : ''}`;
        }),
        waiting.length > 0 && 'Replies waiting for an answer:',
        ...waiting.map((r) =>
          joined(
            `- ${line(r.personName, 80)}, ${day(r.receivedAt, now, tz)} (message id ${r.messageId})`,
            !noMail && theirs(r.question ?? r.snippet, 200),
          ),
        ),
        meetings.length > 0 && 'Calls and meetings:',
        ...meetings.map(
          (m) =>
            `- ${when(new Date(m.start_at), tz)}: ${line(m.title, 80) || 'untitled'}, with ${m.attendee_person_ids.map(who).filter(Boolean).join(', ') || 'someone not in Orbit'}`,
        ),
        reminders.length > 0 && 'Reminders:',
        ...reminders.map(
          (r) =>
            `- ${line(r.text, 160)}${r.due_at ? ` (${new Date(r.due_at) < now ? 'was due' : 'due'} ${day(r.due_at, now, tz)})` : ''}${who(r.person_id) ? `, about ${who(r.person_id)}` : ''} [reminder id ${r.id}]`,
        ),
        drafts.length > 0 && 'Written, not sent:',
        ...drafts.map(
          (d) =>
            `- ${who(d.person_id) ?? 'someone'}: ${d.kind.replace(/_/g, ' ')}${d.status === 'draft' ? '' : d.status === 'failed' ? ', tried and did not go' : d.send_at ? `, going out ${when(new Date(d.send_at), tz)}` : ', going out'} (draft id ${d.id})`,
        ),
        waiting.length > 0 && THEIRS_NOTE,
      ),
      ...(shown.some((k) => k.personId && w.people.has(k.personId))
        ? {
            card: {
              people: shown
                .map((k) => (k.personId ? w.people.get(k.personId) : undefined) && k)
                .filter((k): k is (typeof shown)[number] => !!k)
                .slice(0, 8)
                .map((k) => personCard(w.people.get(k.personId!)!, w, `${DO[k.kind] ?? ''}. ${k.reason}`)),
            },
          }
        : {}),
    };
  },
});
