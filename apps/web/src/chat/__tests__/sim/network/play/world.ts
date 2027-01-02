/**
 * The seeded world a played session runs in: one network, signed in to the fake Orbit API, with or without one friend
 * who shares people. Built again from nothing for every command, always the same.
 *
 * The browser is filled the way `seed` in ../runAsks.ts does it (that function is not exported). On top of it, what a
 * student with an account has once setup is over: Google connected, the first import done, LinkedIn brought in.
 */
import type { SourcedCandidate, SourceSearchRequest, User } from '@orbit/core';
import type { CompanyFact } from '@orbit/core/search';
import { db, wipeDatabase } from '../../../../../db/schema';
import { createLocalUser } from '../../../../../engine/account';
import { refreshSyncStatus } from '../../../../../engine/serverSync';
import {
  completeSignIn,
  setOrbitApiBaseForTests,
  setOrbitApiFetchForTests,
} from '../../../../../integrations/orbitApi';
import { clearPrefs } from '../../../../../integrations/prefs';
import { setSharedClaudeUrlForTests } from '../../../../../integrations/shared-claude';
import { createFakeOrbitApi, fakeAccountUser, fakeFriend } from '../../../../../test/fakeOrbitApi';
import { loadFriendShares, loadNetworkFile } from '../fromFile';
import { setJudge } from '../judge';
import {
  HOME_SCHOOL,
  makeFriendShares,
  makeNetwork,
  type Network,
  SYNTHETIC_FACTS,
  slugOf,
} from '../synthetic';

/** Everything about a world is fixed by its name. */
const SEED = 7;
const USER_ID = '7d0c4a52-6c38-4a8e-9a55-1f2e3d4c5b6a';
const FRIEND_ID = '5b1f0c52-9a3e-4d4a-8a57-0d3c6b1e7f20';
const YOU = { fullName: 'Jordan Lee', firstName: 'Jordan', lastName: 'Lee', email: 'jordan@example.edu' };
/** Where the chat would reach Claude: never called, its client is given a scripted fetch. */
export const PROXY = 'https://orbit-claude.test/functions/v1/orbit-claude';

const WORLDS: Record<string, { file?: string; sample?: number; size?: number }> = {
  small: { file: 'small.json' },
  small200: { file: 'small.json', sample: 200 },
  large: { file: 'large.json' },
  syn100: { size: 100 },
  syn200: { size: 200 },
  syn1000: { size: 1000 },
};

export function parseWorld(text: string): { base: string; friend: boolean } {
  const [base = '', who = 'nofriend', ...rest] = text.split('+');
  if (!Object.hasOwn(WORLDS, base) || rest.length || !['friend', 'nofriend'].includes(who))
    throw new Error(
      `No world named "${text}": one of ${Object.keys(WORLDS).join(', ')}, then +friend or +nofriend.`,
    );
  return { base, friend: who === 'friend' };
}

/** Ids come from randomUUID all over the app: a fixed run of them makes every rebuild hand out the same ones. */
export function fixedIds(from: number): void {
  let n = from;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => {
      let h = Math.imul(++n ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
      const hex = () => {
        h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
        h = (h ^ (h >>> 13)) >>> 0;
        return h.toString(16).padStart(8, '0');
      };
      const s = `${hex()}${hex()}${hex()}${n.toString(16).padStart(8, '0')}`;
      return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20, 32)}`;
    },
  });
}

const NEW_PEOPLE =
  'Isolde Varnham|Teodor Quist|Maribel Oduya|Casimir Holt|Anneke Strand|Dashiell Roe|Yusra Belmont|Leopold Finch'.split(
    '|',
  );
const NEW_FIRMS =
  'Ostermoor|Fennwick Labs|Calloden|Harrowby|Tessaline|Brackwater|Moorgate Systems|Penhallow'.split('|');
const titled = (s: string) => s.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());

/** Invented people for what a people search asks: the job and the company it names, never anyone real. */
function newPeople(body: SourceSearchRequest): SourcedCandidate[] {
  const f = body.filters ?? {};
  const job =
    f.titles?.[0] ??
    /\b(recruiter|founder|engineer|investor|designer|product manager|consultant|researcher|professor|analyst|banker|scientist)s?\b/i.exec(
      body.query ?? '',
    )?.[1] ??
    f.keywords?.[0] ??
    'Associate';
  const title = titled(job.toLowerCase());
  const at = (f.currentOrganizations ?? f.organizations ?? f.everOrganizations)?.[0];
  return NEW_PEOPLE.map((name, i): SourcedCandidate => {
    const org = at ?? NEW_FIRMS[i]!;
    return {
      id: `rec_new_${i + 1}`,
      name,
      title,
      org,
      headline: `${title} at ${org}`,
      location: f.locations?.[0] ?? 'New York, New York, United States',
      ...(f.schools?.[0] ? { schools: [f.schools[0]] } : {}),
      linkedinUrl: `https://www.linkedin.com/in/${slugOf(name)}`,
      source: 'unipile',
      tier: 5,
      rank: 0.9 - i * 0.05,
      fit: 0.8,
      reach: 0.5,
      responsiveness: 0.5,
      reasons: [`${title} at ${org}`],
    };
  });
}

export async function buildWorld(opts: {
  world: string;
  /** the folder that holds the real networks; only the worlds read from a file need it */
  nets?: string;
}): Promise<{ user: User; people: number }> {
  const { base, friend } = parseWorld(opts.world);
  const w = WORLDS[base]!;
  const fileOf = (name: string) => {
    if (!opts.nets) throw new Error('ORBIT_PLAY_NETS must name the folder of the network files.');
    return `${opts.nets}/${name}`;
  };
  fixedIds(0);
  const net: Network = w.file
    ? await loadNetworkFile(fileOf(w.file), { sample: w.sample, seed: 1 })
    : makeNetwork({ size: w.size!, seed: SEED });
  const facts: readonly CompanyFact[] = w.file ? [] : SYNTHETIC_FACTS;
  const school = net.school ?? HOME_SCHOOL;

  await clearPrefs();
  await wipeDatabase();
  const user = await createLocalUser({
    ...YOU,
    id: USER_ID,
    school,
    onboardingCompletedAt: '2026-10-01T12:00:00.000Z',
  });
  await db.people.bulkPut(net.people.map((p) => ({ ...p, userId: user.id })));
  await db.affiliations.bulkPut(net.affiliations.map((a) => ({ ...a, userId: user.id })));
  const now = new Date().toISOString();
  await db.searchCache.put({
    key: 'companyFacts',
    userId: '',
    at: now,
    value: { facts: [...facts], at: now, fetchedAt: Date.now() },
  });
  const integration = { userId: user.id, status: 'active', connectedAt: now, lastSyncedAt: now };
  await db.integrations.bulkPut([
    { ...integration, id: 'int_google', provider: 'google' },
    { ...integration, id: 'int_linkedin', provider: 'linkedin_csv' },
  ] as unknown as Parameters<typeof db.integrations.bulkPut>[0]);

  const api = createFakeOrbitApi({ user: fakeAccountUser({ ...YOU, id: user.id, school }) });
  api.state.status.google = { status: 'active', backfill: { phase: 'done', done: 1, total: 1 } };
  api.state.status.counts.people = net.people.length;
  // the groups the fake offers are none the student joined, and the fake's suggested friends are never read here
  if (friend) {
    const shares = w.file
      ? loadFriendShares(fileOf('friend-shares.json'))
      : makeFriendShares({ size: 3000, seed: SEED });
    // someone both know is one person: the server joins them by their LinkedIn handle
    const mine = new Map(net.people.filter((p) => p.linkedinSlug).map((p) => [p.linkedinSlug, p.id]));
    api.state.friends.push(
      fakeFriend({
        userId: FRIEND_ID,
        name: 'Riley Park',
        people: shares.map((s) => {
          const same = mine.get(s.linkedinSlug ?? slugOf(s.displayName));
          return same ? { ...s, matchesPersonId: same } : { ...s };
        }),
      }),
    );
  }
  setOrbitApiBaseForTests(api.base);
  setOrbitApiFetchForTests(async (input, init) => {
    if (String(input instanceof Request ? input.url : input).endsWith('/source/search'))
      api.state.sourced = newPeople(JSON.parse(String(init?.body ?? '{}')) as SourceSearchRequest);
    return api.fetch(input, init);
  });
  const signed = await completeSignIn(`#code=${api.code}`);
  if (!signed.ok) throw new Error(signed.message);
  await refreshSyncStatus();
  setSharedClaudeUrlForTests(PROXY);
  setJudge('scripted');
  return { user: (await db.users.get(user.id)) ?? user, people: net.people.length };
}
