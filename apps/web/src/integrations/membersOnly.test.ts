/**
 * Orbit's other functions serve signed-in members only: the browser sends the student's Orbit session with every call
 * to orbit-connectors and orbit-research, and a 402 from any of them (or from the shared Claude access) opens the pay
 * step, as orbit-api's does.
 */
import { APIError } from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { toLlmError } from './anthropic';
import { MEMBERSHIP_REQUIRED_TEXT, onMembershipRequired } from './membershipRequired';
import { currentAccessToken } from './orbitApi';
import { quickBrief, removeMe, researchStatus, setResearchUrlForTests } from './researchProxy';
import { setUnipileUrlForTests, startLinkedInConnect } from './unipile';
import { setVillageUrlForTests, villageLookup } from './village';

const PROXY = 'https://proxy.test/functions/v1/orbit-connectors';
const RESEARCH = 'https://proxy.test/functions/v1/orbit-research';

/** A fetch that answers every call the same, keeping each call's headers. */
function answering(status: number, body: unknown) {
  const seen: Record<string, string>[] = [];
  const fn = vi.fn(async (_url: string, init: RequestInit) => {
    seen.push({ ...(init.headers as Record<string, string>) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fn, seen };
}

afterEach(async () => {
  setUnipileUrlForTests(undefined);
  setVillageUrlForTests(undefined);
  setResearchUrlForTests(undefined);
  await leaveFakeApi();
});

describe('calls to orbit-connectors and orbit-research', () => {
  it('carry the signed-in student’s session', async () => {
    await signInToFakeApi();
    setUnipileUrlForTests(PROXY);
    setVillageUrlForTests(PROXY);
    setResearchUrlForTests(RESEARCH);
    const token = currentAccessToken();
    expect(token).toBeTruthy();
    const f = answering(200, { url: 'https://unipile.test/x', ref: 'r1', ok: true, paths: [] });
    await startLinkedInConnect({ fetch: f.fn });
    await villageLookup({ name: 'Dana Liu' }, { fetch: f.fn });
    await researchStatus('acc_1', 'tok', { fetch: f.fn });
    expect(f.seen.map((h) => h['x-orbit-session'])).toEqual([token, token, token]);
    // the public "remove me" request needs no session and sends none
    await removeMe({ name: 'Dana Liu' }, { fetch: f.fn });
    expect(f.seen[3]!['x-orbit-session']).toBeUndefined();
  });

  it('open the pay step when the server answers that a membership is needed', async () => {
    await signInToFakeApi();
    setUnipileUrlForTests(PROXY);
    setResearchUrlForTests(RESEARCH);
    const heard = vi.fn();
    const stop = onMembershipRequired(heard);
    try {
      const connector = await startLinkedInConnect({
        fetch: answering(402, { error: 'x', code: 'membership_required' }).fn,
      });
      expect(connector).toMatchObject({ ok: false, message: MEMBERSHIP_REQUIRED_TEXT });
      const research = await quickBrief(
        { accountId: 'acc_1', token: 'tok' } as Parameters<typeof quickBrief>[0],
        {
          fetch: answering(402, { ok: false, reason: 'membership_required', message: 'Become a member.' }).fn,
        },
      );
      expect(research).toMatchObject({ ok: false, reason: 'membership_required' });
      expect(heard).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });
});

describe('the shared Claude access', () => {
  it('a refusal for want of a membership opens the pay step', () => {
    const heard = vi.fn();
    const stop = onMembershipRequired(heard);
    try {
      const e = new APIError(
        402,
        { type: 'error', error: { type: 'membership_required', message: 'x' } },
        'x',
        new Headers({ 'x-orbit-limit': 'membership' }),
      );
      const err = toLlmError(e);
      expect(err.reason).toBe('shared_limit');
      expect(err.message).toBe(MEMBERSHIP_REQUIRED_TEXT);
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});
