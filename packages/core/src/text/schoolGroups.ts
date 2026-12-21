/**
 * School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
 * Two schools for now. A group is defined here (its name, the email domains that prove a student is there, and how
 * its name is written on a LinkedIn profile or in Settings), so the browser and the server read one list.
 *
 * Matching a written name is strict on purpose: "Berkeley College" and "Berklee" are not UC Berkeley, and a course
 * taken through an extension or an online programme is not a degree there. A wrong member sees real people's
 * networks, so a missed name (the student joins with their school email instead) is the cheaper mistake.
 */
import { schoolKey, universityPart } from './school';

export type SchoolGroupSlug = 'berkeley' | 'stanford' | 'hustlers';

export interface SchoolGroupDef {
  slug: SchoolGroupSlug;
  /** the name on the card: "UC Berkeley" */
  name: string;
  /** the name inside a sentence: "Dev (Berkeley) knows Dan well" */
  short: string;
  /** an address at one of these, or under one of them (cs.stanford.edu), proves a student is there */
  emailDomains: readonly string[];
  /** open to anyone on Orbit: no school to prove, Join is enough */
  open?: boolean;
}

export const SCHOOL_GROUPS: readonly SchoolGroupDef[] = [
  { slug: 'berkeley', name: 'UC Berkeley', short: 'Berkeley', emailDomains: ['berkeley.edu'] },
  { slug: 'stanford', name: 'Stanford', short: 'Stanford', emailDomains: ['stanford.edu'] },
  { slug: 'hustlers', name: 'Hustlers University', short: 'Hustlers', emailDomains: [], open: true },
];

export const SCHOOL_GROUP_SLUGS: readonly SchoolGroupSlug[] = SCHOOL_GROUPS.map((g) => g.slug);

export function schoolGroup(slug: string | undefined | null): SchoolGroupDef | undefined {
  return SCHOOL_GROUPS.find((g) => g.slug === slug);
}

/** Whether an address is at the school: its domain, or a department under it. Never a look-alike (notstanford.edu). */
export function emailInSchoolGroup(email: string | undefined | null, group: SchoolGroupDef): boolean {
  const at = (email ?? '').trim().toLowerCase().split('@');
  if (at.length !== 2 || !at[0] || !at[1]) return false;
  const domain = at[1];
  return group.emailDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** Not a degree at the school: a high school, an extension or continuing course, an online or summer programme. */
const NOT_ENROLLED =
  /\b(high school|extension|continuing studies|continuing education|online|summer|pre collegiate|precollegiate|bootcamp|boot camp)\b/;

const BERKELEY = [
  /^uc berkeley\b/,
  /\buniversity of california berkeley\b/,
  /^berkeley$/,
  /^cal$/,
  /^berkeley (haas|law|engineering|school of|college of)\b/,
  /^haas school of business\b/,
  /^(walter a )?haas school of business\b/,
];
/** Other schools with the name: Berkeley College (but "Berkeley College of Engineering" is the university's). */
const BERKELEY_OTHER = /^berkeley college(?! of\b)|\bberkeley city college\b|\bberklee\b/;

/**
 * The group a school name belongs to, as it is written on a LinkedIn profile or in Settings: "University of
 * California, Berkeley", "UC Berkeley, Haas School of Business", "Stanford Graduate School of Business".
 */
export function schoolGroupFor(name: string | undefined | null): SchoolGroupDef | undefined {
  const keys = [schoolKey(name), schoolKey(universityPart(name))].filter(Boolean);
  if (!keys.length) return undefined;
  if (keys.some((k) => NOT_ENROLLED.test(k))) return undefined;
  if (keys.some((k) => !BERKELEY_OTHER.test(k) && BERKELEY.some((re) => re.test(k))))
    return schoolGroup('berkeley');
  if (keys.some((k) => /^stanford\b/.test(k) || /\bstanford university\b/.test(k)))
    return schoolGroup('stanford');
  return undefined;
}
