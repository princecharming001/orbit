import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorModeForTests } from '../integrations/connectorOutcome';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { setUnipileUrlForTests } from '../integrations/unipile';
import { readBudget } from './enrichment/store';
import {
  KEPT_GAP_MS,
  LARGER_RETRY_MS,
  PHOTO_RETRY_MS,
  PHOTOS_PER_DAY,
  PHOTOS_PER_MINUTE,
  photoOrder,
  refreshOnePhoto,
  resetPhotoQueueForTests,
  setPhotoJitterForTests,
  shownPeople,
  wantsPhoto,
} from './photoQueue';
import { photoBroken, photoSmall, photoWanted, resetPhotoSignalsForTests, seenPerson } from './photoSignals';

const BASE = 'https://proxy.test/functions/v1/orbit-connectors';
const NOW = new Date('2026-10-22T15:00:00Z');
const user: Pick<User, 'id'> = { id: 'u1' };

/** a LinkedIn image link that expires at `e` (seconds since 1970) */
const licdn = (name: string, e = 1_900_000_000) =>
  `https://media.licdn.com/dms/image/v2/${name}?e=${e}&v=beta&t=x`;
const EXPIRED = licdn('old', 1_700_000_000);

function person(over: Partial<Person> & Pick<Person, 'id' | 'firstName' | 'lastName'>): Person {
  return {
    userId: user.id,
    displayName: `${over.firstName} ${over.lastName}`,
    nameNormalized: `${over.firstName} ${over.lastName}`.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.3,
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...over,
  };
}

let calls: { identifier: string; known?: string; keepOnly?: boolean; fresh?: boolean }[];
/** A photo in Orbit's own storage (plan 41): it never expires and is never asked about again. */
const KEPT = 'https://orbit.test/storage/v1/object/public/people-photos/abc.jpg';
let answers: Record<string, unknown>;

beforeEach(async () => {
  await wipeDatabase();
  await db.integrations.put({
    id: 'int_li',
    userId: user.id,
    provider: 'linkedin_live',
    externalAccountId: 'acc_1',
    accessToken: 'tok',
    status: 'active',
    scopes: [],
    syncState: {},
    connectedAt: '2026-01-01T00:00:00.000Z',
  });
  setUnipileUrlForTests(BASE);
  setConnectorsMockForTests(false);
  setConnectorModeForTests('live');
  resetPhotoQueueForTests();
  // the shortest gap; the random part has its own test
  setPhotoJitterForTests(() => 0);
  resetPhotoSignalsForTests();
  calls = [];
  answers = {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe(`${BASE}/photo`);
    const body = JSON.parse(init.body as string) as {
      identifier: string;
      token?: string;
      known?: string;
      keepOnly?: boolean;
      fresh?: boolean;
    };
    expect(body.token).toBe('tok');
    calls.push({
      identifier: body.identifier,
      ...(body.known ? { known: body.known } : {}),
      ...(body.keepOnly ? { keepOnly: true } : {}),
      ...(body.fresh ? { fresh: true } : {}),
    });
    const a = (body.fresh ? answers[`fresh:${body.identifier}`] : undefined) ??
      answers[body.identifier] ?? { ok: false, reason: 'not_found', message: 'no' };
    return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setUnipileUrlForTests(undefined);
  setConnectorsMockForTests(undefined);
  setConnectorModeForTests(undefined);
});

const at = (ms: number) => new Date(NOW.getTime() + ms);

/** People a screen has shown (plan 35 B4: only they are fetched). */
async function shown(people: Person[]): Promise<void> {
  await db.people.bulkPut(people);
  for (const p of people) seenPerson(p.id);
}
const GAP = 60_000 / PHOTOS_PER_MINUTE;

describe('who needs a photo fetched', () => {
  it('anyone with a LinkedIn profile and no working photo; never a photo from elsewhere', () => {
    const base = { id: 'p', isHuman: true, linkedinMemberId: 'm' } as const;
    expect(wantsPhoto({ ...base })).toBe(true);
    expect(wantsPhoto({ ...base, photoUrl: 'https://gravatar.com/avatar/abc?s=200&d=404' })).toBe(true);
    expect(wantsPhoto({ ...base, photoUrl: EXPIRED, linkedinMemberId: undefined, linkedinSlug: 'sam' })).toBe(
      true,
    );
    expect(wantsPhoto({ ...base, photoUrl: licdn('fresh') }, NOW)).toBe(false);
    expect(wantsPhoto({ ...base, photoUrl: 'data:image/png;base64,AAAA' })).toBe(false);
    expect(wantsPhoto({ ...base, photoUrl: 'https://example.com/me.jpg' })).toBe(false);
    // no LinkedIn profile at all: nothing to ask about
    expect(wantsPhoto({ id: 'q', isHuman: true })).toBe(false);
    expect(wantsPhoto({ ...base, hiddenAt: '2026-01-01' })).toBe(false);
    // a link that would not load is fetched again, once
    photoBroken('p', licdn('fresh'));
    expect(wantsPhoto({ ...base, photoUrl: licdn('fresh') }, NOW)).toBe(true);
  });

  it('people on screen first (the latest to appear first), then the newest', () => {
    const people = [
      { id: 'a', createdAt: '2026-01-01' },
      { id: 'b', createdAt: '2026-03-01' },
      { id: 'c', createdAt: '2026-02-01' },
      { id: 'd', createdAt: '2026-04-01' },
    ];
    const onScreen = new Map([
      ['a', 1],
      ['c', 2],
    ]);
    expect(photoOrder(people, onScreen).map((p) => p.id)).toEqual(['c', 'a', 'd', 'b']);
  });
});

describe('the photo queue', () => {
  it('fetches one photo a tick, people on screen first and the newest next, and never the same person twice', async () => {
    await shown([
      person({
        id: 'p_old',
        firstName: 'Old',
        lastName: 'Hand',
        linkedinSlug: 'old-hand',
        createdAt: '2026-01-01',
      }),
      person({
        id: 'p_new',
        firstName: 'New',
        lastName: 'Face',
        linkedinMemberId: 'm_new',
        createdAt: '2026-10-20',
      }),
      person({
        id: 'p_seen',
        firstName: 'On',
        lastName: 'Screen',
        linkedinMemberId: 'm_seen',
        createdAt: '2026-05-01',
      }),
      // has a working LinkedIn photo: never read, only copied into Orbit's storage once nobody is missing one
      person({
        id: 'p_ok',
        firstName: 'All',
        lastName: 'Good',
        linkedinMemberId: 'm_ok',
        photoUrl: licdn('ok'),
      }),
    ]);
    photoWanted('p_seen');
    answers.m_seen = { ok: true, photo: { pictureUrl: licdn('seen') } };
    answers.m_new = { ok: true, photo: { pictureUrl: licdn('new'), publicIdentifier: 'new-face' } };
    answers['old-hand'] = { ok: true, photo: { providerId: 'ACo_old' } };
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'asked', personId: 'p_seen' });
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'asked', personId: 'p_new' });
    expect(await refreshOnePhoto(user, { now: at(2 * GAP) })).toEqual({ step: 'asked', personId: 'p_old' });
    expect(calls.map((c) => c.identifier)).toEqual(['m_seen', 'm_new', 'old-hand']);
    expect((await db.people.get('p_seen'))!.photoUrl).toBe(licdn('seen'));
    const neu = (await db.people.get('p_new'))!;
    expect(neu.photoUrl).toBe(licdn('new'));
    expect(neu.linkedinSlug).toBe('new-face');
    expect(neu.linkedinUrl).toBe('https://www.linkedin.com/in/new-face');
    // no photo on LinkedIn: the initials stay, and the member id learnt is kept for later
    const old = (await db.people.get('p_old'))!;
    expect(old.photoUrl).toBeUndefined();
    expect(old.linkedinMemberId).toBe('ACo_old');
    // everyone missing a photo was asked once; now the working link is copied (plan 41): a copy, not a read
    answers.m_ok = { ok: true, photo: { pictureUrl: KEPT, kept: true } };
    expect(await refreshOnePhoto(user, { now: at(3 * GAP) })).toEqual({ step: 'kept', personId: 'p_ok' });
    expect(calls[3]).toEqual({ identifier: 'm_ok', known: licdn('ok'), keepOnly: true });
    expect((await db.people.get('p_ok'))!.photoUrl).toBe(KEPT);
    // nothing more today, and not again for a week
    expect(await refreshOnePhoto(user, { now: at(4 * GAP) })).toEqual({ step: 'idle' });
    expect(await refreshOnePhoto(user, { now: at(PHOTO_RETRY_MS - 1) })).toEqual({ step: 'idle' });
    expect(calls).toHaveLength(4);
  });

  it('spaces calls out to a few a minute and stops at the day’s allowance', async () => {
    await shown(
      Array.from({ length: PHOTOS_PER_DAY + 2 }, (_, i) =>
        person({ id: `p${i}`, firstName: 'P', lastName: `N${i}`, linkedinMemberId: `m${i}` }),
      ),
    );
    expect((await refreshOnePhoto(user, { now: at(0) })).step).toBe('asked');
    // too soon: nothing goes out
    expect(await refreshOnePhoto(user, { now: at(GAP - 1) })).toEqual({ step: 'wait' });
    expect(calls).toHaveLength(1);
    expect((await refreshOnePhoto(user, { now: at(GAP) })).step).toBe('asked');
    // a minute holds at most PHOTOS_PER_MINUTE calls
    let n = 2;
    for (let t = GAP + 1; t < 60_000; t += 1000)
      if ((await refreshOnePhoto(user, { now: at(t) })).step === 'asked') n++;
    expect(n).toBe(PHOTOS_PER_MINUTE);
    // the day's allowance, at the steady pace
    const later = (k: number) => at(60_000 + k * GAP);
    for (let k = 1; n < PHOTOS_PER_DAY; k++, n++)
      expect((await refreshOnePhoto(user, { now: later(k) })).step).toBe('asked');
    expect(await refreshOnePhoto(user, { now: later(PHOTOS_PER_DAY) })).toEqual({ step: 'paused' });
    expect(calls).toHaveLength(PHOTOS_PER_DAY);
    // a new day starts afresh
    expect((await refreshOnePhoto(user, { now: at(86_400_000) })).step).toBe('asked');
  }, 30_000);

  it('spaces calls at random, never closer than the steady pace', async () => {
    await shown(
      Array.from({ length: 3 }, (_, i) =>
        person({ id: `p${i}`, firstName: 'P', lastName: `N${i}`, linkedinMemberId: `m${i}` }),
      ),
    );
    setPhotoJitterForTests(() => 0.5);
    expect((await refreshOnePhoto(user, { now: at(0) })).step).toBe('asked');
    expect((await refreshOnePhoto(user, { now: at(1.5 * GAP - 1) })).step).toBe('wait');
    expect((await refreshOnePhoto(user, { now: at(1.5 * GAP) })).step).toBe('asked');
  });

  it('leaves alone someone whose profile enrichment read in the last 45 days', async () => {
    await shown([
      person({ id: 'p_read', firstName: 'Re', lastName: 'Ad', linkedinMemberId: 'm_read' }),
      person({ id: 'p_stale', firstName: 'St', lastName: 'Ale', linkedinMemberId: 'm_stale' }),
    ]);
    const rec = (personId: string, profileAt: string) =>
      db.kv.put({
        key: `enrich:rec:${personId}`,
        value: { userId: user.id, personId, fields: {}, profileAt },
      });
    await rec('p_read', new Date(at(0).getTime() - 44 * 86_400_000).toISOString());
    await rec('p_stale', new Date(at(0).getTime() - 46 * 86_400_000).toISOString());
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'asked', personId: 'p_stale' });
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'idle' });
  });

  it('asks once about one LinkedIn member with two Orbit rows, and skips anyone enrichment read under another row (plan 34 B4, B6)', async () => {
    await shown([
      person({ id: 'p_a', firstName: 'Al', lastName: 'One', linkedinMemberId: 'm_same' }),
      person({ id: 'p_a2', firstName: 'Al', lastName: 'One', linkedinMemberId: 'm_same' }),
      person({ id: 'p_b', firstName: 'Bo', lastName: 'Two', linkedinMemberId: 'm_read' }),
    ]);
    await db.kv.put({
      key: `profile:mark:${user.id}:m_read`,
      value: { profileAt: at(-86_400_000).toISOString() },
    });
    expect((await refreshOnePhoto(user, { now: at(0) })).step).toBe('asked');
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'idle' });
    expect(calls.map((c) => c.identifier)).toEqual(['m_same']);
  });

  it('fetches a fresh link for an expired LinkedIn photo, and clears a dead one LinkedIn no longer has', async () => {
    await shown([
      person({
        id: 'p_exp',
        firstName: 'Ex',
        lastName: 'Pired',
        linkedinMemberId: 'm_exp',
        photoUrl: EXPIRED,
      }),
      person({
        id: 'p_gone',
        firstName: 'Go',
        lastName: 'Ne',
        linkedinMemberId: 'm_gone',
        photoUrl: EXPIRED,
      }),
      person({
        id: 'p_grav',
        firstName: 'Gr',
        lastName: 'Av',
        linkedinMemberId: 'm_grav',
        photoUrl: 'https://gravatar.com/avatar/abc?s=200&d=404',
      }),
    ]);
    answers.m_exp = { ok: true, photo: { pictureUrl: licdn('renewed') } };
    answers.m_gone = { ok: true, photo: {} };
    answers.m_grav = { ok: true, photo: { pictureUrl: licdn('li') } };
    for (let i = 0; i < 3; i++)
      expect((await refreshOnePhoto(user, { now: at(i * GAP) })).step).toBe('asked');
    expect((await db.people.get('p_exp'))!.photoUrl).toBe(licdn('renewed'));
    expect((await db.people.get('p_gone'))!.photoUrl).toBeUndefined();
    // LinkedIn's photo replaces a Gravatar
    expect((await db.people.get('p_grav'))!.photoUrl).toBe(licdn('li'));
  });

  it('a photo the screen could not load is fetched once more; the same link back does not loop', async () => {
    await shown([
      person({
        id: 'p_b',
        firstName: 'Bro',
        lastName: 'Ken',
        linkedinMemberId: 'm_b',
        photoUrl: licdn('same'),
      }),
    ]);
    // the screen could not load it: a link that does not work is not worth copying, so they are asked about
    photoBroken('p_b', licdn('same'));
    answers.m_b = { ok: true, photo: { pictureUrl: licdn('same') } };
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'asked', personId: 'p_b' });
    expect(calls[0]).toEqual({ identifier: 'm_b' });
    expect(await refreshOnePhoto(user, { now: at(2 * GAP) })).toEqual({ step: 'idle' });
    expect(calls).toHaveLength(1);
  });

  it('stops for the day when LinkedIn asks to slow down, with the pause enrichment keeps', async () => {
    await shown([
      person({ id: 'p1', firstName: 'A', lastName: 'One', linkedinMemberId: 'm1' }),
      person({ id: 'p2', firstName: 'B', lastName: 'Two', linkedinMemberId: 'm2' }),
    ]);
    answers.m1 = { ok: false, reason: 'throttled', message: 'slow down' };
    answers.m2 = { ok: false, reason: 'throttled', message: 'slow down' };
    expect((await refreshOnePhoto(user, { now: at(0) })).step).toBe('paused');
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'paused' });
    expect(calls).toHaveLength(1);
    expect((await readBudget(user.id, at(GAP))).pausedUntil).toBe('2026-10-23T00:00:00.000Z');
  });

  it('does nothing without live LinkedIn, and uses the demo’s own pictures on the mock connector', async () => {
    await db.integrations.clear();
    await shown([person({ id: 'p1', firstName: 'A', lastName: 'One', linkedinMemberId: 'm1' })]);
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'off' });
    setConnectorsMockForTests(true);
    await db.integrations.put({
      id: 'int_li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'demo-linkedin-account',
      status: 'active',
      scopes: [],
      syncState: {},
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'asked', personId: 'p1' });
    expect(calls).toHaveLength(0);
  });

  it('fetches photos only for people a screen showed, this visit or kept from an earlier one (plan 35 B4)', async () => {
    await db.people.bulkPut([
      person({
        id: 'p_never',
        firstName: 'Ne',
        lastName: 'Ver',
        linkedinMemberId: 'm_never',
        createdAt: '2026-10-21',
      }),
      person({
        id: 'p_shown',
        firstName: 'Sh',
        lastName: 'Own',
        linkedinMemberId: 'm_shown',
        createdAt: '2026-01-01',
      }),
      person({
        id: 'p_map',
        firstName: 'Ma',
        lastName: 'Pdot',
        linkedinMemberId: 'm_map',
        createdAt: '2026-02-01',
      }),
    ]);
    // nobody on screen yet: nothing is fetched, however many people want a photo
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'idle' });
    photoWanted('p_shown');
    expect(await refreshOnePhoto(user, { now: at(0) })).toEqual({ step: 'asked', personId: 'p_shown' });
    // a face-sized dot on the Map counts too, and the queue keeps it for the next visit
    seenPerson('p_map');
    await shownPeople(user.id, at(GAP));
    resetPhotoSignalsForTests();
    expect(await refreshOnePhoto(user, { now: at(GAP) })).toEqual({ step: 'asked', personId: 'p_map' });
    expect(calls.map((c) => c.identifier)).toEqual(['m_shown', 'm_map']);
    expect(await refreshOnePhoto(user, { now: at(2 * GAP) })).toEqual({ step: 'idle' });
    expect(calls.map((c) => c.identifier)).not.toContain('m_never');
  });
});

describe('a photo too small for the large card it is on', () => {
  const SMALL =
    'https://media.licdn.com/dms/image/v2/a/profile-displayphoto-shrink_100_100/x?e=1900000000&v=beta&t=x';
  const HANDED = 'https://orbit.test/storage/v1/object/public/people-photos/a-abc.jpg';
  const ann = (photoUrl: string) =>
    person({ id: 'p1', firstName: 'Ann', lastName: 'Lee', linkedinMemberId: 'm1', photoUrl });
  const photo = async () => (await db.people.get('p1'))?.photoUrl;

  it('is replaced by the copy Orbit has, which is no read', async () => {
    await shown([ann(SMALL)]);
    photoSmall('p1', SMALL);
    answers.m1 = { ok: true, photo: { pictureUrl: KEPT, kept: true } };
    expect((await refreshOnePhoto(user, { now: NOW })).step).toBe('asked');
    expect(calls).toEqual([{ identifier: 'm1' }]);
    expect(await photo()).toBe(KEPT);
  });

  it('is read once when the kept copy is the small one, and not again for a month', async () => {
    await shown([ann(HANDED)]);
    photoSmall('p1', HANDED);
    answers.m1 = { ok: true, photo: { pictureUrl: HANDED, kept: true } };
    answers['fresh:m1'] = { ok: true, photo: { pictureUrl: KEPT } };
    await refreshOnePhoto(user, { now: NOW });
    expect(calls).toEqual([{ identifier: 'm1' }, { identifier: 'm1', fresh: true }]);
    expect(await photo()).toBe(KEPT);
    // LinkedIn has nothing larger: it is left alone until the month is over
    photoSmall('p1', KEPT);
    expect((await refreshOnePhoto(user, { now: at(LARGER_RETRY_MS - GAP) })).step).toBe('idle');
    expect((await refreshOnePhoto(user, { now: at(LARGER_RETRY_MS + GAP) })).step).toBe('asked');
  });

  it('is asked for again the next day when nobody was read (today\u2019s allowance is used up)', async () => {
    await shown([ann(SMALL)]);
    photoSmall('p1', SMALL);
    answers.m1 = { ok: false, reason: 'limit', message: 'later' };
    expect((await refreshOnePhoto(user, { now: NOW })).step).toBe('paused');
    answers.m1 = { ok: true, photo: { pictureUrl: KEPT } };
    expect((await refreshOnePhoto(user, { now: at(86_400_000 + GAP) })).step).toBe('asked');
    expect(await photo()).toBe(KEPT);
  });

  it('keeps the small photo when LinkedIn has no answer, and never touches the student\u2019s own', async () => {
    await shown([ann(SMALL)]);
    photoSmall('p1', SMALL);
    await refreshOnePhoto(user, { now: NOW });
    expect(await photo()).toBe(SMALL);
    const own = 'https://example.test/me.jpg';
    await db.people.update('p1', { photoUrl: own });
    photoSmall('p1', own);
    calls = [];
    expect((await refreshOnePhoto(user, { now: at(LARGER_RETRY_MS + GAP) })).step).toBe('idle');
    expect(calls).toEqual([]);
  });

  it('is read when the copy Orbit has is the very one that is too small', async () => {
    await shown([ann(KEPT)]);
    photoSmall('p1', KEPT);
    const LARGE = KEPT.replace(/[^/]+$/, 'large.jpg');
    answers.m1 = { ok: true, photo: { pictureUrl: KEPT, kept: true } };
    answers['fresh:m1'] = { ok: true, photo: { pictureUrl: LARGE } };
    await refreshOnePhoto(user, { now: NOW });
    expect(calls).toEqual([{ identifier: 'm1' }, { identifier: 'm1', fresh: true }]);
    expect(await photo()).toBe(LARGE);
  });

  it('kept copies follow one another quickly: nobody is read', async () => {
    await shown([
      ann(SMALL),
      person({ id: 'p2', firstName: 'Bo', lastName: 'Li', linkedinMemberId: 'm2', photoUrl: SMALL }),
    ]);
    photoSmall('p1', SMALL);
    photoSmall('p2', SMALL);
    answers.m1 = { ok: true, photo: { pictureUrl: KEPT, kept: true } };
    answers.m2 = { ok: true, photo: { pictureUrl: KEPT, kept: true } };
    expect((await refreshOnePhoto(user, { now: NOW })).step).toBe('asked');
    expect((await refreshOnePhoto(user, { now: at(KEPT_GAP_MS) })).step).toBe('asked');
    expect(calls).toHaveLength(2);
  });
});
