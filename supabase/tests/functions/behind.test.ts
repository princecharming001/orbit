/**
 * Work that carries on behind the answer (`background: true`, `_shared/behind.ts`): the press is answered as soon as
 * it is recorded, the slow part runs after, nothing is lost when the isolate dies in between, and nothing goes twice.
 *
 * Gmail is a fake answered by URL; nothing here reaches the network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTION_KINDS } from '../../functions/_shared/actionKinds.ts';
import { STALE_MS, settleAction } from '../../functions/_shared/actions.ts';
import { approveAndSend, BEHIND_JOB_SEC, sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { connectSourced } from '../../functions/_shared/sourcing/connect.ts';
import {
  addPerson,
  agentConfig,
  api,
  fakeNet,
  jsonRes,
  type NetCall,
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

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** A net whose Gmail send waits until `open()`: the answer to a press must not wait for it. */
function slowGmail(status = 200) {
  let open: () => void = () => {};
  const gate = new Promise<void>((ok) => {
    open = ok;
  });
  const net = fakeNet(async (c: NetCall) => {
    if (c.url === GMAIL_SEND) {
      await gate;
      return status === 200 ? jsonRes(200, { id: 'gm-1', threadId: 'gt-1' }) : jsonRes(status, {});
    }
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?'))
      return jsonRes(200, { messages: [] });
    return jsonRes(404, {});
  });
  return { net, open: () => open() };
}
const sends = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url === GMAIL_SEND);

/** Runs what the routes hand to the runtime the way it does: after the answer, and waited for only by `settled`. */
function runtime() {
  const work: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => {
      work.push(p);
    },
    settled: () => Promise.all(work),
  };
}

async function emailDraft(net: ReturnType<typeof fakeNet>, over: Parameters<typeof api>[2] = {}) {
  const call = api(t, net, { env: {}, ...over });
  const { userId, token } = await signedInUser(t);
  const p = await addPerson(t, userId, { name: 'Bea Behind', email: `bea-${Math.random()}@example.com` });
  const c = await call<{ draft: { id: string; body: string } }>('/drafts/compose', token, {
    personId: p,
    kind: 'first_touch',
    channel: 'gmail',
  });
  return { call, userId, token, personId: p, id: c.body.draft.id, body: c.body.draft.body };
}
const statusOf = async (id: string) =>
  (
    await t.db.sql<{ status: string; body: string }>`
    select status, body from orbit.drafts where id = ${id}::uuid`
  )[0]!;
const jobsFor = async (id: string) =>
  await t.db.sql<{ message: { dedupeKey: string }; wait: number }>`
    select message, extract(epoch from vt - now())::float8 as wait from pgmq.q_orbit_send
     where message->'payload'->>'draftId' = ${id}`;

describe('POST /drafts/approve with background', () => {
  it('answers before Gmail does, with the approval recorded, and sends once behind it', async () => {
    const g = slowGmail();
    const rt = runtime();
    const { call, token, id, body } = await emailDraft(g.net, { waitUntil: rt.waitUntil });
    const words = `${body}\n\nOne more line.`;
    const r = await call<{ draft: { status: string; body: string }; pending?: boolean }>(
      '/drafts/approve',
      token,
      { draftId: id, body: words, background: true },
    );
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ draft: { status: 'approved', body: words }, pending: true });
    // the approval is of the words as they were left, and a job stands by in case the isolate dies
    const audit = await t.db.sql`
      select 1 from orbit.audit_log where target_id = ${id} and action = 'draft.approve' and actor = 'user'`;
    expect(audit).toHaveLength(1);
    const jobs = await jobsFor(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.wait).toBeGreaterThan(BEHIND_JOB_SEC - 20);
    g.open();
    await rt.settled();
    expect((await statusOf(id)).status).toBe('sent');
    // the job that stood by finds nothing left to do
    const again = await sendDraft(makeServices(agentConfig(g.net, {}), { db: t.db }), id);
    expect(again).toEqual({ status: 'skipped', reason: 'not_claimed' });
    expect(sends(g.net)).toHaveLength(1);
    expect(await t.db.sql`select 1 from orbit.draft_edits where draft_id = ${id}::uuid`).toHaveLength(1);
  });

  it('an isolate that dies before the send leaves it to the job, which sends it', async () => {
    const g = slowGmail();
    g.open();
    const { userId, id } = await emailDraft(g.net);
    const s = makeServices(agentConfig(g.net, {}), { db: t.db });
    // the runtime took the work and died: nothing behind the answer ever ran
    const dead = { ...s, fetch: () => new Promise<Response>(() => {}) };
    const r = await approveAndSend(dead, userId, { draftId: id }, () => {});
    expect(r.pending).toBe(true);
    // the claim may or may not have been made before it died; here it was not
    await t.db.sql`update orbit.drafts set status = 'approved' where id = ${id}::uuid`;
    expect((await jobsFor(id)).length).toBe(1);
    expect((await sendDraft(s, id)).status).toBe('sent');
    expect(sends(g.net)).toHaveLength(1);
  });

  it('a busy provider leaves it approved, for the queue to try again', async () => {
    const g = slowGmail(503);
    g.open();
    const rt = runtime();
    const { call, token, id } = await emailDraft(g.net, { waitUntil: rt.waitUntil });
    const r = await call<{ pending?: boolean }>('/drafts/approve', token, { draftId: id, background: true });
    expect(r.body.pending).toBe(true);
    await rt.settled();
    expect((await statusOf(id)).status).toBe('approved');
    expect((await jobsFor(id)).map((j) => j.message.dedupeKey.split(':')[2]).sort()).toEqual([
      'behind',
      'retry',
    ]);
  });

  it('a refusal comes at once, with the words kept, and nothing is recorded or sent', async () => {
    const g = slowGmail();
    g.open();
    const rt = runtime();
    const { call, token, id, personId } = await emailDraft(g.net, { waitUntil: rt.waitUntil });
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${personId}::uuid`;
    const r = await call<{ error: { code: string } }>('/drafts/approve', token, {
      draftId: id,
      body: 'Hi Bea, my own words.',
      background: true,
    });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('do_not_contact');
    await rt.settled();
    expect(await statusOf(id)).toEqual({ status: 'draft', body: 'Hi Bea, my own words.' });
    expect(await jobsFor(id)).toHaveLength(0);
    expect(sends(g.net)).toHaveLength(0);
  });

  it('one with an undo window waits for it as before, and is not pending', async () => {
    const g = slowGmail();
    const rt = runtime();
    const { call, token, id } = await emailDraft(g.net, { waitUntil: rt.waitUntil });
    const r = await call<{ draft: { status: string }; pending?: boolean }>('/drafts/approve', token, {
      draftId: id,
      undoSec: 30,
      background: true,
    });
    expect(r.body.draft.status).toBe('approved');
    expect(r.body.pending).toBeUndefined();
    await rt.settled();
    expect(sends(g.net)).toHaveLength(0);
    const cancelled = await call<{ draft: { status: string } }>('/drafts/cancel', token, { draftId: id });
    expect(cancelled.body.draft.status).toBe('cancelled');
  });
});

/** A net whose LinkedIn answers wait until `open()`. */
function slowLinkedIn(answer: (c: NetCall) => Response = () => jsonRes(201, { invitation_id: 'inv-1' })) {
  let open: () => void = () => {};
  const gate = new Promise<void>((ok) => {
    open = ok;
  });
  const net = fakeNet((c: NetCall) => (c.url.startsWith(UNIPILE) ? gate.then(() => answer(c)) : undefined));
  return { net, open: () => open() };
}
const UNIPILE_ENV = { unipileKey: 'unipile-placeholder', unipileBase: UNIPILE };
const invites = (net: ReturnType<typeof fakeNet>) =>
  net.calls.filter((c) => c.url.endsWith('/api/v1/users/invite'));

async function linkedinStudent() {
  const u = await signedInUser(t);
  await t.db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${u.userId}::uuid, 'linkedin', ${`acc-${u.userId.slice(0, 8)}`}, 'active')`;
  const slug = `cara-${u.userId.slice(0, 8)}`;
  const personId = await addPerson(t, u.userId, {
    name: 'Cara Connect',
    linkedinUrl: `https://www.linkedin.com/in/${slug}`,
    memberId: `ACo${u.userId.slice(0, 8)}`,
  });
  return { ...u, personId };
}
const markersOf = (userId: string) =>
  t.db.sql<{ status: string }>`select status from orbit.linkedin_connects where user_id = ${userId}::uuid`;
const noticesOf = (userId: string) =>
  t.db.sql<{ title: string; body: string; link: string }>`
    select title, body, link from orbit.notifications where user_id = ${userId}::uuid`;
const actionJobs = (id: string) =>
  t.db.sql`select 1 from pgmq.q_orbit_cadence where message->'payload'->>'id' = ${id}`;

type Pending = { pending?: boolean; jobId?: string; sent?: boolean; code?: string; ok?: boolean };
type Result = { status: string; result?: Record<string, unknown>; error?: { code: string } };

describe('POST /source/connect with background', () => {
  it('answers before LinkedIn does, sends one request behind it, and /actions/result says it went', async () => {
    const li = slowLinkedIn();
    const rt = runtime();
    const call = api(t, li.net, { env: UNIPILE_ENV, waitUntil: rt.waitUntil });
    const { userId, token, personId } = await linkedinStudent();
    const r = await call<Pending>('/source/connect', token, { personId, background: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sent: false, pending: true });
    expect(await markersOf(userId)).toEqual([{ status: 'sending' }]);
    expect(await actionJobs(r.body.jobId!)).toHaveLength(1);
    // a second press while it goes asks LinkedIn nothing
    const twice = await call<Pending>('/source/connect', token, { personId, background: true });
    expect(twice.body.pending).toBeUndefined();
    expect(twice.body.sent).toBe(false);
    const ask = () => call<Result>('/actions/result', token, { jobId: r.body.jobId });
    expect((await ask()).body).toEqual({ status: 'pending' });
    li.open();
    await rt.settled();
    expect((await ask()).body).toMatchObject({ status: 'done', result: { sent: true } });
    expect(await markersOf(userId)).toEqual([{ status: 'sent' }]);
    // the job that stood by does nothing more, and there is nothing to tell
    const s = makeServices(agentConfig(li.net, UNIPILE_ENV), { db: t.db });
    expect(await settleAction(s, userId, r.body.jobId!, ACTION_KINDS)).toBeUndefined();
    expect(invites(li.net)).toHaveLength(1);
    expect(await noticesOf(userId)).toEqual([]);
    // somebody else's id is not theirs to read
    const other = await signedInUser(t);
    expect((await call('/actions/result', other.token, { jobId: r.body.jobId })).status).toBe(404);
  });

  it('what Orbit refuses by itself comes back at once, with no job', async () => {
    const li = slowLinkedIn();
    const call = api(t, li.net, { env: UNIPILE_ENV, waitUntil: runtime().waitUntil });
    const { userId, token, personId } = await linkedinStudent();
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${personId}::uuid`;
    const r = await call<Pending>('/source/connect', token, { personId, background: true });
    expect(r.body.sent).toBe(false);
    expect(r.body.code).toBe('do_not_contact');
    expect(r.body.pending).toBeUndefined();
    expect(await markersOf(userId)).toEqual([]);
    expect(li.net.calls).toHaveLength(0);
  });

  it('an isolate that died before asking LinkedIn leaves it to the job, which sends it once', async () => {
    const li = slowLinkedIn();
    li.open();
    const { userId, personId } = await linkedinStudent();
    const s = makeServices(agentConfig(li.net, UNIPILE_ENV), { db: t.db });
    const r = await connectSourced({ ...s, fetch: li.net.fetch }, userId, { personId }, () => {});
    expect(r.pending).toBe(true);
    // the work was handed over and never ran: put the row back to where it stood when the isolate died
    await new Promise((ok) => setTimeout(ok, 50));
    await t.db.sql`
      update orbit.research_cache set response = response - 'result' - 'startedAt' || '{"status":"pending"}'::jsonb
       where key = ${`action:${r.jobId}`}`;
    await t.db.sql`
      update orbit.linkedin_connects set status = 'sending', invitation_id = null where user_id = ${userId}::uuid`;
    const before = invites(li.net).length;
    expect(await settleAction(s, userId, r.jobId!, ACTION_KINDS)).toBeUndefined();
    expect(invites(li.net).length - before).toBe(1);
    expect(await markersOf(userId)).toEqual([{ status: 'sent' }]);
    await settleAction(s, userId, r.jobId!, ACTION_KINDS);
    expect(invites(li.net).length - before).toBe(1);
  });

  it('one that died in the middle is never sent a second time: the student is told to look', async () => {
    const li = slowLinkedIn();
    const { userId, personId } = await linkedinStudent();
    const s = makeServices(agentConfig(li.net, UNIPILE_ENV), { db: t.db });
    const r = await connectSourced(s, userId, { personId }, () => {});
    await expect.poll(() => invites(li.net).length).toBe(1);
    // still inside its time: the job looks again later and does nothing now
    expect(await settleAction(s, userId, r.jobId!, ACTION_KINDS)).toBeGreaterThan(0);
    const later = makeServices(agentConfig(li.net, UNIPILE_ENV), {
      db: t.db,
      now: () => new Date(Date.now() + STALE_MS + 60_000),
    });
    expect(await settleAction(later, userId, r.jobId!, ACTION_KINDS)).toBeUndefined();
    expect(invites(li.net)).toHaveLength(1);
    // the marker stays, so a later click asks LinkedIn nothing either
    expect(await markersOf(userId)).toEqual([{ status: 'sending' }]);
    const told = await noticesOf(userId);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      title: 'Check your request to Cara Connect on LinkedIn',
      link: `/people/${personId}`,
    });
    li.open();
  });

  it('a failure nobody collected becomes one notice; one a tab collected does not', async () => {
    for (const collected of [false, true]) {
      const li = slowLinkedIn(() => jsonRes(422, { type: 'errors/cannot_resend_yet' }));
      li.open();
      const rt = runtime();
      const call = api(t, li.net, { env: UNIPILE_ENV, waitUntil: rt.waitUntil });
      const { userId, token, personId } = await linkedinStudent();
      const r = await call<Pending>('/source/connect', token, { personId, background: true });
      await rt.settled();
      if (collected) {
        const got = await call<Result>('/actions/result', token, { jobId: r.body.jobId });
        expect(got.body).toMatchObject({ status: 'done', result: { sent: false } });
      }
      const s = makeServices(agentConfig(li.net, UNIPILE_ENV), { db: t.db });
      await settleAction(s, userId, r.body.jobId!, ACTION_KINDS);
      await settleAction(s, userId, r.body.jobId!, ACTION_KINDS);
      expect(await noticesOf(userId)).toHaveLength(collected ? 0 : 1);
    }
  });
});

describe('the other slow presses with background', () => {
  it('/source/search answers at once with the id its people are stored under', async () => {
    const rt = runtime();
    const call = api(t, fakeNet(), { env: {}, waitUntil: rt.waitUntil });
    const { token } = await signedInUser(t);
    const r = await call<Pending & { batchId: string; results: unknown[] }>('/source/search', token, {
      purpose: 'advice',
      query: 'product managers',
      background: true,
    });
    expect(r.body).toMatchObject({ pending: true, results: [], batchId: r.body.jobId });
    await rt.settled();
    const got = await call<Result>('/actions/result', token, { jobId: r.body.jobId });
    expect(got.body).toMatchObject({ status: 'done', result: { batchId: r.body.jobId } });
  });

  it('/warmups/go says at once why there is none when Orbit knows, and else starts it behind', async () => {
    const rt = runtime();
    const li = slowLinkedIn((c) =>
      c.url.includes('/posts') ? jsonRes(200, { object: 'PostList', items: [] }) : jsonRes(404, {}),
    );
    const call = api(t, li.net, { env: UNIPILE_ENV, waitUntil: rt.waitUntil });
    const { token, personId } = await linkedinStudent();
    const none = await signedInUser(t);
    const alone = await addPerson(t, none.userId, { name: 'Nora None' });
    const no = await call<Pending>('/warmups/go', none.token, { personId: alone, background: true });
    expect(no.body.ok).toBe(false);
    expect(no.body.pending).toBeUndefined();
    const r = await call<Pending>('/warmups/go', token, { personId, background: true });
    // with the switch off in core there is nothing to start, and that is said at once
    if (r.body.ok) {
      expect(r.body).toMatchObject({ ok: true, pending: true });
      li.open();
      await rt.settled();
      const got = await call<Result>('/actions/result', token, { jobId: r.body.jobId });
      expect(got.body).toMatchObject({ status: 'done', result: { ok: true } });
    } else expect(r.body.pending).toBeUndefined();
  });
});
