/**
 * The LinkedIn profile behind a Discover card, for what the card says about someone (engine/profileLines): their jobs
 * in their own words, not the one line a search result carries.
 *
 * Someone in the network has the profile the server read for search (db.profileReads). Anyone else's is read once,
 * when their card is on the page, and kept in this browser: one read at a time, inside the day's allowance the rest
 * of Orbit's reads share (engine/enrichment/store), and none once LinkedIn or the server says to stop. Nobody is
 * added to Orbit by it.
 */
import { linkedInSlug, looksLikeSchool, normalizeCompany, type User } from '@orbit/core';
import { db } from '../db/schema';
import { FULL_SECTIONS, type LinkedInProfile } from '../integrations/enrichmentProxy';
import { isOffline } from '../state/useOnline';
import type { DiscoverCard } from './discoverFeed';
import { linkedInSourceFor } from './enrichment/sources';
import { budgetLeft, linkedInPaused, pauseLinkedIn, readBudget, spend } from './enrichment/store';
import { keepReadPhoto, photoSourceFor } from './photoQueue';
import type { DeepProfile, MyBackground } from './profileLines';
import { currentResumeFacets } from './resume';
import { ownProfile } from './selfProfile';

/** People change jobs: a kept profile is read again after this. */
const FRESH_MS = 60 * 86_400_000;

interface KeptProfile {
  at: string;
  /** none: LinkedIn has nobody there */
  profile?: DeepProfile;
  /** the large picture that read brought, '' when there is none; absent on one kept before pictures were */
  photo?: string;
}
const keptKey = (userId: string, who: string) => `discover:profile:${userId}:${who}`;

/** Who a card's person is on LinkedIn: their member id, else their public name. */
export function linkedInIdOf(card: DiscoverCard): string | undefined {
  if (card.kind === 'found') return card.entry.memberId || linkedInSlug(card.entry.profileUrl);
  const p = card.person;
  return p.linkedinMemberId ?? p.linkedinSlug ?? linkedInSlug(p.linkedinUrl);
}

/** Puts on each card the profile kept for its person. Reads this browser only, so a live query can call it. */
export async function attachProfiles(userId: string, cards: DiscoverCard[], me: MyBackground): Promise<void> {
  const kept = await db.kv.bulkGet(cards.map((c) => keptKey(userId, linkedInIdOf(c) ?? '')));
  const reads = await db.profileReads.bulkGet(cards.map((c) => (c.kind === 'network' ? c.person.id : '')));
  cards.forEach((c, i) => {
    const read = reads[i];
    const mine = kept[i]?.value as KeptProfile | undefined;
    const own = mine?.profile;
    if (c.kind === 'found' && mine?.photo) c.photoUrl = mine.photo;
    const profile = read?.userId === userId && read.experience.length ? read : own;
    if (profile)
      c.profile = { about: profile.about, experience: profile.experience, education: profile.education };
    c.me = me;
  });
}

/** Where the student has worked and been a member, for "Also at …": their resume and their own LinkedIn. */
export async function myBackground(user: Pick<User, 'id' | 'school'>): Promise<MyBackground> {
  const [facets, own] = await Promise.all([currentResumeFacets(user.id), ownProfile(user.id)]);
  const names = [
    ...facets.filter((f) => f.kind === 'experience').map((f) => f.organizationName),
    ...(own?.profile.experience ?? []).map((j) => j.company),
  ];
  const seen = new Map<string, string>();
  for (const n of names) {
    const k = normalizeCompany(n);
    // the school is said as the school, not as an employer
    if (n && k && !looksLikeSchool(n) && !seen.has(k)) seen.set(k, n);
  }
  return { employers: [...seen.values()], school: user.school };
}

const deepOf = (p: LinkedInProfile): DeepProfile => ({
  about: p.about,
  experience: p.experience.map((j) => ({
    title: j.title,
    company: j.company,
    current: j.current,
    start: j.start,
    end: j.end,
    description: j.description,
  })),
  education: p.education.map((e) => ({
    school: e.school,
    degree: e.degree,
    field: e.field,
    start: e.start,
    end: e.end,
  })),
});

const running = new Map<string, Promise<number>>();

/**
 * Reads the profile of every one of these cards that still lacks one, best card first, until the day's allowance
 * ends. Returns how many it kept; `stop` ends it between two reads (the page closed). One run at a time per student:
 * a second waits for the first, so nobody is read twice.
 */
export function readCardProfiles(
  user: Pick<User, 'id'>,
  cards: DiscoverCard[],
  opts: ReadOptions = {},
): Promise<number> {
  const run = (running.get(user.id) ?? Promise.resolve(0))
    .catch(() => 0)
    .then(() => readAll(user, cards, opts));
  running.set(user.id, run);
  return run;
}

interface ReadOptions {
  stop?: () => boolean;
  now?: Date;
}

/**
 * The large picture of everyone found whose profile was read before pictures were kept: Orbit's own copy of it, which
 * is no read. (Someone in the network gets theirs from the photo queue.)
 */
async function bringPhotos(
  user: Pick<User, 'id'>,
  cards: DiscoverCard[],
  stop: () => boolean,
): Promise<void> {
  const ids = [...new Set(cards.filter((c) => c.kind === 'found').flatMap((c) => linkedInIdOf(c) ?? []))];
  const have = await db.kv.bulkGet(ids.map((id) => keptKey(user.id, id)));
  const lacking = ids.filter((_, i) => {
    const k = have[i]?.value as KeptProfile | undefined;
    return !!k?.profile && k.photo === undefined;
  });
  if (!lacking.length) return;
  const source = await photoSourceFor(user);
  if (!source) return;
  for (const id of lacking) {
    if (stop()) return;
    const r = await source.photo(id);
    if (!r.ok && r.reason !== 'not_found') return;
    const row = await db.kv.get(keptKey(user.id, id));
    if (row)
      await db.kv.put({
        ...row,
        value: { ...(row.value as KeptProfile), photo: (r.ok && r.value.pictureUrl) || '' },
      });
  }
}

async function readAll(
  user: Pick<User, 'id'>,
  cards: DiscoverCard[],
  { stop = () => false, now = new Date() }: ReadOptions,
): Promise<number> {
  if (stop() || isOffline()) return 0;
  let kept = 0;
  const wanted = [...new Set(cards.filter((c) => !c.profile).flatMap((c) => linkedInIdOf(c) ?? []))];
  await bringPhotos(user, cards, stop);
  if (!wanted.length) return 0;
  const have = await db.kv.bulkGet(wanted.map((id) => keptKey(user.id, id)));
  const missing = wanted.filter((_, i) => {
    const k = have[i]?.value as KeptProfile | undefined;
    return !k || now.getTime() - Date.parse(k.at) > FRESH_MS;
  });
  if (!missing.length) return 0;
  const source = await linkedInSourceFor(user);
  if (!source) return 0;
  for (const id of missing) {
    if (stop()) break;
    const b = await readBudget(user.id, now);
    if (linkedInPaused(b, now) || !budgetLeft(b, 'profile')) break;
    await spend(user.id, 'profile', now);
    // what anyone would see: another student's read from today will do
    const r = await source.profile(id, FULL_SECTIONS, { shared: true, recommendations: true });
    if (!r.ok && r.reason !== 'not_found') {
      if (r.reason === 'throttled' || r.reason === 'limit') await pauseLinkedIn(user.id, now, r.message);
      break;
    }
    // LinkedIn held the jobs back this time: not kept as someone with none
    if (r.ok && !r.value.experience.length && r.value.throttled.length) break;
    const value: KeptProfile = { at: now.toISOString(), ...(r.ok ? { profile: deepOf(r.value) } : {}) };
    // LinkedIn's lists give a small picture and the profile the large one: it goes on the card and on their record
    value.photo = (r.ok && r.value.pictureUrl) || '';
    await db.kv.put({ key: keptKey(user.id, id), value });
    if (r.ok && r.value.pictureUrl)
      for (const c of cards)
        if (c.kind === 'network' && linkedInIdOf(c) === id)
          await keepReadPhoto(c.person.id, { pictureUrl: r.value.pictureUrl }, now);
    kept++;
  }
  return kept;
}
