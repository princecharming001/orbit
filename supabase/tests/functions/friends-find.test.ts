import type { FriendsFindRequest, FriendsFindResponse } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIND_ROWS, FIND_VIA_MAX, findThroughFriends } from '../../functions/_shared/friends/find.ts';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { freeTierRoute } from '../../functions/orbit-api/api.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { countingDb } from '../helpers/friendPool.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * POST /friends/find: everyone the student's friends and fellow group members share, by words for a title, a company
 * and a school. Who may be read, who is left out, one line a human, the order, and the shape of what crosses.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type User = { userId: string; token: string; email: string };
type Mode = 'all' | 'companies' | 'none';
type Seed = {
  name: string;
  title?: string;
  org?: string;
  domain?: string;
  school?: string;
  slug?: string;
  memberId?: string;
  email?: string;
  /** the closeness word, 1 to 3 */
  close?: 1 | 2 | 3;
};

const call = (path: string, token: string, b: unknown) =>
  api(t, fakeNet(), { env: {} })<FriendsFindResponse & { error?: { code: string } }>(path, token, b as never);

async function find(u: User, q: FriendsFindRequest): Promise<FriendsFindResponse> {
  const r = await call('/friends/find', u.token, q);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}
const names = (r: FriendsFindResponse) => r.people.map((p) => p.displayName);

let n = 0;
const user = (firstName: string): Promise<User> => signedInUser(t, { firstName });

async function befriend(a: User, b: User, modes: { a?: Mode; b?: Mode; bDomains?: string[] } = {}) {
  const [lo, hi] = a.userId < b.userId ? [a.userId, b.userId] : [b.userId, a.userId];
  const [f] = await t.db.sql<{ id: string }>`
    insert into orbit.friendships (a, b, status, requested_by, accepted_at)
    values (${lo}::uuid, ${hi}::uuid, 'active', ${a.userId}::uuid, now()) returning id`;
  for (const [u, mode, domains] of [
    [a, modes.a ?? 'all', []],
    [b, modes.b ?? 'all', modes.bDomains ?? []],
  ] as const)
    await t.db.sql`
      insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode, company_domains)
      values (${f!.id}::uuid, ${u.userId}::uuid, ${mode}, ${[...domains]}::text[])`;
  return f!.id;
}

async function joinGroup(u: User, slug: 'berkeley' | 'stanford' | 'hustlers' = 'stanford') {
  await t.db.sql`
    insert into orbit.group_members (group_slug, user_id, status, verified_by)
    values (${slug}, ${u.userId}::uuid, 'member', 'email')`;
}

/** One of the owner's people, in their projection as the nightly rebuild writes it. */
async function knows(owner: User, p: Seed): Promise<string> {
  const id = await addPerson(t, owner.userId, {
    name: p.name,
    ...(p.title ? { title: p.title } : {}),
    ...(p.org ? { org: p.org } : {}),
    ...(p.email ? { email: p.email } : {}),
    ...(p.memberId ? { memberId: p.memberId } : {}),
    ...(p.slug === undefined && (p.email || p.memberId)
      ? {}
      : { linkedinUrl: `https://www.linkedin.com/in/${p.slug ?? `someone-${++n}`}` }),
  });
  if (p.school) await t.db.sql`update orbit.people set school = ${p.school} where id = ${id}::uuid`;
  await refreshFriendShares(t.db, owner.userId, new Date());
  await t.db.sql`
    update orbit.friend_shares set closeness = ${p.close ?? 1}::smallint, company_domain = ${p.domain ?? null}
     where person_id = ${id}::uuid`;
  // a later rebuild for the same owner would put the word back: the tie score keeps it
  await t.db.sql`
    insert into orbit.tie_scores (user_id, person_id, score, share_score, band, features, contributions, explanation,
                                  model_version)
    values (${owner.userId}::uuid, ${id}::uuid, 50, ${[0, 10, 50, 85][p.close ?? 1]!}::smallint, 'light', '{}'::jsonb,
            '{}'::jsonb, array[]::text[], 'tie-v1')`;
  return id;
}

describe('POST /friends/find', () => {
  it('matches by title, by company name or domain, by school, and all three together', async () => {
    const [me, ana] = [await user('Maya'), await user('Ana')];
    await befriend(me, ana);
    await knows(ana, {
      name: 'Ada Founder',
      title: 'Co-Founder & CEO',
      org: 'Tidepool Labs',
      school: 'Northfield University',
    });
    await knows(ana, { name: 'Bo Founder', title: 'Founder', org: 'Quillstack', school: 'Eastmoor College' });
    await knows(ana, {
      name: 'Cy Analyst',
      title: 'Analyst',
      org: 'Quillstack',
      school: 'Northfield University',
    });
    // last, so no rebuild clears the domain set on the row
    await knows(ana, { name: 'Di Nurse', title: 'Nurse', org: 'The QS Company', domain: 'quillstack.test' });
    expect(names(await find(me, { titles: ['FOUNDER'] }))).toEqual(['Ada Founder', 'Bo Founder']);
    expect(names(await find(me, { titles: ['nurse', 'analyst'] }))).toEqual(['Cy Analyst', 'Di Nurse']);
    expect(names(await find(me, { companies: ['quillst'] }))).toEqual(['Bo Founder', 'Cy Analyst']);
    expect(names(await find(me, { companies: [' Quillstack.test '] }))).toEqual(['Di Nurse']);
    // a domain is matched whole, never by a part of it
    expect(names(await find(me, { companies: ['stack.test'] }))).toEqual([]);
    expect(names(await find(me, { schools: ['northfield'] }))).toEqual(['Ada Founder', 'Cy Analyst']);
    expect(names(await find(me, { titles: ['founder'], schools: ['northfield'] }))).toEqual(['Ada Founder']);
    const one = await find(me, {
      titles: ['founder', 'analyst'],
      companies: ['quillstack'],
      schools: ['eastmoor'],
    });
    expect(names(one)).toEqual(['Bo Founder']);
    expect(one).toMatchObject({ total: 1, owners: 1 });
    expect(names(await find(me, { titles: ['founder'], companies: [], schools: ['nowhere'] }))).toEqual([]);
  });

  it('one human two friends share is one entry with both, the closest first, whatever their rows say', async () => {
    const [me, ana, ben] = [await user('Maya'), await user('Ana'), await user('Ben')];
    await befriend(me, ana);
    await befriend(me, ben);
    const a = await knows(ana, {
      name: 'Kim Both',
      title: 'Founder',
      org: 'Tidepool',
      slug: 'kim-both',
      close: 1,
    });
    // Ben knows Kim better, under an older title that the words do not match
    const b = await knows(ben, { name: 'Kim Both', title: 'Student', slug: 'Kim-Both', close: 3 });
    const r = await find(me, { titles: ['founder'] });
    expect(r).toMatchObject({ total: 1, owners: 2 });
    expect(r.people).toHaveLength(1);
    expect(r.people[0]).toMatchObject({ personId: b, title: 'Founder', company: 'Tidepool' });
    expect(r.people[0]!.via).toEqual([
      { friendUserId: ben.userId, name: 'Ben Rivera', label: 'friend', targetId: b, closeness: 3 },
      { friendUserId: ana.userId, name: 'Ana Rivera', label: 'friend', targetId: a, closeness: 1 },
    ]);
  });

  it('leaves out the student and everyone they already have, by any identity', async () => {
    const [me, ana, ben] = [await user('Maya'), await user('Ana'), await user('Ben')];
    await befriend(me, ana);
    await befriend(me, ben);
    await knows(ana, { name: 'Maya Rivera', title: 'Founder', email: me.email });
    await knows(ana, { name: 'Had By Slug', title: 'Founder', slug: 'had-by-slug' });
    await knows(ana, { name: 'Had By Mail', title: 'Founder', email: 'had@mail.test' });
    await knows(ana, { name: 'Had By Name', title: 'Founder', org: 'Tidepool' });
    await knows(ana, { name: 'Had Through Ben', title: 'Founder', slug: 'had-through-ben' });
    await knows(ana, { name: 'New Person', title: 'Founder' });
    // only Ben's row, whose title does not match, carries the address the student knows this one by
    await knows(ben, { name: 'H. Ben', title: 'Nurse', slug: 'had-through-ben', email: 'through@mail.test' });
    await addPerson(t, me.userId, {
      name: 'Somebody',
      linkedinUrl: 'https://www.linkedin.com/in/had-by-slug',
    });
    await addPerson(t, me.userId, { name: 'Somebody Else', email: 'had@mail.test' });
    await addPerson(t, me.userId, { name: 'Had By Name', org: 'Tidepool' });
    await addPerson(t, me.userId, { name: 'Third', email: 'through@mail.test' });
    const r = await find(me, { titles: ['founder'] });
    expect(names(r)).toEqual(['New Person']);
    expect(r.total).toBe(1);
  });

  it('mode none gives nothing, mode companies only the allowed domains, a block nothing either way', async () => {
    const [me, off, some, gone] = [
      await user('Maya'),
      await user('Ola'),
      await user('Sol'),
      await user('Gus'),
    ];
    await befriend(me, off, { b: 'none' });
    await befriend(me, some, { b: 'companies', bDomains: ['tidepool.test'] });
    const blocked = await befriend(me, gone);
    // both are also in one group: the block still stands between them
    await joinGroup(me, 'berkeley');
    await joinGroup(gone, 'berkeley');
    await knows(off, { name: 'Not Shared', title: 'Founder' });
    await knows(some, {
      name: 'Elsewhere',
      title: 'Founder',
      org: 'Quillstack',
      domain: 'quillstack.test',
      close: 3,
    });
    await knows(some, { name: 'Allowed', title: 'Founder', org: 'Tide Inc', domain: 'tidepool.test' });
    await knows(gone, { name: 'Behind Block', title: 'Founder' });
    await knows(me, { name: 'Of Mayas', title: 'Founder' });
    expect(names(await find(me, { titles: ['founder'] }))).toEqual(['Allowed', 'Behind Block']);
    expect(names(await find(gone, { titles: ['founder'] }))).toEqual(['Of Mayas']);
    await t.db.sql`update orbit.friendships set status = 'blocked' where id = ${blocked}::uuid`;
    expect(await find(me, { titles: ['founder'] })).toMatchObject({ total: 1, owners: 1 });
    expect(names(await find(me, { titles: ['founder'] }))).toEqual(['Allowed']);
    expect(await find(gone, { titles: ['founder'] })).toEqual({ people: [], total: 0, owners: 0 });
  });

  it('a row hidden by a friend’s mode adds no way to reach someone another friend shares', async () => {
    const [me, ana, some] = [await user('Maya'), await user('Ana'), await user('Sol')];
    await befriend(me, ana);
    await befriend(me, some, { b: 'companies', bDomains: ['tidepool.test'] });
    await knows(ana, { name: 'Kim Two', title: 'Founder', slug: 'kim-two' });
    await knows(some, { name: 'Kim Two', title: 'Founder', slug: 'kim-two', org: 'Quillstack', close: 3 });
    const r = await find(me, { titles: ['founder'] });
    expect(r.people.map((p) => p.via.map((v) => v.name))).toEqual([['Ana Rivera']]);
  });

  it('a fellow group member is labelled by the group, a friend in it by "friend"; a stranger is never searched', async () => {
    const [me, mate, both, stranger] = [
      await user('Maya'),
      await user('Dev'),
      await user('Bea'),
      await user('Zed'),
    ];
    for (const u of [me, mate, both]) await joinGroup(u);
    await befriend(me, both, { b: 'none' });
    await knows(mate, { name: 'Aa Classmate', title: 'Founder', close: 2 });
    await knows(both, { name: 'Zz Friend', title: 'Founder', close: 2 });
    await knows(mate, { name: 'Close Classmate', title: 'Founder', close: 3 });
    await knows(stranger, { name: 'Unseen', title: 'Founder', close: 3 });
    const r = await find(me, { titles: ['founder'] });
    // closeness first, then a friend before a group, then the name
    expect(r.people.map((p) => [p.displayName, p.via[0]!.label])).toEqual([
      ['Close Classmate', 'Stanford'],
      ['Zz Friend', 'friend'],
      ['Aa Classmate', 'Stanford'],
    ]);
    expect(r.owners).toBe(2);
    expect(await find(stranger, { titles: ['founder'] })).toEqual({ people: [], total: 0, owners: 0 });
  });

  it('cuts at the limit and says how many there were', async () => {
    const [me, ana] = [await user('Maya'), await user('Ana')];
    await befriend(me, ana);
    for (const x of ['A', 'B', 'C', 'D', 'E']) await knows(ana, { name: `${x} Person`, title: 'Founder' });
    const r = await find(me, { titles: ['founder'], limit: 2 });
    expect(names(r)).toEqual(['A Person', 'B Person']);
    expect(r.total).toBe(5);
    expect((await find(me, { titles: ['founder'], limit: 9999 })).people).toHaveLength(5);
  });

  it('refuses no words, too many, too short, too long and what is not a list', async () => {
    const me = await user('Maya');
    const bad: unknown[] = [
      {},
      { titles: [], companies: [], schools: [] },
      { titles: Array.from({ length: 25 }, (_, i) => `word ${i}`) },
      { titles: ['a'] },
      { titles: ['founder'], schools: [' b '] },
      { companies: ['x'.repeat(61)] },
      { titles: 'founder' },
      { titles: [7] },
    ];
    for (const b of bad) {
      const r = await call('/friends/find', me.token, b);
      expect(r.status, JSON.stringify(b)).toBe(400);
    }
    expect((await call('/friends/find', me.token, { titles: ['x'.repeat(60)] })).status).toBe(200);
  });

  it('reads %, _ and \\ in a word as plain text', async () => {
    const [me, ana] = [await user('Maya'), await user('Ana')];
    await befriend(me, ana);
    await knows(ana, { name: 'Plain', title: 'Growth Lead' });
    await knows(ana, { name: 'Percent', title: '100% Growth_Lead' });
    await knows(ana, { name: 'Slash', title: 'Ops\\Growth' });
    expect(names(await find(me, { titles: ['%%'] }))).toEqual([]);
    expect(names(await find(me, { titles: ['100% g'] }))).toEqual(['Percent']);
    // "_" is not a letter: a word starts after it
    expect(names(await find(me, { titles: ['lead'] }))).toEqual(['Percent', 'Plain']);
    expect(names(await find(me, { titles: ['growth_lead'] }))).toEqual(['Percent']);
    expect(names(await find(me, { titles: ['ops\\g'] }))).toEqual(['Slash']);
    // and everything a regular expression would read
    await knows(ana, { name: 'Marks', title: 'C++ (Lead) [a|b] $5.00 ^x {2}' });
    for (const w of ['c++', '(lead) [a|b]', '$5.00 ^x {2}', 'a|b]'])
      expect(names(await find(me, { titles: [w] })), w).toEqual(['Marks']);
    for (const w of ['.*', 'g.owth', 'growth|nurse', '[a-z]+', '\\w+', '\\m', 'c+', '***:', 'plain)|('])
      expect(names(await find(me, { titles: [w] })), w).toEqual(w === 'c+' ? ['Marks'] : []);
    // the same in the other two lists
    expect(names(await find(me, { companies: ['.*'] }))).toEqual([]);
    expect(names(await find(me, { schools: ['.*'] }))).toEqual([]);
  });

  it('matches where a word starts, never inside one', async () => {
    const [me, ana] = [await user('Maya'), await user('Ana')];
    await befriend(me, ana);
    await knows(ana, {
      name: 'A',
      title: 'Technical Recruiter',
      org: 'Retail Chair Co',
      school: 'Brainerd College',
    });
    await knows(ana, {
      name: 'B',
      title: 'Recruiting Lead',
      org: 'Open AI-Works',
      school: 'The Rain School',
    });
    await knows(ana, { name: 'C', title: 'HR Manager' });
    await knows(ana, { name: 'D', title: 'Senior HRBP' });
    await knows(ana, { name: 'E', title: 'Director of three labs' });
    await knows(ana, { name: 'F', title: 'Co-founder & CTO' });
    await knows(ana, { name: 'G', title: 'VP/Human Resources' });
    await knows(ana, { name: 'H', title: 'Superhuman resources' });
    await knows(ana, { name: 'I', title: 'Ingénieur, Élève' });
    const t1 = async (w: string) => names(await find(me, { titles: [w] }));
    expect(await t1('recruit')).toEqual(['A', 'B']);
    expect(await t1('hr')).toEqual(['C', 'D']);
    expect(await t1('CTO')).toEqual(['F']);
    expect(await t1('founder')).toEqual(['F']);
    expect(await t1('human resources')).toEqual(['G']);
    expect(await t1('élève')).toEqual(['I']);
    // a letter with an accent is a letter: "nieur" is inside a word
    expect(await t1('nieur')).toEqual([]);
    expect(names(await find(me, { companies: ['ai'] }))).toEqual(['B']);
    expect(names(await find(me, { schools: ['rain'] }))).toEqual(['B']);
  });

  it('never offers the student their own friends and classmates, whoever else knows them', async () => {
    const [me, ana, ben, off, mate] = [
      await user('Maya'),
      await user('Ana'),
      await user('Ben'),
      await user('Ola'),
      await user('Dev'),
    ];
    await befriend(me, ana);
    await befriend(me, ben);
    // a friend who shares nothing is still a friend
    await befriend(me, off, { b: 'none' });
    await joinGroup(me, 'hustlers');
    await joinGroup(mate, 'hustlers');
    // Dev's own record of himself names his LinkedIn
    await t.db.sql`delete from orbit.people where user_id = ${mate.userId}::uuid and is_self`;
    await t.db.sql`
      insert into orbit.people (user_id, display_name, name_norm, is_self, linkedin_slug)
      values (${mate.userId}::uuid, 'Dev Rivera', 'dev rivera', true, 'Dev-Himself')`;
    await knows(ben, { name: 'Ana Rivera', title: 'Founder', email: ana.email });
    await knows(ben, { name: 'Ola Rivera', title: 'Founder', email: off.email });
    await knows(ben, { name: 'Dev Rivera', title: 'Founder', slug: 'dev-himself' });
    await knows(mate, { name: 'Ben Rivera', title: 'Founder', email: ben.email });
    await knows(ben, { name: 'New Person', title: 'Founder' });
    const r = await find(me, { titles: ['founder'] });
    expect(names(r)).toEqual(['New Person']);
    expect(r).toMatchObject({ total: 1, owners: 3 });
  });

  it('names at most ten ways to one person: the closest, a friend before a classmate', async () => {
    const [me, friend] = [await user('Maya'), await user('Zoe')];
    await joinGroup(me, 'berkeley');
    await befriend(me, friend);
    await knows(friend, { name: 'Known Widely', title: 'Founder', slug: 'known-widely', close: 2 });
    for (let i = 0; i < 12; i++) {
      const u = await user(`M${i}`);
      await joinGroup(u, 'berkeley');
      await knows(u, {
        name: 'Known Widely',
        title: 'Founder',
        slug: 'known-widely',
        close: i === 11 ? 3 : 2,
      });
    }
    const r = await find(me, { titles: ['founder'], companies: [] });
    const p = r.people.find((x) => x.displayName === 'Known Widely')!;
    expect(p.via).toHaveLength(FIND_VIA_MAX);
    expect(FIND_VIA_MAX).toBe(10);
    expect(p.via.slice(0, 2).map((v) => [v.name, v.label, v.closeness])).toEqual([
      ['M11 Rivera', 'Berkeley', 3],
      ['Zoe Rivera', 'friend', 2],
    ]);
    expect(p.personId).toBe(p.via[0]!.targetId);
    expect(r.total).toBe(r.people.length);
  });

  it('sends the public fields and nothing else', async () => {
    const [me, ana] = [await user('Maya'), await user('Ana')];
    await befriend(me, ana);
    await knows(ana, {
      name: 'Kim Key',
      title: 'Founder',
      slug: 'kim-key',
      memberId: 'MEMBER-1',
      email: 'kim@mail.test',
    });
    const r = await find(me, { titles: ['founder'] });
    expect(Object.keys(r).sort()).toEqual(['owners', 'people', 'total']);
    expect(Object.keys(r.people[0]!).sort()).toEqual([
      'company',
      'companyDomain',
      'displayName',
      'isAlumni',
      'linkedinSlug',
      'personId',
      'photoUrl',
      'school',
      'title',
      'via',
    ]);
    expect(Object.keys(r.people[0]!.via[0]!).sort()).toEqual([
      'closeness',
      'friendUserId',
      'label',
      'name',
      'targetId',
    ]);
    expect(JSON.stringify(r)).not.toMatch(/@|score|hash|MEMBER-1/i);
  });

  it('asks the database as many times for six friends as for one, and is open on the free tier', async () => {
    const me = await user('Maya');
    const q = { titles: ['founder'], companies: [], schools: [], limit: 200 };
    const { db, stats, reset } = countingDb(t.db);
    const add = async (i: number) => {
      const f = await user(`F${i}`);
      await befriend(me, f, { b: i % 2 ? 'all' : 'companies', bDomains: ['tidepool.test'] });
      await knows(f, {
        name: `One ${i}`,
        title: 'Founder',
        org: 'Tidepool',
        domain: 'tidepool.test',
        slug: 'one-human',
      });
    };
    await add(1);
    await add(2);
    reset();
    expect((await findThroughFriends(db, me.userId, q)).people[0]!.via).toHaveLength(2);
    const few = stats.queries;
    for (const i of [3, 4, 5, 6]) await add(i);
    reset();
    expect((await findThroughFriends(db, me.userId, q)).people[0]!.via).toHaveLength(6);
    expect(stats.queries).toBe(few);
    expect(few).toBeLessThanOrEqual(12);
    expect(FIND_ROWS).toBe(4000);
    expect(freeTierRoute('/friends/find')).toBe(true);
  });
});
