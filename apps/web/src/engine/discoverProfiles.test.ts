import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import type { DiscoverCard } from './discoverFeed';
import { attachProfiles, readCardProfiles } from './discoverProfiles';
import { DAILY, readBudget } from './enrichment/store';

const profile = vi.fn();
const photo = vi.fn();
vi.mock('./enrichment/sources', () => ({
  linkedInSourceFor: async () => ({ kind: 'live', profile }),
  liveAccountFor: async () => ({ accountId: 'a1' }),
}));
vi.mock('../integrations/enrichmentProxy', async (orig) => ({
  ...(await orig<object>()),
  linkedInPhoto: (_account: string, id: string) => photo(id),
}));

const NOW = new Date('2026-12-20T12:00:00Z');
const user = { id: 'u1' };
const ME = { employers: [] };
const card = (id: string) =>
  ({ kind: 'found', id: `li:${id}`, entry: { memberId: id, name: id } }) as unknown as DiscoverCard;
const mine = (personId: string, memberId?: string) =>
  ({
    kind: 'network',
    id: personId,
    person: { id: personId, linkedinMemberId: memberId },
  }) as unknown as DiscoverCard;
const answer = (company: string) => ({
  ok: true,
  value: { experience: [{ company, title: 'Founder', current: false }], education: [], throttled: [] },
});
const refused = (reason: string) => ({ ok: false, reason, message: 'Not now.' });

beforeEach(async () => {
  await wipeDatabase();
  profile.mockReset();
  photo.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe('the profile behind a Discover card', () => {
  it('reads each person once, keeps it, and puts it on the card', async () => {
    profile.mockResolvedValue(answer('Tiny Lamps'));
    const cards = [card('a'), card('b'), card('a')];
    expect(await readCardProfiles(user, cards, { now: NOW })).toBe(2);
    await attachProfiles(user.id, cards, ME);
    expect(cards[0]!.profile?.experience[0]?.company).toBe('Tiny Lamps');
    // the page opens again, and two calls at once
    await Promise.all([1, 2].map(() => readCardProfiles(user, [card('a'), card('b')], { now: NOW })));
    expect(profile).toHaveBeenCalledTimes(2);
    expect((await readBudget(user.id, NOW)).used.profile).toBe(2);
  });

  it('uses the profile the server read for someone in the network, never another student’s', async () => {
    const row = (personId: string, userId: string) => ({
      personId,
      userId,
      experience: [{ title: 'PM', company: 'Kite Club', current: true }],
      at: NOW.toISOString(),
    });
    await db.profileReads.bulkPut([row('p1', user.id), row('p2', 'someone-else')] as never);
    const cards = [mine('p1', 'm1'), mine('p2', 'm2'), mine('p3')];
    await attachProfiles(user.id, cards, ME);
    expect(cards.map((c) => c.profile?.experience[0]?.company)).toEqual(['Kite Club', undefined, undefined]);
    profile.mockResolvedValue(answer('Tiny Lamps'));
    await readCardProfiles(user, cards, { now: NOW });
    // p1 has one, p3 has no LinkedIn
    expect(profile.mock.calls.map((c) => c[0])).toEqual(['m2']);
  });

  it('remembers that LinkedIn has nobody there', async () => {
    profile.mockResolvedValue(refused('not_found'));
    await readCardProfiles(user, [card('a')], { now: NOW });
    await readCardProfiles(user, [card('a')], { now: NOW });
    expect(profile).toHaveBeenCalledTimes(1);
  });

  it.each(['limit', 'throttled'])('stops for the day when the answer is "%s"', async (reason) => {
    profile.mockResolvedValue(refused(reason));
    await readCardProfiles(user, [card('a'), card('b')], { now: NOW });
    await readCardProfiles(user, [card('c')], { now: NOW });
    expect(profile).toHaveBeenCalledTimes(1);
  });

  it('stops at anything else that goes wrong, and tries again another time', async () => {
    profile.mockResolvedValueOnce(refused('error')).mockResolvedValue(answer('Tiny Lamps'));
    expect(await readCardProfiles(user, [card('a'), card('b')], { now: NOW })).toBe(0);
    expect(await readCardProfiles(user, [card('a'), card('b')], { now: NOW })).toBe(2);
  });

  it('ends when the page closes', async () => {
    profile.mockResolvedValue(answer('Tiny Lamps'));
    let closed = false;
    profile.mockImplementationOnce(async () => {
      closed = true;
      return answer('Tiny Lamps');
    });
    await readCardProfiles(user, [card('a'), card('b')], { now: NOW, stop: () => closed });
    expect(profile).toHaveBeenCalledTimes(1);
  });

  it('reads every card in one visit, and nothing past the day’s allowance', async () => {
    profile.mockResolvedValue(answer('Tiny Lamps'));
    const many = Array.from({ length: DAILY.profile + 5 }, (_, i) => card(`m${i}`));
    expect(await readCardProfiles(user, many.slice(0, 25), { now: NOW })).toBe(25);
    expect(await readCardProfiles(user, many, { now: NOW })).toBe(DAILY.profile - 25);
    expect(profile).toHaveBeenCalledTimes(DAILY.profile);
  });

  const LARGE = 'https://orbit.test/storage/v1/object/public/people-photos/0a.jpg';
  const SMALL =
    'https://media.licdn.com/dms/image/v2/a/profile-displayphoto-shrink_100_100/x?e=1900000000&v=beta&t=x';

  it('puts the large picture the read brought on the card, and on the record of someone in the network', async () => {
    const a = answer('Tiny Lamps');
    profile.mockResolvedValue({ ...a, value: { ...a.value, pictureUrl: LARGE } });
    await db.people.bulkPut([
      { id: 'p2', userId: 'u1', linkedinMemberId: 'm2', photoUrl: SMALL },
      { id: 'p3', userId: 'u1', linkedinMemberId: 'm3', photoUrl: 'https://example.test/own.jpg' },
    ] as never);
    const cards = [card('a'), mine('p2', 'm2'), mine('p3', 'm3')];
    await readCardProfiles(user, cards, { now: NOW });
    await attachProfiles(user.id, cards, ME);
    expect((cards[0] as { photoUrl?: string }).photoUrl).toBe(LARGE);
    expect((await db.people.get('p2'))?.photoUrl).toBe(LARGE);
    // the student's own photo stays
    expect((await db.people.get('p3'))?.photoUrl).toBe('https://example.test/own.jpg');
    expect(photo).not.toHaveBeenCalled();
  });

  it('asks once for the picture of someone read before pictures were kept', async () => {
    await db.kv.put({
      key: 'discover:profile:u1:a',
      value: { at: NOW.toISOString(), profile: { experience: [], education: [] } },
    });
    photo.mockResolvedValue({ ok: true, value: { pictureUrl: LARGE, kept: true } });
    const cards = [card('a')];
    await attachProfiles(user.id, cards, ME);
    await readCardProfiles(user, cards, { now: NOW });
    await readCardProfiles(user, cards, { now: NOW });
    await attachProfiles(user.id, cards, ME);
    expect(photo.mock.calls).toEqual([['a']]);
    expect(profile).not.toHaveBeenCalled();
    expect((cards[0] as { photoUrl?: string }).photoUrl).toBe(LARGE);
  });
});
