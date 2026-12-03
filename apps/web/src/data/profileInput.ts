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

/** Why an email was not accepted, in the words the page shows; undefined for a good one. */
export function emailProblem(raw: string): string | undefined {
  if (!raw.trim()) return 'Add your email.';
  if (isEmailShape(raw)) return undefined;
  return 'That does not look like an email address. It looks like alex@cornell.edu.';
}
