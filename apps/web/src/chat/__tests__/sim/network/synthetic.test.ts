/**
 * The asks a student with a small network types, over made-up networks of a few sizes, through the real search tool
 * with a scripted reader. Asserts only what must hold whatever the search learns to do; the numbers themselves go to
 * ORBIT_NET_OUT when it is set, to compare one version of the search with another:
 *
 *   TZ=UTC ORBIT_NET_OUT=/tmp/net ORBIT_NET_SIZES=100,200,300,1000 pnpm --filter @orbit/web exec vitest run \
 *     src/chat/__tests__/sim/network/synthetic.test.ts --testTimeout=600000
 *
 * ORBIT_NET_FRIENDS=3000 also runs each size with a friend on Orbit who shares that many people.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../integrations/anthropic', async (orig) =>
  (await import('./judge')).withScriptedJudge(orig),
);

import { makeAsks } from './asks';
import { expectSound } from './checks';
import { readOne } from './judge';
import { totals, writeReport } from './report';
import { runAsks } from './runAsks';
import { HOME_SCHOOL, makeFriendShares, makeNetwork, SYNTHETIC_FACTS } from './synthetic';

const SEED = 7;
const out = process.env.ORBIT_NET_OUT;
const sizes = (process.env.ORBIT_NET_SIZES ?? '200,1000').split(',').map(Number);
const friends = Number(process.env.ORBIT_NET_FRIENDS ?? 0);
// every size with the scripted reader; without one too when the numbers are kept
const modes = out ? (['scripted', 'none'] as const) : (['scripted'] as const);

describe('the made-up networks', () => {
  it('are the same for the same seed, and shaped like a small student network', () => {
    const a = makeNetwork({ size: 1000, seed: SEED });
    expect(makeNetwork({ size: 1000, seed: SEED })).toEqual(a);
    expect(makeNetwork({ size: 1000, seed: SEED + 1 })).not.toEqual(a);
    expect(new Set(a.people.map((p) => p.displayName)).size).toBe(1000);
    const blank = a.people.filter((p) => !p.headline && !p.currentTitle && !p.currentOrganizationRaw);
    expect(blank.length).toBeGreaterThan(140);
    expect(blank.length).toBeLessThan(260);
    // someone with nothing on file came from mail or a calendar, so there is no LinkedIn to read either
    expect(blank.every((p) => !p.linkedinSlug)).toBe(true);
    const shares = makeFriendShares({ size: 500, seed: SEED });
    expect(makeFriendShares({ size: 500, seed: SEED })).toEqual(shares);
    expect(shares.every((s) => s.closeness >= 1 && s.closeness <= 3)).toBe(true);
  });
});

describe('the scripted reader', () => {
  it('says yes, no and not known as its rules do', () => {
    expect(readOne('founder at startup', ['Founder @ Tavlorn']).answer).toBe('unknown');
    expect(readOne('founder at startup', ['Founder | Building in stealth']).answer).toBe('yes');
    expect(readOne('founder at startup', ['Nurse at Northbrook Hospital']).answer).toBe('no');
    expect(readOne('works at startup', ['Founder @ Tavlorn']).answer).toBe('unknown');
    expect(readOne('works at Google', ['SWE @ Google']).answer).toBe('yes');
    expect(readOne('works at Google', ['SWE @ Tavlorn']).answer).toBe('no');
    expect(readOne('engineering', []).answer).toBe('unknown');
    expect(readOne('Is hiring right now', ['Recruiter at Tavlorn, hiring engineers']).answer).toBe('yes');
  });
});

describe.each(sizes)('a network of %i people', (size) => {
  const network = makeNetwork({ size, seed: SEED });
  const asks = makeAsks({ school: HOME_SCHOOL });

  it.each(modes)(
    'answers every ask, reader: %s',
    async (judge) => {
      const records = await runAsks({ network, asks, judge, facts: SYNTHETIC_FACTS });
      writeReport(out, `synthetic-${size}-${judge}`, { size, judge, seed: SEED }, records);
      expect(totals(records).asks).toBe(asks.length);
      expectSound(records, size);
    },
    600_000,
  );

  it.runIf(friends > 0)(
    'answers every ask with a friend who shares theirs',
    async () => {
      const friendShares = makeFriendShares({ size: friends, seed: SEED });
      const records = await runAsks({
        network,
        asks,
        judge: 'scripted',
        facts: SYNTHETIC_FACTS,
        friendShares,
      });
      writeReport(out, `synthetic-${size}-friend-scripted`, { size, friends, seed: SEED }, records);
      expectSound(records, size);
    },
    600_000,
  );
});
