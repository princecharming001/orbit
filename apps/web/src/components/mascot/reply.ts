/**
 * What the assistant answered, as the one thing the mascot does next: go somewhere, show a message to check, offer a
 * choice, or say a line. The assistant is the chat's own, with all of its tools; this only reads its results.
 */

import type { OutboundMessage } from '@orbit/core';
import { pickMessage, readClarify } from '../../chat/clarify';
import type { ClarifyData, ResultEnvelope, TurnEvent } from '../../chat/types';
import {
  readChoices,
  readConfirm,
  readDraft,
  readPeople,
  readPerson,
  readSaid,
  readUndo,
  unpack,
} from '../../chat/ui/cards/shapes';

export interface Undo {
  tool: string;
  input: Record<string, unknown>;
}
export type Reply =
  | { kind: 'go'; line: string; href: string; names: string[] }
  | {
      kind: 'check';
      /** what Approve presents: a confirmation, or the run that wrote the draft */
      id: string;
      tool: string;
      title: string;
      lines: string[];
      label: string;
      blocked?: string;
      draftId?: string;
    }
  | { kind: 'pick'; line: string; options: { label: string; sub?: string; message: string }[] }
  | { kind: 'line'; line: string; more: boolean; href?: string; undo?: Undo; from?: string; names: string[] }
  | { kind: 'stuck'; line: string; retry: boolean; href?: string };

export interface Ran {
  id: string;
  tool: string;
  envelope: ResultEnvelope;
}

/** What one turn said and did, gathered as it streams. */
export function listen(onProgress: (words: string) => void) {
  const names = new Map<string, string>();
  const ran: Ran[] = [];
  let text = '';
  let error: Extract<TurnEvent, { type: 'error' }> | undefined;
  return {
    on(e: TurnEvent) {
      if (e.type === 'text') text += e.delta;
      else if (e.type === 'progress') onProgress(e.text);
      else if (e.type === 'tool_start') {
        names.set(e.toolUseId, e.toolName);
        if (e.progress) onProgress(e.progress);
      } else if (e.type === 'tool_result') {
        ran.push({ id: e.toolUseId, tool: names.get(e.toolUseId) ?? '', envelope: e.envelope });
        // words before a tool ran were about what it was going to do
        text = '';
      } else if (e.type === 'web_search') onProgress('Searching the web');
      else if (e.type === 'error') error = e;
    },
    reply: () => replyOf(ran, text, error),
  };
}

/** Words as they are read out: no markdown marks. */
export const plainWords = (s: string) =>
  s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*•]|\d+\.|#+)\s+/gm, '')
    .replace(/[*_`]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const LONG = 150;
/** The first sentence or two that fit in a line, and whether anything was left out. */
export function short(s: string): { line: string; cut: boolean } {
  const t = plainWords(s);
  if (t.length <= LONG) return { line: t, cut: false };
  let line = '';
  for (const part of t.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [t]) {
    if (line && (line + part).length > LONG) break;
    line += part;
  }
  line = line.trim();
  if (line.length > LONG) line = `${line.slice(0, LONG).replace(/\s+\S*$/, '')}…`;
  return { line, cut: line.length < t.length };
}

/** Kinds whose card holds more than a sentence can. */
const CARDS = new Set(
  'people people_table pipeline routes routes_many brief drafts messages thread roles company plan prep suggestion import note facts outreach settings setup'.split(
    ' ',
  ),
);

function namesIn(env: ResultEnvelope): string[] {
  const one = env.kind === 'person' ? readPerson(env.data)?.person.displayName : undefined;
  if (one) return [one];
  const d = readDraft(env.data);
  if (d?.personName) return [d.personName];
  // most results name who they are about as `person`, whole or by name alone
  const who = (unpack(env.data) as { person?: { displayName?: unknown; name?: unknown } } | undefined)
    ?.person;
  const name = who?.displayName ?? who?.name;
  if (typeof name === 'string' && name) return [name];
  return env.kind === 'people'
    ? readPeople(env.data)
        .slice(0, 1)
        .map((r) => r.person.displayName)
    : [];
}

export function replyOf(ran: Ran[], text: string, error?: { message: string; kind: string }): Reply {
  const open = ran.filter((r) => r.envelope.kind === 'needs_confirmation').at(-1);
  if (open) {
    const c = readConfirm(open.envelope.data);
    return {
      kind: 'check',
      id: open.envelope.confirmationId ?? open.id,
      tool: c.toolName ?? open.tool,
      title: plainWords(c.text ?? open.envelope.summary),
      lines: c.lines ?? [],
      label: c.approveLabel ?? (c.toolName === 'send_draft' ? 'Send it' : 'Yes, do it'),
      ...(c.blockedReason ? { blocked: c.blockedReason } : {}),
      ...(c.draftId ? { draftId: c.draftId } : {}),
    };
  }
  const last = ran.at(-1);
  if (error && !last)
    return {
      kind: 'stuck',
      line:
        error.kind === 'network'
          ? "I can't reach Orbit right now. Check your connection."
          : short(error.message || "That didn't go through.").line,
      retry: error.kind !== 'cap' && error.kind !== 'no_key',
      ...(error.kind === 'cap' || error.kind === 'no_key' ? { href: '/settings/ai' } : {}),
    };
  if (!last)
    return text.trim()
      ? { kind: 'line', line: short(text).line, more: short(text).cut, names: [] }
      : { kind: 'stuck', line: "I didn't get an answer to that.", retry: true };
  const env = last.envelope;
  const written = ran.filter((r) => r.envelope.kind === 'draft').at(-1);
  const draft = written && readDraft(written.envelope.data);
  if (
    written &&
    draft &&
    !['sent', 'sending', 'queued', 'cancelled'].includes(draft.draft?.status ?? 'draft')
  )
    return {
      kind: 'check',
      id: written.id,
      tool: 'send_draft',
      title: draft.personName ? `To ${draft.personName}` : plainWords(written.envelope.summary),
      lines: [],
      label: 'Send it',
      draftId: draft.draftId,
    };
  if (env.kind === 'error') return { kind: 'stuck', line: short(env.summary).line, retry: false };
  if (env.kind === 'choices') {
    const options = readChoices(env.data);
    if (options.length) return { kind: 'pick', line: short(text).line || 'Which one?', options };
  }
  if (env.kind === 'clarify') {
    const c = readClarify(env.data) as ClarifyData | undefined;
    if (c)
      return {
        kind: 'pick',
        line: c.question,
        options: c.options.slice(0, 5).map((o) => ({
          label: o.label,
          ...(o.sub ? { sub: o.sub } : {}),
          message: pickMessage(c.about, c.term, o),
        })),
      };
  }
  const names = namesIn(env);
  const undo = readUndo(env.data);
  if (env.kind === 'setting' && env.href) {
    const d = unpack(env.data) as { label?: string; what?: string; now?: string };
    return {
      kind: 'go',
      line: d.label ? `${d.label}. ${d.now ? `${d.now}.` : (d.what ?? '')}`.trim() : 'Here it is.',
      href: env.href,
      names,
    };
  }
  const said = readSaid(env.data) ?? (undo ? env.summary : text.trim() ? text : env.summary);
  const { line, cut } = short(said);
  if (env.href && !undo && (last.tool === 'open_page' || env.autoOpen))
    // "Open drafts in the app" is for a card with a button: it is already there
    return {
      kind: 'go',
      line: last.tool === 'open_page' || !line ? 'Here it is.' : line,
      href: env.href,
      names,
    };
  return {
    kind: 'line',
    line: line || 'Done.',
    more: cut || (CARDS.has(env.kind) && !undo),
    names,
    ...(env.href ? { href: env.href } : {}),
    ...(undo ? { undo, from: last.id } : {}),
  };
}

/**
 * What became of a message after the student's yes, told from the message itself: it left (for its first moments it can
 * still be stopped, with Undo beside the words, as everywhere in Orbit), it goes at a later time, or it opened somewhere
 * else and they still have to send it there.
 */
export function sentWords(
  m: Pick<OutboundMessage, 'status' | 'channel' | 'handoffVia' | 'sendAt'>,
  name: string,
  now = Date.now(),
): { text: string; state: 'sent' | 'waiting' | 'by_hand' | 'other' } {
  if (m.status === 'sent' || m.status === 'sending') return { text: `Sent to ${name}.`, state: 'sent' };
  if (m.status === 'queued' || m.status === 'approved') {
    const at = m.sendAt ? Date.parse(m.sendAt) : now;
    if (at - now <= 60_000) return { text: `Sent to ${name}.`, state: 'waiting' };
    const when = new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    return { text: `It goes to ${name} on ${when}.`, state: 'waiting' };
  }
  if (m.status === 'handed_off')
    return {
      text:
        m.handoffVia === 'copy'
          ? 'Copied. Paste it and send it yourself.'
          : m.channel === 'gmail'
            ? 'It is open in your mail app. Send it there.'
            : 'Copied, and LinkedIn is open. Paste it and send it there.',
      state: 'by_hand',
    };
  return { text: 'It is not sent. It is in Drafts.', state: 'other' };
}
