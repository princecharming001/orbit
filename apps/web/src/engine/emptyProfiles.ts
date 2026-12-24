/**
 * People with nothing on their LinkedIn profile, set aside in an account kept in this browser (docs/plan/49). With an
 * Orbit account the server does this every night (functions/_shared/ingest/emptyProfiles.ts) and nothing runs here.
 * The same rule (core linkedin/substance.ts) and the same people left alone: anyone the student has had anything to do
 * with, anyone with an address, and anyone they brought back.
 */
import { type LinkedinProfileMark, lastPostOf, type Person, profileMark, sameProfileMark } from '@orbit/core';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import type { ResultRow } from './peopleSearch';

const markOf = (p: Person, now: Date): LinkedinProfileMark | undefined =>
  // only someone LinkedIn itself listed: a person typed in or imported from a file was never looked at
  p.linkedinMemberId
    ? profileMark(
        {
          photo: !!p.photoUrl,
          headline: p.headline ?? null,
          title: p.currentTitle ?? null,
          org: p.currentOrganizationRaw ?? null,
          connected: !!p.linkedinConnectedOn,
          lastPost: lastPostOf(p.linkedinActivity),
        },
        now,
      )
    : undefined;

/** Hides who should be hidden and brings back who should not be. Writes only what changed. */
export async function setAsideEmptyProfiles(userId: string, now = new Date()): Promise<number> {
  if (isServerUser(userId)) return 0;
  if ((await db.settings.get(userId))?.hideEmptyProfiles === false) return 0;
  // read in one go and filtered here: a filter on the query walks the table a row at a time, seconds at 5,000 people
  const people = (await db.people.where('userId').equals(userId).toArray()).filter(
    (p) => !!p.linkedinMemberId && (!p.hiddenAt || p.hiddenReason === 'empty_profile'),
  );
  const seen = people.map((p) => ({ p, mark: markOf(p, now) }));
  let dealtWith = new Set<string>();
  if (seen.some((x) => x.mark)) {
    const [touches, chats, notes] = await Promise.all([
      db.touchpoints.where('userId').equals(userId).toArray(),
      db.chats.where('userId').equals(userId).toArray(),
      db.notes.where('userId').equals(userId).toArray(),
    ]);
    dealtWith = new Set([
      ...touches.map((t) => t.personId),
      ...chats.map((c) => c.personId),
      ...notes.flatMap((n) => n.personIds ?? []),
    ]);
  }
  let hidden = 0;
  for (const { p, mark } of seen) {
    const changes: Partial<Person> = {};
    if (!sameProfileMark(mark, p.linkedinProfile)) changes.linkedinProfile = mark;
    // unhidden by the student since: their call, kept for good
    const kept = p.hiddenReason === 'kept' || (p.hiddenReason === 'empty_profile' && !p.hiddenAt);
    if (kept && p.hiddenReason !== 'kept') changes.hiddenReason = 'kept';
    const known =
      kept ||
      dealtWith.has(p.id) ||
      p.tags.length > 0 ||
      !!p.notes ||
      p.relationshipType !== 'unknown' ||
      p.sources.includes('manual') ||
      (!!p.primaryEmail && !['pattern', 'guess', 'invalid'].includes(p.emailConfidence ?? 'verified')) ||
      p.coldPitch?.verdict === 'not' ||
      p.contactMark?.verdict === 'talked';
    const hide = !!mark && !known;
    if (hide && !p.hiddenAt) {
      Object.assign(changes, { hiddenAt: now.toISOString(), hiddenReason: 'empty_profile' });
      hidden++;
    } else if (!hide && p.hiddenAt) Object.assign(changes, { hiddenAt: undefined, hiddenReason: undefined });
    if (Object.keys(changes).length) await db.people.update(p.id, changes);
  }
  return hidden;
}

/** The setting was turned off: everyone set aside here comes back. */
export async function bringEmptyBack(userId: string): Promise<void> {
  await db.people
    .where('userId')
    .equals(userId)
    .filter((p) => !!p.hiddenAt && p.hiddenReason === 'empty_profile')
    .modify({ hiddenAt: undefined, hiddenReason: undefined });
}

/** What the brief runs before it suggests anyone. Never throws. */
export async function refreshEmptyProfiles(userId: string, now = new Date()): Promise<void> {
  await setAsideEmptyProfiles(userId, now).catch(() => undefined);
}

/** How many of the first rows are read in one search: the first screen. */
const CHECKED = 20;

/**
 * "Only people active on LinkedIn": the rows without those who posted nothing in a year, and how many went. Only the
 * top of the list is read, and whoever could not be read stays. Does nothing unless the student turned it on.
 */
export async function onlyActiveRows(
  userId: string,
  rows: ResultRow[],
): Promise<{ rows: ResultRow[]; quiet: number }> {
  if (!rows.length || !isServerUser(userId)) return { rows, quiet: 0 };
  if (!(await db.settings.get(userId))?.onlyActiveOnLinkedIn) return { rows, quiet: 0 };
  const top = rows.filter((r) => r.linkedinUrl && (r.personId || r.recommendationId)).slice(0, CHECKED);
  if (!top.length) return { rows, quiet: 0 };
  const r = await callApi('/source/active', {
    personIds: top.map((x) => x.personId).filter((x): x is string => !!x),
    recommendationIds: top.filter((x) => !x.personId).map((x) => x.recommendationId!),
  });
  if (!r.ok || !r.value.quiet.length) return { rows, quiet: 0 };
  const quiet = new Set(r.value.quiet);
  const left = rows.filter((x) => !quiet.has(x.personId ?? x.recommendationId ?? ''));
  return { rows: left, quiet: rows.length - left.length };
}
