/**
 * Every LinkedIn connection note Orbit writes is at most 200 characters, on every path (the owner: "the connections
 * you are drafting should not be above the limit: I cannot send if above 200"). The rule itself is one helper in
 * @orbit/core (drafts/note.ts, `fitConnectionNote`); this file is where the app's drafting paths meet it:
 *
 *   - Orbit's own words for a draft (`orbitWords`): the templates, the model's draft, a goal's draft. When the draft
 *     goes as a connection note, the words are fitted before they are saved. A full message that had to lose content
 *     to fit is kept whole as the follow-up for after they accept (the card's step 2), unless one is kept already.
 *   - the chat's own rewrite of a draft (`chatWords`): text the assistant wrote is fitted the same way; the
 *     student's own words, typed or dictated, are left as they are (the editor counts them, the send refuses over 300).
 *   - notes saved before this rule (`refitLongNotes`): one Orbit wrote and the student never changed is fitted when
 *     the app opens.
 *
 * What makes a draft a connection note is the one LinkedIn rule (core linkedin/reach.ts, read here through send.ts
 * `connectionNoteFor` and linkedinReach.ts `messageableOnLinkedIn`), the same one the editor, the send and Connect
 * read: someone the student can already write to (a connection, or anyone with a LinkedIn conversation open, whatever
 * their degree) gets a plain message, never a note and never fitted to 200. Only someone who needs a connection
 * request gets the note. A message kept for after they accept is a message too, with no note limit.
 */
import type { MessageKind, OutboundMessage, Person, User } from '@orbit/core';
import {
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  fitConnectionNoteParts,
  LINKEDIN_NOTE_TARGET,
} from '@orbit/core';
import { db } from '../db/schema';
import { followUpFor, saveFollowUp } from './afterAccept';

type DraftLike = Pick<OutboundMessage, 'channel'> & Partial<Pick<OutboundMessage, 'error'>>;

/** Whether this draft goes with a connection request (a note), not as a message. */
export async function goesAsNote(draft: DraftLike, person: Person): Promise<boolean> {
  if (draft.channel !== 'linkedin') return false;
  // kept for after they accept: it goes as a message once they do
  if (draft.error === DRAFT_AFTER_ACCEPT || draft.error === DRAFT_ACCEPTED) return false;
  const { connectionNoteFor } = await import('./send');
  return connectionNoteFor(draft as OutboundMessage, person);
}

export interface OrbitWords {
  /** what is saved as the draft: at most 200 characters when it goes as a connection note */
  body: string;
  /** the whole message, when the note had to lose something it said: it belongs in the follow-up */
  full?: string;
}

/** Orbit's words for a draft, as they are saved. Anything that is not a connection note comes back untouched. */
export async function orbitWords(
  body: string,
  draft: DraftLike,
  person: Person,
  kind?: MessageKind,
): Promise<OrbitWords> {
  if (body.length <= LINKEDIN_NOTE_TARGET && kind !== 'intro_request') return { body };
  if (!(await goesAsNote(draft, person))) return { body };
  // an intro ask's pointer to "a short note below" has nothing below it in a connection note
  const whole = kind === 'intro_request' ? (await import('./introNote')).withoutNotePointer(body) : body;
  const fitted = fitConnectionNoteParts(whole);
  return fitted.lost === 'content' ? { body: fitted.text, full: whole } : { body: fitted.text };
}

/**
 * The full message a note had no room for waits as the follow-up for after they accept (afterAccept.ts): the draft
 * card's step 2 shows it, and Orbit drafts it when they do. A follow-up already kept for them stays as it is, unless
 * the note it followed is gone.
 */
export async function keepFullForAfterAccept(
  personId: string,
  noteDraftId: string,
  full: string | undefined,
): Promise<void> {
  if (!full?.trim()) return;
  const kept = await followUpFor(personId).catch(() => undefined);
  if (kept) {
    // it stays while the note it follows is still there; one whose note was dropped is let go (afterAccept.ts)
    const note = await db.outbound.get(kept.noteDraftId);
    if (note && note.status !== 'cancelled') return;
  }
  await saveFollowUp(personId, full, noteDraftId).catch(() => undefined);
}

/** The same words with spaces and case evened out, to tell the student's own words from a rewrite of them. */
const plain = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * A new body for a draft, from the chat. Text the assistant wrote for a connection note is held to 200 characters; the
 * student's own words (they typed the message into the chat, or changed it by hand on the card) are theirs and stay.
 */
export async function chatWords(
  body: string,
  draft: OutboundMessage,
  person: Person | undefined,
  by: { assistant: boolean; said?: string },
): Promise<OrbitWords & { fitted: boolean }> {
  if (!by.assistant || !person || body.length <= LINKEDIN_NOTE_TARGET) return { body, fitted: false };
  // the student dictated these words: the message they sent holds them
  if (by.said && plain(by.said).includes(plain(body))) return { body, fitted: false };
  const words = await orbitWords(body, draft, person);
  return { ...words, fitted: words.body !== body };
}

/**
 * Notes saved before the rule: a LinkedIn draft Orbit wrote (its claims are on it: only Orbit's own drafting sets
 * them), that the student never changed (no text of theirs on it), still a draft, over 200 characters, and going as a
 * connection note, is fitted. A draft with the student's edits, one they typed themselves, and one kept for after an
 * accept are left alone. Returns how many were fitted.
 */
export async function refitLongNotes(user: Pick<User, 'id'>): Promise<number> {
  const long = await db.outbound
    .where('userId')
    .equals(user.id)
    .filter(
      (d) =>
        d.status === 'draft' &&
        d.channel === 'linkedin' &&
        d.bodyFinal === undefined &&
        Array.isArray(d.claims) &&
        (d.bodyDraft?.length ?? 0) > LINKEDIN_NOTE_TARGET,
    )
    .toArray();
  let changed = 0;
  for (const d of long) {
    const person = await db.people.get(d.personId);
    if (!person) continue;
    const words = await orbitWords(d.bodyDraft, d, person, d.kind);
    if (words.body === d.bodyDraft) continue;
    // only while it is still the draft that was read: an edit made meanwhile is the student's
    const n = await db.outbound
      .where('id')
      .equals(d.id)
      .filter((m) => m.status === 'draft' && m.bodyFinal === undefined && m.bodyDraft === d.bodyDraft)
      .modify({ bodyDraft: words.body });
    if (!n) continue;
    await keepFullForAfterAccept(d.personId, d.id, words.full);
    changed++;
  }
  return changed;
}
