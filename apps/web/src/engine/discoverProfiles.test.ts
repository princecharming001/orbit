import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import type { DiscoverCard } from './discoverFeed';
import { attachProfiles, readCardProfiles } from './discoverProfiles';
import { DAILY, readBudget } from './enrichment/store';

const profile = vi.fn();
vi.mock('./enrichment/sources', () => ({ linkedInSourceFor: async () => ({ kind: 'live', profile }) }));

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
});
