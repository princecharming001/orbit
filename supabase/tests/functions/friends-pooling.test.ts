import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GOOGLE_SOURCES,
  LOOKUP_SOURCES,
  refreshFriendShares,
  samePeople,
} from '../../functions/_shared/friends/shares.ts';
import { scorePeople } from '../../functions/_shared/ingest/score.ts';
import { friendAddsRoute } from '../../functions/_shared/paths/find.ts';
import { REQUESTS_PER_DAY } from '../../functions/orbit-api/routes/friendsDiscover.ts';
import { addPerson, addThread, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * What adding a friend is for, tested end to end with real scoring: a friend is a sure way in to the people they are
 * close to, as their own LinkedIn history says, and to nobody they merely know of; and none of it outlives the
 * friendship. With it, what must never cross (anything from Gmail or Calendar, people only looked up, a cold pitch,
 * the viewer themselves) and who may read what.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const NOW = new Date();
const DAY = 86_400_000;
const ago = (days: number, hours = 0) =>
  new Date(NOW.getTime() - days * DAY + hours * 3_600_000).toISOString();

type Err = { error: { code: string; message: string } };
type Hop = {
  fromId: string;
  toId: string;
  p: number;
  phrase?: string;
  via?: { kind: string; userId: string; name: string; personId?: string };
};
type Path = {
  id: string;
  nodes: string[];
  p: number;
  band: string;
  firstHopId: string;
  reasonText: string;
  names: Record<string, string>;
  hops: Hop[];
};
type Routes = { paths: Path[]; friends: number };
type Share = { personId: string; displayName: string; closeness: number; company: string | null };
type Friend = { friendshipId: string; userId: string; shares: number; close?: number; atTargets: number };

async function setSources(personId: string, sources: string[]) {
  await t.db.sql`update orbit.people set sources = ${sources}::text[] where id = ${personId}::uuid`;
}

/** The LinkedIn connection itself, as the LinkedIn sync stores it: a relation identity. */
async function connected(userId: string, personId: string, member: string, daysAgo = 400) {
  await t.db.sql`
    insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source, created_at)
    values (${userId}::uuid, ${personId}::uuid, 'linkedin_member', ${member}, ${member}, 'linkedin_relation',
            ${ago(daysAgo)}::timestamptz)
    on conflict do nothing`;
}

/** A conversation both ways, once a week for `weeks`, each answered within a few hours. */
async function weekly(userId: string, personId: string, provider: 'linkedin' | 'gmail', weeks = 26) {
  for (let w = 0; w < weeks; w++)
    await addThread(
      t,
      userId,
      personId,
      [
        { direction: 'out', at: ago(7 * w + 2), body: 'How did the launch go?' },
        { direction: 'in', at: ago(7 * w + 2, 3), body: 'Better than we hoped. Lunch next week?' },
      ],
      { provider },
    );
}

async function friends(mayaToken: string, anaToken: string, anaEmail: string, call: ReturnType<typeof api>) {
  const inv = await call<{ code: string }>('/friends/invite', mayaToken, { email: anaEmail });
  expect(inv.status).toBe(200);
  const acc = await call<{ friend: Friend }>('/friends/accept', anaToken, {
    code: inv.body.code,
    mode: 'all',
  });
  expect(acc.status).toBe(200);
  return acc.body.friend.friendshipId;
}

async function shareWord(owner: string, personId: string): Promise<number | undefined> {
  const [r] = await t.db.sql<{ closeness: number }>`
    select closeness::int as closeness from orbit.friend_shares
     where owner_user_id = ${owner}::uuid and person_id = ${personId}::uuid`;
  return r?.closeness;
}

describe('adding a friend: a sure way in to the people they are close to', () => {
  it('B close to X on LinkedIn, barely connected to Y: A sees B as the way in to X, weakly to Y, and neither after unfriending', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    // X: Ana and Xavier write every week on LinkedIn, both ways. Y: a connection from two years ago, never a word.
    const x = await addPerson(t, b.userId, {
      name: 'Xavier Close',
      title: 'Product Manager',
      org: 'Northwind',
      linkedinUrl: 'https://www.linkedin.com/in/xavier-close',
      memberId: 'ACoXavier',
    });
    const y = await addPerson(t, b.userId, {
      name: 'Yara Faint',
      title: 'Product Manager',
      org: 'Northwind',
      linkedinUrl: 'https://www.linkedin.com/in/yara-faint',
      memberId: 'ACoYara',
    });
    for (const id of [x, y]) await setSources(id, ['linkedin']);
    await connected(b.userId, x, 'ACoXavier', 500);
    await connected(b.userId, y, 'ACoYara', 730);
    await weekly(b.userId, x, 'linkedin');
    // Ana's own scores, by the real scorer
    await scorePeople(t.db, b.userId, { now: NOW, personIds: [x, y] });
    const scores = await t.db.sql<{ person_id: string; score: number; share_score: number }>`
      select person_id, score::int as score, share_score::int as share_score from orbit.tie_scores
       where user_id = ${b.userId}::uuid`;
    const of = (id: string) => scores.find((s) => s.person_id === id)!;
    expect(of(x).score).toBeGreaterThanOrEqual(60);
    // what a friend's word is cut from follows the LinkedIn conversation: it was the floor for everyone
    expect(of(x).share_score).toBeGreaterThanOrEqual(60);
    expect(of(y).share_score).toBeLessThan(40);

    const friendshipId = await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    await refreshFriendShares(t.db, a.userId, NOW);
    expect(await shareWord(b.userId, x)).toBe(3);
    expect(await shareWord(b.userId, y)).toBe(1);

    // the Friends tab says who Ana can really introduce: one of her two people is someone she is close to
    const list = await call<{ friends: Friend[] }>('/friends', a.token, {});
    expect(list.body.friends[0]).toMatchObject({ shares: 2, close: 1 });
    // and lists them the closest first
    const theirs = await call<{ shares: Share[] }>('/friends/shares', a.token, { friendUserId: b.userId });
    expect(theirs.body.shares.map((s) => [s.displayName, s.closeness])).toEqual([
      ['Xavier Close', 3],
      ['Yara Faint', 1],
    ]);

    // A knows neither. At their company, Ana is the way in to both, strongly to X and weakly to Y.
    const at = await call<Routes>('/friends/routes', a.token, { target: { company: 'Northwind' } });
    expect(at.status).toBe(200);
    expect(at.body.friends).toBe(1);
    const toX = at.body.paths.find((p) => p.names[p.nodes[2]!] === 'Xavier Close')!;
    const toY = at.body.paths.find((p) => p.names[p.nodes[2]!] === 'Yara Faint')!;
    expect(toX.nodes).toEqual(['user', `friend:${b.userId}`, `friend_person:${x}`]);
    expect(toX.hops[0]!.p).toBeCloseTo(0.9);
    expect(toX.hops[1]!.p).toBeCloseTo(0.85);
    expect(toX.hops[1]!.phrase).toBe('is close to Xavier');
    expect(toX.hops[1]!.via).toEqual({ kind: 'friend', userId: b.userId, name: 'Ana Rivera', personId: x });
    expect(toX.reasonText).toBe('Ana (friend) is close to Xavier at Northwind.');
    expect(toY.hops[1]!.p).toBeCloseTo(0.35);
    expect(toY.hops[1]!.phrase).toBe('knows Yara');
    // the strong way in comes first, and by a wide margin
    expect(at.body.paths[0]!.id).toBe(toX.id);
    expect(toX.p).toBeGreaterThan(toY.p * 2);
    expect(toX.band).not.toBe('low');
    // the whole route search agrees: the same friend routes, the same chances
    const found = await call<{ paths: Path[]; sources: string[] }>('/paths/find', a.token, {
      target: { company: 'Northwind' },
    });
    expect(found.body.sources).toContain('friends');
    const foundX = found.body.paths.find((p) => p.nodes[2] === `friend_person:${x}`)!;
    expect(foundX.p).toBeCloseTo(toX.p);
    expect(found.body.paths[0]!.nodes[2]).toBe(`friend_person:${x}`);
    // nothing of Ana's history with either of them crosses: a word and a chance, never a count, a date or a line
    expect(JSON.stringify(at.body)).not.toMatch(/launch|lunch|message|thread|score|email|@/i);

    // unfriend: both ways in are gone at once, everywhere a friend's people are read
    const end = await call('/friends/end', a.token, { friendshipId });
    expect(end.status).toBe(200);
    const after = await call<Routes>('/friends/routes', a.token, { target: { company: 'Northwind' } });
    expect(after.body).toEqual({ paths: [], friends: 0 });
    const afterFind = await call<{ paths: Path[]; sources: string[] }>('/paths/find', a.token, {
      target: { company: 'Northwind' },
    });
    expect(afterFind.body.paths).toEqual([]);
    expect(afterFind.body.sources).not.toContain('friends');
    expect((await call<Err>('/friends/shares', a.token, { friendUserId: b.userId })).status).toBe(403);
    expect((await call<Err>('/friends/shares', b.token, { friendUserId: a.userId })).status).toBe(403);
    const ask = await call<Err>('/friends/asks', a.token, {
      friendUserId: b.userId,
      targetPersonId: x,
      note: 'Could you introduce me?',
    });
    expect(ask.status).toBe(403);
    expect((await call<{ friends: Friend[] }>('/friends', a.token, {})).body.friends).toEqual([]);
  });

  it('the same closeness kept in mail alone does not cross: the person is not shared, or reads as someone they know', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    // G: Ana knows Gabe from mail only (weekly, both ways). M: a LinkedIn connection she only ever emails.
    const g = await addPerson(t, b.userId, {
      name: 'Gabe Gmail',
      org: 'Mailco',
      email: 'gabe@mailco.example',
    });
    const m = await addPerson(t, b.userId, {
      name: 'Mira Mixed',
      org: 'Mailco',
      email: 'mira@mailco.example',
      linkedinUrl: 'https://www.linkedin.com/in/mira-mixed',
      memberId: 'ACoMira',
    });
    await setSources(g, ['gmail']);
    await setSources(m, ['linkedin', 'gmail']);
    await connected(b.userId, m, 'ACoMira');
    await weekly(b.userId, g, 'gmail');
    await weekly(b.userId, m, 'gmail');
    await scorePeople(t.db, b.userId, { now: NOW, personIds: [g, m] });
    const scores = await t.db.sql<{ person_id: string; score: number; share_score: number }>`
      select person_id, score::int as score, share_score::int as share_score from orbit.tie_scores
       where user_id = ${b.userId}::uuid`;
    // to Ana herself both are close
    for (const s of scores) expect(s.score).toBeGreaterThanOrEqual(60);
    for (const s of scores) expect(s.share_score).toBeLessThan(40);
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    // known from Gmail alone: not in what a friend sees at all
    expect(await shareWord(b.userId, g)).toBeUndefined();
    // on LinkedIn too: shared, as someone Ana knows and no more
    expect(await shareWord(b.userId, m)).toBe(1);
    const at = await call<Routes>('/friends/routes', a.token, { target: { company: 'Mailco' } });
    expect(at.body.paths.map((p) => p.names[p.nodes[2]!])).toEqual(['Mira Mixed']);
    expect(at.body.paths[0]!.hops[1]!.phrase).toBe('knows Mira');
    // Ana's own label is her own word, and crosses as it is
    await t.db
      .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${b.userId}::uuid, ${m}::uuid, 5)`;
    await scorePeople(t.db, b.userId, { now: NOW, personIds: [m] });
    await refreshFriendShares(t.db, b.userId, NOW);
    expect(await shareWord(b.userId, m)).toBe(3);
    // a label does not bring in someone known from Gmail alone: their name itself came from mail
    await t.db
      .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${b.userId}::uuid, ${g}::uuid, 5)`;
    await refreshFriendShares(t.db, b.userId, NOW);
    expect(await shareWord(b.userId, g)).toBeUndefined();
  });

  it('a friend outranks an ordinary connection who knows the person equally well', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    const theirs = await addPerson(t, b.userId, {
      name: 'Tara Target',
      org: 'Lumen',
      linkedinUrl: 'https://www.linkedin.com/in/tara-target',
      score: 50,
    });
    await t.db
      .sql`update orbit.tie_scores set share_score = 50 where user_id = ${b.userId}::uuid and person_id = ${theirs}::uuid`;
    const mine = await addPerson(t, a.userId, {
      name: 'Tara Target',
      org: 'Lumen',
      linkedinUrl: 'https://www.linkedin.com/in/tara-target',
    });
    // Sam: someone Maya really talks to (in her connector pool), who knows Tara well by her own word
    const sam = await addPerson(t, a.userId, { name: 'Sam Ortiz', score: 55 });
    const [lo, hi] = sam < mine ? [sam, mine] : [mine, sam];
    await t.db.sql`
      insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, last_seen_at)
      values (${a.userId}::uuid, ${lo}::uuid, ${hi}::uuid, 'student_says_close', 0.6, 1, '{}'::jsonb, now())`;
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    const r = await call<{ paths: Path[] }>('/paths/find', a.token, { target: { personId: mine } });
    const viaAna = r.body.paths.find((p) => p.firstHopId === `friend:${b.userId}`)!;
    const viaSam = r.body.paths.find((p) => p.firstHopId === sam)!;
    expect(viaAna).toBeDefined();
    expect(viaSam).toBeDefined();
    // the two know Tara equally well (0.6); the friend is the surer ask
    expect(viaAna.hops[1]!.p).toBeCloseTo(0.6);
    expect(viaAna.hops[0]!.p).toBeGreaterThan(viaSam.hops[0]!.p);
    expect(viaAna.p).toBeGreaterThan(viaSam.p);
    expect(r.body.paths[0]!.firstHopId).toBe(`friend:${b.userId}`);
  });
});

describe('one way in a human', () => {
  it("a friend who is also one of the student's own people is listed once as the way in, by the likelier route", async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    // Maya has Ana among her own people (by Ana's address), and her records show Ana is a LinkedIn mutual of Tess
    const anaAsPerson = await addPerson(t, a.userId, { name: 'Ana Rivera', email: b.email, score: 45 });
    const tess = await addPerson(t, a.userId, {
      name: 'Tess Twice',
      org: 'Onceco',
      linkedinUrl: 'https://www.linkedin.com/in/tess-twice',
    });
    const [lo, hi] = anaAsPerson < tess ? [anaAsPerson, tess] : [tess, anaAsPerson];
    await t.db.sql`
      insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, last_seen_at)
      values (${a.userId}::uuid, ${lo}::uuid, ${hi}::uuid, 'linkedin_mutual', 0.3, 0.95, '{}'::jsonb, now())`;
    // Ana herself shares Tess, as someone she knows well
    const theirs = await addPerson(t, b.userId, {
      name: 'Tess Twice',
      org: 'Onceco',
      linkedinUrl: 'https://www.linkedin.com/in/tess-twice',
      score: 50,
    });
    await t.db
      .sql`update orbit.tie_scores set share_score = 50 where user_id = ${b.userId}::uuid and person_id = ${theirs}::uuid`;
    // before they are friends: Ana the contact is the way in
    const before = await call<{ paths: Path[] }>('/paths/find', a.token, { target: { personId: tess } });
    expect(before.body.paths.map((p) => p.firstHopId)).toEqual([anaAsPerson]);
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    // friends: Ana once, as the friend who knows Tess well, not a second time as a LinkedIn mutual
    const r = await call<{ paths: Path[] }>('/paths/find', a.token, { target: { personId: tess } });
    expect(r.body.paths.map((p) => p.firstHopId)).toEqual([`friend:${b.userId}`]);
    expect(r.body.paths[0]!.hops[1]!.phrase).toBe('knows Tess well');
    expect(r.body.paths[0]!.p).toBeGreaterThan(before.body.paths[0]!.p);
  });
});

describe('what a friend is never shown', () => {
  it('nobody known only from Gmail or Calendar, nobody only looked up, no cold pitch; the database refuses Google-only rows too', async () => {
    const b = await signedInUser(t, { firstName: 'Ana' });
    const seed = async (name: string, sources: string[], extra: { email?: string; slug?: string } = {}) => {
      const id = await addPerson(t, b.userId, {
        name,
        org: 'Acme',
        ...(extra.email ? { email: extra.email } : {}),
        ...(extra.slug ? { linkedinUrl: `https://www.linkedin.com/in/${extra.slug}` } : {}),
      });
      await setSources(id, sources);
      return id;
    };
    const gmail = await seed('Gia Gmail', ['gmail'], { email: 'gia@acme.example' });
    const cal = await seed('Cal Calendar', ['calendar', 'gmail'], { email: 'cal@acme.example' });
    const looked = await seed('Lou Lookup', ['paths'], { slug: 'lou-lookup' });
    const sourced = await seed('Sol Sourced', ['exa', 'gmail'], {
      slug: 'sol-sourced',
      email: 'sol@acme.example',
    });
    const rated = await seed('Rae Rated', ['unipile'], { slug: 'rae-rated' });
    const pitch = await seed('Pat Pitch', ['linkedin'], { slug: 'pat-pitch' });
    const real = await seed('Lin Linked', ['linkedin', 'gmail'], {
      slug: 'lin-linked',
      email: 'lin@acme.example',
    });
    const old = await seed('Ola Older', [], { slug: 'ola-older' });
    await t.db
      .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${b.userId}::uuid, ${rated}::uuid, 4)`;
    await t.db
      .sql`update orbit.people set cold_pitch = ${{ verdict: 'pitch', by: 'orbit' }}::jsonb where id = ${pitch}::uuid`;
    await refreshFriendShares(t.db, b.userId, NOW);
    const rows = await t.db.sql<{ person_id: string }>`
      select person_id from orbit.friend_shares where owner_user_id = ${b.userId}::uuid`;
    const shared = new Set(rows.map((r) => r.person_id));
    expect(shared.has(gmail)).toBe(false);
    expect(shared.has(cal)).toBe(false);
    expect(shared.has(looked)).toBe(false);
    expect(shared.has(sourced)).toBe(false);
    expect(shared.has(pitch)).toBe(false);
    // someone looked up whom Ana has since rated is someone she says she knows; a LinkedIn connection she also
    // emails is shared; a row from before sources were kept stays
    expect(shared.has(rated)).toBe(true);
    expect(shared.has(real)).toBe(true);
    expect(shared.has(old)).toBe(true);
    // every Google source and every lookup source is on the lists the rule reads
    expect([...GOOGLE_SOURCES]).toEqual(expect.arrayContaining(['gmail', 'calendar', 'contacts']));
    expect([...LOOKUP_SOURCES]).toEqual(expect.arrayContaining(['paths', 'village', 'exa', 'unipile']));
    // the database holds the Google rule itself: a writer that slipped past the job writes nothing for them
    await t.db.sql`
      insert into orbit.friend_shares (owner_user_id, person_id, display_name, email_hash, closeness)
      values (${b.userId}::uuid, ${gmail}::uuid, 'Gia Gmail', 'hash', 1)`;
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_shares where person_id = ${gmail}::uuid`;
    expect(n!.n).toBe(0);
    // a cold pitch flagged after the fact leaves on the next rebuild
    await t.db
      .sql`update orbit.people set cold_pitch = ${{ verdict: 'pitch', by: 'orbit' }}::jsonb where id = ${real}::uuid`;
    await refreshFriendShares(t.db, b.userId, NOW);
    const [gone] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_shares where person_id = ${real}::uuid`;
    expect(gone!.n).toBe(0);
  });

  it('a rebuild writes only what changed: an unchanged row is left alone, a changed one updated, a gone one deleted', async () => {
    const b = await signedInUser(t, { firstName: 'Ana' });
    const keep = await addPerson(t, b.userId, {
      name: 'Kai Keep',
      linkedinUrl: 'https://www.linkedin.com/in/kai-keep',
    });
    const move = await addPerson(t, b.userId, {
      name: 'Mo Move',
      org: 'Old Co',
      linkedinUrl: 'https://www.linkedin.com/in/mo-move',
    });
    const drop = await addPerson(t, b.userId, {
      name: 'Dee Drop',
      linkedinUrl: 'https://www.linkedin.com/in/dee-drop',
    });
    const first = new Date(NOW.getTime() - 3 * DAY);
    expect(await refreshFriendShares(t.db, b.userId, first)).toBe(3);
    const stamp = async (id: string) =>
      (
        await t.db.sql<{ updated_at: Date; company: string | null }>`
          select updated_at, company from orbit.friend_shares where person_id = ${id}::uuid`
      )[0];
    const before = await stamp(keep);
    await t.db.sql`update orbit.people set org_raw = 'New Co' where id = ${move}::uuid`;
    await t.db.sql`delete from orbit.friend_shares where person_id = ${drop}::uuid`;
    await t.db.sql`update orbit.people set deleted_at = now() where id = ${drop}::uuid`;
    expect(await refreshFriendShares(t.db, b.userId, NOW)).toBe(2);
    expect(new Date((await stamp(keep))!.updated_at).getTime()).toBe(new Date(before!.updated_at).getTime());
    expect((await stamp(move))!.company).toBe('New Co');
    expect(await stamp(drop)).toBeUndefined();
  });

  it("the viewer themselves, among a friend's people, is never a route or a person at a company", async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    // Ana has Maya herself among her people (by Maya's own address), at Maya's company
    await addPerson(t, b.userId, { name: 'Maya Rivera', org: 'Selfco', email: a.email, score: 80 });
    const other = await addPerson(t, b.userId, {
      name: 'Otto Other',
      org: 'Selfco',
      linkedinUrl: 'https://www.linkedin.com/in/otto-other',
    });
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    for (const path of ['/friends/routes', '/paths/find']) {
      const r = await call<{ paths: Path[] }>(path, a.token, { target: { company: 'Selfco' } });
      expect(r.status).toBe(200);
      const reached = r.body.paths.filter((p) => p.firstHopId.startsWith('friend:')).map((p) => p.nodes[2]);
      expect(reached, path).toEqual([`friend_person:${other}`]);
    }
  });

  it("someone two friends share is one person with a route through each, and each ask names that friend's own row", async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    const c = await signedInUser(t, { firstName: 'Ben' });
    const seed = (owner: string, score: number) =>
      addPerson(t, owner, {
        name: 'Dana Shared',
        org: 'Twinco',
        linkedinUrl: 'https://www.linkedin.com/in/dana-shared',
        score,
      });
    const viaB = await seed(b.userId, 70);
    const viaC = await seed(c.userId, 45);
    for (const [u, id, s] of [
      [b.userId, viaB, 70],
      [c.userId, viaC, 45],
    ] as const)
      await t.db
        .sql`update orbit.tie_scores set share_score = ${s} where user_id = ${u}::uuid and person_id = ${id}::uuid`;
    await friends(a.token, b.token, b.email, call);
    await friends(a.token, c.token, c.email, call);
    for (const u of [b, c]) await refreshFriendShares(t.db, u.userId, NOW);
    const r = await call<Routes>('/friends/routes', a.token, { target: { company: 'Twinco' } });
    expect(r.body.friends).toBe(2);
    // one node for the one human, the same on every read
    const node = `friend_person:${[viaB, viaC].sort()[0]}`;
    expect(new Set(r.body.paths.map((p) => p.nodes[2]))).toEqual(new Set([node]));
    expect(r.body.paths.map((p) => p.firstHopId)).toEqual([`friend:${b.userId}`, `friend:${c.userId}`]);
    // the closer friend first; each route names the row of the friend it runs through
    expect(r.body.paths[0]!.hops[1]!.via!.personId).toBe(viaB);
    expect(r.body.paths[1]!.hops[1]!.via!.personId).toBe(viaC);
    expect(r.body.paths[0]!.p).toBeGreaterThan(r.body.paths[1]!.p);
    for (const p of r.body.paths) {
      const via = p.hops[1]!.via!;
      const ask = await call<{ ask: { id: string } }>('/friends/asks', a.token, {
        friendUserId: via.userId,
        targetPersonId: via.personId,
        note: 'Could you introduce me to Dana?',
      });
      expect(ask.status, via.name).toBe(200);
    }
    // /paths/find lists her once too
    const found = await call<{ paths: Path[] }>('/paths/find', a.token, { target: { company: 'Twinco' } });
    expect(new Set(found.body.paths.map((p) => p.nodes[2]))).toEqual(new Set([node]));
    // the grouping itself: rows joined by any identity they share
    expect(
      samePeople([
        {
          person_id: 'b',
          display_name: 'D',
          company: null,
          linkedin_member_id: 'M1',
          linkedin_slug: null,
          email_hash: null,
        },
        {
          person_id: 'a',
          display_name: 'D',
          company: null,
          linkedin_member_id: 'M1',
          linkedin_slug: 'd',
          email_hash: null,
        },
        {
          person_id: 'c',
          display_name: 'D',
          company: null,
          linkedin_member_id: null,
          linkedin_slug: 'D',
          email_hash: null,
        },
        {
          person_id: 'z',
          display_name: 'D',
          company: null,
          linkedin_member_id: 'M9',
          linkedin_slug: null,
          email_hash: null,
        },
      ]),
    ).toEqual(
      new Map([
        ['b', 'a'],
        ['a', 'a'],
        ['c', 'a'],
        ['z', 'z'],
      ]),
    );
  });

  it('a friend is no route to someone the student knows at least as well themselves, or marked do not contact', async () => {
    expect(friendAddsRoute(undefined, 1)).toBe(true);
    expect(friendAddsRoute(20, 1)).toBe(true);
    expect(friendAddsRoute(45, 2)).toBe(false);
    expect(friendAddsRoute(45, 3)).toBe(true);
    expect(friendAddsRoute(80, 3)).toBe(false);
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    const people = [
      { name: 'Kim Known', slug: 'kim-known', mine: 70, theirs: 50 },
      { name: 'Cleo Closer', slug: 'cleo-closer', mine: 45, theirs: 80 },
      { name: 'Nell Never', slug: 'nell-never', mine: 0, theirs: 20, dnc: true },
    ];
    const ids: Record<string, string> = {};
    for (const p of people) {
      const url = `https://www.linkedin.com/in/${p.slug}`;
      const theirs = await addPerson(t, b.userId, {
        name: p.name,
        org: 'Ownco',
        linkedinUrl: url,
        score: p.theirs,
      });
      await t.db
        .sql`update orbit.tie_scores set share_score = ${p.theirs} where user_id = ${b.userId}::uuid and person_id = ${theirs}::uuid`;
      ids[p.name] = await addPerson(t, a.userId, {
        name: p.name,
        org: 'Ownco',
        linkedinUrl: url,
        ...(p.mine ? { score: p.mine } : {}),
        ...(p.dnc ? { doNotContact: true } : {}),
      });
    }
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    const at = await call<Routes>('/friends/routes', a.token, { target: { company: 'Ownco' } });
    // only the person Ana is closer to than Maya is herself
    expect(at.body.paths.map((p) => p.nodes[2])).toEqual([ids['Cleo Closer']]);
    for (const [name, want] of [
      ['Kim Known', 0],
      ['Cleo Closer', 1],
      ['Nell Never', 0],
    ] as const) {
      const one = await call<Routes>('/friends/routes', a.token, { target: { personId: ids[name]! } });
      expect(one.body.paths.length, name).toBe(want);
      const found = await call<{ paths: Path[] }>('/paths/find', a.token, {
        target: { personId: ids[name]! },
      });
      expect(found.body.paths.filter((p) => p.firstHopId.startsWith('friend:')).length, name).toBe(want);
    }
  });
});

describe('who may read a pool', () => {
  it('only an accepted friend who is shared with: not a stranger, not a request still waiting, not after the mode is none', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    const z = await signedInUser(t, { firstName: 'Zed' });
    const dan = await addPerson(t, b.userId, {
      name: 'Dan Lee',
      org: 'Gateco',
      linkedinUrl: 'https://www.linkedin.com/in/dan-gateco',
      score: 70,
    });
    const hidden = await addPerson(t, b.userId, {
      name: 'Hal Hidden',
      org: 'Gateco',
      linkedinUrl: 'https://www.linkedin.com/in/hal-hidden',
    });
    await refreshFriendShares(t.db, b.userId, NOW);
    const reads = async (token: string) => ({
      shares: (await call<Err>('/friends/shares', token, { friendUserId: b.userId })).status,
      one: (await call<Err>('/friends/shares', token, { friendUserId: b.userId, personId: dan })).status,
      routes: (await call<Routes>('/friends/routes', token, { target: { company: 'Gateco' } })).body.paths
        .length,
      ask: (
        await call<Err>('/friends/asks', token, {
          friendUserId: b.userId,
          targetPersonId: dan,
          note: 'please',
        })
      ).status,
    });
    // a stranger
    expect(await reads(z.token)).toEqual({ shares: 403, one: 403, routes: 0, ask: 403 });
    // a request that still waits on Ana shows the requester nothing
    const inv = await call<{ code: string }>('/friends/invite', a.token, { email: b.email });
    expect(await reads(a.token)).toEqual({ shares: 403, one: 403, routes: 0, ask: 403 });
    // nobody else can accept it, by its code or by its id
    const [f] = await t.db.sql<{ id: string }>`
      select id from orbit.friendships where requested_by = ${a.userId}::uuid and status = 'pending'`;
    expect((await call<Err>('/friends/accept', z.token, { friendshipId: f!.id, mode: 'all' })).status).toBe(
      404,
    );
    expect((await call<Err>('/friends/accept', z.token, { code: inv.body.code, mode: 'all' })).status).toBe(
      403,
    );
    expect((await call<Err>('/friends/accept', a.token, { friendshipId: f!.id, mode: 'all' })).status).toBe(
      400,
    );
    // accepted: Maya reads Ana's people
    const acc = await call<{ friend: Friend }>('/friends/accept', b.token, {
      code: inv.body.code,
      mode: 'all',
    });
    expect(acc.status).toBe(200);
    const friendshipId = acc.body.friend.friendshipId;
    expect(await reads(a.token)).toEqual({ shares: 200, one: 200, routes: 2, ask: 200 });
    // a person hidden from friends leaves at once, and cannot be read by id either
    await t.db.sql`update orbit.people set private = true where id = ${hidden}::uuid`;
    const gone = await call<{ shares: Share[]; total: number }>('/friends/shares', a.token, {
      friendUserId: b.userId,
      personId: hidden,
    });
    expect(gone.body).toMatchObject({ shares: [], total: 0 });
    expect(
      (
        await call<Err>('/friends/asks', a.token, {
          friendUserId: b.userId,
          targetPersonId: hidden,
          note: 'x',
        })
      ).status,
    ).toBe(404);
    // a third student is still a stranger to both: the friendship is no key for anyone else
    expect(await reads(z.token)).toEqual({ shares: 403, one: 403, routes: 0, ask: 403 });
    expect((await call<Err>('/friends/preview', z.token, { friendshipId })).status).toBe(403);
    expect((await call<Err>('/friends/settings', z.token, { friendshipId, mode: 'none' })).status).toBe(404);
    expect((await call<Err>('/friends/end', z.token, { friendshipId })).status).toBe(404);
    // someone else's person is nobody to route to
    expect((await call<Err>('/friends/routes', a.token, { target: { personId: dan } })).status).toBe(404);
    // Ana stops sharing: Maya reads nothing from that moment, though they are still friends
    expect((await call('/friends/settings', b.token, { friendshipId, mode: 'none' })).status).toBe(200);
    expect(await reads(a.token)).toEqual({ shares: 403, one: 403, routes: 0, ask: 403 });
    const list = await call<{ friends: (Friend & { network: string })[] }>('/friends', a.token, {});
    expect(list.body.friends[0]).toMatchObject({ shares: 0, close: 0, network: 'not_sharing' });
  });

  it('a search finds anyone a friend shares, however many, and one person is read by id', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    const b = await signedInUser(t, { firstName: 'Ana' });
    // 120 people: the page is 50, and Zoe sorts last by name
    await t.db.query(
      `insert into orbit.people (user_id, display_name, first_name, name_norm, org_raw, title, linkedin_slug, sources)
       select $1::uuid, 'Person ' || lpad(g::text, 3, '0'), 'Person', 'person ' || g, 'Bulkco', 'Engineer',
              'bulk-' || g, array['linkedin']::text[]
         from generate_series(1, 119) g`,
      [b.userId],
    );
    const zoe = await addPerson(t, b.userId, {
      name: 'Zoe Zimmer',
      title: 'Head of Design',
      org: 'Lastco',
      linkedinUrl: 'https://www.linkedin.com/in/zoe-zimmer',
    });
    await friends(a.token, b.token, b.email, call);
    await refreshFriendShares(t.db, b.userId, NOW);
    type Page = { shares: Share[]; total: number; nextCursor: string | null };
    const first = await call<Page>('/friends/shares', a.token, { friendUserId: b.userId });
    expect(first.body.total).toBe(120);
    expect(first.body.shares).toHaveLength(50);
    expect(first.body.shares.map((s) => s.displayName)).not.toContain('Zoe Zimmer');
    // by name, by company, by title: over all 120
    for (const q of ['zoe', 'Lastco', 'head of des']) {
      const hit = await call<Page>('/friends/shares', a.token, { friendUserId: b.userId, q });
      expect(
        hit.body.shares.map((s) => s.displayName),
        q,
      ).toEqual(['Zoe Zimmer']);
      expect(hit.body.total).toBe(1);
    }
    const one = await call<Page>('/friends/shares', a.token, { friendUserId: b.userId, personId: zoe });
    expect(one.body.shares.map((s) => s.personId)).toEqual([zoe]);
    // a pattern is words, never a wildcard
    const pct = await call<Page>('/friends/shares', a.token, { friendUserId: b.userId, q: '%' });
    expect(pct.body.total).toBe(0);
    // every page, nobody twice
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: { body: Page } = await call<Page>('/friends/shares', a.token, {
        friendUserId: b.userId,
        ...(cursor ? { cursor } : {}),
      });
      for (const s of page.body.shares) seen.add(s.personId);
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(120);
    // the student's own preview: the count alone, or a page
    const count = await call<Page & { mode: string }>('/friends/preview', b.token, { limit: 0 });
    expect(count.body).toMatchObject({ mode: 'all', total: 120, shares: [] });
    const page = await call<Page>('/friends/preview', b.token, { limit: 30 });
    expect(page.body.shares).toHaveLength(30);
    expect(page.body.nextCursor).toBe('c30');
    // among people a friend knows equally well, the ones where the student wants to be come first
    await call('/goals/upsert', a.token, {
      goal: { kind: 'recruiting', title: 'Design roles', targets: { organizations: ['Lastco'] } },
    });
    const wanted = await call<Page>('/friends/shares', a.token, { friendUserId: b.userId });
    expect(wanted.body.shares[0]!.displayName).toBe('Zoe Zimmer');
    expect(wanted.body.shares).toHaveLength(50);
  });

  it("friend requests have the invites' daily ceiling", async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Maya' });
    let last = 0;
    for (let i = 0; i <= REQUESTS_PER_DAY; i++) {
      const other = await signedInUser(t, { firstName: `R${i}` });
      last = (await call('/friends/request', a.token, { userId: other.userId })).status;
      if (i < REQUESTS_PER_DAY) expect(last, String(i)).toBe(200);
    }
    expect(last).toBe(429);
  });
});
