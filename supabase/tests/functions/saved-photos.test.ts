/**
 * Photos for people saved from a search or the chat (_shared/sourcing/photos.ts, orbit-worker handlers/photos.ts):
 * saving such a person queues one `people.photo` job when the student's LinkedIn is linked, the job reads their plain
 * LinkedIn profile once through the student's own account and writes photo_url (and linkedin_member_id when Orbit had
 * none), with no call at all without a link, and the one-time backfill queues the same job for people saved before.
 * Unipile is stubbed by URL: nothing here reaches LinkedIn.
 */
import type { SourceAddResponse, SourceConnectResponse } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import {
  BACKFILL_PER_USER,
  PHOTO_JOB,
  queueSavedPhotoBackfill,
  searchPhotoOf,
} from '../../functions/_shared/sourcing/photos.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { memoryTake } from '../../functions/orbit-connectors/connectors.ts';
import { photoKey } from '../../functions/orbit-connectors/people.ts';
import { JobSkipped } from '../../functions/orbit-worker/handlers/deps.ts';
import { photoHandlers } from '../../functions/orbit-worker/handlers/photos.ts';
import { defaultHandlers, type Job, runTick } from '../../functions/orbit-worker/worker.ts';
import {
  APP,
  agentConfig,
  api,
  BASE,
  fakeNet,
  jsonRes,
  SECRET,
  signedInUser,
  UNIPILE,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

// today at a fixed hour: the daily ledger's counters expire by the database's own clock
const TODAY = new Date().toISOString().slice(0, 10);
const NOW = new Date(`${TODAY}T10:00:00Z`);
const PICTURE =
  'https://media.licdn.com/dms/image/v2/D4E03AQ/profile-displayphoto-shrink_200_200/x?e=4102444800&t=y';
const PICTURE_LARGE =
  'https://media.licdn.com/dms/image/v2/D4E03AQ/profile-displayphoto-shrink_800_800/x?e=4102444800&t=z';

let seq = 0;

/** A signed-in student, with their LinkedIn linked (`active`, another status, or none at all). */
async function student(linkedin: string | null = 'active') {
  seq++;
  const net = fakeNet((c) =>
    c.url.endsWith('/api/v1/users/invite') ? jsonRes(201, { invitation_id: `inv-${seq}` }) : undefined,
  );
  const call = api(t, net, { env: { unipileKey: 'unipile-placeholder', unipileBase: UNIPILE } });
  const { userId, token } = await signedInUser(t);
  const account = `acc-photo-${seq}`;
  if (linkedin)
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${userId}::uuid, 'linkedin', ${account}, ${linkedin})`;
  return { userId, token, call, net, account };
}

/** A recommendation an Exa search found: a LinkedIn profile, no member id, no photo. */
async function recommendation(userId: string, over: Record<string, unknown> = {}) {
  seq++;
  const candidate = {
    key: `k${seq}`,
    entity: 'person',
    name: `Priya Raman ${seq}`,
    title: 'Partner',
    org: 'Seed Fund',
    linkedinUrl: `https://www.linkedin.com/in/priya-raman-${seq}`,
    emailLookedUp: true,
    sources: ['exa'],
    externalIds: {},
    ...over,
  };
  const [rec] = await t.db.sql<{ id: string }>`
    insert into orbit.recommendations (user_id, candidate, source, rank, batch_id)
    values (${userId}::uuid, ${candidate}::jsonb, ${String((candidate.sources as string[])[0])}, 0.8, gen_random_uuid())
    returning id`;
  return { id: rec!.id, slug: `priya-raman-${seq}` };
}

/** The photo jobs waiting on the queue for one person. */
async function photoJobs(personId: string) {
  return t.db.sql<{
    message: { kind: string; userId: string; payload: Record<string, unknown>; dedupeKey: string };
  }>`
    select message from pgmq.q_orbit_enrich
     where message->>'kind' = ${PHOTO_JOB} and message->'payload'->>'personId' = ${personId}`;
}

async function personRow(id: string) {
  const [p] = await t.db.sql<{
    photo_url: string | null;
    linkedin_member_id: string | null;
    linkedin_slug: string;
  }>`
    select photo_url, linkedin_member_id, linkedin_slug from orbit.people where id = ${id}::uuid`;
  return p!;
}

/** Unipile answering a plain profile read; every call recorded. */
function fakeUnipile(profile: Record<string, unknown> | number = {}) {
  const calls: string[] = [];
  const doFetch = (async (url: string) => {
    calls.push(url);
    if (typeof profile === 'number') return new Response('{}', { status: profile });
    return Response.json({
      provider_id: 'ACoAAPriya',
      public_identifier: 'priya',
      first_name: 'Priya',
      profile_picture_url: PICTURE,
      profile_picture_url_large: PICTURE_LARGE,
      ...profile,
    });
  }) as unknown as typeof fetch;
  return { fetch: doFetch, calls };
}

function jobFor(userId: string, personId: string, attempt?: number): Job {
  return {
    queue: 'orbit_enrich',
    msgId: 0,
    readCt: 0,
    kind: PHOTO_JOB,
    userId,
    payload: { personId, ...(attempt ? { attempt } : {}) },
  };
}

const ctx = () => ({ db: t.db, queue: sqlQueue(t.db), now: () => NOW });

async function savedPerson(linkedin: string | null = 'active', over: Record<string, unknown> = {}) {
  const s = await student(linkedin);
  const rec = await recommendation(s.userId, over);
  const r = await s.call<SourceAddResponse>('/source/add', s.token, {
    recommendationIds: [rec.id],
    pipeline: false,
  });
  expect(r.status).toBe(200);
  return { ...s, rec, personId: r.body.people[0]!.id };
}

describe('saving someone queues their photo', () => {
  it('queues one people.photo job when the student has LinkedIn linked, and only once', async () => {
    const s = await savedPerson();
    const jobs = await photoJobs(s.personId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.message).toMatchObject({
      kind: 'people.photo',
      userId: s.userId,
      payload: { personId: s.personId },
      dedupeKey: `people.photo:${s.personId}`,
    });
    // saved again (the same row, and the same person found by another search): still one job
    await s.call('/source/add', s.token, { recommendationIds: [s.rec.id], pipeline: false });
    const again = await recommendation(s.userId, {
      name: 'Priya R',
      linkedinUrl: `https://www.linkedin.com/in/${s.rec.slug}`,
    });
    const r = await s.call<SourceAddResponse>('/source/add', s.token, { recommendationIds: [again.id] });
    expect(r.body.people[0]!.id).toBe(s.personId);
    expect(await photoJobs(s.personId)).toHaveLength(1);
    // and saving it made no LinkedIn call of its own
    expect(s.net.calls.filter((c) => c.url.startsWith(UNIPILE))).toEqual([]);
  });

  it('queues nothing when the student has no LinkedIn linked, or their link is not active', async () => {
    const none = await savedPerson(null);
    expect(await photoJobs(none.personId)).toHaveLength(0);
    const parked = await savedPerson('parked');
    expect(await photoJobs(parked.personId)).toHaveLength(0);
  });

  it('keeps the photo a LinkedIn search listed, with no job; an Exa page image is not taken', async () => {
    const s = await savedPerson('active', {
      sources: ['unipile'],
      photoUrl: PICTURE,
      memberId: `ACoListed${seq}`,
    });
    expect((await personRow(s.personId)).photo_url).toBe(PICTURE);
    expect(await photoJobs(s.personId)).toHaveLength(0);
    expect(searchPhotoOf({ photoUrl: PICTURE, sources: ['exa'] }, NOW)).toBeUndefined();
    expect(
      searchPhotoOf({ photoUrl: 'https://media.licdn.com/dms/image/x?e=1000', sources: ['unipile'] }, NOW),
    ).toBeUndefined();
  });

  it('queues the job for someone saved by Connect too', async () => {
    const s = await student();
    const rec = await recommendation(s.userId);
    const r = await s.call<SourceConnectResponse>('/source/connect', s.token, { recommendationId: rec.id });
    expect(r.status).toBe(200);
    expect(await photoJobs(r.body.person.id)).toHaveLength(1);
  });
});

describe('people.photo', () => {
  const deps = (u: ReturnType<typeof fakeUnipile>) => ({
    fetch: u.fetch,
    unipile: { apiKey: 'u-key', baseUrl: UNIPILE },
    random: () => 0,
  });

  it("reads the plain profile through the student's own account and writes the photo and member id", async () => {
    const s = await savedPerson();
    const u = fakeUnipile();
    await photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx());
    expect(u.calls).toHaveLength(1);
    const url = new URL(u.calls[0]!);
    expect(url.pathname).toBe(`/api/v1/users/${s.rec.slug}`);
    expect(url.searchParams.get('account_id')).toBe(s.account);
    expect(url.searchParams.get('notify')).toBe('false');
    expect(url.searchParams.getAll('linkedin_sections')).toEqual([]);
    const p = await personRow(s.personId);
    // no storage here: LinkedIn's own link (the large one first), which the browser copies before it expires
    expect(p.photo_url).toBe(PICTURE_LARGE);
    expect(p.linkedin_member_id).toBe('ACoAAPriya');
    const [ident] = await t.db.sql<{ person_id: string }>`
      select person_id from orbit.person_identities
       where user_id = ${s.userId}::uuid and kind = 'linkedin_member' and value_norm = 'ACoAAPriya'`;
    expect(ident?.person_id).toBe(s.personId);
    // counted as the browser's photo reads are, and out of the account's profile ledger
    const [calls] = await t.db.sql<{ made: number }>`
      select made from orbit.linkedin_calls_daily where linkedin_account = ${s.account} and caller = 'photo'`;
    expect(calls?.made).toBe(1);
    const [ledger] = await t.db.sql<{ count: number }>`
      select count from public.orbit_proxy_counters where bucket = ${`connectors:li:profile:${TODAY}:${s.account}`}`;
    expect(ledger?.count).toBe(1);
    // a second run has nothing to do
    await photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx());
    expect(u.calls).toHaveLength(1);
  });

  it('never replaces a photo or a member id Orbit already has', async () => {
    const s = await savedPerson();
    await t.db.sql`update orbit.people set linkedin_member_id = 'ACoMine' where id = ${s.personId}::uuid`;
    const u = fakeUnipile();
    await photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx());
    // the member id is who it asks about, and stays
    expect(new URL(u.calls[0]!).pathname).toBe('/api/v1/users/ACoMine');
    expect((await personRow(s.personId)).linkedin_member_id).toBe('ACoMine');

    const had = await savedPerson();
    await t.db
      .sql`update orbit.people set photo_url = 'https://example.com/own.jpg' where id = ${had.personId}::uuid`;
    const u2 = fakeUnipile();
    await photoHandlers(deps(u2))[PHOTO_JOB]!(jobFor(had.userId, had.personId), ctx());
    expect(u2.calls).toEqual([]);
    expect((await personRow(had.personId)).photo_url).toBe('https://example.com/own.jpg');
  });

  it('makes no call without an active LinkedIn link of the student', async () => {
    const s = await savedPerson();
    await t.db.sql`delete from orbit.integration_accounts where user_id = ${s.userId}::uuid`;
    const u = fakeUnipile();
    await expect(photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx())).rejects.toThrow(
      JobSkipped,
    );
    const p = await savedPerson();
    await t.db
      .sql`update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${p.userId}::uuid`;
    await expect(photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(p.userId, p.personId), ctx())).rejects.toThrow(
      'needs_reauth',
    );
    expect(u.calls).toEqual([]);
    expect((await personRow(s.personId)).photo_url).toBeNull();
  });

  it('uses a photo Orbit already kept for them, with no read', async () => {
    const s = await savedPerson();
    const kept = 'https://ref.supabase.co/storage/v1/object/public/people-photos/abc.jpg';
    await t.db.sql`select public.orbit_linkedin_shared_put(${await photoKey(s.rec.slug)},
      ${{ url: kept, providerId: 'ACoKept', at: NOW.toISOString() }}::jsonb, 365)`;
    const u = fakeUnipile();
    await photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx());
    expect(u.calls).toEqual([]);
    expect(await personRow(s.personId)).toMatchObject({ photo_url: kept, linkedin_member_id: 'ACoKept' });
  });

  it("waits when the day's photo share of the ledger is spent, or other accounts looked them up lately", async () => {
    const s = await savedPerson();
    const end = new Date(`${TODAY}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    await t.db.sql`insert into public.orbit_proxy_counters (bucket, count, expires_at)
      values (${`connectors:li:profile:${TODAY}:${s.account}`}, 30, ${end.toISOString()}::timestamptz)`;
    const u = fakeUnipile();
    await expect(photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId), ctx())).rejects.toThrow(
      'ledger',
    );
    expect(u.calls).toEqual([]);
    const retry = (await photoJobs(s.personId)).find((j) => j.message.dedupeKey.endsWith(':retry1'));
    expect(retry?.message.payload).toEqual({ personId: s.personId, attempt: 1 });
    // the last try queues nothing more
    await expect(photoHandlers(deps(u))[PHOTO_JOB]!(jobFor(s.userId, s.personId, 3), ctx())).rejects.toThrow(
      'ledger',
    );
    expect((await photoJobs(s.personId)).some((j) => j.message.dedupeKey.endsWith(':retry4'))).toBe(false);

    // the swarm limit: another account looked this person up a moment ago
    const w = await savedPerson();
    const [row] = await t.db.sql<{
      slug: string;
    }>`select linkedin_slug as slug from orbit.people where id = ${w.personId}::uuid`;
    await t.db.sql`select public.orbit_linkedin_target_take(${row!.slug}, 'someone-else', 3, 1200)`;
    await expect(
      photoHandlers({ ...deps(u), linkedinTarget: { accountsPerDay: 3, gapSeconds: 1200 } })[PHOTO_JOB]!(
        jobFor(w.userId, w.personId),
        ctx(),
      ),
    ).rejects.toThrow('swarm');
    expect(u.calls).toEqual([]);
  });

  it('runs from the queue through the worker: saved, then photographed', async () => {
    const s = await savedPerson();
    const u = fakeUnipile({ profile_picture_url_large: null });
    const summary = await runTick({
      db: t.db,
      handlers: defaultHandlers({ fetch: u.fetch, unipile: { apiKey: 'u-key', baseUrl: UNIPILE } }),
      now: () => NOW,
      budgetMs: 60_000,
    });
    expect(summary.failed).toBe(0);
    expect((await personRow(s.personId)).photo_url).toBe(PICTURE);
  });
});

describe('the backfill', () => {
  async function existing(userId: string, n: number, over: { photo?: string; sources?: string[] } = {}) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      seq++;
      const [p] = await t.db.sql<{ id: string }>`
        insert into orbit.people (user_id, display_name, name_norm, linkedin_slug, linkedin_url, photo_url, sources)
        values (${userId}::uuid, ${`Old ${seq}`}, ${`old ${seq}`}, ${`old-${seq}`},
                ${`https://www.linkedin.com/in/old-${seq}`}, ${over.photo ?? null}, ${over.sources ?? ['exa']}::text[])
        returning id`;
      ids.push(p!.id);
    }
    return ids;
  }

  it('queues the photo job for saved people with a profile and no photo, capped, once', async () => {
    const s = await student();
    const want = await existing(s.userId, 3);
    const withPhoto = await existing(s.userId, 1, { photo: PICTURE });
    const synced = await existing(s.userId, 1, { sources: ['linkedin'] });
    const q = sqlQueue(t.db);
    expect(await queueSavedPhotoBackfill(t.db, q, s.userId, 2)).toBe(2);
    expect(await queueSavedPhotoBackfill(t.db, q, s.userId)).toBe(1);
    for (const id of want) expect(await photoJobs(id)).toHaveLength(1);
    for (const id of [...withPhoto, ...synced]) expect(await photoJobs(id)).toHaveLength(0);
    // spread out: the later ones wait
    const delays = await t.db.sql<{ later: boolean }>`
      select vt > now() + interval '30 seconds' as later from pgmq.q_orbit_enrich
       where message->'payload'->>'personId' = any(${want}::text[])`;
    expect(delays.filter((d) => d.later).length).toBeGreaterThan(0);
    expect(BACKFILL_PER_USER).toBeLessThanOrEqual(30);

    // nobody without LinkedIn
    const none = await student(null);
    await existing(none.userId, 2);
    expect(await queueSavedPhotoBackfill(t.db, q, none.userId)).toBe(0);
  });

  it('runs as a job: for one student, or for every student with LinkedIn', async () => {
    const a = await student();
    const [id] = await existing(a.userId, 1);
    const handlers = photoHandlers({});
    await handlers['people.photo_backfill']!(
      {
        queue: 'orbit_enrich',
        msgId: 0,
        readCt: 0,
        kind: 'people.photo_backfill',
        userId: null,
        payload: {},
      },
      ctx(),
    );
    const [fan] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_orbit_enrich
       where message->>'kind' = 'people.photo_backfill' and message->>'userId' = ${a.userId}`;
    expect(fan?.n).toBe(1);
    await handlers['people.photo_backfill']!(
      {
        queue: 'orbit_enrich',
        msgId: 0,
        readCt: 0,
        kind: 'people.photo_backfill',
        userId: a.userId,
        payload: {},
      },
      ctx(),
    );
    expect(await photoJobs(id!)).toHaveLength(1);
  });

  it('is started by the owner from POST /admin/photos/backfill, and by nobody else', async () => {
    const owner = await signedInUser(t);
    const other = await signedInUser(t);
    const net = fakeNet();
    const handler = makeApiHandler({
      env: {
        googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
        ownerId: owner.userId,
      },
      db: t.db,
      fetch: net.fetch,
      take: memoryTake(),
      agent: agentConfig(net, {}),
    });
    const post = (token: string, body: unknown) =>
      handler(
        new Request(`${BASE}/admin/photos/backfill`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      ).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> }));
    expect((await post(other.token, {})).status).toBe(403);
    const r = await post(owner.token, { userId: other.userId, limit: 10 });
    expect(r).toEqual({ status: 200, body: { ok: true, queued: true } });
    const [job] = await t.db.sql<{ message: { payload: unknown } }>`
      select message from pgmq.q_orbit_enrich
       where message->>'kind' = 'people.photo_backfill' and message->>'userId' = ${other.userId}`;
    expect(job?.message.payload).toEqual({ limit: 10 });
    // once a day
    expect((await post(owner.token, { userId: other.userId })).body).toEqual({ ok: true, queued: false });
  });
});
