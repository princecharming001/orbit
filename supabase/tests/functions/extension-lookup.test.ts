/**
 * The ways in the extension's sidebar shows, and asking for one (_shared/paths/lookup.ts, orbit-api/routes/extension.ts).
 * Looking someone up writes nothing and calls nobody.
 */
import type { ExtensionAsk, ExtensionLookupResponse } from '@orbit/core/extension/api';
import { ROUTE_FLOOR } from '@orbit/core/graph/routeScale';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mutualsFound from '../../functions/_shared/__fixtures__/unipile-mutuals.json';
import villagePerson from '../../functions/_shared/__fixtures__/village-person-paths.json';
import villageToken from '../../functions/_shared/__fixtures__/village-token.json';
import {
  type ExternalDeps,
  gatherExternalCandidates,
} from '../../functions/_shared/paths/externalCandidates.ts';
import {
  addPerson,
  addTie,
  agentConfig,
  api,
  fakeNet,
  jsonRes,
  type NetCall,
  UNIPILE,
} from '../helpers/agents.ts';
import { befriend, type Call, extensionApi, memberId, paired, refreshShares } from '../helpers/extension.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb(undefined, { members: false });
});
afterAll(async () => {
  await t.pg.close();
});

const dan = {
  slug: 'dan-lee',
  memberId: memberId('dan'),
  name: 'Dan Lee',
  headline: 'Staff Engineer at Stripe',
};
type Student = { userId: string; token: string; email: string; ext: string };
const look = async (call: Call, u: Student, over: Record<string, unknown> = {}) => {
  const r = await call<ExtensionLookupResponse>('/extension/lookup', u.ext, { profile: { ...dan, ...over } });
  expect(r.status).toBe(200);
  for (const route of r.body.routes)
    for (const h of route.hops) expect(r.body.people[h.toId], h.toId).toBeDefined();
  expect(r.body.people[r.body.target.id]).toBeDefined();
  expect(r.body.people).not.toHaveProperty('user');
  return r.body;
};
const count = async (userId: string) =>
  (
    await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.people where user_id = ${userId}::uuid`
  )[0]!.n;
const connected = (id: string, on = '2025-01-10') =>
  t.db.sql`update orbit.people set linkedin_connected_on = ${on}::timestamptz where id = ${id}::uuid`;
const slugUrl = (s: string) => `https://www.linkedin.com/in/${s}`;

describe('looking someone up', () => {
  it('adds nobody, calls nobody, and answers for a stranger with no way in', async () => {
    const { call, net } = extensionApi(t);
    const u = await paired(t, call);
    const before = await count(u.userId);
    const r = await look(call, u, { mutuals: [{ name: 'Nobody Known', slug: 'nobody-known' }] });
    expect(r.target).toMatchObject({
      displayName: 'Dan Lee',
      firstName: 'Dan',
      title: 'Staff Engineer',
      company: 'Stripe',
      inOrbit: false,
      strength: 0,
    });
    expect(r.routes).toEqual([]);
    expect(await count(u.userId)).toBe(before);
    expect(net.calls).toEqual([]);
  });

  it('a shared connection by slug: a warm connector first, a plain connection only when there is none', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const mia = await addPerson(t, u.userId, { name: 'Mia Chen', linkedinUrl: slugUrl('mia-chen') });
    await connected(mia);
    const mutuals = [
      { name: 'Mia Chen', slug: 'mia-chen' },
      { name: 'Kai Wong', slug: 'kai-wong' },
    ];
    // the pool is empty: Mia stands in, marked weak
    const weak = await look(call, u, { mutuals });
    expect(weak.routes).toHaveLength(1);
    expect(weak.routes[0]).toMatchObject({
      weak: true,
      via: 'linkedin_mutual',
      ask: { kind: 'person', personId: mia, linkedinUrl: slugUrl('mia-chen') },
    });
    expect(weak.routes[0]!.hops.map((h) => h.toId)).toEqual([mia, weak.target.id]);
    expect(weak.routes[0]!.hops[0]!.text).toBe("You're connected with Mia on LinkedIn (since Jan 2025)");
    expect(weak.routes[0]!.hops[1]!.text).toMatch(/^Mia .*connected/);

    // someone the student talks to takes over
    const kai = await addPerson(t, u.userId, {
      name: 'Kai Wong',
      linkedinUrl: slugUrl('kai-wong'),
      score: 70,
    });
    await connected(kai);
    const warm = await look(call, u, { mutuals });
    expect(warm.routes.map((r) => r.hops[0]!.toId)).toEqual([kai]);
    expect(warm.routes[0]!.weak).toBeUndefined();
    expect(warm.routes[0]!.score).toBeGreaterThanOrEqual(0.15);
    expect(warm.people[kai]).toMatchObject({ strength: 0.7, inOrbit: true });
    // nothing was written from what the page said
    expect(await t.db.sql`select 1 from orbit.ties where user_id = ${u.userId}::uuid`).toEqual([]);
  });

  it('a name matches only when exactly one connection has it, and never against another public name', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const named = async (name: string, slug?: string, isConnection = true) => {
      const id = await addPerson(t, u.userId, { name, ...(slug ? { linkedinUrl: slugUrl(slug) } : {}) });
      if (isConnection) await connected(id);
      return id;
    };
    const one = await named('Ola Berg');
    await named('Jo Kim', 'jo-kim-1');
    await named('Jo Kim', 'jo-kim-2');
    await named('Rae Sun', undefined, false);
    await named('Tia Moss', 'tia-moss-9');
    const r = await look(call, u, {
      mutuals: [
        { name: 'Ola Berg' },
        { name: 'Jo Kim' },
        { name: 'Rae Sun' },
        { name: 'Tia Moss', slug: 'another-tia' },
      ],
    });
    expect(r.routes.map((x) => x.hops[0]!.toId)).toEqual([one]);
  });

  it('matches by member id, then slug, never by name; a warm tie leads and the rest are other ways in', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await addPerson(t, u.userId, { name: 'Dan Lee', score: 90 });
    expect((await look(call, u)).target.inOrbit).toBe(false);
    const mine = await addPerson(t, u.userId, {
      name: 'Daniel Lee',
      memberId: dan.memberId,
      linkedinUrl: slugUrl('dan-old-name'),
      score: 60,
    });
    const sam = await addPerson(t, u.userId, { name: 'Sam Ortiz', score: 80 });
    await addTie(t, u.userId, sam, mine, 'email_exchange', 0.8, 0.9, { count: 9 });
    const r = await look(call, u);
    expect(r.target).toMatchObject({ id: mine, displayName: 'Daniel Lee', strength: 0.6, inOrbit: true });
    expect(r.routes[0]).toMatchObject({ ask: { kind: 'write' }, score: 0.6, band: 'strong' });
    expect(r.routes[0]!.hops).toHaveLength(1);
    expect(r.routes[1]).toMatchObject({ other: 'first', ask: { kind: 'person', personId: sam } });
    expect(r.routes[1]!.score).toBeLessThanOrEqual(0.59);
    // by slug alone
    expect((await look(call, u, { slug: 'dan-old-name', memberId: undefined })).target.id).toBe(mine);
    // the same public name, but LinkedIn says it is another account
    expect((await look(call, u, { slug: 'dan-old-name', memberId: memberId('x') })).target.inOrbit).toBe(
      false,
    );
  });

  it('LinkedIn’s own page says they are connected: the student can write, before Orbit has them', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const r = await look(call, u, { degree: 1 });
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]).toMatchObject({ score: 0.12, band: 'possible', ask: { kind: 'write' } });
  });

  it('the student’s own profile is theirs', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await call('/extension/connections', u.ext, {
      runId: 'run-self',
      mode: 'full',
      self: { memberId: memberId('own'), slug: 'me-here' },
      connections: [],
    });
    expect(await look(call, u, { slug: 'me-here', memberId: undefined })).toMatchObject({
      self: true,
      routes: [],
    });
    expect((await look(call, u, { memberId: memberId('own') })).self).toBe(true);
    expect((await look(call, u)).self).toBeUndefined();
  });

  it('nobody hidden, not to be contacted or under age is reached, and nobody hidden is asked', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const kai = await addPerson(t, u.userId, {
      name: 'Kai Wong',
      linkedinUrl: slugUrl('kai-wong'),
      score: 70,
    });
    await connected(kai);
    const mutuals = [{ name: 'Kai Wong', slug: 'kai-wong' }];
    expect((await look(call, u, { mutuals })).routes).toHaveLength(1);
    expect((await look(call, u, { mutuals, headline: 'High school student' })).routes).toEqual([]);
    const target = await addPerson(t, u.userId, {
      name: 'Dan Lee',
      memberId: dan.memberId,
      doNotContact: true,
    });
    expect((await look(call, u, { mutuals })).routes).toEqual([]);
    await t.db.sql`delete from orbit.people where id = ${target}::uuid`;
    await t.db.sql`update orbit.people set hidden_at = now() where id = ${kai}::uuid`;
    expect((await look(call, u, { mutuals })).routes).toEqual([]);
  });

  it('someone hidden stays so when the source they came from is out of use', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const kai = await addPerson(t, u.userId, {
      name: 'Kai Wong',
      linkedinUrl: slugUrl('kai-wong'),
      score: 70,
    });
    await connected(kai);
    const mutuals = [{ name: 'Kai Wong', slug: 'kai-wong' }];
    const target = await addPerson(t, u.userId, { name: 'Dan Lee', memberId: dan.memberId });
    // known from X alone, which this student does not use
    await t.db.sql`update orbit.people set sources = '{x}' where id = ${target}::uuid`;
    const stranger = await look(call, u, { mutuals });
    expect(stranger.target.inOrbit).toBe(false);
    expect(stranger.routes).toHaveLength(1);
    for (const off of [
      `hidden_at = now()`,
      `hidden_at = null, do_not_contact = true`,
      `do_not_contact = false, cold_pitch = '{"verdict":"pitch"}'`,
    ]) {
      await t.db.query(`update orbit.people set ${off} where id = $1::uuid`, [target]);
      expect([off, (await look(call, u, { mutuals })).routes]).toEqual([off, []]);
    }
  });

  it('checks the profile it is given', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    for (const over of [
      { slug: '' },
      { slug: 'a b/c' },
      { name: '' },
      { memberId: 'nope' },
      { mutuals: 'x' },
    ])
      expect((await call('/extension/lookup', u.ext, { profile: { ...dan, ...over } })).status).toBe(400);
  });
});

describe('through a friend', () => {
  /** Maya and Ana are friends; Ana knows Dan well. Neither has paid; the free tier lets them be friends. */
  async function world(over: Parameters<typeof extensionApi>[1] = {}) {
    const a = extensionApi(t, { api: { freeTier: true }, ...over });
    const maya = await paired(t, a.call, 'Maya');
    const ana = await paired(t, a.call, 'Ana');
    const hers = await addPerson(t, ana.userId, {
      name: 'Dan Lee',
      title: 'Staff Engineer',
      org: 'Stripe',
      linkedinUrl: slugUrl('dan-lee'),
      memberId: dan.memberId,
      score: 85,
    });
    await t.db.sql`
      insert into orbit.tie_labels (user_id, person_id, closeness) values (${ana.userId}::uuid, ${hers}::uuid, 5)`;
    await befriend(t, a.call, maya, ana);
    return { ...a, maya, ana, hers };
  }
  const friendAsk = (a: ExtensionAsk) => a as Extract<ExtensionAsk, { kind: 'friend' }>;

  it('reaches someone the student does not have, and asks the way the app asks', async () => {
    const { call, net, maya, ana, hers } = await world();
    const before = await count(maya.userId);
    const r = await look(call, maya);
    expect(r.routes).toHaveLength(1);
    const route = r.routes[0]!;
    expect(route).toMatchObject({
      via: 'friend_path',
      friend: { userId: ana.userId },
      ask: {
        kind: 'friend',
        friendUserId: ana.userId,
        targetPersonId: hers,
        linkedin: false,
        why: 'linkedin_not_connected',
        closeness: 3,
      },
    });
    expect(route.hops[0]!.text).toBe('Your friend on Orbit');
    expect(route.hops[1]!.text).toBe('Ana is close to Dan');
    expect(r.people[route.hops[0]!.toId]).toMatchObject({ friend: true, firstName: 'Ana', inOrbit: false });
    expect(await count(maya.userId)).toBe(before);

    const ask = {
      kind: 'friend',
      friendUserId: ana.userId,
      targetPersonId: hers,
      note: 'Could you?',
      linkedin: true,
    };
    const sent = await call<{ sent: boolean; why: string; at: string }>('/extension/ask', maya.ext, ask);
    expect(sent.body).toMatchObject({ sent: false, why: 'linkedin_not_connected' });
    const twice = await call('/extension/ask', maya.ext, ask);
    expect([twice.status, twice.body.error!.code]).toEqual([409, 'already_asked']);
    expect(friendAsk((await look(call, maya)).routes[0]!.ask).asked).toEqual({
      at: sent.body.at,
      sent: false,
    });
    // Ana sees it in Orbit
    const theirs = await call<{ received: unknown[] }>('/friends/asks', ana.token, {});
    expect(theirs.body.received).toHaveLength(1);
    expect((await call('/extension/ask', maya.ext, { ...ask, note: 'x'.repeat(601) })).status).toBe(400);
    expect(net.calls).toEqual([]);
  });

  it('the same public name under another member id is somebody else', async () => {
    const { call, maya } = await world();
    expect((await look(call, maya)).routes.some((r) => r.friend)).toBe(true);
    expect((await look(call, maya, { memberId: undefined })).routes.some((r) => r.friend)).toBe(true);
    expect((await look(call, maya, { memberId: memberId('new-dan') })).routes).toEqual([]);
  });

  it('agrees with the Map on the friend’s route', async () => {
    const { call, maya } = await world();
    const mine = await addPerson(t, maya.userId, { name: 'Dan Lee', memberId: dan.memberId });
    const map = await call<{ paths: { id: string; p: number; hops: { phrase?: string }[] }[] }>(
      '/friends/routes',
      maya.token,
      { target: { personId: mine } },
    );
    const r = await look(call, maya);
    const through = r.routes.find((x) => x.via === 'friend_path')!;
    expect(map.body.paths).toHaveLength(1);
    expect(through.score).toBe(map.body.paths[0]!.p);
    expect(through.hops[1]!.text).toBe(`Ana ${map.body.paths[0]!.hops[1]!.phrase}`);
  });

  it('a friend stops sharing, or the student hid the person under another record: no route', async () => {
    const { call, maya, ana, hers } = await world();
    await t.db.sql`update orbit.people set private = true where id = ${hers}::uuid`;
    await refreshShares(t, ana.userId);
    expect((await look(call, maya)).routes).toEqual([]);
    await t.db.sql`update orbit.people set private = false where id = ${hers}::uuid`;
    await refreshShares(t, ana.userId);
    expect((await look(call, maya)).routes).toHaveLength(1);
    const other = await paired(t, call, 'Zed');
    expect((await look(call, other)).routes).toEqual([]);
    const no = await call('/extension/ask', other.ext, {
      kind: 'friend',
      friendUserId: ana.userId,
      targetPersonId: hers,
      note: 'hello',
      linkedin: false,
    });
    expect(no.status).toBeGreaterThanOrEqual(403);
    expect(no.status).toBeLessThan(500);
  });

  it('a member with LinkedIn connected can also send it there, as the student’s own message', async () => {
    const { maya, ana, hers } = await world();
    await t.db.sql`insert into orbit.memberships (user_id, status) values (${maya.userId}::uuid, 'paid')`;
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id)
      values (${maya.userId}::uuid, 'linkedin', 'active', 'acc-maya')`;
    // Ana's network came through the extension: her own LinkedIn is known from there
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, sync_state)
      values (${ana.userId}::uuid, 'linkedin_extension', 'active',
              ${{ linkedin: { selfMemberId: memberId('ana'), stage: 'done', syncedAt: '2026-12-01T00:00:00Z' } }}::jsonb)`;
    await t.db.sql`
      insert into orbit.people (user_id, display_name, is_self, linkedin_member_id)
      select ${ana.userId}::uuid, 'Ana Rivera', true, ${memberId('ana')}
       where not exists (select 1 from orbit.people where user_id = ${ana.userId}::uuid and is_self)`;
    await t.db.sql`
      update orbit.people set linkedin_member_id = ${memberId('ana')}
       where user_id = ${ana.userId}::uuid and is_self`;
    const anaRow = await addPerson(t, maya.userId, { name: 'Ana Rivera', memberId: memberId('ana') });
    await connected(anaRow);
    await t.db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${maya.userId}::uuid, ${anaRow}::uuid, 'linkedin_member', ${memberId('ana')}, 'ana', 'linkedin_relation')`;
    const { call } = extensionApi(t, {
      fetch: (async () => jsonRes(500, {})) as unknown as typeof fetch,
    });
    const r = await look(call, maya);
    const route = r.routes.find((x) => x.via === 'friend_path')!;
    expect(friendAsk(route.ask)).toMatchObject({ targetPersonId: hers, linkedin: true });
    // the friend is one of the student's people: they stand on their own row
    expect(route.hops[0]!.toId).toBe(anaRow);
    expect(r.people[anaRow]).toMatchObject({ friend: true, inOrbit: true });
    // someone who stopped paying keeps the connected account, and still sends nothing through it
    await t.db.sql`delete from orbit.memberships where user_id = ${maya.userId}::uuid`;
    const lapsed = (await look(call, maya)).routes.find((x) => x.via === 'friend_path')!;
    expect(friendAsk(lapsed.ask).linkedin).toBe(false);
  });
});

describe('asking someone who is not on Orbit', () => {
  it('writes the ask down once, adding the person only then, and sends nothing', async () => {
    const { call, net } = extensionApi(t);
    const u = await paired(t, call);
    const kai = await addPerson(t, u.userId, {
      name: 'Kai Wong',
      linkedinUrl: slugUrl('kai-wong'),
      score: 70,
    });
    await connected(kai);
    const mutuals = [{ name: 'Kai Wong', slug: 'kai-wong' }];
    const before = await count(u.userId);
    const [route] = (await look(call, u, { mutuals })).routes;
    const body = {
      kind: 'person',
      introducerPersonId: kai,
      profile: { ...dan, mutuals },
      note: 'Could you introduce me to Dan?',
      route,
    };
    const one = await call<{ at: string }>('/extension/ask', u.ext, body);
    expect(one.status).toBe(200);
    expect(one.body).not.toHaveProperty('sent');
    expect((await call<{ at: string }>('/extension/ask', u.ext, body)).body.at).toBe(one.body.at);
    expect(await count(u.userId)).toBe(before + 1);
    const asks = await t.db.sql<{
      introducer_person_id: string;
      target_person_id: string;
      hop_features: { hops: { toId: string; kind: string; p: number }[] };
    }>`select introducer_person_id, target_person_id, hop_features from orbit.intro_requests
        where user_id = ${u.userId}::uuid`;
    expect(asks).toHaveLength(1);
    expect(asks[0]!.introducer_person_id).toBe(kai);
    expect(asks[0]!.hop_features.hops.map((h) => [h.toId, h.kind])).toEqual([
      [kai, 'strength'],
      [asks[0]!.target_person_id, 'linkedin_mutual'],
    ]);
    const after = await look(call, u, { mutuals });
    expect(after.target).toMatchObject({ id: asks[0]!.target_person_id, inOrbit: true });
    expect(after.routes[0]!.ask).toMatchObject({ kind: 'person', asked: { at: one.body.at } });
    expect(net.calls).toEqual([]);

    // someone else's person is nobody to ask, and a route must start with whoever is asked
    const other = await paired(t, call, 'Zed');
    expect((await call('/extension/ask', other.ext, body)).status).toBe(404);
    const wrong = { ...body, route: { ...route, hops: [{ ...route!.hops[0], toId: 'x' }, route!.hops[1]] } };
    expect((await call('/extension/ask', u.ext, wrong)).status).toBe(400);
  });
});

describe('an ask the lookup would not offer', () => {
  it('is refused, and adds nobody', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const kai = await addPerson(t, u.userId, {
      name: 'Kai Wong',
      linkedinUrl: slugUrl('kai-wong'),
      score: 70,
    });
    await connected(kai);
    const mutuals = [{ name: 'Kai Wong', slug: 'kai-wong' }];
    const [route] = (await look(call, u, { mutuals })).routes;
    const ask = async (over: Record<string, unknown> = {}) => {
      const r = await call('/extension/ask', u.ext, {
        kind: 'person',
        introducerPersonId: kai,
        profile: { ...dan, mutuals, ...over },
        note: 'Could you introduce me to Dan?',
        route,
      });
      return [r.status, (r.body as { error?: { code: string } }).error?.code];
    };
    const before = await count(u.userId);
    expect(await ask({ headline: 'High school student' })).toEqual([409, 'do_not_contact']);
    expect(await count(u.userId)).toBe(before);

    const target = await addPerson(t, u.userId, { name: 'Dan Lee', memberId: dan.memberId });
    const set = (what: string) =>
      t.db
        .query(
          `update orbit.people set hidden_at = null, do_not_contact = false, cold_pitch = null, title = null
          where id = $1::uuid`,
          [target],
        )
        .then(() => t.db.query(`update orbit.people set ${what} where id = $1::uuid`, [target]));
    for (const what of [
      'hidden_at = now()',
      'do_not_contact = true',
      `cold_pitch = '{"verdict":"pitch"}'`,
      `title = 'High school student'`,
    ]) {
      await set(what);
      expect([what, ...(await ask())]).toEqual([what, 409, 'do_not_contact']);
    }
    await set('title = null');
    const [a, b] = [kai, target].sort();
    await t.db.sql`insert into orbit.blocked_pairs (user_id, a_person_id, b_person_id)
                   values (${u.userId}::uuid, ${a!}::uuid, ${b!}::uuid)`;
    expect(await ask()).toEqual([409, 'blocked_pair']);
    await t.db.sql`delete from orbit.blocked_pairs where user_id = ${u.userId}::uuid`;
    expect(await t.db.sql`select 1 from orbit.intro_requests where user_id = ${u.userId}::uuid`).toEqual([]);
    expect((await ask())[0]).toBe(200);
  });
});

describe('asking the outside sources too', () => {
  const dana = { slug: 'dana-lee', memberId: memberId('dana'), name: 'Dana Lee', headline: 'Partner' };
  const shared = JSON.parse(JSON.stringify(mutualsFound).replaceAll('ACoAADanaLee', dana.memberId));
  /** LinkedIn's mutuals and the warm-intro service, as the Map's own tests fake them. */
  function outside(answer?: (c: NetCall) => Response | undefined | Promise<Response>) {
    const net = fakeNet((c: NetCall) => {
      const other = answer?.(c);
      if (other) return other as Response;
      if (c.url === 'https://api.village.do/v2/auth/tokens') return jsonRes(200, villageToken);
      if (c.url === 'https://api.village.do/v2/people/paths') return jsonRes(200, villagePerson);
      if (c.url.startsWith(`${UNIPILE}/api/v1/linkedin/search`)) return jsonRes(200, shared);
      if (c.url.startsWith(`${UNIPILE}/api/v1/users/${dana.memberId}?`))
        return jsonRes(200, { provider_id: dana.memberId, shared_connections_count: 2 });
      return undefined;
    });
    return { ...extensionApi(t, { agent: agentConfig(net), fetch: net.fetch }), outside: net };
  }
  async function student(call: Call, member = true) {
    const u = await paired(t, call);
    if (member)
      await t.db.sql`insert into orbit.memberships (user_id, status) values (${u.userId}::uuid, 'paid')`;
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${u.userId}::uuid, 'linkedin', ${`acc-${u.userId}`}, 'active')`;
    const add = (name: string, score: number, slug: string) =>
      addPerson(t, u.userId, { name, score, linkedinUrl: slugUrl(slug) });
    return {
      ...u,
      mia: await add('Mia Chen', 55, 'mia-chen'),
      omar: await add('Omar Hale', 45, 'omar-hale'),
      sam: await add('Sam Ortiz', 70, 'sam-ortiz'),
    };
  }
  const ask = async (call: Call, u: Student, deep?: boolean) => {
    const r = await call<ExtensionLookupResponse>('/extension/lookup', u.ext, {
      profile: dana,
      ...(deep ? { deep } : {}),
    });
    expect(r.status).toBe(200);
    return r.body;
  };
  const ties = (userId: string) =>
    t.db.sql<{ kind: string }>`select kind from orbit.ties where user_id = ${userId}::uuid order by kind`;

  it('a member: the quick answer calls nobody and says there is more; the deep one is what the Map finds', async () => {
    const { call, outside: net } = outside();
    const u = await student(call);
    const before = await count(u.userId);
    const quick = await ask(call, u);
    expect(quick).toMatchObject({ more: true, routes: [] });
    expect(net.calls).toEqual([]);

    const deep = await ask(call, u, true);
    expect(net.calls.length).toBeGreaterThan(0);
    expect(deep.more).toBeUndefined();
    expect(deep.routes.length).toBeGreaterThan(0);
    // nobody added, no tie to somebody the student does not have
    expect(deep.target.inOrbit).toBe(false);
    expect(await count(u.userId)).toBe(before);
    expect(await ties(u.userId)).toEqual([]);

    // opened again: the kept answer gives the same routes at once, and nothing is asked twice
    const asked = net.calls.length;
    const again = await ask(call, u);
    expect(again.more).toBeUndefined();
    expect(again.routes).toEqual(deep.routes);
    expect(net.calls.length).toBe(asked);

    // the Map, for the same person, over the same answers
    const id = await addPerson(t, u.userId, {
      name: 'Dana Lee',
      title: 'Partner',
      linkedinUrl: slugUrl('dana-lee'),
      memberId: dana.memberId,
    });
    const map = await api(t, outside().outside)<{ paths: { p: number; nodes: string[] }[] }>(
      '/paths/find',
      u.token,
      { target: { personId: id } },
    );
    // the web app draws no route below the floor
    const mapWays = map.body.paths.filter((p) => p.p >= ROUTE_FLOOR).map((p) => [p.nodes.slice(1, -1), p.p]);
    expect(deep.routes.map((r) => [r.hops.slice(0, -1).map((h) => h.toId), r.score])).toEqual(
      mapWays.slice(0, 3),
    );

    // a month later the kept answers are old
    await t.db.sql`update orbit.research_cache set expires_at = now() - interval '1 day'
                    where user_id = ${u.userId}::uuid`;
    expect((await ask(call, u)).more).toBe(true);
  });

  it('one of the student’s people: what the sources say is kept as ties, as the Map keeps it', async () => {
    const { call } = outside();
    const u = await student(call);
    await addPerson(t, u.userId, {
      name: 'Dana Lee',
      linkedinUrl: slugUrl('dana-lee'),
      memberId: dana.memberId,
    });
    expect((await ask(call, u)).more).toBe(true);
    const deep = await ask(call, u, true);
    expect(deep.target.inOrbit).toBe(true);
    expect(deep.routes.length).toBeGreaterThan(0);
    expect((await ties(u.userId)).map((r) => r.kind)).toContain('linkedin_mutual');
    expect((await ask(call, u)).routes).toEqual(deep.routes);
  });

  it('without a membership deep is the quick lookup: nobody is called, no more is offered', async () => {
    const { call, outside: net } = outside();
    const u = await student(call, false);
    const deep = await ask(call, u, true);
    expect(deep).toEqual(await ask(call, u));
    expect(deep.more).toBeUndefined();
    expect(net.calls).toEqual([]);
  });

  it('a source that breaks costs only its own routes, and the page’s mutuals still show', async () => {
    const { call } = outside((c) => {
      if (c.url.includes('/linkedin/search') || c.url.includes('/users/')) throw new Error('down');
      return c.url.includes('village') ? jsonRes(500, {}) : undefined;
    });
    const u = await student(call);
    await connected(u.mia);
    const r = await call<ExtensionLookupResponse>('/extension/lookup', u.ext, {
      deep: true,
      profile: { ...dana, mutuals: [{ name: 'Mia Chen', slug: 'mia-chen' }] },
    });
    expect(r.status).toBe(200);
    expect(r.body.routes.map((x) => x.hops[0]!.toId)).toEqual([u.mia]);
  });

  it('nothing is asked about the student themselves or somebody not to be contacted', async () => {
    const { call, outside: net } = outside();
    const u = await student(call);
    await addPerson(t, u.userId, { name: 'Dana Lee', memberId: dana.memberId, doNotContact: true });
    expect(await ask(call, u, true)).toMatchObject({ routes: [] });
    expect(net.calls).toEqual([]);
  });

  it('six deep lookups a minute; the quick ones go on', async () => {
    const net = outside().outside;
    // a minute ahead: the database drops a minute's count when the real minute ends, and a slow run may cross it
    const at = new Date(Date.now() + 60_000);
    const { call } = extensionApi(t, { agent: agentConfig(net), now: () => at });
    const u = await student(call);
    const deep = () => call('/extension/lookup', u.ext, { profile: dana, deep: true });
    for (let i = 0; i < 6; i++) expect((await deep()).status).toBe(200);
    expect((await deep()).status).toBe(429);
    expect((await ask(call, u)).routes.length).toBeGreaterThan(0);
  });

  it('a slow source is not waited for past its cap, and its answer is still kept', async () => {
    const kept: string[] = [];
    const late: Promise<unknown>[] = [];
    const r = await gatherExternalCandidates(
      {
        unipile: {
          configured: true,
          mutuals: () => new Promise((done) => setTimeout(() => done({ ok: true, value: [] }), 60)),
        } as unknown as ExternalDeps['unipile'],
        village: { configured: false } as ExternalDeps['village'],
        cache: { get: async () => undefined, put: async (_u, e) => void kept.push(e.provider) },
        clock: () => Date.now(),
        capMs: 10,
        behind: (w) => void late.push(w),
      },
      { userId: 'u', target: { kind: 'person', memberId: 'ACoAADanaLee' }, unipileAccountId: 'acc' },
    );
    expect(r.skipped).toContain('mutuals: too slow');
    expect(kept).toEqual([]);
    await Promise.all(late);
    expect(kept).toEqual(['unipile']);
  });
});
