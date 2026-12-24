/**
 * People with nothing on their LinkedIn profile, set aside (plan 49). Only strangers with a bare profile are hidden;
 * anyone the student has had anything to do with stays, a night with nothing new writes nothing, a profile later
 * found to be full brings its person back, and a search outside the network leaves the same profiles out.
 */
import type { LinkedinProfileMark } from '@orbit/core/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setAsideEmptyProfiles } from '../../functions/_shared/ingest/emptyProfiles.ts';
import { copySharedProfile, saveProfile, wholeRead } from '../../functions/_shared/search/reading.ts';
import type { Candidate } from '../../functions/_shared/sourcing/search.ts';
import { candidateMark, emptyCandidates } from '../../functions/_shared/sourcing/substance.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const NOW = new Date('2026-12-23T12:00:00Z');
let n = 0;

/** A LinkedIn connection as the sync lists one; bare unless told otherwise. */
async function connection(
  userId: string,
  name: string,
  o: {
    headline?: string;
    title?: string;
    org?: string;
    photo?: string;
    email?: string;
    connected?: boolean;
  } = {},
) {
  const memberId = `ACo${++n}`;
  const id = await addPerson(t, userId, {
    name,
    memberId,
    linkedinUrl: `https://www.linkedin.com/in/p-${n}`,
    ...(o.title ? { title: o.title } : {}),
    ...(o.org ? { org: o.org } : {}),
    ...(o.email ? { email: o.email } : {}),
  });
  await t.db.sql`
    update orbit.people set headline = ${o.headline ?? null}, photo_url = ${o.photo ?? null},
           linkedin_connected_on = ${o.connected === false ? null : '2026-01-01'}::date
     where id = ${id}::uuid`;
  return { id, memberId, slug: `p-${n}` };
}
const REAL = { headline: 'Analyst at Evercore', title: 'Analyst', org: 'Evercore' };
const PHOTO = 'https://media.licdn.com/dms/image/x.jpg';

const hidden = async (userId: string) =>
  (
    await t.db.sql<{ display_name: string; hidden_reason: string | null }>`
      select display_name, hidden_reason from orbit.people
       where user_id = ${userId}::uuid and hidden_at is not null order by display_name`
  ).map((r) => `${r.display_name}:${r.hidden_reason}`);
const row = async (id: string) =>
  (
    await t.db.sql<{
      hidden_reason: string | null;
      linkedin_profile: LinkedinProfileMark | null;
      connections: number | null;
      followers: number | null;
      updated_at: Date;
    }>`
      select hidden_reason, linkedin_profile, linkedin_connections_count as connections,
             linkedin_follower_count as followers, updated_at from orbit.people where id = ${id}::uuid`
  )[0]!;

describe('who is set aside', () => {
  it('strangers with a bare profile, and nobody with a full one or one nobody looked at', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Ana' });
    const shell = await connection(userId, 'Bare Shell', { headline: '--' });
    const thin = await connection(userId, 'Thin Profile', REAL);
    await saveProfile(
      t.db,
      userId,
      thin.id,
      thin.memberId,
      { summary: '', work_experience: [{ company: 'Evercore', position: 'Analyst' }] },
      'background',
      NOW,
    );
    await connection(userId, 'Full Profile', { ...REAL, photo: PHOTO });
    await connection(userId, 'No Photo Only', REAL);
    // known from an export alone: LinkedIn never listed them, so nothing is known to be missing
    await addPerson(t, userId, { name: 'Csv Import' });

    const out = await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(out).toEqual({ looked: 4, setAside: 2, broughtBack: 0, marked: 2 });
    expect(await hidden(userId)).toEqual(['Bare Shell:empty_profile', 'Thin Profile:empty_profile']);
    expect((await row(shell.id)).linkedin_profile).toMatchObject({
      verdict: 'empty',
      signs: ['no_headline', 'no_photo', 'no_role'],
    });

    // the next night, nothing new: nothing is written, so nothing is synced again
    const before = await row(shell.id);
    const again = await setAsideEmptyProfiles(t.db, userId, new Date(NOW.getTime() + 86_400_000));
    expect(again).toEqual({ looked: 4, setAside: 0, broughtBack: 0, marked: 0 });
    expect((await row(shell.id)).updated_at).toEqual(before.updated_at);
  });

  it('never someone the student has had anything to do with', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Bea' });
    const mk = (name: string, o = {}) => connection(userId, name, { headline: '--', ...o });
    const thread = async () =>
      (
        await t.db.sql<{ id: string }>`
          insert into orbit.threads (user_id, provider, external_id, participant_count, first_at, last_at, message_count, last_direction)
          values (${userId}::uuid, 'linkedin', ${`e-${++n}`}, 1, ${NOW}::timestamptz, ${NOW}::timestamptz, 1, 'in') returning id`
      )[0]!.id;
    const wrote = await mk('They Wrote');
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, sent_at, body_text)
      values (${userId}::uuid, ${await thread()}::uuid, 'linkedin', ${`em-${++n}`}, 'in', ${wrote.id}::uuid, ${NOW}::timestamptz, 'Hi')`;
    const written = await mk('Written To');
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, to_person_ids, sent_at, body_text)
      values (${userId}::uuid, ${await thread()}::uuid, 'linkedin', ${`em-${++n}`}, 'out', ${[written.id]}::uuid[], ${NOW}::timestamptz, 'Hi')`;
    const met = await mk('Met Once');
    await t.db.sql`
      insert into orbit.calendar_events (user_id, external_id, title, start_at, end_at, attendee_person_ids)
      values (${userId}::uuid, ${`ev-${++n}`}, 'Coffee', ${NOW}::timestamptz, ${NOW}::timestamptz, ${[met.id]}::uuid[])`;
    const tracked = await mk('On Pipeline');
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at)
      values (${userId}::uuid, ${tracked.id}::uuid, 'identified', now())`;
    const tagged = await mk('Tagged');
    await t.db.sql`update orbit.people set tags = ${['club']}::text[] where id = ${tagged.id}::uuid`;
    const family = await mk('Family Friend');
    await t.db.sql`update orbit.people set relationship_type = 'family_friend' where id = ${family.id}::uuid`;
    const added = await mk('Added By Hand');
    await t.db.sql`update orbit.people set sources = ${['manual']}::text[] where id = ${added.id}::uuid`;
    const called = await mk('Called Them');
    await t.db.sql`
      update orbit.people set contact_mark = ${{ verdict: 'talked', by: 'student', at: NOW.toISOString() }}::jsonb
       where id = ${called.id}::uuid`;
    await mk('Has Email', { email: 'has@email.com' });
    const guessed = await mk('Guessed Email', { email: 'guess@email.com' });
    await t.db.sql`update orbit.people set email_confidence = 'guess' where id = ${guessed.id}::uuid`;
    const twin = await mk('Maybe Same');
    const other = await addPerson(t, userId, { name: 'Same Maybe' });
    await t.db.sql`
      insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features)
      values (${userId}::uuid, ${twin.id}::uuid, ${other}::uuid, 0.7, '{}'::jsonb)`;

    await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(await hidden(userId)).toEqual(['Guessed Email:empty_profile']);
  });

  it('comes back when the profile fills in or the student writes; one the student brought back stays', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Cy' });
    const fills = await connection(userId, 'Fills In', { headline: '--' });
    const kept = await connection(userId, 'Kept', { headline: '--' });
    await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(await hidden(userId)).toHaveLength(2);
    await t.db
      .sql`update orbit.people set headline = 'Founder at Acme', title = 'Founder', org_raw = 'Acme' where id = ${fills.id}::uuid`;
    await t.db.sql`update orbit.people set hidden_at = null where id = ${kept.id}::uuid`;
    const out = await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(out).toMatchObject({ setAside: 0, broughtBack: 1 });
    expect(await hidden(userId)).toEqual([]);
    expect(await row(fills.id)).toMatchObject({ hidden_reason: null, linkedin_profile: null });
    expect((await row(kept.id)).hidden_reason).toBe('kept');
    expect((await setAsideEmptyProfiles(t.db, userId, NOW)).setAside).toBe(0);
  });

  it('off brings everyone back and stops looking; on looks at once', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const me = await signedInUser(t, { firstName: 'Dee' });
    await connection(me.userId, 'Bare', { headline: '.' });
    const mine = await addPerson(t, me.userId, { name: 'By Hand' });
    await t.db.sql`update orbit.people set hidden_at = now() where id = ${mine}::uuid`;
    await setAsideEmptyProfiles(t.db, me.userId, NOW);
    expect((await call('/settings/profile', me.token, { hideEmptyProfiles: false })).status).toBe(200);
    expect(await hidden(me.userId)).toEqual(['By Hand:null']);
    expect((await setAsideEmptyProfiles(t.db, me.userId, NOW)).looked).toBe(0);
    expect((await call('/settings/profile', me.token, { hideEmptyProfiles: true })).status).toBe(200);
    expect(await hidden(me.userId)).toEqual(['Bare:empty_profile', 'By Hand:null']);
    expect((await call('/settings/profile', me.token, { hideEmptyProfiles: 1 })).status).toBe(400);
  });
});

describe('a profile read', () => {
  it('keeps the counts, and whether LinkedIn left anything out', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Eli' });
    const p = await connection(userId, 'Read Once', { ...REAL, photo: PHOTO });
    const raw = {
      summary: '',
      work_experience: [],
      connections_count: 12,
      follower_count: 9,
      throttled_sections: [],
    };
    await saveProfile(t.db, userId, p.id, p.memberId, raw, 'background', NOW);
    expect(await row(p.id)).toMatchObject({ connections: 12, followers: 9 });
    await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(await hidden(userId)).toEqual(['Read Once:empty_profile']);
  });

  it('a blank answer LinkedIn cut short hides nobody and is not shared with another student', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Fay' });
    const p = await connection(userId, 'Cut Short', REAL);
    const raw = { summary: null, work_experience: [], throttled_sections: ['experience', 'about'] };
    await saveProfile(t.db, userId, p.id, p.memberId, raw, 'background', NOW);
    await setAsideEmptyProfiles(t.db, userId, NOW);
    expect(await hidden(userId)).toEqual([]);
    const other = await signedInUser(t, { firstName: 'Gus' });
    const q = await addPerson(t, other.userId, { name: 'Cut Short', memberId: p.memberId });
    expect(await copySharedProfile(t.db, other.userId, q, p.memberId, 'background', NOW)).toBe(false);
    expect(wholeRead({})).toBeNull();
    expect(wholeRead({ throttled_sections: ['education'] })).toBe(true);
  });
});

describe('a search outside the network', () => {
  const cand = (key: string, o: Partial<Candidate> = {}): Candidate => ({
    key,
    entity: 'person',
    name: key,
    sources: ['unipile'],
    externalIds: {},
    networkDistance: 2,
    ...o,
  });

  it('judges a result on what it carries', () => {
    const gone = (c: Candidate) => !!candidateMark(c, NOW);
    expect(gone(cand('shell', { headline: '--' }))).toBe(true);
    expect(gone(cand('photo', { headline: '--', photoUrl: PHOTO }))).toBe(false);
    expect(gone(cand('hidden photo', { headline: 'Partner at Index', title: 'Partner', org: 'Index' }))).toBe(
      false,
    );
    const web = { sources: ['exa' as const], linkedinUrl: 'https://www.linkedin.com/in/x' };
    expect(gone(cand('web shell', web))).toBe(true);
    expect(
      gone(cand('web job', { ...web, headline: 'Partner at Index', title: 'Partner', org: 'Index' })),
    ).toBe(false);
    expect(gone(cand('a page, no profile', { sources: ['exa'] }))).toBe(false);
    expect(gone(cand('a fund', { ...web, entity: 'organization' }))).toBe(false);
  });

  it('someone set aside does not come back in, and someone kept is not dropped', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Hal' });
    const aside = await connection(userId, 'Aside', { headline: '--' });
    await setAsideEmptyProfiles(t.db, userId, NOW);
    const kept = await connection(userId, 'Kept', { headline: '--' });
    const full = { headline: 'Partner at Index', title: 'Partner', org: 'Index', photoUrl: PHOTO };
    const out = await emptyCandidates(
      t.db,
      userId,
      [
        cand('aside by member', { memberId: aside.memberId, ...full }),
        cand('aside by address', { linkedinUrl: `https://www.linkedin.com/in/${aside.slug}/`, ...full }),
        cand('kept', { memberId: kept.memberId, headline: '--' }),
        cand('stranger', { memberId: 'ACoStranger', ...full }),
        cand('shell', { memberId: 'ACoShell', headline: '--' }),
      ],
      NOW,
    );
    expect([...out].sort()).toEqual(['aside by address', 'aside by member', 'shell']);
  });
});

describe('only people active on LinkedIn', () => {
  /** LinkedIn as Unipile shows it: who posted what, and a count of every read. */
  function linkedin(posts: Record<string, { date: string; repost?: boolean }[] | 429>) {
    const reads: string[] = [];
    const net = fakeNet(({ url }) => {
      const m = /\/api\/v1\/users\/([^/?]+)(\/posts)?/.exec(url);
      if (!m) return undefined;
      const who = decodeURIComponent(m[1]!);
      reads.push(`${m[2] ? 'posts' : 'profile'}:${who}`);
      if (!m[2])
        return Response.json({ object: 'UserProfile', provider_id: `ACo-${who}`, public_identifier: who });
      const list = posts[who];
      if (list === 429) return new Response('{}', { status: 429 });
      return Response.json({
        object: 'PostList',
        items: (list ?? []).map((x, i) => ({
          social_id: `urn:${who}:${i}`,
          text: 'hello',
          parsed_datetime: x.date,
          is_repost: !!x.repost,
        })),
      });
    });
    return { net, reads };
  }
  const linked = (userId: string) => t.db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', ${`acc-${userId}`}, 'active')`;

  it('reads nobody until the student turns it on; then leaves out who posted nothing in a year, and asks once', async () => {
    const { net, reads } = linkedin({
      'ACo-posts': [{ date: new Date(Date.now() - 200 * 86_400_000).toISOString() }],
      'ACo-old': [{ date: '2020-01-01T00:00:00Z' }],
      'ACo-reposts': [{ date: new Date(Date.now() - 5 * 86_400_000).toISOString(), repost: true }],
    });
    const call = api(t, net, { env: { unipileKey: 'k', unipileBase: 'https://unipile.test' } });
    const me = await signedInUser(t, { firstName: 'Ira' });
    await linked(me.userId);
    const mk = (memberId: string) => addPerson(t, me.userId, { name: memberId, memberId });
    const [posts, old, never, reposts] = [
      await mk('ACo-posts'),
      await mk('ACo-old'),
      await mk('ACo-never'),
      await mk('ACo-reposts'),
    ];
    const ask = { personIds: [posts, old, never, reposts] };
    const off = await call('/source/active', me.token, ask);
    expect(off.body).toEqual({ quiet: [], unread: 0 });
    expect(reads).toEqual([]);

    await call('/settings/profile', me.token, { onlyActiveOnLinkedIn: true });
    const on = await call('/source/active', me.token, ask);
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ quiet: [old, never], unread: 0 });
    expect(reads.sort()).toEqual([
      'posts:ACo-never',
      'posts:ACo-old',
      'posts:ACo-posts',
      'posts:ACo-reposts',
    ]);
    expect((await call('/source/active', me.token, ask)).body).toEqual(on.body);
    expect(reads).toHaveLength(4);

    // someone found outside, known by address alone: another student's search does not read them again
    const other = await signedInUser(t, { firstName: 'Jo' });
    await linked(other.userId);
    await call('/settings/profile', other.token, { onlyActiveOnLinkedIn: true });
    const rec = async (candidate: Record<string, unknown>) =>
      (
        await t.db.sql<{ id: string }>`
          insert into orbit.recommendations (user_id, candidate, status, batch_id, source, fit, reach, responsiveness, rank)
          values (${other.userId}::uuid, ${candidate}::jsonb, 'new', gen_random_uuid(), 'exa', 0.5, 0, 0.5, 0.5) returning id`
      )[0]!.id;
    const a = await rec({ entity: 'person', name: 'A', memberId: 'ACo-old', sources: ['unipile'] });
    const b = await rec({
      entity: 'person',
      name: 'B',
      linkedinUrl: 'https://www.linkedin.com/in/slugged',
      sources: ['exa'],
    });
    const out = await call('/source/active', other.token, { recommendationIds: [a, b] });
    expect(out.body).toEqual({ quiet: [a, b], unread: 0 });
    expect(reads.slice(4)).toEqual(['profile:slugged', 'posts:ACo-slugged']);
    // one student cannot ask about another's people
    expect((await call('/source/active', other.token, { personIds: [old] })).body).toEqual({
      quiet: [],
      unread: 1,
    });
  });

  it('whoever could not be read stays: LinkedIn said slow down, or the day is used up', async () => {
    const { net, reads } = linkedin({ 'ACo-busy': 429 });
    const call = api(t, net, { env: { unipileKey: 'k', unipileBase: 'https://unipile.test' } });
    const me = await signedInUser(t, { firstName: 'Kit' });
    await linked(me.userId);
    await call('/settings/profile', me.token, { onlyActiveOnLinkedIn: true });
    const busy = await addPerson(t, me.userId, { name: 'Busy', memberId: 'ACo-busy' });
    expect((await call('/source/active', me.token, { personIds: [busy] })).body).toEqual({
      quiet: [],
      unread: 1,
    });
    await t.db
      .sql`update public.orbit_proxy_counters set count = 60 where bucket like ${`%acc-${me.userId}`}`;
    const n = reads.length;
    const next = await addPerson(t, me.userId, { name: 'Next', memberId: 'ACo-next' });
    expect((await call('/source/active', me.token, { personIds: [next] })).body).toEqual({
      quiet: [],
      unread: 1,
    });
    expect(reads).toHaveLength(n);
    expect((await call('/source/active', me.token, { personIds: ['x'] })).status).toBe(400);
  });
});
