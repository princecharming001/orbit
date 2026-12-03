/**
 * A way to reach someone: an email address or a LinkedIn profile. A person with neither (a name and a company the
 * student typed in a note) can be read about but not written to, so Write to asks for one first and saves no draft
 * until it has one.
 */
import { linkedInSlug, normalizeEmail, normalizeLinkedInUrl, type Person } from '@orbit/core';
import { db } from '../db/schema';

export type Reachable = Pick<Person, 'primaryEmail' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'>;

/** Whether Orbit has somewhere to send, copy to or open a message to this person. */
export const canReach = (p: Reachable): boolean =>
  !!(p.primaryEmail || p.linkedinUrl || p.linkedinSlug || p.linkedinMemberId);

/** What the student typed, read as one or the other: an address has an "@", a profile a linkedin.com link. */
export function readWayToReach(text: string): { email: string } | { linkedinUrl: string } | undefined {
  const t = text.trim().replace(/^mailto:/i, '');
  if (!t) return undefined;
  if (/linkedin\.com/i.test(t)) {
    const url = normalizeLinkedInUrl(t);
    return url ? { linkedinUrl: url } : undefined;
  }
  const email = (t.match(/<([^>]+)>/)?.[1] ?? t).trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? { email } : undefined;
}

export type SavedWay = { ok: true; person: Person } | { ok: false; error: string };

/**
 * Put the address or profile the student typed on this person. An address or profile another person already has is
 * not copied onto this one (that is the same person twice, and merging is the student's call), and says so.
 */
export async function saveWayToReach(personId: string, text: string, now = new Date()): Promise<SavedWay> {
  const person = await db.people.get(personId);
  if (!person) return { ok: false, error: 'We could not find them.' };
  const way = readWayToReach(text);
  if (!way) return { ok: false, error: 'That is not an email or a LinkedIn link. Try again.' };
  const patch: Partial<Person> = { updatedAt: now.toISOString() };
  if ('email' in way) {
    const key = normalizeEmail(way.email);
    const other = await db.people
      .where('emails')
      .equals(key)
      .filter((p) => p.id !== person.id && p.userId === person.userId)
      .first();
    if (other) return { ok: false, error: `${other.displayName} in People already has that address.` };
    patch.emails = [...new Set([...person.emails, key])];
    patch.primaryEmail = key;
    if (key !== way.email) patch.primaryEmailAsWritten = way.email;
  } else {
    const slug = linkedInSlug(way.linkedinUrl);
    const other = slug
      ? await db.people
          .where('linkedinSlug')
          .equals(slug)
          .filter((p) => p.id !== person.id && p.userId === person.userId)
          .first()
      : undefined;
    if (other) return { ok: false, error: `${other.displayName} in People already has that profile.` };
    patch.linkedinUrl = way.linkedinUrl;
    patch.linkedinSlug = slug;
  }
  await db.people.update(person.id, patch);
  return { ok: true, person: { ...person, ...patch } };
}
