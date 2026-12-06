/**
 * Pacing off (PACING_ENABLED in core, docs/pacing.md): the server never sends at a time Orbit chose. An approval goes
 * now, or at a time the student picked themselves (Schedule send, `pickedTime`, email only), kept on the draft as
 * theirs (ask.send_time = 'student'). A send Orbit had timed before the switch goes back to a draft at its time
 * (`not_sent_later`), a paced approval is refused (`pacing_off`), a later time with no pick is refused
 * (`pick_a_time`), and a daily limit puts the message back as a draft with the reason instead of moving it on.
 *
 * Gmail is a fake answered by URL; nothing here reaches the network or sends anything.
 */
import { AUTO_WARMUP_ENABLED, PACING_ENABLED, SCHEDULE_MAX_DAYS } from '@orbit/core/safety/pacing';
import { messageHash, SEND_CAPS } from '@orbit/core/safety/rules';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { runWarmupStep } from '../../functions/_shared/warmup/warmup.ts';
import {
  addPerson,
  agentConfig,
  api,
  DAY,
  fakeNet,
  jsonRes,
  type NetCall,
  signedInUser,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

// Orbit runs warm-ups itself again (the owner's change: one press of Warm up starts the run, docs/pacing.md), so the
// switch is on in core. The switch still works: this file runs with it off, to keep what "off" does under test. What
// "on" does is supabase/tests/functions/warmup-auto.test.ts.
vi.mock('@orbit/core/safety/pacing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core/safety/pacing')>()),
  AUTO_WARMUP_ENABLED: false,
}));

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const MIN = 60_000;

function gmail() {
  let n = 0;
  return (c: NetCall) => {
    if (c.url === GMAIL_SEND) {
      n++;
      return jsonRes(200, { id: `gm-${n}`, threadId: `gt-${n}` });
    }
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?'))
      return jsonRes(200, { messages: [] });
    return undefined;
  };
}
const sends = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url === GMAIL_SEND);

async function emailDraft(
  net: ReturnType<typeof fakeNet>,
  name: string,
  opts: Parameters<typeof signedInUser>[1] = {},
) {
  const call = api(t, net, { env: {} });
  const { userId, token } = await signedInUser(t, opts);
  const p = await addPerson(t, userId, { name, email: `${name.split(' ')[0]!.toLowerCase()}@example.com` });
  const c = await call<{ draft: { id: string; body: string } }>('/drafts/compose', token, {
    personId: p,
    kind: 'first_touch',
    channel: 'gmail',
  });
  expect(c.status).toBe(200);
  return { call, userId, token, personId: p, id: c.body.draft.id, body: c.body.draft.body };
}

async function row(id: string) {
  const [d] = await t.db.sql<{
    status: string;
    error: string | null;
    send_at: string | null;
    ask: { send_time?: string };
  }>`
    select status, error, send_at, ask from orbit.drafts where id = ${id}::uuid`;
  return d!;
}

describe('approvals with pacing off', () => {
  it('is the switch the live version ships with', () => {
    expect(PACING_ENABLED).toBe(false);
  });

  it('a time the student picked: approved for it, kept as theirs, and sent once it comes', async () => {
    const net = fakeNet(gmail());
    const { call, token, id } = await emailDraft(net, 'Pia Picked');
    const when = new Date(Date.now() + DAY);
    const r = await call<{ draft: { status: string; sendAt: string; pickedTime?: boolean } }>(
      '/drafts/approve',
      token,
      {
        draftId: id,
        sendAt: when.toISOString(),
        pickedTime: true,
      },
    );
    expect(r.status).toBe(200);
    expect(r.body.draft).toMatchObject({ status: 'approved', pickedTime: true });
    expect(Date.parse(r.body.draft.sendAt)).toBe(when.getTime());
    expect((await row(id)).ask.send_time).toBe('student');
    const [audit] = await t.db.sql<{ details: { picked_time?: boolean } }>`
      select details from orbit.audit_log where target_id = ${id} and action = 'draft.approve' order by id desc limit 1`;
    expect(audit!.details.picked_time).toBe(true);
    // its time comes: it goes
    await t.db.sql`update orbit.drafts set send_at = now() - interval '1 minute' where id = ${id}::uuid`;
    const s = makeServices(agentConfig(net, {}), { db: t.db });
    expect((await sendDraft(s, id)).status).toBe('sent');
    expect(sends(net)).toHaveLength(1);
  });

  it('refuses a later time nobody picked, a paced approval, a LinkedIn schedule, and a time too soon or too far', async () => {
    const net = fakeNet(gmail());
    const { call, token, id } = await emailDraft(net, 'Rex Refused');
    const later = new Date(Date.now() + DAY).toISOString();
    const noPick = await call<{ error: { code: string } }>('/drafts/approve', token, {
      draftId: id,
      sendAt: later,
    });
    expect(noPick.status).toBe(409);
    expect(noPick.body.error.code).toBe('pick_a_time');
    const paced = await call<{ error: { code: string } }>('/drafts/approve', token, {
      draftId: id,
      sendAt: later,
      paced: true,
      clickedAt: new Date().toISOString(),
    });
    expect(paced.status).toBe(409);
    expect(paced.body.error.code).toBe('pacing_off');
    const soon = await call('/drafts/approve', token, {
      draftId: id,
      sendAt: new Date(Date.now() + MIN).toISOString(),
      pickedTime: true,
    });
    expect(soon.status).toBe(400);
    const far = await call('/drafts/approve', token, {
      draftId: id,
      sendAt: new Date(Date.now() + (SCHEDULE_MAX_DAYS + 1) * DAY).toISOString(),
      pickedTime: true,
    });
    expect(far.status).toBe(400);
    // still a draft after all of it
    expect((await row(id)).status).toBe('draft');
    // and a LinkedIn message cannot be scheduled
    const li = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status)
      select user_id, person_id, 'linkedin', 'first_touch', 'Hi there, a quick hello.', 'draft'
        from orbit.drafts where id = ${id}::uuid
      returning id`;
    const liPick = await call<{ error: { code: string } }>('/drafts/approve', token, {
      draftId: li[0]!.id,
      sendAt: later,
      pickedTime: true,
      confirm: true,
    });
    expect(liPick.status).toBe(409);
    expect(liPick.body.error.code).toBe('schedule_email_only');
  });

  it('now, or within a minute and a half, goes as a plain approval', async () => {
    const net = fakeNet(gmail());
    const { call, token, id } = await emailDraft(net, 'Nia Now');
    const r = await call<{ draft: { status: string } }>('/drafts/approve', token, {
      draftId: id,
      sendAt: new Date().toISOString(),
    });
    expect(r.status).toBe(200);
    expect((await row(id)).ask.send_time).toBeUndefined();
  });

  it('a send Orbit timed before the switch goes back to a draft at its time, with the reason', async () => {
    const net = fakeNet(gmail());
    const { userId, id } = await emailDraft(net, 'Otto Older');
    const [d] = await t.db.sql<{ channel: string; subject: string | null; body: string }>`
      select channel, subject, body from orbit.drafts where id = ${id}::uuid`;
    const hash = messageHash({ channel: d!.channel as never, subject: d!.subject, body: d!.body });
    // what an older build left: approved by the student for a time Orbit planned, no pick on it
    const at = new Date(Date.now() - MIN);
    await t.db.sql`
      update orbit.drafts set status = 'approved', send_at = ${at}::timestamptz where id = ${id}::uuid`;
    await t.db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'user', 'draft.approve', 'drafts', ${id},
              ${JSON.stringify({ hash, send_at: new Date(Date.now() + DAY).toISOString() })}::jsonb)`;
    const s = makeServices(agentConfig(net, {}), { db: t.db });
    const r = await sendDraft(s, id);
    expect(r.status).not.toBe('sent');
    expect(sends(net)).toHaveLength(0);
    expect(await row(id)).toMatchObject({ status: 'draft', error: 'not_sent_later' });
  });

  it("over the day's limit it is a draft again with the reason, never moved to the next send window", async () => {
    const net = fakeNet(gmail());
    const { call, token, userId, id } = await emailDraft(net, 'Cass Capped');
    // the day's limit, sent to someone else
    const other = await addPerson(t, userId, { name: 'Ola Other', email: 'ola@example.com' });
    for (let i = 0; i < SEND_CAPS.gmailPerDay; i++)
      await t.db.sql`
        insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at)
        values (${userId}::uuid, ${other}::uuid, 'gmail', 'thank_you', 'x', 'sent', now())`;
    // the student's Send goes at once, and the limit puts it back
    await call('/drafts/approve', token, { draftId: id, sendAt: new Date().toISOString() });
    const d = await row(id);
    expect(d.status).toBe('draft');
    expect(d.error).toBe('gmail_daily_cap');
    expect(sends(net)).toHaveLength(0);
  });

  it("the student's own lower daily limit, set by pacing's old controls, is not a limit", async () => {
    const net = fakeNet(gmail());
    const { call, token, userId, personId, id } = await emailDraft(net, 'Lou Lower', {
      settings: { daily_send_cap_gmail: 1 },
    });
    // one sent today already: at the old limit of 1 this would be held
    await t.db.sql`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at)
      values (${userId}::uuid, ${personId}::uuid, 'gmail', 'thank_you', 'x', 'sent', now())`;
    await call('/drafts/approve', token, { draftId: id, sendAt: new Date().toISOString() });
    expect((await row(id)).status).toBe('sent');
    expect(sends(net)).toHaveLength(1);
  });
});

describe('warm-ups with Orbit running them switched off (AUTO_WARMUP_ENABLED)', () => {
  it('a run still under way stops at its next step, and nothing is done on LinkedIn', async () => {
    // off here by the mock above; this used to pin the shipped value, which is on again
    expect(AUTO_WARMUP_ENABLED).toBe(false);
    const real =
      await vi.importActual<typeof import('@orbit/core/safety/pacing')>('@orbit/core/safety/pacing');
    expect(real.AUTO_WARMUP_ENABLED).toBe(true);
    expect(real.PACING_ENABLED).toBe(false);
    const net = fakeNet(() => undefined);
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Priya Rao', email: 'priya@example.com' });
    const [w] = await t.db.sql<{ id: string }>`
      insert into orbit.warmups (user_id, person_id, status, linkedin_account, target_slug, started_at, ready_at)
      values (${userId}::uuid, ${p}::uuid, 'running', 'acc-1', 'priya-rao', now() - interval '1 day', now() + interval '3 days')
      returning id`;
    const [view] = await t.db.sql<{ id: string }>`
      insert into orbit.warmup_steps (user_id, warmup_id, seq, kind, due_at)
      values (${userId}::uuid, ${w!.id}::uuid, 0, 'view_profile', now() - interval '1 minute')
      returning id`;
    await t.db.sql`
      insert into orbit.warmup_steps (user_id, warmup_id, seq, kind, due_at)
      values (${userId}::uuid, ${w!.id}::uuid, 1, 'react_post', now() + interval '1 day')`;
    const s = makeServices(agentConfig(net, {}), { db: t.db });
    expect(await runWarmupStep(s, userId, view!.id)).toEqual({ kind: 'stopped', reason: 'by_hand' });
    const [run] = await t.db.sql<{ status: string; stop_reason: string }>`
      select status, stop_reason from orbit.warmups where id = ${w!.id}::uuid`;
    expect(run).toEqual({ status: 'stopped', stop_reason: 'by_hand' });
    expect(net.calls).toHaveLength(0);
  });
});
