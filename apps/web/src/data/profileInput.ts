/**
 * What the profile fields accept. An email must look like one (a name, an @, a domain with a dot), and a profile link
 * must be a LinkedIn profile address: anything else (a script address, another site, a bare word) is never stored.
 * Pure, so the setup step, Settings and the engine that saves them all ask the same question.
 */
import { normalizeLinkedInUrl } from '@orbit/core';

/** Whether `s` has the shape of an email address: something@domain.tld, no spaces, no second @. */
export function isEmailShape(s: string): boolean {
  const e = s.trim();
  if (e.length > 254) return false;
  return /^[^\s@]+@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(e);
}

/**
 * The https LinkedIn profile address `raw` stands for ("linkedin.com/in/jane", "http://www.linkedin.com/in/Jane/?utm=x"
 * all become https://www.linkedin.com/in/jane), or undefined when it is not one. Only linkedin.com is accepted, so a
 * "javascript:" address, another site or a LinkedIn page that is not a profile never comes back.
 */
export function cleanLinkedInUrl(raw: string | undefined | null): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  // a scheme other than http(s) is refused outright, whatever follows it
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return undefined;
  return normalizeLinkedInUrl(s);
}

/** Why a profile link was not accepted, in the words the page shows; undefined for an empty or good link. */
export function linkedInLinkProblem(raw: string): string | undefined {
  if (!raw.trim() || cleanLinkedInUrl(raw)) return undefined;
  return 'That is not a LinkedIn profile link. It looks like linkedin.com/in/your-name.';
}

/** Why an email was not accepted, in the words the page shows; undefined for a good one. Says what is wrong with it. */
export function emailProblem(raw: string): string | undefined {
  const e = raw.trim();
  if (!e) return 'Add your email.';
  if (isEmailShape(e)) return undefined;
  const start = 'That does not look like an email address';
  if (/\s/.test(e)) return `${start}: it has a space in it.`;
  const at = e.split('@').length - 1;
  if (at === 0) return `${start}: it needs an @, like alex@cornell.edu.`;
  if (at > 1) return `${start}: it has more than one @.`;
  const [name, domain] = e.split('@') as [string, string];
  if (!name) return `${start}: it needs a name before the @.`;
  if (!/\.[A-Za-z]{2,}$/.test(domain)) return `${start}: after the @ it needs an ending like .edu or .com.`;
  if (/\.\./.test(e)) return `${start}: it has two dots in a row.`;
  return `${start}. Try something like alex@cornell.edu.`;
}

/** The longest name Orbit keeps: it signs every message, and it has to fit on a card. */
export const NAME_MAX = 60;

/** Something that is a link and not a name: an address with a scheme, a www, or a site ending ("alex.com/me"). */
const LINK_IN_TEXT =
  /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|edu|io|co|me|ly|app|dev)(?:\/\S*)?\b/i;

/** Whether `raw` has a web link in it: an address with a scheme or a www, or (`loose`) one that ends like a site. */
export function hasLink(raw: string, loose = false): boolean {
  return /(?:https?:\/\/|www\.)\S+/i.test(raw) || (loose && LINK_IN_TEXT.test(raw));
}

/** Whether `raw` has a link to LinkedIn in it. */
export function hasLinkedInLink(raw: string): boolean {
  return /linkedin\.com/i.test(raw);
}

/** Why a full name was not accepted, in the words the page shows; undefined for a good one. */
export function nameProblem(raw: string): string | undefined {
  const n = raw.trim();
  if (!n) return 'Add your name.';
  if (hasLink(n, true)) return 'That looks like a link. Type your name instead.';
  if (Array.from(n).length > NAME_MAX) return `Use ${NAME_MAX} characters or fewer.`;
  return undefined;
}

/** A name as kept: spaces tidied, and no longer than the most Orbit keeps (counted by what a reader sees). */
export function cleanName(raw: string): string {
  return Array.from(raw.trim().replace(/\s+/g, ' ')).slice(0, NAME_MAX).join('').trim();
}

/**
 * Why what the student wrote about what they want was not accepted. It is for words: a link is refused, and a LinkedIn
 * profile link is sent to where it belongs.
 */
export function goalTextProblem(raw: string): string | undefined {
  if (hasLinkedInLink(raw)) return 'That looks like a LinkedIn link. Add it in Settings, Profile instead.';
  if (hasLink(raw)) return 'That looks like a link. Write what you want in a few words instead.';
  return undefined;
}
