/**
 * What else this browser holds that says which group someone belongs in: past jobs, their company's industry, and
 * facts about what they do. Nothing is looked up, and nothing private, no contact detail and none of the student's
 * own notes is read.
 */
import { type Affiliation, type Person, type PersonFact, sensitiveTopic } from '@orbit/core';
import { db } from '../db/schema';

export const MORE_MAX = 400;

export interface MoreFacts {
  past: { title?: string; company: string }[];
  /** the industry and the facts: what is true now */
  now: string[];
  /** all of it as one line, past jobs first and said to be past, cut at 400 on a whole item */
  more?: string;
}

/** What the student wrote or told Orbit is theirs; a page, a profile and the person's own mail are not. */
const OWN_WORDS = new Set(['manual', 'notes', 'input', 'sample']);
const CONTACT = /@|https?:|www\.|\+?\d[\d\s().-]{7,}\d/i;
const mayShare = (t: string) => !!t.trim() && !CONTACT.test(t) && !sensitiveTopic(t);
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const year = (d?: string) => /^\d{4}/.exec(d ?? '')?.[0];

/** "Past: Founder at Loopt (2010 to 2014)" */
function pastLine(a: Affiliation): string {
  const from = year(a.startDate);
  const to = year(a.endDate);
  const when = from && to && from !== to ? `${from} to ${to}` : (to ?? (from && `from ${from}`));
  return oneLine(`Past: ${a.title?.trim() ? `${a.title} at ` : ''}${a.nameRaw}${when ? ` (${when})` : ''}`);
}

const saysWhatTheyDo = (f: PersonFact) =>
  !f.deletedAt &&
  (f.type === 'role_detail' || f.type === 'background') &&
  !OWN_WORDS.has(f.sourceTable) &&
  (f.confidence ?? 1) >= 0.6;

export async function moreFactsOf(people: Person[]): Promise<Map<string, MoreFacts>> {
  const ids = people.map((p) => p.id);
  const [jobs, facts, orgs] = await Promise.all([
    db.affiliations.where('personId').anyOf(ids).toArray(),
    db.facts.where('personId').anyOf(ids).toArray(),
    db.organizations.bulkGet(people.map((p) => p.currentOrganizationId ?? '')),
  ]);
  return new Map(
    people.map((p, i): [string, MoreFacts] => {
      const ended = jobs
        .filter(
          (a) =>
            a.personId === p.id &&
            a.kind === 'employment' &&
            !a.isCurrent &&
            !!a.nameRaw.trim() &&
            mayShare(`${a.title ?? ''} ${a.nameRaw}`),
        )
        // the latest first
        .sort((a, b) => (b.endDate ?? '').localeCompare(a.endDate ?? ''));
      const industry = orgs[i]?.industry?.trim();
      const now = [
        ...(industry && mayShare(industry) ? [`Industry: ${industry}`] : []),
        ...facts
          .filter((f) => f.personId === p.id && saysWhatTheyDo(f) && mayShare(f.text))
          .map((f) => oneLine(f.text)),
      ];
      let more = '';
      for (const item of new Set([...ended.map(pastLine), ...now])) {
        const next = more ? `${more}; ${item}` : item;
        if (next.length <= MORE_MAX) more = next;
      }
      return [
        p.id,
        { past: ended.map((a) => ({ title: a.title, company: a.nameRaw })), now, ...(more ? { more } : {}) },
      ];
    }),
  );
}
