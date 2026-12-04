/**
 * The address to write to, and to show, for a person: as the student (or the file) wrote it. Orbit keeps a second, plain
 * form of every address only to recognise the same mailbox twice (Gmail ignores dots and +tags, so "elena.petrova@gmail.com"
 * is stored as "elenapetrova@gmail.com" for matching). That plain form is never what a message goes to or what the
 * student reads: a To line that differs from the page, or a +tag that was dropped, is the audit's F-18.
 */
import { normalizeEmail, type Person } from '@orbit/core';

type Addressed = Pick<Person, 'primaryEmail' | 'primaryEmailAsWritten'>;

/**
 * The person's address as written, else the stored one. The as-written form is used only while it still names the same
 * mailbox as the stored one (an address changed since is never replaced by an old spelling).
 */
export function mailAddress(person: Addressed | undefined): string | undefined {
  if (!person?.primaryEmail) return undefined;
  const written = person.primaryEmailAsWritten?.trim();
  if (written && normalizeEmail(written) === normalizeEmail(person.primaryEmail)) return written;
  return person.primaryEmail;
}
