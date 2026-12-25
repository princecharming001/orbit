/**
 * Drafts' Sent list, one conversation per person: what the student sent them and what came back, newest first. The
 * list needs only the newest words; the whole conversation is read when a row is opened (`threadOf`).
 */
import type { EmailMessage, OutboundMessage } from '@orbit/core';
import type { ConversationItem } from './conversation';

/** Something they wrote back, as the list needs it. */
export interface Answer {
  at: string;
  text: string;
}

export interface SentChat {
  personId: string;
  /** what the student sent them from Orbit, oldest first */
  own: OutboundMessage[];
  /** the newest message, either side */
  last: Answer & { out: boolean };
}

export const wordsOf = (o: Pick<OutboundMessage, 'bodyFinal' | 'bodyDraft'>) =>
  (o.bodyFinal ?? o.bodyDraft ?? '').trim();

const sentTime = (o: OutboundMessage) => o.sentAt ?? o.approvedAt ?? o.createdAt;

/** What people wrote back, by person: never an automatic reply. */
export function answersByPerson(rows: readonly EmailMessage[], userId: string): Map<string, Answer[]> {
  const m = new Map<string, Answer[]>();
  for (const r of rows) {
    if (r.userId !== userId || r.direction !== 'inbound' || r.isAutomated || !r.fromPersonId) continue;
    const answer = { at: r.sentAt, text: r.bodyText?.trim() || r.subject?.trim() || '' };
    const kept = m.get(r.fromPersonId);
    if (kept) kept.push(answer);
    else m.set(r.fromPersonId, [answer]);
  }
  return m;
}

/** The people the student wrote to, the one with the newest message first. */
export function sentChats(
  outbound: readonly OutboundMessage[],
  answers?: ReadonlyMap<string, Answer[]>,
): SentChat[] {
  const byPerson = new Map<string, OutboundMessage[]>();
  for (const o of outbound) {
    if (o.status !== 'sent') continue;
    const kept = byPerson.get(o.personId);
    if (kept) kept.push(o);
    else byPerson.set(o.personId, [o]);
  }
  return [...byPerson]
    .map(([personId, rows]) => {
      const own = rows.sort((a, b) => sentTime(a).localeCompare(sentTime(b)));
      const mine = own[own.length - 1]!;
      let last: SentChat['last'] = { out: true, at: sentTime(mine), text: wordsOf(mine) };
      for (const a of answers?.get(personId) ?? []) if (a.at > last.at) last = { ...a, out: false };
      return { personId, own, last };
    })
    .sort((a, b) => b.last.at.localeCompare(a.last.at));
}

/** One message in an opened conversation; `sent` is Orbit's own record of it, when Orbit sent it. */
export type ThreadItem = ConversationItem & { sent?: OutboundMessage };

const squash = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
/** The same words, whichever copy has a signature after them. */
const sameWords = (a: string, b: string) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short === long || (short.length >= 40 && long.startsWith(short));
};
const NEAR_MS = 10 * 60_000;

/**
 * The whole conversation: what the mailbox and LinkedIn have, with every message sent from Orbit in it exactly once
 * (the mailbox may not have it: Gmail is not connected, or the copy is not read yet).
 */
export function threadOf(own: readonly OutboundMessage[], items: readonly ConversationItem[]): ThreadItem[] {
  const out: ThreadItem[] = items.map((i) => ({ ...i }));
  const free = (o: OutboundMessage) => out.filter((i) => i.out && !i.sent && i.channel === o.channel);
  const left = own.filter((o) => {
    const words = squash(wordsOf(o));
    const twin =
      out.find((i) => i.id === `out:${o.id}`) ??
      free(o).find((i) => i.text && sameWords(squash(i.text), words));
    if (twin) twin.sent = o;
    return !twin;
  });
  for (const o of left) {
    const at = sentTime(o);
    // the copy in the mailbox can read differently (edited in Gmail before it went): the time says it is the same one
    const twin = free(o).find((i) => Math.abs(Date.parse(i.at) - Date.parse(at)) < NEAR_MS);
    if (twin) {
      twin.sent = o;
      if (!twin.text.trim()) twin.text = wordsOf(o);
      continue;
    }
    out.push({
      id: `sent:${o.id}`,
      channel: o.channel === 'linkedin' ? 'linkedin' : 'gmail',
      out: true,
      at,
      text: wordsOf(o),
      ...(o.subject ? { subject: o.subject } : {}),
      sent: o,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
