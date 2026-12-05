/**
 * The email draft a mail mark beside someone's name opens (the find table, a profile): Orbit's own draft, to read,
 * edit and send from Orbit, in place of a link that hands a blank message to the computer's mail app.
 */
import type { User } from '@orbit/core';
import { db } from '../db/schema';
import { type ComposeOutcome, composeDraft, moveDraftToChannel, nextMessageKind } from './drafts';

/**
 * Open, or write, the email to this person. A message already started for them is the one that opens (never a second
 * beside it), moved to email when Orbit wrote it and the student has not touched it. Otherwise the kind follows where
 * the chat stands (a first message, a check-in, a follow-up, a reply, a thank-you), written as an email. The click is
 * the student asking for the email, so nothing asks about a LinkedIn warm-up first.
 */
export async function emailDraftFor(user: User, personId: string, now = new Date()): Promise<ComposeOutcome> {
  const person = await db.people.get(personId);
  if (!person) return { kind: 'no_person' };
  const started = (await db.outbound.where('personId').equals(personId).toArray())
    .filter((o) => o.userId === user.id && o.status === 'draft')
    .sort((a, b) => (b.draftedAt ?? b.createdAt).localeCompare(a.draftedAt ?? a.createdAt))[0];
  if (started) {
    const moved = await moveDraftToChannel(user, started.id, 'gmail').catch(() => undefined);
    return { kind: 'draft', draft: moved ?? started, reopened: true };
  }
  const next = await nextMessageKind(user, personId, now);
  // too soon for a nudge by the calendar: the student still asked to write, so it is the follow-up they get
  const kind = 'wait' in next ? 'bump' : next.kind;
  return composeDraft(user, personId, kind, {
    channel: 'gmail',
    confirmed: true,
    skipWarmUp: true,
    chat: next.chat ?? null,
  });
}
