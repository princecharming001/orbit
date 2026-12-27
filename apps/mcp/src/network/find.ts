/** Turning what the assistant was given (an id, or a name as the student said it) into one of the student's people. */
import type { Person } from '@orbit/core';
import { HttpError, isUuid } from '../db.ts';
import { line } from '../text.ts';
import type { Call } from '../tool.ts';
import type { World } from './world.ts';

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}@. ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function nameOf(p: Pick<Person, 'displayName'>): string {
  return line(p.displayName, 80);
}

/** "Product manager at Stripe", from whatever is known. */
export function roleOf(p: Person, w: World): string {
  const org = w.orgName(p.currentOrganizationId) ?? p.currentOrganizationRaw;
  const role = [p.currentTitle, org].filter(Boolean).join(' at ');
  return line(role || p.headline, 140);
}

/** 4: the whole name or the email address; 3: every word of it is one of theirs; 2: every word begins one of theirs. */
type Fits = { p: Person; score: number };

/** The student's people a name fits, best first. */
export const byName = (w: World, name: string): Person[] => fits(w, name).map((x) => x.p);

function fits(w: World, name: string): Fits[] {
  const q = fold(name);
  if (!q) return [];
  const email = name.trim().toLowerCase();
  const words = q.split(' ');
  const scored: Fits[] = [];
  for (const p of w.people.values()) {
    const full = fold(p.displayName ?? '');
    let score = 0;
    if (full === q) score = 4;
    else if (p.primaryEmail && p.primaryEmail.toLowerCase() === email) score = 4;
    else {
      const theirs = full.split(' ');
      if (words.every((x) => theirs.includes(x))) score = 3;
      else if (words.every((x) => theirs.some((y) => y.startsWith(x)))) score = 2;
    }
    if (score) scored.push({ p, score });
  }
  return scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.p.strength ?? 0) - (a.p.strength ?? 0) ||
      a.p.displayName.localeCompare(b.p.displayName),
  );
}

/**
 * One person, by id or by name. A name that fits several is answered with who they are, so the assistant asks the
 * student instead of choosing; one that fits nobody says so.
 */
export async function findPerson(
  c: Call,
  ref: string,
  world?: World,
): Promise<{ person: Person; world: World }> {
  const w = world ?? (await c.world());
  const asked = String(ref ?? '').trim();
  if (!asked) throw new HttpError(400, 'bad_request', 'Say who: a name or a person id.');
  if (isUuid(asked)) {
    let p = w.people.get(asked);
    if (!p) {
      // two records of one person were joined since: the old id leads to the one kept
      const [m] = await c.db.sql<{ merged_into: string | null }>`
        select merged_into from orbit.people where id = ${asked}::uuid and user_id = ${c.userId}::uuid`;
      if (m?.merged_into) p = w.people.get(m.merged_into);
    }
    if (!p) throw new HttpError(404, 'not_found', 'Nobody in Orbit has that id. Search by name.');
    return { person: p, world: w };
  }
  const all = fits(w, asked);
  // a full name (or an address) that is exactly one person's is that person; "Jane" alone is every Jane
  const exact = /[\s@]/.test(asked) ? all.filter((x) => x.score === 4) : [];
  const found = (exact.length ? exact : all).map((x) => x.p);
  if (!found.length)
    throw new HttpError(
      404,
      'not_found',
      `Nobody called "${line(asked, 60)}" is in the student's Orbit. search_linkedin can find them, or save_people can add them.`,
    );
  if (found.length > 1)
    throw new HttpError(
      409,
      'several_people',
      [
        `${found.length} people fit "${line(asked, 60)}". Ask the student which one, then use the id:`,
        ...found.slice(0, 6).map((p) => `- ${nameOf(p)}, ${roleOf(p, w) || 'no job on file'} (id ${p.id})`),
        ...(found.length > 6 ? [`and ${found.length - 6} more; add a company or last name.`] : []),
      ].join('\n'),
    );
  return { person: found[0]!, world: w };
}
