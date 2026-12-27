import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUGGEST_TO_INVITE } from '../../functions/orbit-api/routes/friendsDiscover.ts';
import { addPerson, api, fakeNet, jsonRes, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * Finding friends (plan 37 follow-up): people on Orbit the student may know, ranked by their ties and never without
 * one; their LinkedIn connections worth inviting (a LinkedIn message, or an email when no LinkedIn is linked), never
 * anyone on Orbit already, a recruiter, an address-book entry or a handle; a search by
 * name among people with a tie, and by exact address among everyone; a request by id; one standing link for a group
 * chat that more than one friend can use, and a reset that ends it. No address crosses.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Suggestion = {
  userId: string;
  name: string;
  reason: string;
  state: string;
  connections: number;
  friendshipId?: string;
  personId?: string;
};
type Invitee = { personId: string; name: string; reason: string; via: string };

async function world() {
  const call = api(t, fakeNet(), { env: {} });
  const maya = await signedInUser(t, { firstName: 'Maya' });
  const ana = await signedInUser(t, { firstName: 'Ana' });
  const ben = await signedInUser(t, { firstName: 'Ben' });
  const cara = await signedInUser(t, { firstName: 'Cara' });
  const dina = await signedInUser(t, { firstName: 'Dina' });
  const frank = await signedInUser(t, { firstName: 'Frank' });
  // nobody shares a school but Ana, so school alone ties no one else
  for (const u of [ben, cara, dina, frank])
    await t.db
      .sql`update orbit.users set school = ${`School of ${u.userId.slice(0, 6)}`} where id = ${u.userId}::uuid`;
  await t.db
    .sql`update orbit.users set school = 'Stanford' where id = any(${[maya.userId, ana.userId]}::uuid[])`;
  await t.db.sql`update orbit.users set school = 'Elsewhere' where id = ${frank.userId}::uuid`;
  // Ana is in Maya's contacts and close; Ben has Maya in his; Dina is Maya's friend, and Cara is Dina's
  await addPerson(t, maya.userId, { name: 'Ana Rivera', email: ana.email, score: 75 });
  await addPerson(t, ben.userId, { name: 'Maya Rivera', email: maya.email, score: 30 });
  for (const [a, b] of [
    [maya, dina],
    [cara, dina],
  ] as const) {
    const [lo, hi] = a.userId < b.userId ? [a.userId, b.userId] : [b.userId, a.userId];
    await t.db.sql`insert into orbit.friendships (a, b, status, requested_by, accepted_at)
                   values (${lo}::uuid, ${hi}::uuid, 'active', ${a.userId}::uuid, now())`;
  }
  // Maya's LinkedIn connections not on Orbit: Gail she knows well, Hal a recruiter, Ivy barely, Jo an alum she
  // barely knows, Nia with no address; and two that are not LinkedIn people: an address-book entry, and a handle
  const gail = await addPerson(t, maya.userId, {
    name: 'Gail Park',
    email: 'gail@example.org',
    memberId: 'ACoGail',
    score: 82,
  });
  await addPerson(t, maya.userId, {
    name: 'Hal Recruiter',
    email: 'hal@example.org',
    memberId: 'ACoHal',
    score: 90,
  });
  await t.db
    .sql`update orbit.people set relationship_type = 'recruiter' where display_name = 'Hal Recruiter'`;
  await addPerson(t, maya.userId, {
    name: 'Ivy Faint',
    email: 'ivy@example.org',
    memberId: 'ACoIvy',
    score: 5,
  });
  const jo = await addPerson(t, maya.userId, {
    name: 'Jo Alum',
    email: 'jo@example.org',
    memberId: 'ACoJo',
    score: 10,
  });
  await t.db.sql`update orbit.people set is_alumni = true where id = ${jo}::uuid`;
  const nia = await addPerson(t, maya.userId, { name: 'Nia Noaddress', memberId: 'ACoNia', score: 95 });
  await addPerson(t, maya.userId, { name: 'Book Only', email: 'book@example.org', score: 85 });
  await addPerson(t, maya.userId, {
    name: 'jeff',
    email: 'jeff@example.org',
    memberId: 'ACoJeff',
    score: 88,
  });
  return { call, maya, ana, ben, cara, dina, frank, gail, jo, nia };
}

describe('finding friends over orbit-api', () => {
  it('suggests people on Orbit with a tie, strongest first, with the reason and no address', async () => {
    const w = await world();
    const r = await w.call<{ onOrbit: Suggestion[]; toInvite: Invitee[] }>(
      '/friends/suggest',
      w.maya.token,
      {},
    );
    expect(r.status).toBe(200);
    const names = r.body.onOrbit.map((s) => s.name);
    // Ana: in her contacts, close, and the same school; Ben has her; Cara is a friend of a friend
    expect(names[0]).toBe('Ana Rivera');
    expect(names).toEqual(expect.arrayContaining(['Ben Rivera', 'Cara Rivera']));
    // a friend already, and someone with no tie at all, never
    expect(names).not.toContain('Dina Rivera');
    expect(names).not.toContain('Frank Rivera');
    const by = (n: string) => r.body.onOrbit.find((s) => s.name === n)!;
    expect(by('Ana Rivera').reason).toBe('You know them well');
    expect(by('Ben Rivera').reason).toBe('Has you in their network');
    expect(by('Cara Rivera').reason).toBe('1 mutual friend');
    expect(by('Ben Rivera').connections).toBe(1);
    // the name opens the student's own record of someone in their people; never for someone who is not
    expect(by('Ana Rivera').personId).toMatch(/^[0-9a-f-]{36}$/);
    expect(by('Cara Rivera').personId).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toMatch(/@example\.(com|org)/);
  });

  it('people the student is connected with on LinkedIn show without an address, closest first', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const lea = await signedInUser(t, { firstName: 'Lea' });
    const on = async (firstName: string, own: { member?: string; slug?: string }) => {
      const u = await signedInUser(t, { firstName });
      await t.db.sql`update orbit.users set school = ${`Of ${firstName}`} where id = ${u.userId}::uuid`;
      await t.db.sql`
        insert into orbit.people (user_id, is_self, display_name, name_norm, linkedin_member_id, linkedin_slug)
        values (${u.userId}::uuid, true, ${firstName}, ${firstName.toLowerCase()}, ${own.member ?? null}, ${own.slug ?? null})
        on conflict (user_id) where is_self do update
          set linkedin_member_id = excluded.linkedin_member_id, linkedin_slug = excluded.linkedin_slug`;
      return u;
    };
    const knows = async (userId: string, name: string, kind: string, value: string, score: number) => {
      const id = await addPerson(t, userId, { name, score });
      await t.db.sql`
        insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
        values (${userId}::uuid, ${id}::uuid, ${kind}, ${value}, ${value}, 'linkedin_relation')`;
    };
    await t.db.sql`update orbit.users set school = 'Of Lea' where id = ${lea.userId}::uuid`;
    const zed = await on('Zed', { member: 'ACoZed' });
    const mia = await on('Mia', { slug: 'Mia-On-Orbit' });
    const flo = await on('Flo', { member: 'ACoFlo' });
    await on('Stranger', { member: 'ACoStranger' });
    await knows(lea.userId, 'Zed Rivera', 'linkedin_member', 'ACoZed', 20);
    await knows(lea.userId, 'Mia Rivera', 'linkedin_slug', 'mia-on-orbit', 45);
    await addPerson(t, lea.userId, { name: 'Flo Rivera', email: flo.email, score: 10 });
    // Flo shares every other tie too, and still comes after the two Lea is closer to
    await t.db.sql`update orbit.users set school = 'Of Lea' where id = ${flo.userId}::uuid`;
    const r = await call<{ onOrbit: Suggestion[] }>('/friends/suggest', lea.token, {});
    expect(r.body.onOrbit.map((s) => [s.userId, s.reason])).toEqual([
      [mia.userId, 'Connected on LinkedIn'],
      [zed.userId, 'Connected on LinkedIn'],
      [flo.userId, 'In your contacts'],
    ]);
    // the other way round: Lea connected her LinkedIn, and is in Zed's connections only
    const back = await on('Omar', { member: 'ACoOmar' });
    await t.db.sql`
      insert into orbit.people (user_id, is_self, display_name, name_norm, linkedin_member_id)
      values (${lea.userId}::uuid, true, 'Lea', 'lea', 'ACoLea')
      on conflict (user_id) where is_self do update set linkedin_member_id = 'ACoLea'`;
    await knows(back.userId, 'Lea Rivera', 'linkedin_member', 'ACoLea', 30);
    const after = await call<{ onOrbit: Suggestion[] }>('/friends/suggest', lea.token, {});
    expect(after.body.onOrbit.find((s) => s.userId === back.userId)?.reason).toBe('Has you in their network');
    expect(after.body.onOrbit.map((s) => s.name)).not.toContain('Stranger Rivera');
  });

  it('on a full campus, someone the student knows comes before the hundreds who only share a school', async () => {
    const w = await world();
    // 200 more at Maya's school, more than one read takes, and Eve, whose id puts her behind every one of them
    await t.db.sql`
      insert into orbit.users (id, google_sub, email, full_name, first_name, school)
      select ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'campus-' || i, 'campus' || i || '@example.com',
             'Campus ' || i, 'Campus', 'Stanford' from generate_series(1, 200) i
      union all
      select 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid, 'campus-eve', 'eve@example.com', 'Eve Rivera', 'Eve', 'Stanford'`;
    await addPerson(t, w.maya.userId, {
      name: 'Eve Rivera',
      email: 'eve@example.com',
      score: 90,
    });
    // the kept count is shown for someone who has one
    await t.db
      .sql`insert into orbit.user_marks (user_id, counts) values ('ffffffff-ffff-4fff-8fff-ffffffffffff', '{"people":321}')
                   on conflict (user_id) do update set counts = excluded.counts`;
    const r = await w.call<{ onOrbit: Suggestion[] }>('/friends/suggest', w.maya.token, {});
    expect(r.body.onOrbit.slice(0, 2).map((p) => p.name)).toEqual(['Eve Rivera', 'Ana Rivera']);
    expect(r.body.onOrbit[0]).toMatchObject({
      reason: 'You know them well',
      connections: 321,
    });
    // and the ones a page later are different people
    const next = await w.call<{ onOrbit: Suggestion[] }>('/friends/suggest', w.maya.token, {
      onOrbitShown: 30,
    });
    expect(next.body.onOrbit).toHaveLength(30);
    const seen = new Set(r.body.onOrbit.map((p) => p.userId));
    expect(next.body.onOrbit.filter((p) => seen.has(p.userId))).toEqual([]);
    // the tests here share a database: the campus goes home
    await t.db.sql`delete from orbit.users where google_sub like 'campus-%'`;
  });

  it('there is always a next batch to ask for, until there is nobody left, and nobody comes twice', async () => {
    const w = await world();
    type Page = {
      toInvite: Invitee[];
      moreToInvite?: boolean;
      onOrbit: Suggestion[];
      moreOnOrbit?: boolean;
    };
    const first = await w.call<Page>('/friends/suggest', w.maya.token, {});
    // a handful of connections: one batch holds them all, and it says so
    expect(first.body.moreToInvite).toBe(false);
    expect(first.body.moreOnOrbit).toBe(false);
    const before = first.body.toInvite.length;
    // sixty more connections: three batches
    for (let i = 0; i < 60; i++)
      await addPerson(t, w.maya.userId, {
        name: `Pat Number${String(i).padStart(2, '0')}`,
        email: `pat${i}@example.org`,
        memberId: `ACoPat${i}`,
        score: 70 - (i % 50),
      });
    const total = before + 60;
    const seen: string[] = [];
    let shown = 0;
    let more = true;
    let pages = 0;
    while (more && pages < 10) {
      const r = await w.call<Page>('/friends/suggest', w.maya.token, { toInviteShown: shown });
      expect(r.status).toBe(200);
      seen.push(...r.body.toInvite.map((x) => x.personId));
      shown += r.body.toInvite.length;
      more = r.body.moreToInvite === true;
      pages++;
      if (more) expect(r.body.toInvite).toHaveLength(SUGGEST_TO_INVITE);
    }
    expect(pages).toBe(Math.ceil(total / SUGGEST_TO_INVITE));
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
    // the first batch is the same people as before paging existed: the closest ones
    const again = await w.call<Page>('/friends/suggest', w.maya.token, {});
    expect(again.body.toInvite.map((x) => x.personId)).toEqual(seen.slice(0, SUGGEST_TO_INVITE));
    expect(again.body.moreToInvite).toBe(true);
    // past the end, and a number that is not one: an empty batch, never an error
    const past = await w.call<Page>('/friends/suggest', w.maya.token, { toInviteShown: 5000 });
    expect(past.body.toInvite).toEqual([]);
    expect(past.body.moreToInvite).toBe(false);
    const junk = await w.call<Page>('/friends/suggest', w.maya.token, {
      toInviteShown: 'lots',
      onOrbitShown: -3,
    });
    expect(junk.body.toInvite).toHaveLength(SUGGEST_TO_INVITE);
  });

  it('suggests LinkedIn connections to invite, closest first: never a recruiter, an address book entry or a handle', async () => {
    const w = await world();
    const r = await w.call<{ toInvite: Invitee[] }>('/friends/suggest', w.maya.token, {});
    const names = r.body.toInvite.map((s) => s.name);
    expect(names[0]).toBe('Gail Park');
    expect(names).toContain('Jo Alum');
    expect(names).toContain('Ivy Faint');
    // Nia has no address and Maya has no LinkedIn linked: nothing could reach her
    for (const n of ['Hal Recruiter', 'Nia Noaddress', 'Ana Rivera', 'Book Only', 'jeff'])
      expect(names).not.toContain(n);
    expect(r.body.toInvite.every((s) => s.via === 'email')).toBe(true);
    expect(r.body.toInvite[0]!.reason).toBe('You know them well');
    expect(r.body.toInvite.find((s) => s.name === 'Jo Alum')!.reason).toBe('Stanford alum');
    // inviting by id sends to the address Orbit has; Gail is no longer suggested once invited
    const inv = await w.call<{ status: string }>('/friends/invite', w.maya.token, { personId: w.gail });
    expect(inv.status).toBe(200);
    const [row] = await t.db.sql<{ to_email: string }>`
      select to_email from orbit.friend_invites where from_user_id = ${w.maya.userId}::uuid and to_email is not null`;
    expect(row!.to_email).toBe('gail@example.org');
    const again = await w.call<{ toInvite: Invitee[] }>('/friends/suggest', w.maya.token, {});
    expect(again.body.toInvite.map((s) => s.name)).not.toContain('Gail Park');
    // someone else's person cannot be invited by id
    const other = await w.call('/friends/invite', w.ana.token, { personId: w.gail });
    expect(other.status).toBe(404);
  });

  it('someone with no address is invited on LinkedIn from the student’s account, once', async () => {
    const w = await world();
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${w.maya.userId}::uuid, 'linkedin', 'acc-maya', 'active')`;
    const r = await w.call<{ toInvite: Invitee[] }>('/friends/suggest', w.maya.token, {});
    const nia = r.body.toInvite.find((s) => s.name === 'Nia Noaddress');
    expect(nia).toMatchObject({ via: 'linkedin' });
    expect(r.body.toInvite.find((s) => s.name === 'Gail Park')!.via).toBe('linkedin');
    const net = fakeNet((c) =>
      c.url.endsWith('/api/v1/chats') && c.method === 'POST'
        ? jsonRes(201, { chat_id: 'chat-nia', message_id: 'msg-1' })
        : undefined,
    );
    const call = api(t, net, {
      env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' },
    });
    const inv = await call<{ status: string; link: string }>('/friends/invite', w.maya.token, {
      personId: w.nia,
    });
    expect(inv.status).toBe(200);
    expect(inv.body.status).toBe('linkedin');
    const sent = net.calls.find((c) => c.url.endsWith('/api/v1/chats'))!;
    expect(sent.body).toMatchObject({ account_id: 'acc-maya', attendees_ids: 'ACoNia' });
    expect(String((sent.body as { text: string }).text)).toContain(inv.body.link);
    expect(String((sent.body as { text: string }).text)).toMatch(/^Hey Nia, /);
    expect(String((sent.body as { text: string }).text).replace(inv.body.link, '')).not.toMatch(
      /[!—–]|pool|join|sign up/i,
    );
    const again = await w.call<{ toInvite: Invitee[] }>('/friends/suggest', w.maya.token, {});
    expect(again.body.toInvite.map((s) => s.name)).not.toContain('Nia Noaddress');
  });

  it('someone Orbit has an address for is invited on LinkedIn too, waits by name, and closes when they accept', async () => {
    const w = await world();
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${w.maya.userId}::uuid, 'linkedin', 'acc-maya3', 'active')`;
    const net = fakeNet((c) =>
      c.url.endsWith('/api/v1/chats') && c.method === 'POST'
        ? jsonRes(201, { chat_id: 'chat-gail', message_id: 'msg-2' })
        : undefined,
    );
    const call = api(t, net, {
      env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' },
    });
    const inv = await call<{ status: string; code: string }>('/friends/invite', w.maya.token, {
      personId: w.gail,
    });
    expect(inv.body.status).toBe('linkedin');
    // a second tap sends nothing more
    const twice = await call<{ status: string; code: string }>('/friends/invite', w.maya.token, {
      personId: w.gail,
    });
    expect(twice.body).toMatchObject({ status: 'linkedin', code: inv.body.code, already: true });
    expect(net.calls.filter((c) => c.url.endsWith('/api/v1/chats'))).toHaveLength(1);
    type Pending = { pending: { name: string | null; email: string | null; direction: string }[] };
    const waits = async () =>
      (await call<Pending>('/friends', w.maya.token, {})).body.pending.filter((p) => p.name === 'Gail Park');
    expect(await waits()).toMatchObject([{ email: null, direction: 'out', personId: w.gail }]);
    // she signs in with an address Orbit never had for her: the invite still opens, and then it is done
    const gail = await signedInUser(t, { firstName: 'Gail' });
    const yes = await call('/friends/accept', gail.token, { code: inv.body.code, mode: 'none' });
    expect(yes.status).toBe(200);
    expect(await waits()).toEqual([]);
  });

  it('when LinkedIn refuses the message, the invite goes to the address Orbit has', async () => {
    const w = await world();
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${w.maya.userId}::uuid, 'linkedin', 'acc-maya4', 'active')`;
    const call = api(
      t,
      fakeNet((c) => (c.url.endsWith('/api/v1/chats') ? jsonRes(422, {}) : undefined)),
      { env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' } },
    );
    const inv = await call<{ status: string }>('/friends/invite', w.maya.token, { personId: w.gail });
    expect(inv.status).toBe(200);
    expect(inv.body.status).not.toBe('linkedin');
    const rows = await t.db.sql<{ to_email: string; to_person_id: string | null; status: string }>`
      select to_email, to_person_id, status from orbit.friend_invites where from_user_id = ${w.maya.userId}::uuid`;
    expect(rows).toEqual([{ to_email: 'gail@example.org', to_person_id: null, status: 'pending' }]);
  });

  it('a LinkedIn invite LinkedIn did not send is not left waiting, and says so', async () => {
    const w = await world();
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${w.maya.userId}::uuid, 'linkedin', 'acc-maya2', 'active')`;
    const call = api(
      t,
      fakeNet((c) => (c.url.endsWith('/api/v1/chats') ? jsonRes(422, {}) : undefined)),
      {
        env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' },
      },
    );
    const inv = await call('/friends/invite', w.maya.token, { personId: w.nia });
    expect(inv.status).toBe(502);
    const rows = await t.db.sql<{ status: string }>`
      select status from orbit.friend_invites where from_user_id = ${w.maya.userId}::uuid and to_person_id = ${w.nia}::uuid`;
    expect(rows.map((x) => x.status)).toEqual(['revoked']);
    const r = await w.call<{ toInvite: Invitee[] }>('/friends/suggest', w.maya.token, {});
    expect(r.body.toInvite.map((s) => s.name)).toContain('Nia Noaddress');
  });

  it('search: by name among people with a tie, by exact address among everyone', async () => {
    const w = await world();
    const byName = await w.call<{ results: Suggestion[] }>('/friends/search', w.maya.token, { q: 'ana' });
    // this Ana first (in her contacts); other Anas at her school follow, a school being a tie too
    expect(byName.body.results[0]!.userId).toBe(w.ana.userId);
    expect(byName.body.results.every((s) => s.name === 'Ana Rivera')).toBe(true);
    const noTie = await w.call<{ results: Suggestion[] }>('/friends/search', w.maya.token, { q: 'Frank' });
    expect(noTie.body.results).toEqual([]);
    const frankEmail = (
      await t.db.sql<{
        email: string;
      }>`select email from orbit.users where id = ${w.frank.userId}::uuid`
    )[0]!.email;
    const exact = await w.call<{ results: Suggestion[] }>('/friends/search', w.maya.token, {
      q: frankEmail.toUpperCase(),
    });
    expect(exact.body.results.map((s) => s.userId)).toEqual([w.frank.userId]);
    expect((await w.call('/friends/search', w.maya.token, { q: 'a' })).status).toBe(400);
    // a % or _ is a letter, not a wildcard
    const wild = await w.call<{ results: Suggestion[] }>('/friends/search', w.maya.token, { q: '%%' });
    expect(wild.body.results).toEqual([]);
  });

  it('request by id: pending for them as incoming, requested for the student, and never twice to a friend', async () => {
    const w = await world();
    const r = await w.call<{ friendshipId: string; name: string }>('/friends/request', w.maya.token, {
      userId: w.ana.userId,
    });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('Ana Rivera');
    const mine = await w.call<{ onOrbit: Suggestion[] }>('/friends/suggest', w.maya.token, {});
    expect(mine.body.onOrbit.find((s) => s.name === 'Ana Rivera')!.state).toBe('requested');
    // for Ana, Maya is a request to answer, not a suggestion
    const anas = await w.call<{ onOrbit: Suggestion[] }>('/friends/suggest', w.ana.token, {});
    expect(anas.body.onOrbit.map((s) => s.userId)).not.toContain(w.maya.userId);
    const theirs = await w.call<{ results: Suggestion[] }>('/friends/search', w.ana.token, { q: 'Maya' });
    const maya = theirs.body.results.find((s) => s.name === 'Maya Rivera')!;
    expect(maya.state).toBe('incoming');
    expect(maya.friendshipId).toBe(r.body.friendshipId);
    expect((await w.call('/friends/request', w.maya.token, { userId: w.dina.userId })).status).toBe(409);
    expect((await w.call('/friends/request', w.maya.token, { userId: w.maya.userId })).status).toBe(400);
  });

  it('the standing link: the same link each time, open to more than one friend, and reset ends it', async () => {
    const w = await world();
    const a = await w.call<{ code: string; link: string }>('/friends/link', w.maya.token, {});
    const b = await w.call<{ code: string }>('/friends/link', w.maya.token, {});
    expect(a.status).toBe(200);
    expect(b.body.code).toBe(a.body.code);
    expect(a.body.link).toMatch(/\/friends\/join\//);
    for (const who of [w.ben, w.frank]) {
      const acc = await w.call('/friends/accept', who.token, { code: a.body.code, mode: 'all' });
      expect(acc.status).toBe(200);
    }
    const reset = await w.call<{ code: string }>('/friends/link', w.maya.token, { reset: true });
    expect(reset.body.code).not.toBe(a.body.code);
    const late = await w.call('/friends/accept', w.cara.token, { code: a.body.code, mode: 'all' });
    expect(late.status).toBe(404);
  });

  it('reset link: the old link is dead for good, the new one stands and works, and an emailed invite is untouched', async () => {
    const w = await world();
    const old = await w.call<{ code: string; link: string }>('/friends/link', w.maya.token, {});
    // an invite by email to someone not on Orbit, which a reset of the link must leave alone
    const mailed = await w.call<{ code: string }>('/friends/invite', w.maya.token, {
      email: 'someone.new@example.org',
    });
    expect(mailed.status).toBe(200);
    const fresh = await w.call<{
      code: string;
      link: string;
      expiresAt: string;
    }>('/friends/link', w.maya.token, { reset: true });
    expect(fresh.status).toBe(200);
    expect(fresh.body.code).not.toBe(old.body.code);
    expect(fresh.body.code).toMatch(/^[A-Za-z0-9]{22}$/);
    expect(fresh.body.link.endsWith(`/friends/join/${fresh.body.code}`)).toBe(true);
    expect(Date.parse(fresh.body.expiresAt)).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    // the old link no longer accepts or declines, for anyone
    for (const who of [w.ben, w.cara]) {
      const acc = await w.call('/friends/accept', who.token, { code: old.body.code, mode: 'all' });
      expect(acc.status).toBe(404);
    }
    expect((await w.call('/friends/decline', w.frank.token, { code: old.body.code })).status).toBe(404);
    const [gone] = await t.db.sql<{ status: string }>`
      select status from orbit.friend_invites where code = ${old.body.code}`;
    expect(gone!.status).toBe('revoked');
    // the new one is the standing link from here on, and it works
    const again = await w.call<{ code: string }>('/friends/link', w.maya.token, {});
    expect(again.body.code).toBe(fresh.body.code);
    const acc = await w.call('/friends/accept', w.ben.token, { code: fresh.body.code, mode: 'all' });
    expect(acc.status).toBe(200);
    // the emailed invite still waits on its one address
    const [kept] = await t.db.sql<{ status: string }>`
      select status from orbit.friend_invites where code = ${mailed.body.code}`;
    expect(kept!.status).toBe('pending');
    // someone else's reset never touches this link
    await w.call('/friends/link', w.ana.token, { reset: true });
    expect((await w.call<{ code: string }>('/friends/link', w.maya.token, {})).body.code).toBe(
      fresh.body.code,
    );
  });
});
