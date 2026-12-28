/**
 * People's LinkedIn photos, fetched a few at a time while the app is open. A LinkedIn search gives no picture for
 * most people outside the student's network, an export or a typed-in profile link gives none at all, and the links
 * LinkedIn does give expire after a few weeks. So everyone with a LinkedIn profile (a member id, a public name or a
 * link) and no working photo is asked about through the connector (/photo: the plain profile, no sections), but only
 * once a screen has shown them (plan 35 B4: a row's Avatar or a face-sized dot on the Map, this visit or in the last
 * two weeks), people on screen first, then the newest, and no one whose profile enrichment read in the last 45 days
 * (that read brought the photo). A few calls a minute at random spacing, a bounded number a day, each person at most once a week
 * whether it found one or not, and nothing while LinkedIn has asked Orbit to slow down (the pause enrichment keeps).
 * Someone without LinkedIn has nothing to fetch here: their Gravatar (engine/enrichment) or their initials stay.
 * Someone whose photo a large card found too small (photoSignals photoSmall) is asked about too, once a month at most:
 * the copy a read of them already brought when Orbit has one, else one read, inside the same pace and daily number.
 * The sample student's photos come from the mock connector.
 */
import type { Person, User } from '@orbit/core';
import { linkedInSlug } from '@orbit/core';
import { db } from '../db/schema';
import { type EnrichOutcome, type LinkedInPhoto, linkedInPhoto } from '../integrations/enrichmentProxy';
import { endActivity, startActivity } from './activity';
import { liveAccountFor } from './enrichment/sources';
import { allProfileMarks, allRecords, linkedInPaused, pauseLinkedIn, readBudget } from './enrichment/store';
import { brokenPhoto, onScreenRank, seenPeople, smallPhoto, subscribePhotoSignals } from './photoSignals';
import {
  freshPhoto,
  isGravatarPhoto,
  isHandedOverPhoto,
  isLinkedInPhoto,
  isStoredPhoto,
  linkedInImageExpired,
} from './photos';
import { isLeader, onLeaderChange } from './tabLeader';

/** Calls a minute at most: each gap is this share of a minute plus up to as much again, at random. */
export const PHOTOS_PER_MINUTE = 4;
export const PHOTOS_PER_DAY = 50;
/** A person asked about (found or not) is not asked about again sooner than this. */
export const PHOTO_RETRY_MS = 7 * 86_400_000;
/** Someone asked about for a larger photo is not asked about for one again sooner than this. */
export const LARGER_RETRY_MS = 30 * 86_400_000;
/** Someone whose profile enrichment read this recently already has the photo that read brought. */
export const PROFILE_READ_FRESH_MS = 45 * 86_400_000;
const GAP_MS = 60_000 / PHOTOS_PER_MINUTE;
/** After an answer from Orbit's kept copies, where nobody was read: the next may go out this soon. */
export const KEPT_GAP_MS = 1500;
/** Someone a screen showed stays fetchable this long (a person never shown is never fetched). */
export const SEEN_KEEP_MS = 14 * 86_400_000;
/** The most people kept as shown, the latest first. */
export const SEEN_MAX = 500;

let jitter = () => Math.random();
/** Unit-test hook: the random share of each gap (0 to 1). */
export function setPhotoJitterForTests(fn: (() => number) | undefined): void {
  jitter = fn ?? (() => Math.random());
}

type Identified = Pick<Person, 'linkedinMemberId' | 'linkedinSlug' | 'linkedinUrl'>;

/** Who to ask LinkedIn about: their member id, else their public profile name. */
export const photoIdentifier = (p: Identified): string | undefined =>
  p.linkedinMemberId ?? p.linkedinSlug ?? linkedInSlug(p.linkedinUrl);

/**
 * A photo worth asking LinkedIn for: someone with a LinkedIn profile and no photo, a Gravatar (LinkedIn's replaces
 * it), or a LinkedIn link that has expired or would not load. A photo from anywhere else (the student's own) stays.
 */
export function wantsPhoto(
  p: Identified & Pick<Person, 'id' | 'photoUrl' | 'hiddenAt' | 'isHuman'>,
  now = new Date(),
): boolean {
  if (p.hiddenAt || !p.isHuman || !photoIdentifier(p)) return false;
  const url = p.photoUrl;
  if (!url || isGravatarPhoto(url)) return true;
  if (!isLinkedInPhoto(url)) return false;
  return linkedInImageExpired(url, now) || brokenPhoto(p.id) === url;
}

/** A working photo from LinkedIn that a large card found too small for its space. The student's own photo stays. */
export function wantsLargerPhoto(
  p: Identified & Pick<Person, 'id' | 'photoUrl' | 'hiddenAt' | 'isHuman'>,
): boolean {
  if (p.hiddenAt || !p.isHuman || !photoIdentifier(p) || !p.photoUrl) return false;
  return smallPhoto(p.id) === p.photoUrl && (isLinkedInPhoto(p.photoUrl) || isStoredPhoto(p.photoUrl));
}

/**
 * A LinkedIn picture link that still works: Orbit copies it into its own storage before it expires (plan 41), which
 * is a download of the picture and not a read of the person, so they are never read from LinkedIn for a photo later.
 */
export function keepablePhoto(
  p: Identified & Pick<Person, 'id' | 'photoUrl' | 'hiddenAt' | 'isHuman'>,
  now = new Date(),
): boolean {
  if (p.hiddenAt || !p.isHuman || !photoIdentifier(p)) return false;
  return (
    isLinkedInPhoto(p.photoUrl) && !linkedInImageExpired(p.photoUrl, now) && brokenPhoto(p.id) !== p.photoUrl
  );
}

/** Who first: people on screen (the ones that appeared last first), then the newest people. */
export function photoOrder<T extends Pick<Person, 'id' | 'createdAt'>>(
  people: T[],
  onScreen: Map<string, number>,
): T[] {
  return [...people].sort(
    (a, b) =>
      (onScreen.get(b.id) ?? -1) - (onScreen.get(a.id) ?? -1) || b.createdAt.localeCompare(a.createdAt),
  );
}

/** Where photos are fetched from: LinkedIn through the proxy, or the demo's mock connector. */
export interface PhotoSource {
  /** `known`: a working LinkedIn picture link to copy and keep; with `keepOnly`, nobody is read when it will not copy; `fresh`: read, whatever copy is kept */
  photo(
    identifier: string,
    opts?: { known?: string; keepOnly?: boolean; fresh?: boolean },
  ): Promise<EnrichOutcome<LinkedInPhoto>>;
}

/** The source for this student, or undefined when there is nothing to fetch with (no live LinkedIn). */
export async function photoSourceFor(user: Pick<User, 'id'>): Promise<PhotoSource | undefined> {
  const live = await liveAccountFor(user);
  if (!live) return undefined;
  if (live === 'mock')
    return {
      // the demo's own picture only: its made-up member ids are never written onto people
      photo: async (identifier) => {
        const { mockLinkedInProfile } = await import('../integrations/connectorsMock');
        const p = await mockLinkedInProfile(user.id, identifier);
        return p
          ? { ok: true, value: { pictureUrl: p.pictureUrl } }
          : { ok: false, reason: 'not_found', message: 'Not in the demo.' };
      },
    };
  const { accountId, token } = live;
  return { photo: (identifier, opts) => linkedInPhoto(accountId, identifier, { token, ...opts }) };
}

type Tried = Record<string, string>;
const largerKey = (p: Pick<Person, 'id'>) => `larger:${p.id}`;
const triedKey = (userId: string) => `photos:tried:${userId}`;
const dayKey = (userId: string) => `photos:day:${userId}`;
const seenKey = (userId: string) => `photos:seen:${userId}`;

/**
 * The people a screen showed, this visit and in the last two weeks (kept in this browser, the latest SEEN_MAX):
 * the only ones whose photo the queue fetches.
 */
export async function shownPeople(userId: string, now: Date): Promise<Map<string, number>> {
  const stored = ((await db.kv.get(seenKey(userId)))?.value as Record<string, number> | undefined) ?? {};
  const merged = new Map(Object.entries(stored));
  let changed = false;
  for (const [id, at] of seenPeople())
    if ((merged.get(id) ?? 0) < at) {
      merged.set(id, at);
      changed = true;
    }
  const kept = [...merged]
    .filter(([, at]) => now.getTime() - at < SEEN_KEEP_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, SEEN_MAX);
  if (changed || kept.length !== merged.size)
    await db.kv.put({ key: seenKey(userId), value: Object.fromEntries(kept) });
  return new Map(kept);
}

async function readTried(userId: string): Promise<Tried> {
  return ((await db.kv.get(triedKey(userId)))?.value as Tried | undefined) ?? {};
}

async function readUsed(userId: string, day: string): Promise<number> {
  const v = (await db.kv.get(dayKey(userId)))?.value as { day?: string; used?: number } | undefined;
  return v?.day === day ? (v.used ?? 0) : 0;
}

/** When the next call may go out, per student: the spacing holds across ticks and across callers. */
const nextCall = new Map<string, number>();

/**
 * What one tick did: `asked` one person about, `kept` a working link copied into Orbit's storage (no read), `idle`
 * nobody is waiting, `wait` the last call was too recent, `paused` today's photos (or LinkedIn's patience) are used
 * up, `off` nothing to fetch with.
 */
export type PhotoStep = 'asked' | 'kept' | 'idle' | 'wait' | 'paused' | 'off';

/** One tick of the queue: the next person's photo, when the pace and the day's allowance let it. */
export async function refreshOnePhoto(
  user: Pick<User, 'id'>,
  opts: { now?: Date; source?: PhotoSource } = {},
): Promise<{ step: PhotoStep; personId?: string }> {
  const now = opts.now ?? new Date();
  const source = opts.source ?? (await photoSourceFor(user));
  if (!source) return { step: 'off' };
  if (now.getTime() < (nextCall.get(user.id) ?? 0)) return { step: 'wait' };
  if (linkedInPaused(await readBudget(user.id, now), now)) return { step: 'paused' };
  const day = now.toISOString().slice(0, 10);
  const used = await readUsed(user.id, day);
  // today's reads are used up: links that still work are kept all the same (a copy, not a read)
  const capped = used >= PHOTOS_PER_DAY;
  // only people a screen showed (plan 35 B4): nobody's photo is fetched for a network nobody looks through
  const shown = await shownPeople(user.id, now);
  if (!shown.size) return { step: 'idle' };
  const tried = await readTried(user.id);
  const records = await allRecords(user.id);
  const marks = await allProfileMarks(user.id);
  const recent = (at: string | undefined) => !!at && now.getTime() - Date.parse(at) < PROFILE_READ_FRESH_MS;
  const mine = (await db.people.bulkGet([...shown.keys()])).filter(
    (p): p is Person => !!p && p.userId === user.id,
  );
  const candidates = capped
    ? []
    : mine.filter((p) => wantsPhoto(p, now) && !recent(records.get(p.id)?.profileAt));
  // tried is kept by who they are on LinkedIn as well as by Orbit person (plan 34 B4): an unmerged duplicate is not
  // asked about twice, and someone asked by profile name who came back with a member id is not asked again
  const triedAt = (p: Person) =>
    Math.max(Date.parse(tried[photoIdentifier(p)!] ?? '1970-01-01'), Date.parse(tried[p.id] ?? '1970-01-01'));
  const due = candidates.filter(
    (p) => now.getTime() - triedAt(p) > PHOTO_RETRY_MS && !recent(marks.get(photoIdentifier(p)!)?.profileAt),
  );
  // a photo too small for the large card it is on: the larger one, whatever enrichment read (its copy is then kept)
  const larger = capped
    ? []
    : mine.filter(
        (p) =>
          wantsLargerPhoto(p) &&
          !due.includes(p) &&
          now.getTime() - Date.parse(tried[largerKey(p)] ?? '1970-01-01') > LARGER_RETRY_MS,
      );
  const asks = [...due, ...larger];
  // nobody is missing a photo: the next working LinkedIn link is copied before it expires
  const keeps = asks.length
    ? []
    : mine.filter((p) => keepablePhoto(p, now) && now.getTime() - triedAt(p) > PHOTO_RETRY_MS);
  const [p] = photoOrder(asks.length ? asks : keeps, onScreenRank());
  if (!p) return { step: capped ? 'paused' : 'idle' };
  const keeping = !asks.length;
  const enlarging = larger.includes(p);
  nextCall.set(user.id, now.getTime() + GAP_MS * (1 + jitter()));
  tried[photoIdentifier(p)!] = now.toISOString();
  tried[p.id] = now.toISOString();
  if (enlarging) tried[largerKey(p)] = now.toISOString();
  await db.kv.put({ key: triedKey(user.id), value: tried });
  if (!keeping) await db.kv.put({ key: dayKey(user.id), value: { day, used: used + 1 } });
  let r = await source.photo(
    photoIdentifier(p)!,
    keeping ? { known: p.photoUrl, keepOnly: true } : undefined,
  );
  // the kept copy is the small one this browser handed over, or the very one that is too small: LinkedIn is asked, once
  if (
    enlarging &&
    r.ok &&
    r.value.kept &&
    (isHandedOverPhoto(r.value.pictureUrl) || r.value.pictureUrl === p.photoUrl)
  )
    r = await source.photo(photoIdentifier(p)!, { fresh: true });
  // answered from Orbit's kept copy: nothing was read, so it does not count against today's reads or hold up the next
  if (!keeping && r.ok && r.value.kept) {
    await db.kv.put({ key: dayKey(user.id), value: { day, used } });
    nextCall.set(user.id, now.getTime() + KEPT_GAP_MS);
    // a kept copy can be small too: when the card says so, they are read
    if (enlarging) {
      delete tried[largerKey(p)];
      await db.kv.put({ key: triedKey(user.id), value: tried });
    }
  }
  // nobody was read (a limit, a pause, no network): the larger photo is asked for again tomorrow, not in a month
  if (enlarging && !r.ok && r.reason !== 'not_found') {
    tried[largerKey(p)] = new Date(now.getTime() - LARGER_RETRY_MS + 86_400_000).toISOString();
    await db.kv.put({ key: triedKey(user.id), value: tried });
  }
  if (!r.ok) {
    if (r.reason === 'throttled') {
      await pauseLinkedIn(user.id, now, 'LinkedIn asked Orbit to slow down. It carries on tomorrow.');
      return { step: 'paused', personId: p.id };
    }
    if (r.reason === 'limit') {
      await db.kv.put({ key: dayKey(user.id), value: { day, used: PHOTOS_PER_DAY } });
      return { step: 'paused', personId: p.id };
    }
    return { step: keeping ? 'kept' : 'asked', personId: p.id };
  }
  // a link that would not copy stays as it is: nothing to write
  if (!keeping || r.value.pictureUrl) await applyPhoto(p.id, r.value, now, enlarging);
  return { step: keeping ? 'kept' : 'asked', personId: p.id };
}

/** Write what LinkedIn said: the photo by the usual rule, and who they are on LinkedIn where Orbit had no id. */
async function applyPhoto(
  personId: string,
  photo: LinkedInPhoto,
  now: Date,
  enlarging = false,
): Promise<void> {
  const p = await db.people.get(personId);
  if (!p) return;
  const patch: Partial<Person> = {};
  // a dead LinkedIn link with nothing to replace it: the initials, not a broken image
  const dead =
    isLinkedInPhoto(p.photoUrl) &&
    (linkedInImageExpired(p.photoUrl, now) || brokenPhoto(p.id) === p.photoUrl);
  // a stored copy gives way only to the larger photo asked for in its place, and only while it is still theirs
  const replaces = dead || (enlarging && isStoredPhoto(p.photoUrl));
  const next = freshPhoto(replaces ? undefined : p.photoUrl, photo.pictureUrl) ?? p.photoUrl;
  if (next !== p.photoUrl) patch.photoUrl = next;
  else if (dead && !photo.pictureUrl) patch.photoUrl = undefined;
  if (photo.providerId && !p.linkedinMemberId) patch.linkedinMemberId = photo.providerId;
  if (photo.publicIdentifier && !p.linkedinSlug) {
    const url = `https://www.linkedin.com/in/${photo.publicIdentifier}`;
    patch.linkedinSlug = linkedInSlug(url) ?? photo.publicIdentifier;
    if (!p.linkedinUrl) patch.linkedinUrl = url;
  }
  if (Object.keys(patch).length) await db.people.update(p.id, { ...patch, updatedAt: now.toISOString() });
}

/** The large photo a read of their profile brought, onto someone in the network. The student's own photo stays. */
export const keepReadPhoto = (personId: string, photo: LinkedInPhoto, now: Date): Promise<void> =>
  applyPhoto(personId, photo, now, true);

let autoRun = import.meta.env.MODE !== 'test';
/** Unit-test hook: the background loop is off under vitest unless a test turns it on. */
export function setPhotoQueueAutoRunForTests(on: boolean): void {
  autoRun = on;
}

export function resetPhotoQueueForTests(): void {
  nextCall.clear();
}

/**
 * Run the queue while the app is open: a tick every few seconds while people are waiting, a look every minute when
 * nobody is, sooner when someone appears on screen or a photo fails, and nothing while the tab is hidden. With Orbit
 * open in several tabs one of them fetches (engine/tabLeader.ts): the pace, the day's allowance and "asked this week"
 * are read and written around each call, so two tabs fetching would both ask about the same person. The others only
 * note who their screens showed, so those photos are fetched too. Returns the call that stops it.
 */
export function startPhotoQueue(user: Pick<User, 'id'>): () => void {
  if (!autoRun) return () => undefined;
  let stopped = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Number.POSITIVE_INFINITY;
  const schedule = (ms: number) => {
    const at = Date.now() + ms;
    if (timer && at >= dueAt) return;
    if (timer) clearTimeout(timer);
    dueAt = at;
    timer = setTimeout(() => void tick(), ms);
  };
  const tick = async () => {
    timer = undefined;
    dueAt = Number.POSITIVE_INFINITY;
    if (stopped) return;
    let wait = 60_000;
    const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (visible && !isLeader()) {
      await shownPeople(user.id, new Date()).catch(() => undefined);
      endActivity('photos');
    } else if (visible) {
      busy = true;
      const r = await refreshOnePhoto(user).catch(() => ({ step: 'off' as const }));
      busy = false;
      // the status line says photos are coming while the queue asks, and nothing once it rests
      if (r.step === 'asked') startActivity('photos', 'Fetching profile photos', { quiet: true });
      else if (r.step !== 'wait') endActivity('photos');
      const gap = Math.max(500, (nextCall.get(user.id) ?? 0) - Date.now());
      wait =
        r.step === 'asked' || r.step === 'kept' || r.step === 'wait'
          ? gap
          : r.step === 'idle'
            ? 60_000
            : 10 * 60_000;
    }
    if (!stopped) schedule(wait);
  };
  const unsubscribe = subscribePhotoSignals(() => {
    if (stopped || busy) return;
    schedule(Math.max(500, (nextCall.get(user.id) ?? 0) - Date.now()));
  });
  // this tab fetches from now on: it starts soon, not at its next look a minute away
  const offLeader = onLeaderChange(() => {
    if (!stopped && !busy && isLeader()) schedule(3000);
  });
  schedule(3000);
  return () => {
    stopped = true;
    endActivity('photos');
    unsubscribe();
    offLeader();
    if (timer) clearTimeout(timer);
  };
}
