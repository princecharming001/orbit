/**
 * Work that carries on behind the answer (`background: true`, `_shared/behind.ts`): the press is answered as soon as
 * it is recorded, the slow part runs after, nothing is lost when the isolate dies in between, and nothing goes twice.
 *
 * Gmail is a fake answered by URL; nothing here reaches the network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveAndSend, BEHIND_JOB_SEC, sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import {
  addPerson,
  agentConfig,
  api,
  fakeNet,
  jsonRes,
  type NetCall,
  signedInUser,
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
