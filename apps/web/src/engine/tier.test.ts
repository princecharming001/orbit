import { afterEach, describe, expect, it } from 'vitest';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { membershipStatus, redeemMembershipCode } from './membership';
import { answersAPress, isFreeStudent } from './tier';

afterEach(async () => {
  localStorage.clear();
  await leaveFakeApi();
});

describe('the free tier', () => {
  it('is only where the server offers it, and ends with a membership', async () => {
    const { api } = await signInToFakeApi();
    const state = api.state as typeof api.state & { member?: boolean };
    state.member = false;
    expect((await membershipStatus()).freeTier).toBeUndefined();
    expect(isFreeStudent()).toBe(false);
    state.freeTier = true;
    expect((await membershipStatus()).freeTier).toBe(true);
    expect(isFreeStudent()).toBe(true);
    await redeemMembershipCode('TESTCODE');
    expect(isFreeStudent()).toBe(false);
  });

  it('a refusal is the answer to a press only for what a press asks, and only soon after', () => {
    const now = 1_000_000;
    const asked = (o: { route?: string; path: string }, ago: number | undefined = 1000) =>
      answersAPress({ ...o, now, pressedAt: ago === undefined ? undefined : now - ago });
    expect(asked({ route: '/drafts/compose', path: '/people/p1' })).toBe(true);
    expect(asked({ route: '/linkedin/connect/start', path: '/people' })).toBe(true);
    expect(asked({ route: '/drafts/compose', path: '/people/p1' }, 60_000)).toBe(false);
    expect(answersAPress({ route: '/drafts/compose', path: '/people/p1', now })).toBe(false);
    expect(asked({ route: '/friends/asks/send', path: '/friends' })).toBe(true);
    expect(asked({ route: '/friends/groups/bounty', path: '/friends' })).toBe(true);
    // what a page reads by itself
    expect(asked({ route: '/friends/groups/bounties', path: '/friends' })).toBe(false);
    expect(asked({ route: '/replies/list', path: '/inbox' })).toBe(false);
    expect(asked({ route: '/search/read', path: '/map' })).toBe(false);
    // Orbit's other functions name no route: the chat's answer is one, a helper on the Map is not
    expect(asked({ path: '/' })).toBe(true);
    expect(asked({ path: '/map' })).toBe(false);
  });
});
