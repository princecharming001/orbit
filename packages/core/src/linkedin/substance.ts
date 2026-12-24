/**
 * Is there anything on this LinkedIn profile? (docs/plan/49-empty-profiles.md)
 *
 * A profile with no photo, no headline and nothing under it does not answer outreach, and it pushes real people down
 * a list of results. One verdict per profile, from what Orbit already holds: nothing here asks for a LinkedIn read or
 * a model call. The nightly pass on the server (functions/_shared/ingest/emptyProfiles.ts), the search outside the
 * network (functions/_shared/sourcing/substance.ts) and an account kept in the browser all ask here, so they agree.
 *
 *   profileSigns(facts)    what is missing, only where a source that would have shown it was looked at
 *   profileVerdict(signs)  'empty' | 'thin' | 'fine' | 'unknown'
 *
 * What was not looked at is `undefined` and is never a sign. Not posting is never a reason on its own: most people on
 * LinkedIn do not post, and that includes people who answer.
 */
import type { LinkedinActivityMark, LinkedinProfileMark, ProfileSign } from '../types';

export type ProfileVerdict = 'empty' | 'thin' | 'fine' | 'unknown';

/** What a source said of a profile. `true` it is there, `false` it was looked at and is not, `undefined` not looked at. */
export interface ProfileFacts {
  photo?: boolean;
  /** the headline as LinkedIn gave it; null when it gave none; undefined when nobody looked */
  headline?: string | null;
  title?: string | null;
  org?: string | null;
  about?: boolean;
  jobs?: boolean;
  /**
   * LinkedIn said the read left no section out. A read that came back with no About and no jobs may only be a partial
   * answer, so without this the two together are one sign and not two.
   */
  whole?: boolean;
  /** connected to the student: a hidden photo is hidden from strangers, never from a connection */
  connected?: boolean;
  connections?: number | null;
  /** the newest post of their own Orbit has read, or 'none' when it read their posts and there were none in a year */
  lastPost?: string | 'none';
}

export const PROFILE_LIMITS = {
  /** under this many connections is a sign */
  few: 50,
  /** under this many is half of one */
  some: 150,
  /** no post of their own in this many days is a sign, beside another */
  silentDays: 365,
} as const;

const DAY_MS = 86_400_000;

/** a headline of this many words is not "nothing said" */
const SAYS_ENOUGH = 3;

/** A headline that says nothing: only marks or emoji, or LinkedIn's own stand-ins. */
export function blankHeadline(h: string | null | undefined): boolean {
  const t = (h ?? '').normalize('NFKC').trim();
  if (!/\p{L}/u.test(t)) return true;
  return /^(student|linkedin (member|user)|n\/?a|none|null|undefined|unemployed)[\s.]*$/i.test(t);
}

/** What is missing from a profile. Undefined when nothing about it was looked at. */
export function profileSigns(f: ProfileFacts, now: Date = new Date()): ProfileSign[] | undefined {
  const looked =
    f.photo !== undefined || f.headline !== undefined || f.about !== undefined || f.jobs !== undefined;
  if (!looked) return undefined;
  const out: ProfileSign[] = [];
  if (f.photo === false) out.push(f.connected ? 'no_photo' : 'no_photo_seen');
  const blank = f.headline !== undefined && blankHeadline(f.headline);
  // jobs on the profile are a headline and a role enough, whatever the line under the name says
  if (blank && f.jobs !== true) out.push('no_headline');
  if (f.headline !== undefined && f.jobs !== true) {
    // a headline of a few words says who they are even where no title or company could be read out of it
    const words = blank ? 0 : (f.headline?.match(/\p{L}[\p{L}\p{M}'’.-]*/gu)?.length ?? 0);
    const said = words >= SAYS_ENOUGH || [f.title, f.org].some((x) => !blankHeadline(x));
    if (!said) out.push('no_role');
  }
  if (f.about === false && f.jobs === false && !f.whole) out.push('nothing_read');
  else {
    if (f.about === false) out.push('no_about');
    if (f.jobs === false) out.push('no_jobs');
  }
  if (typeof f.connections === 'number' && f.connections >= 0) {
    if (f.connections < PROFILE_LIMITS.few) out.push('few_connections');
    else if (f.connections < PROFILE_LIMITS.some) out.push('some_connections');
  }
  if (f.lastPost !== undefined) {
    const t = f.lastPost === 'none' ? Number.NaN : Date.parse(f.lastPost);
    if (!Number.isFinite(t) || now.getTime() - t > PROFILE_LIMITS.silentDays * DAY_MS) out.push('silent');
  }
  return out;
}

/**
 * How much the signs weigh. The headline and the role are one line of the profile read twice, so a blank one is one
 * sign; a photo a stranger cannot see is half of one; and silence counts only beside something else.
 */
function weigh(has: (s: ProfileSign) => boolean): number {
  let n = 0;
  if (has('no_photo')) n += 1;
  if (has('no_photo_seen')) n += 0.5;
  if (has('no_headline') || has('no_role')) n += 1;
  if (has('no_about')) n += 1;
  if (has('no_jobs')) n += 1;
  if (has('nothing_read')) n += 1;
  if (has('few_connections')) n += 1;
  if (has('some_connections')) n += 0.5;
  if (has('silent') && n >= 1) n += 1;
  return n;
}

export function profileVerdict(signs: readonly ProfileSign[] | undefined): ProfileVerdict {
  if (!signs) return 'unknown';
  const has = (s: ProfileSign) => signs.includes(s);
  const n = weigh(has);
  if (has('no_photo') && (has('no_headline') || has('no_role'))) return 'empty';
  // someone the student is not connected to may only have hidden their photo: both lines have to be blank too
  if (has('no_photo_seen') && has('no_headline') && has('no_role')) return 'empty';
  if (has('no_about') && has('no_jobs')) return 'empty';
  if (has('few_connections') && n >= 2) return 'empty';
  return n >= 2 ? 'thin' : 'fine';
}

/** What to keep on the person: nothing for a profile that is fine or that nobody looked at. */
export function profileMark(f: ProfileFacts, now: Date = new Date()): LinkedinProfileMark | undefined {
  const signs = profileSigns(f, now);
  const verdict = profileVerdict(signs);
  if (!signs || (verdict !== 'empty' && verdict !== 'thin')) return undefined;
  return { verdict, signs: [...signs].sort(), at: now.toISOString() };
}

/** Whether two marks say the same thing; the date alone is not a change, so nothing is written or synced for it. */
export function sameProfileMark(
  a: LinkedinProfileMark | null | undefined,
  b: LinkedinProfileMark | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.verdict === b.verdict && [...a.signs].sort().join() === [...b.signs].sort().join();
}

/** What a stored read of their posts says for `lastPost`. The mark only looks back a month, so older is unknown. */
export function lastPostOf(mark: LinkedinActivityMark | null | undefined): string | 'none' | undefined {
  if (!mark) return undefined;
  if (mark.yearQuiet) return 'none';
  return mark.newestAt;
}

const WORDS: Record<ProfileSign, string> = {
  no_photo: 'no photo',
  no_photo_seen: 'no photo you can see',
  no_headline: 'no headline',
  no_role: 'no role',
  no_about: 'nothing under About',
  no_jobs: 'no jobs listed',
  nothing_read: 'no About or jobs found',
  few_connections: 'under 50 connections',
  some_connections: 'under 150 connections',
  silent: 'no posts in a year',
};

/** The facts, said plainly: "No photo, no headline". Never a forecast of whether they would answer. */
export function profileSignWords(signs: readonly ProfileSign[]): string {
  // a blank headline says there is no role either
  const shown = signs.filter((s) => !(s === 'no_role' && signs.includes('no_headline')));
  const line = shown
    .map((s) => WORDS[s])
    .filter(Boolean)
    .join(', ');
  return line ? line[0]!.toUpperCase() + line.slice(1) : '';
}
