/**
 * Whether the student has talked to someone, as this browser can tell (plan 48 §6). The one place the web app asks it:
 * the server's fact kept on the person (or, in a browser account, the tie score's), the person's pipeline cards, and
 * the student's own mark. All three are rows already here, so asking costs no request and nothing is written.
 */
import {
  CONTACT_STATES,
  type CoffeeChat,
  type ContactFact,
  type ContactFilter,
  type ContactMark,
  type ContactState,
  type ContactView,
  contactAnswer,
  contactLine,
  contactViewOf,
  type MergeSuggestion,
  type Person,
  shareContact,
} from '@orbit/core';
import { db } from '../db/schema';

/** One person's state, from their row and their pipeline cards. */
export function contactOf(
  p: Person,
  chats: CoffeeChat | readonly CoffeeChat[] | undefined = undefined,
): ContactView {
  const list = !chats ? [] : Array.isArray(chats) ? chats : [chats as CoffeeChat];
  return contactViewOf(
    p,
    (list as CoffeeChat[]).map((c) => c.stage),
  );
}

/** Everyone's, from rows a screen already loaded. `merges`: the "same person?" pairs, which share one state. */
export function contactsFrom(
  people: readonly Person[],
  chats: readonly CoffeeChat[],
  merges: readonly MergeSuggestion[] = [],
): Map<string, ContactView> {
  const by = new Map<string, CoffeeChat[]>();
  for (const c of chats) {
    const list = by.get(c.personId);
    if (list) list.push(c);
    else by.set(c.personId, [c]);
  }
  const out = new Map(people.map((p) => [p.id, contactOf(p, by.get(p.id))]));
  shareContact(
    out,
    merges.filter((m) => m.status === 'pending').map((m) => [m.personAId, m.personBId] as const),
  );
  return out;
}

/** What the server worked out, from a pulled tie score row; undefined when the row is from before the columns. */
export function contactFromScore(
  row: Record<string, unknown>,
): { contact: ContactFact | undefined } | undefined {
  if (!('contactState' in row)) return undefined;
  const state = row.contactState as ContactState;
  if (!CONTACT_STATES.includes(state)) return { contact: undefined };
  return {
    contact: {
      state,
      ...(typeof row.lastContactAt === 'string' ? { lastAt: row.lastContactAt } : {}),
      ...(typeof row.contactVia === 'string' ? { via: row.contactVia as ContactFact['via'] } : {}),
    },
  };
}

/**
 * When the student was last in touch, for the choice between a first message and a follow-up. Someone they said they
 * have talked to counts, dated by the day they said so: a first message to them would read as if they never had.
 */
export function inTouchAt(p: Person, lastTouch: string | undefined): string | undefined {
  return lastTouch ?? (p.contactMark?.verdict === 'talked' ? p.contactMark.at : undefined);
}

/** Who the People filters "Talked to" and "Haven't talked to" hold, read from each person's state. */
export function talkedSets(views: ReadonlyMap<string, ContactView>): {
  talked: Set<string>;
  notTalked: Set<string>;
} {
  const pass = (f: ContactFilter) =>
    new Set([...views].filter(([, v]) => contactAnswer(v, f, true) === 'yes').map(([id]) => id));
  return { talked: pass('talked'), notTalked: pass('not_talked') };
}

/** The line a list shows beside someone when it is about contact. */
export const contactWords = (v: ContactView | undefined, now?: Date): string | undefined =>
  contactLine(v, now) || undefined;

/**
 * "I've talked to them", "We haven't talked", or back to what Orbit sees (undefined). Kept on the person, so it goes
 * up with their other hand-edited fields and shows on every device. Returns what it was, for Undo.
 */
export async function markContact(
  personId: string,
  verdict: ContactMark['verdict'] | undefined,
  now = new Date(),
): Promise<ContactMark | undefined> {
  const before = (await db.people.get(personId))?.contactMark;
  await setContactMark(
    personId,
    verdict ? { verdict, by: 'student', at: now.toISOString() } : undefined,
    now,
  );
  return before;
}

export async function setContactMark(
  personId: string,
  mark: ContactMark | undefined,
  now = new Date(),
): Promise<void> {
  await db.people.update(personId, { contactMark: mark, updatedAt: now.toISOString() });
}
