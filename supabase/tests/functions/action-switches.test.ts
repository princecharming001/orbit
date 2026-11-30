/**
 * The owner's stop buttons for what Orbit does to the outside world (launch audit item 4): four rows of
 * orbit_private.provider_switches (20261217_orbit_action_switches.sql), read through `actionOn`, flipped by the owner
 * from PUT /admin/switches/:name with no deploy. One test per gate: every send (`sends`), what Orbit sends on its own
 * (`auto_sends`, at send time and at each place Orbit approves a draft itself), and new accounts (`signups`). The
 * warm-up gate (`warmups`) is tested beside the warm-up's own fakes in warmup-auto.test.ts. Gmail, Unipile, Google and
 * Claude are fakes: nothing here reaches a provider.
 */
import { messageHash } from '@orbit/core/safety/rules';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HOLD_REASONS } from '../../functions/_shared/autopilot/autopilot.ts';
import { runAutopilotPlan } from '../../functions/_shared/autopilot/plan.ts';
import { runCadence } from '../../functions/_shared/cadence/cadence.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { maybeAutoReply } from '../../functions/_shared/replies/replies.ts';
import { resumePausedSends, sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import {
  ACTION_SWITCHES,
  ACTION_TTL_MS,
  actionOn,
  actionsOff,
  forgetSwitches,
  SENDS_PAUSED_TEXT,
  SIGNUPS_CLOSED_TEXT,
  SWITCH_RECHECK_SEC,
} from '../../functions/_shared/switches.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { SignupsClosed, upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import { defaultHandlers, runTick } from '../../functions/orbit-worker/worker.ts';
import {
  APP,
  addPerson,
  addThread,
  agentConfig,
  anthropic,
  api,
  BASE,
  DAY,
  fakeNet,
  jsonRes,
  type NetCall,
  SECRET,
  signedInUser,
  UNIPILE,
} from '../helpers/agents.ts';
import { CLIENT_ID, type FakeGoogle, fakeGoogle, recordingFetch } from '../helpers/google.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
let g: FakeGoogle;
beforeAll(async () => {
  t = await freshDb();
  g = await fakeGoogle();
});
afterAll(async () => {
  await t.pg.close();
});
// every test starts as Orbit ships: all four on, nothing cached, nothing queued
beforeEach(async () => {
  await t.db.sql`update orbit_private.provider_switches set enabled = true`;
  forgetSwitches(t.db);
  await t.pg.exec('delete from pgmq.q_orbit_send; delete from pgmq.a_orbit_send;');
});

/** Flip one switch the way the owner's route does, and drop this handle's cached copy. */
const flip = async (name: string, on: boolean) => {
  await t.db.sql`select public.orbit_provider_switch_set(${name}, ${on}, null::text)`;
  forgetSwitches(t.db);
};

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
function providers() {
  let n = 0;
  return (c: NetCall) => {
    if (c.url === GMAIL_SEND) {
      n++;
      return jsonRes(200, { id: `gm-${n}`, threadId: `gt-${n}` });
    }
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/threads/'))
      return jsonRes(200, { messages: [{ id: 'x', labelIds: ['SENT'], internalDate: String(Date.now()) }] });
    if (c.url.startsWith(`${UNIPILE}/api/v1/chats`))
      return jsonRes(201, { object: 'MessageSent', message_id: 'li-msg-1', chat_id: 'chat-new' });
    return undefined;
  };
}
const gmailSends = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url === GMAIL_SEND);
const unipileCalls = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url.startsWith(UNIPILE));

const BODY =
  'Hi Jane,\n\nI am a junior at Stanford and read your note on the Northwind data team. Would you have twenty minutes for a call next week?\n\nBest,\nSam';

async function emailDraft(userId: string, personId: string) {
  const [d] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status, generated_by)
    values (${userId}::uuid, ${personId}::uuid, 'gmail', 'thank_you', 'Thank you', ${BODY}, 'draft', 'template')
    returning id`;
  return d!.id;
}
const draftRow = async (id: string) =>
  (
    await t.db.sql<{ status: string; error: string | null; send_at: Date | null }>`
      select status, error, send_at from orbit.drafts where id = ${id}::uuid`
  )[0]!;
const sendJobs = async (draftId: string) =>
  (
    await t.db.sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_orbit_send where message->'payload'->>'draftId' = ${draftId}`
  )[0]!.n;
const holds = async (draftId: string) =>
  (
    await t.db.sql<{ reason: string }>`
      select details->>'reason' as reason from orbit.audit_log
       where target_id = ${draftId} and action = 'draft.hold' order by id`
  ).map((r) => r.reason);

/** What the owner's switch routes answer: the list, or the flip's result. */
interface AdminBody {
  switches: { name: string; on: boolean; held: number }[];
  ok?: boolean;
  resumed?: number;
}

/** The API with an owner, called with any method (the admin routes are GET and PUT). */
function ownerApi(ownerId: string | undefined, net = fakeNet()) {
  const handler = makeApiHandler({
    env: {
      googleClientId: CLIENT_ID,
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: APP,
      ownerId,
    },
    db: t.db,
    fetch: net.fetch,
    take: memoryTake(),
    agent: agentConfig(net, {}),
  });
  return (method: string, path: string, token: string, body?: unknown) =>
    handler(
      new Request(`${BASE}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    ).then(async (r) => ({ status: r.status, body: (await r.json()) as AdminBody }));
}

describe('the switches themselves', () => {
  it('ship as four rows that are on, read with the provider switches and kept half a minute', async () => {
    const rows = await t.db.sql<{ provider: string; enabled: boolean }>`
      select provider, enabled from orbit_private.provider_switches
       where provider = any(${[...ACTION_SWITCHES]}::text[]) order by provider`;
    expect(rows).toEqual([
      { provider: 'auto_sends', enabled: true },
      { provider: 'sends', enabled: true },
      { provider: 'signups', enabled: true },
      { provider: 'warmups', enabled: true },
    ]);
    for (const name of ACTION_SWITCHES) expect(await actionOn(t.db, name)).toBe(true);

    // the setter says how the switch stood, and takes no name that is not a switch name
    const [was] = await t.db.sql<{ was: boolean }>`
      select public.orbit_provider_switch_set('warmups', false, 'test') as was`;
    expect(was!.was).toBe(true);
    await expect(
      t.db.sql`select public.orbit_provider_switch_set('Robert; drop', false, null::text)`,
    ).rejects.toThrow(/not a switch name/);

    // the cached copy holds for ACTION_TTL_MS, then the flip is seen with no deploy
    let clock = 1_000_000;
    forgetSwitches(t.db);
    await t.db.sql`update orbit_private.provider_switches set enabled = true where provider = 'warmups'`;
    expect(await actionOn(t.db, 'warmups', () => clock)).toBe(true);
    await t.db.sql`update orbit_private.provider_switches set enabled = false where provider = 'warmups'`;
    clock += ACTION_TTL_MS - 1;
    expect(await actionOn(t.db, 'warmups', () => clock)).toBe(true);
    clock += 2;
    expect(await actionOn(t.db, 'warmups', () => clock)).toBe(false);
    // a provider switch that is off is not mistaken for a stop button, and the other three stay on
    expect([...(await actionsOff(t.db, () => clock))]).toEqual(['warmups']);
    expect(await actionOn(t.db, 'sends', () => clock)).toBe(true);
  });

  it('stay on when the switches cannot be read', async () => {
    const broken = { sql: () => Promise.reject(new Error('down')) } as never;
    expect(await actionOn(broken, 'sends')).toBe(true);
    expect(await actionOn(broken, 'signups')).toBe(true);
  });

  it('are the owner’s alone: GET lists them, PUT flips one and is written to the audit log', async () => {
    const owner = await signedInUser(t);
    const other = await signedInUser(t);
    const call = ownerApi(owner.userId);
    expect((await call('GET', '/admin/switches', other.token)).status).toBe(403);
    expect((await call('PUT', '/admin/switches/sends', other.token, { on: false })).status).toBe(403);
    expect(await actionOn(t.db, 'sends')).toBe(true);

    const list = await call('GET', '/admin/switches', owner.token);
    expect(list.status).toBe(200);
    expect(list.body.switches).toEqual([
      { name: 'sends', on: true, held: 0 },
      { name: 'auto_sends', on: true, held: 0 },
      { name: 'warmups', on: true, held: 0 },
      { name: 'signups', on: true, held: 0 },
    ]);
    expect((await call('PUT', '/admin/switches/nope', owner.token, { on: false })).status).toBe(404);
    expect((await call('PUT', '/admin/switches/sends', owner.token, { on: 'no' })).status).toBe(400);
    // a provider's switch is not flipped from here
    expect((await call('PUT', '/admin/switches/anthropic', owner.token, { on: false })).status).toBe(404);

    const off = await call('PUT', '/admin/switches/warmups', owner.token, { on: false });
    expect(off).toEqual({ status: 200, body: { ok: true, resumed: 0 } });
    // in effect for this server at once (its cached copy is dropped)
    expect(await actionOn(t.db, 'warmups')).toBe(false);
    const after = await call('GET', '/admin/switches', owner.token);
    expect(after.body.switches.find((s: { name: string }) => s.name === 'warmups')).toMatchObject({
      on: false,
    });
    const audit = await t.db.sql<{ action: string; target_id: string; details: Record<string, unknown> }>`
      select action, target_id, details from orbit.audit_log
       where user_id = ${owner.userId}::uuid and action like 'switch.%' order by id`;
    expect(audit).toEqual([
      { action: 'switch.off', target_id: 'warmups', details: { on: false, was: true } },
    ]);
  });
});

describe('sends: every message Orbit sends', () => {
  it('an email approved while it is off stays approved and queued, is sent once when it is on again, and never twice', async () => {
    const net = fakeNet(providers());
    const call = api(t, net, { env: {} });
    const owner = await signedInUser(t);
    const { userId, token } = owner;
    const jane = await addPerson(t, userId, { name: 'Jane Doe', email: 'jane@northwind.example' });
    const id = await emailDraft(userId, jane);

    await flip('sends', false);
    const a = await call<{ draft: { status: string; error: string | null } }>('/drafts/approve', token, {
      draftId: id,
      sendAt: new Date().toISOString(),
    });
    expect(a.status).toBe(200);
    // the student's tap is kept: approved, with the reason, and a job to look again
    expect(a.body.draft).toMatchObject({ status: 'approved', error: 'sends_paused' });
    expect(HOLD_REASONS[a.body.draft.error!]).toBe(SENDS_PAUSED_TEXT);
    expect(gmailSends(net)).toHaveLength(0);
    expect(await sendJobs(id)).toBe(1);
    const first = await draftRow(id);
    expect(new Date(first.send_at!).getTime()).toBeGreaterThan(Date.now() + (SWITCH_RECHECK_SEC - 30) * 1000);

    // the look a few minutes later, still off: held again, nothing sent, one audit row for the whole pause
    const later = () => new Date(Date.now() + (SWITCH_RECHECK_SEC + 60) * 1000);
    const s = makeServices(agentConfig(net, {}), { db: t.db, now: later });
    expect(await sendDraft(s, id)).toEqual({ status: 'held', reason: 'sends_paused' });
    expect(await sendDraft(s, id)).toMatchObject({ status: 'skipped' });
    expect(gmailSends(net)).toHaveLength(0);
    expect((await draftRow(id)).status).toBe('approved');
    expect(await holds(id)).toEqual(['sends_paused']);
    // the worker finds nothing due while it is off
    await runTick({ db: t.db, handlers: defaultHandlers(agentConfig(net, {})) });
    expect(gmailSends(net)).toHaveLength(0);

    // the owner sees one message waiting, and turns sending back on: it is queued at once
    const admin = ownerApi(userId, net);
    const list = await admin('GET', '/admin/switches', token);
    expect(list.body.switches[0]).toEqual({ name: 'sends', on: false, held: 1 });
    const on = await admin('PUT', '/admin/switches/sends', token, { on: true });
    expect(on.body).toEqual({ ok: true, resumed: 1 });
    await runTick({ db: t.db, handlers: defaultHandlers(agentConfig(net, {})) });
    expect(gmailSends(net)).toHaveLength(1);
    expect(await draftRow(id)).toMatchObject({ status: 'sent', error: null });

    // the looks that were already queued, a second resume and another tick send nothing more
    expect(await resumePausedSends(t.db, sqlQueue(t.db), new Date())).toBe(0);
    expect(await sendDraft(s, id)).toMatchObject({ status: 'skipped' });
    await runTick({ db: t.db, handlers: defaultHandlers(agentConfig(net, {})) });
    expect(gmailSends(net)).toHaveLength(1);
  });

  it('a LinkedIn message, which goes only on a fresh tap, goes back to a draft with the reason, and nothing reaches LinkedIn', async () => {
    const net = fakeNet(providers());
    const call = api(t, net);
    const { userId, token } = await signedInUser(t);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${userId}::uuid, 'linkedin', 'acc-switch-1', 'active')`;
    const p = await addPerson(t, userId, {
      name: 'Priya Rao',
      linkedinUrl: 'https://www.linkedin.com/in/priya-rao-switch/',
      memberId: 'ACoAASwitch1',
    });
    const [d] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status, generated_by)
      values (${userId}::uuid, ${p}::uuid, 'linkedin', 'thank_you', 'Thank you for the call on Tuesday, Priya.',
              'draft', 'template') returning id`;
    await flip('sends', false);
    const a = await call<{ draft: { status: string; error: string | null } }>('/drafts/approve', token, {
      draftId: d!.id,
      confirm: true,
    });
    expect(a.status).toBe(200);
    expect(a.body.draft).toMatchObject({ status: 'draft', error: 'sends_paused_tap' });
    expect(HOLD_REASONS.sends_paused_tap).toMatch(/Your message is kept\. Send it again/);
    expect(unipileCalls(net)).toHaveLength(0);
    // back on: the student's next tap sends it
    await flip('sends', true);
    const b = await call<{ draft: { status: string } }>('/drafts/approve', token, {
      draftId: d!.id,
      confirm: true,
    });
    expect(b.body.draft.status).toBe('sent');
    expect(unipileCalls(net).filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('auto_sends: what Orbit sends on its own', () => {
  const CONFIRM_REPLY = {
    subject: null,
    body: 'Hi Maya,\n\nThat works for me. I will send a calendar invite for the time you picked, and I look forward to talking then.\n\nBest,\nSam',
    ask: { kind: 'none', text: '' },
    hooks: [],
  };
  const AT = new Date('2026-10-15T15:00:00Z'); // 11:00 in New York, a Thursday

  /** A two-way Gmail thread whose last message is a scheduling reply, and that message's id. */
  async function schedulingReply(userId: string) {
    const p = await addPerson(t, userId, {
      name: 'Maya Chen',
      email: `maya${Math.random()}@example.com`,
      score: 55,
      timezone: 'America/New_York',
    });
    const th = await addThread(t, userId, p, [
      { direction: 'out', at: '2026-10-12T15:00:00Z', body: 'Would you have time for a short call?' },
      {
        direction: 'in',
        at: '2026-10-13T15:00:00Z',
        body: 'Thursday at 2pm works for me.',
        replyClass: 'scheduling',
      },
    ]);
    return th.messageIds[th.messageIds.length - 1]!;
  }

  it('a send Orbit approved itself waits approved while it is off and goes when it is on again; a tap still sends', async () => {
    const claude = anthropic(() => CONFIRM_REPLY);
    const net = fakeNet(claude.answer, providers());
    const cfg = agentConfig(net);
    const { userId, token } = await signedInUser(t);
    await t.db.sql`update orbit.users set autonomy_level = 2 where id = ${userId}::uuid`;
    // on: Orbit approves the answer itself and queues it
    const ok = await maybeAutoReply(t.db, userId, await schedulingReply(userId), {
      config: cfg,
      now: () => AT,
    });
    expect(ok.action).toBe('auto_sent');
    if (ok.action !== 'auto_sent') return;
    expect((await draftRow(ok.draftId)).status).toBe('approved');

    // the owner turns automatic sends off before the job runs: it is held, approved, and nothing goes
    await flip('auto_sends', false);
    await runTick({ db: t.db, handlers: defaultHandlers(cfg), now: () => AT });
    expect(gmailSends(net)).toHaveLength(0);
    expect(await draftRow(ok.draftId)).toMatchObject({ status: 'approved', error: 'auto_sends_paused' });
    expect(await holds(ok.draftId)).toEqual(['auto_sends_paused']);

    // what the student sends by their own tap is not held by this switch
    const call = api(t, net, { env: {} });
    const jane = await addPerson(t, userId, { name: 'Jane Doe', email: `jane${Math.random()}@example.com` });
    const own = await emailDraft(userId, jane);
    const tap = await call<{ draft: { status: string } }>('/drafts/approve', token, {
      draftId: own,
      sendAt: new Date().toISOString(),
    });
    expect(tap.body.draft.status).toBe('sent');
    expect(gmailSends(net)).toHaveLength(1);

    // back on: the held send is queued at once and goes out once, as an automatic send
    await flip('auto_sends', true);
    const back = new Date(AT.getTime() + 10 * 60_000);
    expect(await resumePausedSends(t.db, sqlQueue(t.db), back)).toBe(1);
    await runTick({ db: t.db, handlers: defaultHandlers(cfg), now: () => back });
    expect(gmailSends(net)).toHaveLength(2);
    expect(await draftRow(ok.draftId)).toMatchObject({ status: 'sent', error: null });
    await runTick({ db: t.db, handlers: defaultHandlers(cfg), now: () => back });
    expect(gmailSends(net)).toHaveLength(2);
    const audit = await t.db.sql<{ action: string }>`
      select action from orbit.audit_log where target_id = ${ok.draftId} and action = 'draft.auto_sent'`;
    expect(audit).toHaveLength(1);
  });

  it('an automatic reply is not approved while it is off: the answer waits as a draft for the student', async () => {
    const claude = anthropic(() => CONFIRM_REPLY);
    const net = fakeNet(claude.answer, providers());
    const cfg = agentConfig(net);
    const { userId } = await signedInUser(t);
    await t.db.sql`update orbit.users set autonomy_level = 2 where id = ${userId}::uuid`;
    await flip('auto_sends', false);
    const held = await maybeAutoReply(t.db, userId, await schedulingReply(userId), {
      config: cfg,
      now: () => AT,
    });
    expect(held).toMatchObject({ action: 'drafted', reasons: ['paused by Orbit'] });
    if (held.action !== 'drafted') return;
    expect((await draftRow(held.draftId)).status).toBe('draft');
    expect(await sendJobs(held.draftId)).toBe(0);
    const approvals = await t.db.sql`
      select 1 from orbit.audit_log where target_id = ${held.draftId} and action = 'draft.auto_approve'`;
    expect(approvals).toHaveLength(0);
  });

  it('the trust ladder does not approve a follow-up while it is off, and does when it is on', async () => {
    const NOW = new Date('2026-10-14T15:00:00Z'); // a Wednesday
    const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    const net = fakeNet();
    const s = makeServices(agentConfig(net, {}), { db: t.db, now: () => NOW });
    let n = 0;
    const seed = async () => {
      const { userId } = await signedInUser(t, { settings: { auto_kinds: ['bump'] } });
      await t.db.sql`update orbit.users set autonomy_level = 1 where id = ${userId}::uuid`;
      const p = await addPerson(t, userId, {
        name: `Lee Switch${n++}`,
        email: `lee.switch${n}@example.com`,
        score: 70,
      });
      await addThread(t, userId, p, [
        { direction: 'out', at: ago(12 * DAY), body: 'Hi Lee, could we talk?' },
      ]);
      await t.db.sql`
        insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
        values (${userId}::uuid, ${p}::uuid, 'outreach_sent', ${ago(12 * DAY)}::timestamptz,
                ${{ lastOutboundAt: ago(12 * DAY), firstOutreachAt: ago(12 * DAY), bumpCount: 0, outreachChannel: 'email' }}::jsonb)`;
      return userId;
    };
    const statusOf = async (userId: string) =>
      (
        await t.db.sql<{ status: string }>`select status from orbit.drafts where user_id = ${userId}::uuid`
      )[0]!.status;

    await flip('auto_sends', false);
    const off = await seed();
    expect(await runCadence(s, off)).toMatchObject({ drafted: 1, approved: 0 });
    expect(await statusOf(off)).toBe('draft');

    await flip('auto_sends', true);
    const on = await seed();
    expect(await runCadence(s, on)).toMatchObject({ drafted: 1, approved: 1 });
    expect(await statusOf(on)).toBe('approved');
  });

  it('autopilot plans no first messages while it is off', async () => {
    const net = fakeNet();
    const s = makeServices(agentConfig(net, {}), { db: t.db, now: () => new Date('2026-10-14T15:00:00Z') });
    const { userId } = await signedInUser(t);
    await flip('auto_sends', false);
    expect(await runAutopilotPlan(s, userId)).toMatchObject({ reason: 'paused', queued: 0 });
    await flip('auto_sends', true);
    // on again the plan runs as before (this student has no goal on autopilot)
    expect(await runAutopilotPlan(s, userId)).toMatchObject({ reason: 'no_autopilot_goal' });
  });

  it('a draft Orbit approved itself is held at send time whatever queued it', async () => {
    const net = fakeNet(providers());
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Omar Haddad', email: `omar${Math.random()}@example.com` });
    const [d] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status, send_at, autonomy_level,
                                auto_rung, generated_by)
      values (${userId}::uuid, ${p}::uuid, 'gmail', 'bump', 'Following up', ${BODY}, 'approved', now(), 1, 'bump',
              'template') returning id`;
    await t.db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'agent', 'draft.auto_approve', 'drafts', ${d!.id},
              ${{ hash: messageHash({ channel: 'gmail', subject: 'Following up', body: BODY }) }}::jsonb)`;
    await flip('auto_sends', false);
    const s = makeServices(agentConfig(net, {}), { db: t.db });
    expect(await sendDraft(s, d!.id)).toEqual({ status: 'held', reason: 'auto_sends_paused' });
    expect(gmailSends(net)).toHaveLength(0);
    expect(await draftRow(d!.id)).toMatchObject({ status: 'approved', error: 'auto_sends_paused' });
    expect(await sendJobs(d!.id)).toBe(1);
  });
});

describe('signups: new accounts', () => {
  const newcomer = (n: string) => ({
    sub: `switch-${n}-${Math.random()}`,
    email: `switch.${n}.${Date.now()}@example.com`,
    name: 'New Person',
    scopes: ['openid'],
    refreshToken: 'refresh-placeholder',
  });

  it('refuses someone with no account and stores nothing; someone who has one still signs in', async () => {
    const known = newcomer('known');
    const id = await upsertGoogleUser(t.db, known);
    expect(id).toBeTruthy();

    await flip('signups', false);
    const fresh = newcomer('fresh');
    await expect(upsertGoogleUser(t.db, fresh)).rejects.toBeInstanceOf(SignupsClosed);
    expect(
      await t.db.sql`select 1 from orbit.users where google_sub = ${fresh.sub} or email = ${fresh.email}`,
    ).toHaveLength(0);
    // the same person as before signs in as always
    expect(await upsertGoogleUser(t.db, known)).toBe(id);

    await flip('signups', true);
    expect(await upsertGoogleUser(t.db, fresh)).toBeTruthy();
  });

  it('the sign-in comes back to the app with the sentence to show, and hands Google’s grant back', async () => {
    const rec = recordingFetch(async (c) => {
      if (c.url === 'https://oauth2.googleapis.com/token') {
        const form = new URLSearchParams(c.body);
        return jsonRes(200, {
          access_token: 'access-placeholder',
          expires_in: 3599,
          refresh_token: 'refresh-placeholder',
          scope: 'openid https://www.googleapis.com/auth/gmail.readonly',
          id_token: await g.idToken({
            sub: `sub-${form.get('code')}`,
            email: `${form.get('code')}@example.com`,
          }),
        });
      }
      return jsonRes(200, {});
    });
    const handler = makeApiHandler({
      env: {
        googleClientId: CLIENT_ID,
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
      },
      db: t.db,
      fetch: rec.fetch,
      jwks: g.jwks,
      take: memoryTake(),
    });
    const signIn = async (code: string) => {
      const start = await handler(
        new Request(`${BASE}/auth/google/start?redirect=${encodeURIComponent(APP)}`),
      );
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
      const cb = await handler(new Request(`${BASE}/auth/google/callback?code=${code}&state=${state}`));
      const to = new URL(cb.headers.get('location')!);
      return { to, fragment: new URLSearchParams(to.hash.slice(1)) };
    };

    // someone who signed up while sign-ups were open
    const before = await signIn('switchearly');
    expect(before.fragment.get('code')).toBeTruthy();

    await flip('signups', false);
    const refused = await signIn('switchlate');
    expect(`${refused.to.origin}${refused.to.pathname}`).toBe(`${APP}/auth/done`);
    expect(refused.fragment.get('code')).toBeNull();
    expect(refused.fragment.get('error')).toBe('signups_closed');
    expect(refused.fragment.get('message')).toBe(SIGNUPS_CLOSED_TEXT);
    expect(SIGNUPS_CLOSED_TEXT).toBe('Orbit is not taking new sign-ups right now.');
    expect(await t.db.sql`select 1 from orbit.users where email = 'switchlate@example.com'`).toHaveLength(0);
    // nothing of theirs was kept, so the access Google gave is revoked
    const revokes = rec.calls.filter((c) => c.url === 'https://oauth2.googleapis.com/revoke');
    expect(revokes).toHaveLength(1);
    expect(new URLSearchParams(revokes[0]!.body).get('token')).toBe('refresh-placeholder');

    // an existing student still gets a login code
    const again = await signIn('switchearly');
    expect(again.fragment.get('code')).toBeTruthy();
    expect(again.fragment.get('error')).toBeNull();
  });
});
