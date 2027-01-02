/**
 * The same asks over a real network exported to a file, which never enters the repo. Skipped unless ORBIT_NET_FILE is
 * set. Reports hold counts only and go to ORBIT_NET_OUT, which must be outside the repo:
 *
 *   TZ=UTC ORBIT_NET_FILE=/path/small.json ORBIT_NET_OUT=/path/out pnpm --filter @orbit/web exec vitest run \
 *     src/chat/__tests__/sim/network/file.test.ts --testTimeout=600000
 *
 *   ORBIT_NET_SAMPLE=200   a random 200 of them (ORBIT_NET_SEED, default 1, picks which)
 *   ORBIT_NET_FRIEND=...   what a friend on Orbit shares: one more run, signed in, with that friend
 *   ORBIT_NET_YC=live      company facts from the public list of YC companies, as the app reads them without an account
 *   ORBIT_NET_SCHOOL=...   the student's school, when the file does not say it
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../integrations/anthropic', async (orig) =>
  (await import('./judge')).withScriptedJudge(orig),
);

import { type CompanyFact, YC_OSS_URL, ycOssFact } from '@orbit/core/search';
import { makeAsks } from './asks';
import { broken } from './checks';
import { loadFriendShares, loadNetworkFile } from './fromFile';
import { writeReport } from './report';
import { runAsks } from './runAsks';

const env = process.env;
const file = env.ORBIT_NET_FILE;
const friend = env.ORBIT_NET_FRIEND;
const sample = Number(env.ORBIT_NET_SAMPLE ?? 0) || undefined;
const seed = Number(env.ORBIT_NET_SEED ?? 1);
const yc = env.ORBIT_NET_YC === 'live';

async function ycFacts(): Promise<CompanyFact[]> {
  const res = await fetch(YC_OSS_URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`The YC list answered ${res.status}`);
  const asOf = new Date().toISOString().slice(0, 10);
  return ((await res.json()) as Parameters<typeof ycOssFact>[0][])
    .map((c) => ycOssFact(c, asOf))
    .filter((f): f is CompanyFact => !!f);
}

describe.skipIf(!file)('a real network from a file', () => {
  const runs = [
    { judge: 'none', withFriend: false },
    { judge: 'scripted', withFriend: false },
    ...(friend ? [{ judge: 'scripted', withFriend: true } as const] : []),
  ] as const;

  it.each(runs)(
    'reader $judge, friend $withFriend',
    async ({ judge, withFriend }) => {
      const network = await loadNetworkFile(file!, { school: env.ORBIT_NET_SCHOOL, sample, seed });
      // the app leaves out the hidden ones and "LinkedIn Member"
      const people = network.people.filter((p) => p.isHuman && !p.hiddenAt).length;
      const facts = yc ? await ycFacts() : [];
      const records = await runAsks({
        network,
        asks: makeAsks({ school: network.school ?? 'my school' }),
        judge,
        facts,
        ...(withFriend ? { friendShares: loadFriendShares(friend!) } : {}),
      });
      const name = [
        sample ? `real-sample-${sample}` : 'real',
        ...(withFriend ? ['friend'] : []),
        ...(yc ? ['yc'] : []),
        judge,
      ].join('-');
      const wrong = broken(records, people);
      writeReport(
        env.ORBIT_NET_OUT,
        name,
        { size: people, judge, facts: facts.length, ...(sample ? { sample, seed } : {}), broken: wrong },
        records,
      );
      expect(wrong).toEqual([]);
    },
    600_000,
  );
});
