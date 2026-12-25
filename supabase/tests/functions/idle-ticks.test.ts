/**
 * The timers that ask before they queue (migration 20270127_orbit_idle_ticks): the Comments tick and the hourly
 * outcomes roll queue a job only when the job would find something to do. Each case here asks the cron's question and
 * the job's own question of the same rows, so the two cannot drift apart: a number changed in one place
 * (LOOK_EVERY_MS, QUIET_DAYS) and not the other fails here.
 */
import { QUIET_DAYS } from '@orbit/core/pipeline/cadence';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LOOK_EVERY_MS, runCommentsTick } from '../../functions/_shared/comments/tick.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { rollOutcomes } from '../../functions/orbit-worker/handlers/funnel.ts';
import { clearQueues } from '../helpers/ingest.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
  await t.pg.exec('delete from orbit.users;');
});

const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const waiting = async (queue: string, kind: string) =>
  (
    await t.db.query<{ n: number }>(
      `select count(*)::int as n from pgmq.q_${queue} where message->>'kind' = '${kind}'`,
    )
  )[0]!.n;

describe('orbit.enqueue_comments_tick', () => {
  const cron = async () =>
    (await t.db.sql<{ id: string | null }>`select orbit.enqueue_comments_tick() as id`)[0]!.id !== null;
  /** What the job itself would do with the same rows, a moment later (nothing is left in the queue). */
  const job = async () => {
    const r = await runCommentsTick(t.db, sqlQueue(t.db), new Date());
    await clearQueues(t);
    return r;
  };
  const settings = async (o: { looked?: Date | null; paused?: boolean; mode?: 'review' | 'auto' } = {}) => {
    const u = await makeUser(t.db);
    await t.db.sql`
      insert into orbit.comment_settings (user_id, mode, paused, last_sourced_at)
      values (${u}::uuid, ${o.mode ?? 'review'}, ${o.paused ?? false}, ${o.looked ?? null}::timestamptz)`;
    return u;
  };
  const draft = async (u: string, o: { due: Date | null; attempts?: number; status?: string }) =>
    t.db.sql`
      insert into orbit.comment_posts (user_id, post_id, status, draft, due_at, attempts)
      values (${u}::uuid, ${`post-${Math.random()}`}, ${o.status ?? 'ready'}, 'Congrats on the role.',
              ${o.due}::timestamptz, ${o.attempts ?? 0})`;

  it('queues nothing while nobody has Comments set up', async () => {
    await makeUser(t.db);
    expect(await cron()).toBe(false);
    expect(await waiting('orbit_score', 'comments.tick')).toBe(0);
    expect(await job()).toEqual({ looks: 0, posts: 0 });
  });

  it('queues nothing between looks, and one tick when a look is due', async () => {
    const u = await settings({ looked: ago(LOOK_EVERY_MS - 5 * MIN) });
    expect(await cron()).toBe(false);
    expect(await waiting('orbit_score', 'comments.tick')).toBe(0);
    expect(await job()).toEqual({ looks: 0, posts: 0 });
    await t.db.sql`
      update orbit.comment_settings set last_sourced_at = ${ago(LOOK_EVERY_MS + MIN)}::timestamptz
       where user_id = ${u}::uuid`;
    expect(await cron()).toBe(true);
    expect(await waiting('orbit_score', 'comments.tick')).toBe(1);
    // the same minute's second call is the queue's duplicate, as before
    expect(await cron()).toBe(false);
    expect(await job()).toEqual({ looks: 1, posts: 0 });
  });

  it('queues the first look of a student who just set Comments up', async () => {
    await settings({ looked: null });
    expect(await cron()).toBe(true);
    expect(await job()).toEqual({ looks: 1, posts: 0 });
  });

  it('leaves a paused student and a deleted account alone', async () => {
    await settings({ looked: ago(2 * LOOK_EVERY_MS), paused: true });
    const gone = await settings({ looked: null });
    await t.db.sql`update orbit.users set deleted_at = now() where id = ${gone}::uuid`;
    expect(await cron()).toBe(false);
    expect(await job()).toEqual({ looks: 0, posts: 0 });
  });

  it('queues a tick when an auto draft is due, and not for a draft that waits for the student or for later', async () => {
    const review = await settings({ looked: ago(MIN), mode: 'review' });
    await draft(review, { due: ago(MIN) });
    const auto = await settings({ looked: ago(MIN), mode: 'auto' });
    await draft(auto, { due: new Date(Date.now() + 60 * MIN) });
    await draft(auto, { due: null });
    await draft(auto, { due: ago(MIN), status: 'posted' });
    expect(await cron()).toBe(false);
    expect(await job()).toEqual({ looks: 0, posts: 0 });
    await draft(auto, { due: ago(MIN) });
    expect(await cron()).toBe(true);
    expect(await job()).toEqual({ looks: 0, posts: 1 });
  });

  it('may say yes for a draft the job then leaves (out of attempts), never no for one it would post', async () => {
    const auto = await settings({ looked: ago(MIN), mode: 'auto' });
    await draft(auto, { due: ago(MIN), attempts: 9 });
    expect(await job()).toEqual({ looks: 0, posts: 0 });
    expect(await cron()).toBe(true);
  });
});

describe('orbit.enqueue_outcomes', () => {
  const cron = async () => (await t.db.sql<{ n: number }>`select orbit.enqueue_outcomes() as n`)[0]!.n;
  const sent = async (o: { at: Date; kind?: string; replied?: boolean; outcome?: string | null }) => {
    const u = await makeUser(t.db);
    const [p] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm)
      values (${u}::uuid, 'Quiet Person', 'quiet person') returning id`;
    const [d] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at, replied_at, outcome)
      values (${u}::uuid, ${p!.id}::uuid, 'gmail', ${o.kind ?? 'first_touch'}, 'hello', 'sent', ${o.at}::timestamptz,
              ${o.replied ? new Date() : null}::timestamptz, ${o.outcome ?? null})
      returning id`;
    return d!.id;
  };

  it('queues nothing while no sent message has gone quiet', async () => {
    expect(await cron()).toBe(0);
    await sent({ at: ago(QUIET_DAYS * DAY - 60 * MIN) });
    await sent({ at: ago(30 * DAY), replied: true, outcome: 'replied' });
    await sent({ at: ago(30 * DAY), outcome: 'silent' });
    await sent({ at: ago(30 * DAY), kind: 'forwardable_blurb' });
    expect(await cron()).toBe(0);
    expect(await waiting('orbit_cadence', 'outcomes.roll')).toBe(0);
    expect(await rollOutcomes(t.db, new Date())).toBe(0);
  });

  it('queues the roll once a message has waited QUIET_DAYS, and is quiet again when the roll has marked it', async () => {
    const id = await sent({ at: ago(QUIET_DAYS * DAY + MIN) });
    expect(await cron()).toBe(1);
    expect(await waiting('orbit_cadence', 'outcomes.roll')).toBe(1);
    expect(await rollOutcomes(t.db, new Date())).toBe(1);
    const [d] = await t.db.sql<{ outcome: string }>`select outcome from orbit.drafts where id = ${id}::uuid`;
    expect(d!.outcome).toBe('silent');
    await clearQueues(t);
    expect(await cron()).toBe(0);
    expect(await waiting('orbit_cadence', 'outcomes.roll')).toBe(0);
  });
});

describe('the schedules', () => {
  it('are the ones there were: every 15 minutes and every hour, with no argument', async () => {
    const jobs = await t.db.sql<{ jobname: string; schedule: string; command: string }>`
      select jobname, schedule, command from cron.job where jobname in ('orbit-comments', 'orbit-outcomes')
       order by jobname`;
    expect(jobs).toEqual([
      {
        jobname: 'orbit-comments',
        schedule: '*/15 * * * *',
        command: 'select orbit.enqueue_comments_tick()',
      },
      { jobname: 'orbit-outcomes', schedule: '37 * * * *', command: 'select orbit.enqueue_outcomes()' },
    ]);
  });
});
