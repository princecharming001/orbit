/**
 * Send to many's one click on LinkedIn (core safety/linkedinPace.ts): the student approves every LinkedIn message
 * listed with one press, and the server sends each at the time it was paced for, through the same single-message send
 * (sendDraft) a tap uses. These check that such a send passes the server's guard only with the student's own approval
 * of those exact words, that it is checked again right before it goes (a reply since, do-not-contact, a cold pitch, a
 * cancel), and that the server keeps the pace itself: a gap after the last LinkedIn send, the student's daytime, the
 * day's limits (the next morning, still approved), a connection request's own lower day, and the swarm limit.
 *
 * Unipile is a fake answered by URL (https://unipile.test); nothing here reaches the network or sends anything.
 */
import { LINKEDIN_PACE } from '@orbit/core/safety/linkedinPace';
import { messageHash, SEND_CAPS } from '@orbit/core/safety/rules';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approveDraft, sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { zonedTime } from '../../functions/_shared/zones.ts';
import {
  addPerson,
  addThread,
  agentConfig,
  api,
  DAY,
  fakeNet,
  iso,
  jsonRes,
  type NetCall,
  signedInUser,
  UNIPILE,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

// pacing is switched off in the live version (PACING_ENABLED in core, docs/pacing.md); these tests keep the paced
// path working, with the switch on, for when it comes back
vi.mock('@orbit/core/safety/pacing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core/safety/pacing')>()),
  PACING_ENABLED: true,
}));

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const SEC = 1000;
const MIN = 60 * SEC;
const ENV = { unipileKey: 'unipile-placeholder', unipileBase: UNIPILE };

/**
 * A zone where the moment the test runs is early afternoon, so "now" is inside the student's daytime whatever the
 * machine's clock says (Etc/GMT-N is UTC+N).
 */
function afternoonZone(now = new Date()): string {
  const shift = 13 - now.getUTCHours();
  return shift === 0 ? 'Etc/GMT' : shift > 0 ? `Etc/GMT-${shift}` : `Etc/GMT+${-shift}`;
}
const localHour = (d: Date, zone: string) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(d));
const localDay = (d: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(d);

/** Unipile's fake: a message into a chat, a new chat (422 for someone not connected), a request, a profile. */
function unipile(opts: { connected?: boolean } = {}) {
  let n = 0;
  return (c: NetCall) => {
    if (!c.url.startsWith(UNIPILE)) return undefined;
    if (c.method === 'POST' && /\/api\/v1\/chats\/[^/]+\/messages$/.test(c.url))
      return jsonRes(201, { message_id: `m-${++n}` });
    if (c.method === 'POST' && c.url.endsWith('/api/v1/chats'))
      return opts.connected === false
        ? jsonRes(422, { detail: 'recipient cannot be reached' })
        : jsonRes(201, { message_id: `m-${++n}`, chat_id: `chat-${n}` });
    if (c.method === 'POST' && c.url.endsWith('/api/v1/users/invite'))
      return jsonRes(201, { invitation_id: `inv-${++n}` });
    if (c.method === 'GET' && c.url.includes('/api/v1/users/'))
      return jsonRes(200, { provider_id: 'ACoAAPer' });
    return undefined;
  };
}

async function student(zone: string, net: ReturnType<typeof fakeNet>) {
  const call = api(t, net, { env: ENV });
  const { userId, token } = await signedInUser(t, { timezone: zone });
  await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', 'acc-paced', 'active')`;
  return { call, userId, token };
}

/** Someone with a LinkedIn chat already (a message goes into it), and a LinkedIn draft to them. */
async function draftTo(
  s: { call: ReturnType<typeof api>; userId: string; token: string },
  name: string,
  opts: { chat?: boolean; memberId?: string; linkedinUrl?: string } = { chat: true },
) {
  const personId = await addPerson(t, s.userId, {
    name,
    memberId: opts.memberId,
    linkedinUrl: opts.linkedinUrl,
    score: 40,
  });
  if (opts.chat)
    await addThread(
      t,
      s.userId,
      personId,
      [{ direction: 'out', at: iso(30 * DAY), body: 'Great to connect.' }],
      { provider: 'linkedin', externalId: `chat-${personId.slice(0, 8)}` },
    );
  const c = await s.call<{ draft: { id: string } }>('/drafts/compose', s.token, {
    personId,
    kind: 'bump',
    channel: 'linkedin',
  });
  return { personId, draftId: c.body.draft.id };
}

const BODY =
  'Hi there, would you have 15 minutes in the next couple of weeks to tell me how you got into product?';

type Approved = { draft: { id: string; status: string; sendAt: string | null; error?: string | null } };

/** The one click: this message approved with the others, for its paced time. */
const pace = (
  s: { call: ReturnType<typeof api>; token: string },
  draftId: string,
  sendAt: Date,
  clickedAt = new Date(),
) =>
  s.call<Approved>('/drafts/approve', s.token, {
    draftId,
    body: BODY,
    confirm: true,
    paced: true,
    sendAt: sendAt.toISOString(),
    clickedAt: clickedAt.toISOString(),
  });

const services = (net: ReturnType<typeof fakeNet>, at: Date, env: object = ENV) =>
  makeServices(agentConfig(net, env as never), { db: t.db, now: () => at });
const posts = (net: ReturnType<typeof fakeNet>) =>
  net.calls.filter((c) => c.url.startsWith(UNIPILE) && c.method === 'POST');
const status = async (id: string) =>
  (
    await t.db.sql<{
      status: string;
      send_at: Date | null;
      cancel_reason: string | null;
      error: string | null;
    }>`
      select status, send_at, cancel_reason, error from orbit.drafts where id = ${id}::uuid`
  )[0]!;
const jobs = (id: string) =>
  t.db.sql<{ message: { dedupeKey?: string } }>`
    select message from pgmq.q_orbit_send where message->'payload'->>'draftId' = ${id}`;

describe('a paced LinkedIn message waits for its time and goes as the student approved it', () => {
  it('the click approves it for its time: held, the click kept as the student’s own, sent when its job runs', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Lou Paced');
    const click = new Date();
    const at = new Date(click.getTime() + 3 * MIN);
    const r = await pace(s, draftId, at, click);
    expect(r.status).toBe(200);
    expect(r.body.draft.status).toBe('approved');
    expect(Date.parse(r.body.draft.sendAt!)).toBe(at.getTime());
    // nothing went at the click
    expect(posts(net)).toHaveLength(0);
    // the approval and the confirmation are the student's own, with the click's time
    const rows = await t.db.sql<{ actor: string; action: string; details: Record<string, unknown> }>`
      select actor, action, details from orbit.audit_log
       where target_id = ${draftId} and action in ('draft.approve', 'draft.confirm') order by created_at`;
    expect(rows.map((x) => `${x.actor} ${x.action}`)).toEqual(['user draft.approve', 'user draft.confirm']);
    expect(rows[1]!.details).toMatchObject({
      paced: true,
      clicked_at: click.toISOString(),
      send_at: at.toISOString(),
      hash: messageHash({ channel: 'linkedin', subject: null, body: BODY }),
    });
    // a job waits for that time
    expect((await jobs(draftId)).length).toBeGreaterThan(0);
    // a minute early, the job finds nothing to claim
    expect((await sendDraft(services(net, new Date(at.getTime() - MIN)), draftId)).status).toBe('skipped');
    // at its time, through the same send a tap uses
    const sent = await sendDraft(services(net, new Date(at.getTime() + SEC)), draftId);
    expect(sent.status).toBe('sent');
    expect(posts(net)).toHaveLength(1);
    expect(posts(net)[0]!.body).toMatchObject({ account_id: 'acc-paced', text: BODY });
  });

  it('the first one goes at the click, through the approval itself', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Fran First');
    const r = await pace(s, draftId, new Date());
    expect(r.body.draft.status).toBe('sent');
    expect(posts(net)).toHaveLength(1);
  });

  it('is only for LinkedIn, and always with a time', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const personId = await addPerson(t, s.userId, { name: 'Ema Mail', email: 'ema@example.com', score: 40 });
    const email = await s.call<{ draft: { id: string } }>('/drafts/compose', s.token, {
      personId,
      kind: 'outreach',
      channel: 'gmail',
    });
    const e = await pace(s, email.body.draft.id, new Date(Date.now() + 5 * MIN));
    expect(e.status).toBe(409);
    const { draftId } = await draftTo(s, 'Tim Notime');
    const noTime = await s.call('/drafts/approve', s.token, { draftId, confirm: true, paced: true });
    expect(noTime.status).toBe(400);
    // past the two weeks a click holds for
    const far = await pace(s, draftId, new Date(Date.now() + (LINKEDIN_PACE.approvalDays + 1) * DAY));
    expect(far.status).toBe(400);
    expect(posts(net)).toHaveLength(0);
  });
});

describe('the server guard: a paced send goes only with the student’s own approval', () => {
  /** A LinkedIn draft set to approved and due now, with exactly these approval rows, then the send job. */
  async function withApprovals(
    rows: { actor: string; action: string; details: Record<string, unknown>; ago?: number }[],
    words?: string,
  ) {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, `Gail Guard ${Math.random().toString(36).slice(2, 6)}`);
    const now = new Date();
    await t.db
      .sql`update orbit.drafts set body = ${words ?? BODY}, status = 'approved', send_at = ${now}::timestamptz
                    where id = ${draftId}::uuid`;
    for (const r of rows)
      await t.db.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
        values (${s.userId}::uuid, ${r.actor}, ${r.action}, 'drafts', ${draftId}, ${r.details}::jsonb,
                ${new Date(now.getTime() - (r.ago ?? 0))}::timestamptz)`;
    const out = await sendDraft(services(net, now), draftId);
    return { out, net, draftId };
  }
  const hash = messageHash({ channel: 'linkedin', subject: null, body: BODY });
  const old = 2 * 60 * MIN;

  it('the student’s click, two hours before its time, passes', async () => {
    const r = await withApprovals([
      { actor: 'user', action: 'draft.approve', details: { hash, paced: true }, ago: old },
      {
        actor: 'user',
        action: 'draft.confirm',
        details: { hash, paced: true, clicked_at: new Date(Date.now() - old).toISOString() },
        ago: old,
      },
    ]);
    expect(r.out.status).toBe('sent');
    expect(posts(r.net)).toHaveLength(1);
  });

  it('the same two hours with a plain tap (no click to pace it) does not: it goes back to a draft', async () => {
    const r = await withApprovals([
      { actor: 'user', action: 'draft.approve', details: { hash }, ago: old },
      { actor: 'user', action: 'draft.confirm', details: { hash }, ago: old },
    ]);
    expect(r.out).toEqual({ status: 'held', reason: 'linkedin_needs_fresh_approval' });
    expect((await status(r.draftId)).status).toBe('draft');
    expect(posts(r.net)).toHaveLength(0);
  });

  it('an approval only Orbit made, paced or not, never sends (AUTO_SENDS_ALLOWED)', async () => {
    const r = await withApprovals([
      { actor: 'agent', action: 'draft.auto_approve', details: { hash } },
      { actor: 'agent', action: 'draft.confirm', details: { hash, paced: true } },
    ]);
    expect(r.out).toEqual({ status: 'held', reason: 'not_approved' });
    expect((await status(r.draftId)).status).toBe('draft');
    expect(posts(r.net)).toHaveLength(0);
    // a paced confirmation Orbit wrote under the student's approval of the words is not their click either
    const r2 = await withApprovals([
      { actor: 'user', action: 'draft.approve', details: { hash }, ago: old },
      { actor: 'system', action: 'draft.confirm', details: { hash, paced: true }, ago: old },
    ]);
    expect(r2.out).toEqual({ status: 'held', reason: 'linkedin_needs_fresh_approval' });
    expect(posts(r2.net)).toHaveLength(0);
  });

  it('words changed after the click are not the words approved', async () => {
    const r = await withApprovals(
      [
        { actor: 'user', action: 'draft.approve', details: { hash, paced: true } },
        { actor: 'user', action: 'draft.confirm', details: { hash, paced: true } },
      ],
      `${BODY} Also, could you refer me?`,
    );
    expect(r.out.status).toBe('held');
    expect(posts(r.net)).toHaveLength(0);
  });

  it('a click more than two weeks old waits for a new press', async () => {
    const weeks = (LINKEDIN_PACE.approvalDays + 1) * DAY;
    const r = await withApprovals([
      { actor: 'user', action: 'draft.approve', details: { hash, paced: true }, ago: weeks },
      {
        actor: 'user',
        action: 'draft.confirm',
        details: { hash, paced: true, clicked_at: new Date(Date.now() - weeks).toISOString() },
        ago: weeks,
      },
    ]);
    expect(r.out).toEqual({ status: 'held', reason: 'linkedin_needs_fresh_approval' });
    expect(posts(r.net)).toHaveLength(0);
  });
});

describe('the check right before each paced send', () => {
  async function due(setup?: (x: { userId: string; personId: string; draftId: string }) => Promise<void>) {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { personId, draftId } = await draftTo(s, `Rhea Check ${Math.random().toString(36).slice(2, 6)}`);
    const at = new Date(Date.now() + 2 * MIN);
    await pace(s, draftId, at);
    await setup?.({ userId: s.userId, personId, draftId });
    const out = await sendDraft(services(net, new Date(at.getTime() + SEC)), draftId);
    return { out, net, draftId, s };
  }

  it('they replied since: cancelled, nothing sent', async () => {
    const r = await due(async ({ userId, personId }) => {
      await addThread(
        t,
        userId,
        personId,
        [{ direction: 'in', at: new Date().toISOString(), body: 'Sure, happy to.' }],
        {
          provider: 'linkedin',
          externalId: `reply-${personId.slice(0, 6)}`,
        },
      );
    });
    expect(r.out).toEqual({ status: 'cancelled', reason: 'replied' });
    expect(posts(r.net)).toHaveLength(0);
  });

  it('their chat says they wrote back since (lastInboundAt): cancelled', async () => {
    const r = await due(async ({ userId, personId }) => {
      await t.db.sql`
        insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
        values (${userId}::uuid, ${personId}::uuid, 'replied', now(),
                ${{ lastInboundAt: new Date(Date.now() + MIN).toISOString() }}::jsonb)`;
    });
    expect(r.out).toEqual({ status: 'cancelled', reason: 'replied' });
    expect(posts(r.net)).toHaveLength(0);
  });

  it('they are now do-not-contact: cancelled', async () => {
    const r = await due(async ({ personId }) => {
      await t.db.sql`update orbit.people set do_not_contact = true where id = ${personId}::uuid`;
    });
    expect(r.out).toEqual({ status: 'cancelled', reason: 'do_not_contact' });
    expect(posts(r.net)).toHaveLength(0);
  });

  it('they are now flagged a cold pitch: cancelled', async () => {
    const r = await due(async ({ personId }) => {
      await t.db
        .sql`update orbit.people set cold_pitch = ${{ verdict: 'pitch', by: 'orbit', at: new Date().toISOString() }}::jsonb
                      where id = ${personId}::uuid`;
    });
    expect(r.out).toEqual({ status: 'cancelled', reason: 'cold_pitch' });
    expect(posts(r.net)).toHaveLength(0);
  });

  it('the student cancelled it: the job finds nothing to send', async () => {
    const r = await due(async ({ draftId }) => {
      // the queue's Cancel
      const [u] = await t.db.sql<{
        user_id: string;
      }>`select user_id from orbit.drafts where id = ${draftId}::uuid`;
      await t.db.sql`update orbit.drafts set status = 'cancelled', cancel_reason = 'user'
                      where id = ${draftId}::uuid and user_id = ${u!.user_id}::uuid`;
    });
    expect(r.out.status).toBe('skipped');
    expect(posts(r.net)).toHaveLength(0);
    expect((await status(r.draftId)).status).toBe('cancelled');
  });

  it('through the route: Cancel stops it before its time', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Cal Cancel');
    const at = new Date(Date.now() + 4 * MIN);
    await pace(s, draftId, at);
    const c = await s.call<Approved>('/drafts/cancel', s.token, { draftId });
    expect(c.body.draft.status).toBe('cancelled');
    expect((await sendDraft(services(net, new Date(at.getTime() + SEC)), draftId)).status).toBe('skipped');
    expect(posts(net)).toHaveLength(0);
  });
});

describe('the server keeps the pace itself', () => {
  it('two due at once (a backlog): the second waits a gap after the first, with its own job', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const a = await draftTo(s, 'Ann Backlog');
    const b = await draftTo(s, 'Ben Backlog');
    const at = new Date(Date.now() + 2 * MIN);
    await pace(s, a.draftId, at);
    await pace(s, b.draftId, new Date(at.getTime() + 2 * SEC));
    const late = new Date(at.getTime() + 30 * SEC);
    expect((await sendDraft(services(net, late), a.draftId)).status).toBe('sent');
    const second = await sendDraft(services(net, new Date(late.getTime() + 3 * SEC)), b.draftId);
    expect(second).toEqual({ status: 'held', reason: 'linkedin_paced' });
    expect(posts(net)).toHaveLength(1);
    const row = await status(b.draftId);
    expect(row.status).toBe('approved');
    // the test's random is 0: the shortest gap
    expect(row.send_at!.getTime() - late.getTime()).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
    expect((await jobs(b.draftId)).some((j) => j.message.dedupeKey?.includes(':paced:'))).toBe(true);
    // at the new time it goes
    expect((await sendDraft(services(net, new Date(row.send_at!.getTime() + SEC)), b.draftId)).status).toBe(
      'sent',
    );
    expect(posts(net)).toHaveLength(2);
  });

  it('due at night (the worker was down): the student’s next morning, still approved', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Nia Night');
    const at = new Date(Date.now() + 2 * MIN);
    await pace(s, draftId, at);
    // nine hours on: about 22:00 where the student is
    const night = new Date(at.getTime() + 9 * 60 * MIN);
    expect(localHour(night, zone)).toBeGreaterThanOrEqual(LINKEDIN_PACE.day.end.hour);
    const out = await sendDraft(services(net, night), draftId);
    expect(out).toEqual({ status: 'held', reason: 'linkedin_paced' });
    const row = await status(draftId);
    expect(row.status).toBe('approved');
    expect(localHour(row.send_at!, zone)).toBe(LINKEDIN_PACE.day.start.hour);
    expect(posts(net)).toHaveLength(0);
  });

  it('over the day’s LinkedIn limit: the next morning, still approved, never back to a draft', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Dee Daily');
    // today's ten went to other people (several to one person would be its own stop)
    const others = await addPerson(t, s.userId, { name: 'Earlier Others', score: 30 });
    const now = new Date();
    for (let i = 0; i < SEND_CAPS.linkedinPerDay; i++)
      await t.db.sql`
        insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at, autonomy_level, generated_by)
        values (${s.userId}::uuid, ${others}::uuid, 'linkedin', 'bump', ${`earlier ${i}`}, 'sent',
                ${new Date(now.getTime() - (i + 1) * 10 * MIN)}::timestamptz, 0, 'template')`;
    const at = new Date(now.getTime() + 2 * MIN);
    await pace(s, draftId, at);
    const out = await sendDraft(services(net, new Date(at.getTime() + SEC)), draftId);
    expect(out).toEqual({ status: 'held', reason: 'linkedin_daily_cap' });
    const row = await status(draftId);
    expect(row.status).toBe('approved');
    expect(localDay(row.send_at!, zone)).not.toBe(localDay(at, zone));
    expect(localHour(row.send_at!, zone)).toBe(LINKEDIN_PACE.day.start.hour);
    expect(posts(net)).toHaveLength(0);
  });

  it('a connection request over its own lower day goes the next morning; no request is sent', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile({ connected: false }));
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Ira Invite', { memberId: 'ACoAAIra' });
    const now = new Date();
    const dayStart = zonedTime(localDay(now, zone), 0, 0, zone);
    for (let i = 0; i < LINKEDIN_PACE.invitesPerDay; i++)
      await t.db.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
        values (${s.userId}::uuid, 'user', 'linkedin.invite', 'drafts', ${`earlier-${i}`}, '{}'::jsonb,
                ${new Date(Math.max(dayStart.getTime() + SEC, now.getTime() - (i + 1) * MIN))}::timestamptz)`;
    expect(LINKEDIN_PACE.invitesPerDay).toBeLessThan(SEND_CAPS.linkedinInvitesPerDay);
    const at = new Date(now.getTime() + 2 * MIN);
    await pace(s, draftId, at);
    const out = await sendDraft(services(net, new Date(at.getTime() + SEC)), draftId);
    expect(out).toEqual({ status: 'held', reason: 'linkedin_invite_daily_cap' });
    expect((await status(draftId)).status).toBe('approved');
    expect(net.calls.some((c) => c.url.endsWith('/users/invite'))).toBe(false);
  });

  it('a first message that needs a profile lookup asks the swarm limit; refused, it waits', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Sol Swarm', {
      chat: false,
      linkedinUrl: 'https://www.linkedin.com/in/sol-swarm-paced',
    });
    // another account looked them up today, and the limit is one account a day
    await t.db.sql`select public.orbit_linkedin_target_take('sol-swarm-paced', 'acc-someone-else', 1, 1200)`;
    const at = new Date(Date.now() + 2 * MIN);
    await pace(s, draftId, at);
    const env = { ...ENV, linkedinTarget: { accountsPerDay: 1, gapSeconds: 1200 } };
    const out = await sendDraft(services(net, new Date(at.getTime() + SEC), env), draftId);
    expect(out).toEqual({ status: 'held', reason: 'linkedin_busy' });
    expect((await status(draftId)).status).toBe('approved');
    // no lookup, no chat, no request
    expect(net.calls.filter((c) => c.url.startsWith(UNIPILE))).toHaveLength(0);
  });

  it('the approval itself goes through the route without calling LinkedIn until the time comes', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const ids = [await draftTo(s, 'Pat One'), await draftTo(s, 'Pat Two'), await draftTo(s, 'Pat Three')];
    const start = Date.now() + 5 * MIN;
    for (const [i, d] of ids.entries()) {
      const r = await pace(s, d.draftId, new Date(start + i * 70 * SEC));
      expect(r.body.draft.status).toBe('approved');
    }
    expect(net.calls.filter((c) => c.url.startsWith(UNIPILE))).toHaveLength(0);
    // the approval: one draft.approve and one draft.confirm each, by the student
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.audit_log
       where user_id = ${s.userId}::uuid and actor = 'user' and action = 'draft.confirm'
         and details->>'paced' = 'true'`;
    expect(n!.n).toBe(3);
  });
});

describe('approveDraft directly, with the server’s own clock', () => {
  it('a click time far from the server’s is not believed: the server’s own time is kept', async () => {
    const zone = afternoonZone();
    const net = fakeNet(unipile());
    const s = await student(zone, net);
    const { draftId } = await draftTo(s, 'Kim Clock');
    const now = new Date();
    await approveDraft(services(net, now), s.userId, {
      draftId,
      body: BODY,
      confirm: true,
      paced: true,
      sendAt: new Date(now.getTime() + 5 * MIN).toISOString(),
      clickedAt: new Date(now.getTime() - 3 * DAY).toISOString(),
    });
    const [row] = await t.db.sql<{ details: { clicked_at: string } }>`
      select details from orbit.audit_log where target_id = ${draftId} and action = 'draft.confirm'`;
    expect(Date.parse(row!.details.clicked_at)).toBe(now.getTime());
  });
});
