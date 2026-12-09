/**
 * A LinkedIn headline is often several things run together with bullets: a line about what they are building, their
 * role, a degree, a school. Read apart, each can be said where it belongs; dumped whole it repeats what the card
 * already shows and reads as noise.
 */
import { looksLikeSchool, normalizeCompany } from '@orbit/core';

export interface HeadlineParts {
  /** what they say they are building or about ("Bringing AI Agents & AI Infra to Life") */
  tagline?: string;
  /** their job title, with the team after a dash ("Software Engineer III, AI/ML Infra") */
  role?: string;
  /** the degree and school, as written ("M.S. in Artificial Intelligence, The University of Texas at Austin") */
  study?: string;
  /** the plain text when the headline has no separators and is not a title */
  plain?: string;
}

const DEGREE =
  /\b(?:mba|m\.?s\.?|m\.?eng|m\.?a\.?|b\.?s\.?|b\.?a\.?|ph\.?d|master(?:'s)?|bachelor(?:'s)?)\b/i;
const ROLE =
  /\b(?:engineer|developer|manager|director|founder|co-?founder|analyst|scientist|researcher|designer|architect|consultant|associate|intern|lead|head of|vp|vice president|president|partner|principal|recruiter|officer|ceo|cto|cfo|coo|investor|product|marketing|sales|operations|strategist|writer|professor|attorney|physician)\b/i;

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** One headline read into the parts it holds. `company` and `shownTitle` are what the card already says. */
export function headlineParts(
  headline: string | undefined,
  company?: string,
  shownTitle?: string,
): HeadlineParts {
  const text = (headline ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return {};
  const segs: string[] = [];
  for (const chunk of text.split(/\s*[•|·]\s*/)) {
    // "Bringing AI to Life @ Google": the part before the @ is the words, the part after is the company
    const [words, at] = chunk.split(/\s+@\s+/);
    if (words?.trim()) segs.push(words.trim());
    if (at?.trim()) segs.push(`@${at.trim()}`);
  }
  const out: HeadlineParts = {};
  const orgKey = normalizeCompany(company);
  const shown = norm(shownTitle ?? '');
  const study: string[] = [];
  for (const raw of segs) {
    if (raw.startsWith('@')) continue; // the company, on the card already
    if (orgKey && normalizeCompany(raw) === orgKey) continue;
    const key = norm(raw);
    if (!key || key === shown) continue;
    if (looksLikeSchool(raw) || DEGREE.test(raw)) {
      study.push(raw);
    } else if (ROLE.test(raw) && !out.role) {
      out.role = raw.replace(/\s+-\s+/g, ', ');
    } else if (!out.tagline) {
      out.tagline = raw;
    }
  }
  if (study.length) out.study = study.join(', ');
  if (segs.length === 1 && !out.role && !out.study && out.tagline) {
    out.plain = out.tagline;
    out.tagline = undefined;
  }
  return out;
}

/**
 * The title a card shows under a name. A title imported from a bulleted headline can be its first phrase ("Bringing AI
 * Agents to Life"); the role in the same headline is the better thing to show. Any real title is left as it is.
 */
export function displayTitle(person: {
  currentTitle?: string;
  currentOrganizationRaw?: string;
  headline?: string;
}): string | undefined {
  const title = person.currentTitle;
  if (title && ROLE.test(title)) return title;
  const role = headlineParts(person.headline, person.currentOrganizationRaw).role;
  return role ?? title;
}
