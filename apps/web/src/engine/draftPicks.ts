import type { OutboundMessage, Suggestion } from '@orbit/core';
import { db } from '../db/schema';
import type { SendNowOutcome } from './batch';
import { dismissSuggestion, restoreSuggestion } from './send';

/**
 * What Drafts does with the rows the student picked: star them, delete them (one Undo puts them all back), or send
 * them. A row is a card with its draft, or a message that belongs to no card.
 */
export interface DraftPick {
  /** the row: the card's id, or the message's own */
  id: string;
  s?: Suggestion;
  o?: OutboundMessage;
}

/** A draft that should not go without the student's eye: a line only they can give, or a field left in braces. */
export function needsALine(
  d: Pick<OutboundMessage, 'bodyDraft' | 'bodyFinal' | 'subject' | 'needsInput' | 'attachments'>,
): boolean {
  const text = `${d.subject ?? ''}\n${d.bodyFinal ?? d.bodyDraft}`;
  const needs = (d.needsInput ?? []).filter((n) => !(n === 'resume' && d.attachments?.length));
  return (
    needs.length > 0 || /\[ASK USER/i.test(text) || /\{(first|last|name|company|title|school)\}/i.test(text)
  );
}

/** The message a row stands for: its own, or the one its card drafted. */
export const draftIdOf = (p: DraftPick): string | undefined => p.o?.id ?? p.s?.outboundMessageId;

/**
 * Star these messages, or take the star off. One that has a star keeps the time it got it. A star taken off stays as
 * an empty field, not a missing one, so the next push tells the server it is gone (serverSync builds the draft's row).
 */
export async function starDrafts(ids: string[], on: boolean, now = new Date()): Promise<void> {
  if (!ids.length) return;
  await db.outbound
    .where('id')
    .anyOf(ids)
    .modify((m) => {
      if (!on) m.starredAt = undefined;
      else m.starredAt ??= now.toISOString();
    });
}

/** Starred rows first, each part in the order it had. */
export function starredFirst<T>(rows: T[], isStarred: (row: T) => boolean): T[] {
  return [...rows.filter(isStarred), ...rows.filter((r) => !isStarred(r))];
}

/**
 * Delete the picked rows: a card goes the way its own Dismiss takes it, with its draft; a message is dropped. Returns
 * how many went and the way back for all of them.
 */
export async function deleteDrafts(
  userId: string,
  picks: DraftPick[],
): Promise<{ count: number; undo: () => Promise<void> }> {
  const back: (() => Promise<unknown>)[] = [];
  for (const p of picks) {
    if (p.s) {
      const card = p.s;
      // what it was a moment ago, not when the page was drawn: one sent meanwhile is not deleted
      const m = card.outboundMessageId ? await db.outbound.get(card.outboundMessageId) : undefined;
      const now = await db.suggestions.get(card.id);
      if (now?.status !== 'pending' || (m && !['draft', 'failed'].includes(m.status))) continue;
      await dismissSuggestion(userId, card, 'removed');
      back.push(() => restoreSuggestion(card, m?.status));
    } else if (p.o) {
      const id = p.o.id;
      let was: OutboundMessage['status'] | undefined;
      await db.outbound
        .where('id')
        .equals(id)
        .filter((m) => m.status === 'draft' || m.status === 'handed_off')
        .modify((m) => {
          was = m.status;
          m.status = 'cancelled';
        });
      const status = was;
      if (!status) continue;
      back.push(() =>
        db.outbound
          .where('id')
          .equals(id)
          .filter((m) => m.status === 'cancelled')
          .modify({ status }),
      );
    }
  }
  return {
    count: back.length,
    undo: async () => {
      for (const b of back) await b();
    },
  };
}

/** What Send would do with the picked rows: who gets one now, and how many stay drafts, by reason. */
export interface SendPlan {
  go: OutboundMessage[];
  /** a line only the student can give is missing */
  needLine: number;
  /** already opened in the mail app or LinkedIn: it waits for "I sent it" */
  opened: number;
  /** Orbit cannot send these from here: Gmail or LinkedIn is not connected */
  noGmail: number;
  noLinkedIn: number;
  /** past today's Gmail or LinkedIn limit */
  overLimit: number;
  /** no message yet, or a way Orbit never sends on its own (Messages, Instagram, X) */
  other: number;
}

export function planSend(
  picks: DraftPick[],
  messages: ReadonlyMap<string, OutboundMessage>,
  can: { gmail: boolean; linkedin: boolean; room: { gmail: number; linkedin: number } },
): SendPlan {
  const plan: SendPlan = {
    go: [],
    needLine: 0,
    opened: 0,
    noGmail: 0,
    noLinkedIn: 0,
    overLimit: 0,
    other: 0,
  };
  const left = { ...can.room };
  for (const p of picks) {
    const id = draftIdOf(p);
    const m = id ? messages.get(id) : undefined;
    if (m?.status === 'handed_off') plan.opened++;
    else if (!m || !['draft', 'failed'].includes(m.status)) plan.other++;
    else if (m.channel !== 'gmail' && m.channel !== 'linkedin') plan.other++;
    else if (needsALine(m)) plan.needLine++;
    else if (m.channel === 'gmail' && !can.gmail) plan.noGmail++;
    else if (m.channel === 'linkedin' && !can.linkedin) plan.noLinkedIn++;
    else if (left[m.channel] <= 0) plan.overLimit++;
    else {
      left[m.channel]--;
      plan.go.push(m);
    }
  }
  return plan;
}

/** "2 need a line from you. 1 is over today's limit.": why some of the picked stay drafts; empty when none do. */
export function staysWords(p: SendPlan): string[] {
  const n = (k: number, one: string, many: string) => (k ? [k === 1 ? `1 ${one}` : `${k} ${many}`] : []);
  return [
    ...n(p.needLine, 'needs a line from you', 'need a line from you'),
    ...n(p.overLimit, "is over today's limit", "are over today's limit"),
    ...n(p.noGmail, 'waits until Gmail is connected', 'wait until Gmail is connected'),
    ...n(p.noLinkedIn, 'waits until LinkedIn is connected', 'wait until LinkedIn is connected'),
    ...n(p.opened, 'is already open elsewhere', 'are already open elsewhere'),
    ...n(p.other, 'goes from its own card', 'go from their own cards'),
  ];
}

/** "Sent 3." or "Sent 2. 1 did not go: <why>", for the toast once every one was tried. */
export function sentWords(out: SendNowOutcome[]): string {
  const ok = out.filter((o) => o.ok).length;
  const failed = out.filter((o): o is Extract<SendNowOutcome, { ok: false }> => !o.ok);
  const sent = ok ? `Sent ${ok}.` : '';
  if (!failed.length) return sent;
  return `${sent} ${failed.length === 1 ? '1 stays a draft' : `${failed.length} stay drafts`}: ${failed[0]!.error}`.trim();
}
