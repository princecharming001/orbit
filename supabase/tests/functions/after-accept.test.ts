/**
 * The follow-up after a LinkedIn connection request (core linkedin/afterAccept.ts, sending/requests.ts, sending/send.ts):
 * the press that sends the request approves the follow-up's exact words to go once the person accepts. When they
 * accept it is approved for 5 to 15 minutes later (never under 5) and goes through the same send a tap uses, checked
 * again right before it goes. Anything that should stop it (they wrote first, the words changed, the approval is over
 * 30 days old, do-not-contact, over the day's limit, the owner's stop button) leaves it a ready draft for the student's
 * tap, or cancels it. A LinkedIn message approved any other way still needs a fresh tap.
 *
 * Unipile is a fake answered by URL (https://unipile.test); nothing here reaches the network or sends anything.
 */
import {
  AFTER_ACCEPT_MIN_DELAY_MS,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
} from '@orbit/core/linkedin/afterAccept';
import { messageHash, SEND_CAPS } from '@orbit/core/safety/rules';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ingestRelations } from '../../functions/_shared/ingest/linkedin.ts';
import { readyAfterAccept } from '../../functions/_shared/sending/requests.ts';
import { sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { forgetSwitches, SENDS_PAUSED_TAP } from '../../functions/_shared/switches.ts';
import {
  addPerson,
  addThread,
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
afterEach(async () => {
  await t.db.sql`update orbit_private.provider_switches set enabled = true`;
  forgetSwitches(t.db);
});

const SEC = 1000;
const MIN = 60 * SEC;
const ENV = { unipileKey: 'unipile-placeholder', unipileBase: UNIPILE };
const FOLLOW =
  'Thanks for connecting, Bach. Would you have 15 minutes in the next couple of weeks to tell me about your work?';

/** Unipile's fake: the request, a new chat with a connection, a message into a chat. */
function unipile() {
  let n = 0;
  return (c: NetCall) => {
    if (!c.url.startsWith(UNIPILE)) return undefined;
    if (c.method === 'POST' && c.url.endsWith('/api/v1/users/invite'))
      return jsonRes(201, { invitation_id: `inv-${++n}` });
    if (c.method === 'POST' && c.url.endsWith('/api/v1/chats'))
      return jsonRes(201, { message_id: `m-${++n}`, chat_id: `chat-${n}` });
    if (c.method === 'POST' && /\/api\/v1\/chats\/[^/]+\/messages$/.test(c.url))
      return jsonRes(201, { message_id: `m-${++n}` });
    return undefined;
  };
}

let seq = 0;
/**
 * A student with LinkedIn, Bach in People with a chat, and "Send a request without a note" pressed with the follow-up
 * kept: the request went and the follow-up waits, approved by that press.
 */
async function requested() {
  seq++;
  const net = fakeNet(unipile());
  const call = api(t, net, { env: ENV });
  const { userId, token } = await signedInUser(t, { timezone: 'America/New_York' });
  await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', ${`acc-aa-${seq}`}, 'active')`;
  const personId = await addPerson(t, userId, {
    name: 'Bach Tran',
    memberId: `ACoAABach${seq}`,
    linkedinUrl: `https://www.linkedin.com/in/bach-tran-${seq}`,
  });
  await t.db.sql`
    insert into orbit.chats (user_id, person_id, stage, data)
    values (${userId}::uuid, ${personId}::uuid, 'identified', ${{ bumpCount: 0 }}::jsonb)`;
  const draftId = crypto.randomUUID();
  const r = await call<{ sent: boolean; kept?: boolean }>('/source/connect', token, {
    personId,
    keep: { draftId, body: FOLLOW, kind: 'follow_up' },
  });
  expect(r.body).toMatchObject({ sent: true, kept: true });
  const services = (at: Date) => makeServices(agentConfig(net, ENV as never), { db: t.db, now: () => at });
  /** they accept at `at`, seen at `seen`: connected now, and the follow-up handled (random 0: exactly 5 minutes) */
  const accept = async (at: Date, seen = at, random = () => 0) => {
    await t.db
      .sql`update orbit.people set linkedin_connected_on = ${at}::timestamptz where id = ${personId}::uuid`;
    return readyAfterAccept(t.db, userId, [{ personId, acceptedAt: at.toISOString() }], seen, {
      queue: services(seen).queue,
      random,
    });
  };
  const posts = () => net.calls.filter((c) => c.url.startsWith(UNIPILE) && c.method === 'POST');
  const messages = () => posts().filter((c) => !c.url.endsWith('/users/invite'));
  return { call, token, userId, personId, draftId, services, accept, posts, messages, net };
}

const draft = async (id: string) =>
  (
    await t.db.sql<{
      status: string;
      error: string | null;
      body: string;
      send_at: Date | null;
      cancel_reason: string | null;
      ask: Record<string, unknown> | null;
    }>`select status, error, body, send_at, cancel_reason, ask from orbit.drafts where id = ${id}::uuid`
  )[0]!;
const jobs = (id: string) =>
  t.db.sql<{ message: { dedupeKey?: string } }>`
    select message from pgmq.q_orbit_send where message->'payload'->>'draftId' = ${id}`;
const audits = (id: string) =>
  t.db.sql<{ actor: string; action: string; details: Record<string, unknown> }>`
    select actor, action, details from orbit.audit_log where target_id = ${id} order by created_at, id`;

describe('the press on the request approves the follow-up', () => {
  it('keeps it waiting for the accept, approved for these exact words, with nothing sent but the request', async () => {
    const s = await requested();
    const d = await draft(s.draftId);
    expect(d).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT, body: FOLLOW });
    const hash = messageHash({ channel: 'linkedin', subject: null, body: FOLLOW });
    expect(d.ask?.after_accept).toMatchObject({ hash });
    const rows = await audits(s.draftId);
    expect(rows.filter((r) => r.details.after_accept === true).map((r) => `${r.actor} ${r.action}`)).toEqual([
      'user draft.approve',
      'user draft.confirm',
    ]);
    expect(rows.find((r) => r.action === 'draft.confirm')!.details).toMatchObject({
      hash,
      after_accept: true,
    });
    expect(s.posts().map((c) => c.url.slice(UNIPILE.length))).toEqual(['/api/v1/users/invite']);
  });

  it('/drafts/approve with afterAccept approves a waiting follow-up the same way, only with a request out', async () => {
    const s = await requested();
    // the words changed and the student pressed "Send it on its own" again
    const edited = `${FOLLOW} Happy to work around your schedule.`;
    const r = await s.call<{ draft: { status: string; error?: string; afterAccept?: { hash: string } } }>(
      '/drafts/approve',
      s.token,
      { draftId: s.draftId, body: edited, confirm: true, afterAccept: true },
    );
    expect(r.status).toBe(200);
    expect(r.body.draft).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT });
    expect(r.body.draft.afterAccept?.hash).toBe(
      messageHash({ channel: 'linkedin', subject: null, body: edited }),
    );
    // someone with no request out, or a connection already, cannot be approved this way
    const other = await addPerson(t, s.userId, { name: 'Ola Other', memberId: `ACoAAOla${seq}` });
    const free = await s.call('/drafts/approve', s.token, {
      draftId: crypto.randomUUID(),
      body: 'Hi Ola.',
      confirm: true,
      afterAccept: true,
      write: { personId: other, kind: 'bump', channel: 'linkedin' },
    });
    expect(free.status).toBe(409);
    await t.db.sql`update orbit.people set linkedin_connected_on = now() where id = ${s.personId}::uuid`;
    const connected = await s.call('/drafts/approve', s.token, {
      draftId: s.draftId,
      body: edited,
      confirm: true,
      afterAccept: true,
    });
    expect(connected.status).toBe(409);
    expect(s.messages()).toHaveLength(0);
  });
});

describe('when they accept', () => {
  it('is scheduled for 5 minutes after the accept at the soonest, then goes through the normal send', async () => {
    const s = await requested();
    const at = new Date();
    const out = await s.accept(at);
    const due = new Date(at.getTime() + AFTER_ACCEPT_MIN_DELAY_MS);
    expect(out).toEqual([{ draftId: s.draftId, personId: s.personId, sendAt: due.toISOString() }]);
    const d = await draft(s.draftId);
    expect(d).toMatchObject({ status: 'approved', error: null });
    expect(d.send_at?.getTime()).toBe(due.getTime());
    expect(d.ask).toMatchObject({ send_time: 'after_accept', accepted_at: at.toISOString() });
    expect((await jobs(s.draftId)).length).toBeGreaterThan(0);
    const [note] = await t.db.sql<{ title: string; body: string; link: string }>`
      select title, body, link from orbit.notifications where user_id = ${s.userId}::uuid`;
    expect(note).toMatchObject({ title: 'Bach accepted your request', link: '/inbox?tab=scheduled' });
    expect(note!.body).toMatch(
      /^Your follow up sends about \d{1,2}:\d{2} [ap]m\. Cancel it in Drafts, Scheduled\.$/,
    );
    // nothing at the accept
    expect(s.messages()).toHaveLength(0);
    // a minute before its time the job claims nothing
    expect((await sendDraft(s.services(new Date(due.getTime() - MIN)), s.draftId)).status).toBe('skipped');
    // at its time it goes, the approval from the request press standing in for a fresh tap
    const sent = await sendDraft(s.services(new Date(due.getTime() + SEC)), s.draftId);
    expect(sent.status).toBe('sent');
    expect(s.messages()).toHaveLength(1);
    expect(s.messages()[0]!.body).toMatchObject({ text: FOLLOW });
    const rows = await audits(s.draftId);
    expect(rows.find((r) => r.action === 'draft.schedule')).toMatchObject({
      actor: 'system',
      details: { reason: 'after_accept' },
    });
    expect(rows.find((r) => r.action === 'draft.sent')?.details).toMatchObject({ after_accept: true });
  });

  it('through the relation sync: 5 to 15 minutes after the accept, never under 5', async () => {
    const s = await requested();
    const at = new Date();
    const [slug] = (await t.db.sql<{ linkedin_slug: string; linkedin_member_id: string }>`
      select linkedin_slug, linkedin_member_id from orbit.people where id = ${s.personId}::uuid`)!;
    await ingestRelations(
      t.db,
      s.userId,
      [
        {
          memberId: slug!.linkedin_member_id,
          publicIdentifier: slug!.linkedin_slug,
          firstName: 'Bach',
          lastName: 'Tran',
          connectedAt: at.toISOString(),
        },
      ],
      at,
      { queue: s.services(at).queue },
    );
    const d = await draft(s.draftId);
    expect(d.status).toBe('approved');
    const wait = d.send_at!.getTime() - at.getTime();
    expect(wait).toBeGreaterThanOrEqual(5 * MIN);
    expect(wait).toBeLessThan(15 * MIN);
    expect((await jobs(s.draftId)).length).toBeGreaterThan(0);
  });

  it('an accept seen late still waits 5 minutes from when it was seen; one seen hours late waits for a tap', async () => {
    const s = await requested();
    const at = new Date();
    const seen = new Date(at.getTime() + 40 * MIN);
    const [late] = await s.accept(at, seen);
    expect(Date.parse(late!.sendAt!)).toBe(seen.getTime() + 5 * MIN);

    const s2 = await requested();
    const [tooLate] = await s2.accept(at, new Date(at.getTime() + 3 * 3_600_000));
    expect(tooLate!.sendAt).toBeUndefined();
    expect(await draft(s2.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
  });
});

describe('what stops it', () => {
  it('they wrote first: before the accept it is a ready draft, after the schedule it goes back to one', async () => {
    const s = await requested();
    // times come from the approval's own stamp (the database's clock), never from this process's clock
    const [a] = await t.db.sql<{ at: Date }>`
      select created_at as at from orbit.audit_log
       where target_id = ${s.draftId} and action = 'draft.confirm' order by created_at desc limit 1`;
    const approvedAt = new Date(a!.at).getTime();
    await addThread(
      t,
      s.userId,
      s.personId,
      [{ direction: 'in', at: new Date(approvedAt + SEC).toISOString(), body: 'Hi there' }],
      {
        provider: 'linkedin',
      },
    );
    const [r] = await s.accept(new Date(approvedAt + 2 * SEC));
    expect(r!.sendAt).toBeUndefined();
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });

    const s2 = await requested();
    const at = new Date();
    await s2.accept(at);
    await addThread(
      t,
      s2.userId,
      s2.personId,
      [{ direction: 'in', at: new Date(at.getTime() + MIN).toISOString(), body: 'Thanks for the add' }],
      { provider: 'linkedin' },
    );
    const held = await sendDraft(s2.services(new Date(at.getTime() + 6 * MIN)), s2.draftId);
    expect(held).toEqual({ status: 'held', reason: 'replied' });
    expect(await draft(s2.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect(s2.messages()).toHaveLength(0);
  });

  it('the student wrote by hand after the accept: it waits for their tap, and the note itself does not count', async () => {
    const s = await requested();
    const at = new Date();
    const [r] = await s.accept(at);
    expect(r!.sendAt).toBeDefined();
    // LinkedIn shows the note in the chat with the time of the accept
    await addThread(
      t,
      s.userId,
      s.personId,
      [{ direction: 'out', at: new Date(at.getTime() + SEC).toISOString(), body: 'The note' }],
      { provider: 'linkedin' },
    );
    await addThread(
      t,
      s.userId,
      s.personId,
      [
        {
          direction: 'out',
          at: new Date(at.getTime() + 3 * MIN).toISOString(),
          body: 'hey! thanks for the add',
        },
      ],
      { provider: 'linkedin' },
    );
    const held = await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId);
    expect(held).toEqual({ status: 'held', reason: 'wrote' });
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect(s.messages()).toHaveLength(0);
  });

  it('words edited after the press: not scheduled, and refused at send time', async () => {
    const s = await requested();
    await t.db.sql`update orbit.drafts set body = ${`${FOLLOW} Cheers.`} where id = ${s.draftId}::uuid`;
    const [r] = await s.accept(new Date());
    expect(r!.sendAt).toBeUndefined();
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });

    const s2 = await requested();
    const at = new Date();
    await s2.accept(at);
    await t.db.sql`update orbit.drafts set body = ${`${FOLLOW} Cheers.`} where id = ${s2.draftId}::uuid`;
    const held = await sendDraft(s2.services(new Date(at.getTime() + 6 * MIN)), s2.draftId);
    expect(held).toEqual({ status: 'held', reason: 'after_accept_not_approved' });
    expect(await draft(s2.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect(s2.messages()).toHaveLength(0);
  });

  it('do-not-contact: not scheduled, and refused at send time', async () => {
    const s = await requested();
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${s.personId}::uuid`;
    const [r] = await s.accept(new Date());
    expect(r!.sendAt).toBeUndefined();

    const s2 = await requested();
    const at = new Date();
    await s2.accept(at);
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${s2.personId}::uuid`;
    const out = await sendDraft(s2.services(new Date(at.getTime() + 6 * MIN)), s2.draftId);
    expect(out).toEqual({ status: 'cancelled', reason: 'do_not_contact' });
    expect(s2.messages()).toHaveLength(0);
  });

  it('taken off the pipeline: a ready draft with no notification; put back, it goes on its own', async () => {
    const notes = (userId: string) =>
      t.db.sql<{ title: string }>`select title from orbit.notifications where user_id = ${userId}::uuid`;
    const s = await requested();
    await t.db
      .sql`update orbit.chats set stage = 'archived', archived_at = now() where person_id = ${s.personId}::uuid`;
    const [r] = await s.accept(new Date());
    expect(r!.sendAt).toBeUndefined();
    // the words wait on their page, ready for a tap; nothing is queued and the student is not told
    expect(await draft(s.draftId)).toMatchObject({
      status: 'draft',
      error: 'linkedin_accepted',
      send_at: null,
    });
    expect(await jobs(s.draftId)).toHaveLength(0);
    expect(await notes(s.userId)).toHaveLength(0);
    expect(s.messages()).toHaveLength(0);

    // the card put back before they accept (Undo): as if it was never removed
    const s2 = await requested();
    await t.db
      .sql`update orbit.chats set stage = 'archived', archived_at = now() where person_id = ${s2.personId}::uuid`;
    await t.db
      .sql`update orbit.chats set stage = 'identified', archived_at = null where person_id = ${s2.personId}::uuid`;
    const [r2] = await s2.accept(new Date());
    expect(r2!.sendAt).toBeDefined();
    expect(await notes(s2.userId)).toHaveLength(1);
  });

  it('a cold pitch or hidden since: cancelled at send time', async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    await t.db.sql`update orbit.people set hidden_at = now() where id = ${s.personId}::uuid`;
    const out = await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId);
    expect(out).toEqual({ status: 'cancelled', reason: 'hidden' });
    expect(s.messages()).toHaveLength(0);
  });

  it('three messages already without an answer: cancelled by the hard rule', async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    await addThread(
      t,
      s.userId,
      s.personId,
      [1, 2, 3].map((i) => ({
        direction: 'out' as const,
        at: new Date(at.getTime() - i * 86_400_000).toISOString(),
        body: `Hi ${i}`,
      })),
      { provider: 'linkedin' },
    );
    const out = await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId);
    expect(out).toEqual({ status: 'cancelled', reason: 'unanswered_limit' });
    expect(s.messages()).toHaveLength(0);
  });

  it("over the day's LinkedIn limit: back to a draft with the reason, nothing moved to another day", async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    const other = await addPerson(t, s.userId, { name: 'Sent Many' });
    await t.db.sql`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status, generated_by, sent_at)
      select ${s.userId}::uuid, ${other}::uuid, 'linkedin', 'bump', 'Hi ' || g, 'sent', 'user', now()
        from generate_series(1, ${SEND_CAPS.linkedinPerDay}::int) g`;
    const out = await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId);
    expect(out).toEqual({ status: 'held', reason: 'linkedin_daily_cap' });
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: 'linkedin_daily_cap' });
    expect(s.messages()).toHaveLength(0);
  });

  it('an approval older than 30 days: not scheduled, and refused at send time', async () => {
    const s = await requested();
    await t.db
      .sql`update orbit.audit_log set created_at = now() - interval '31 days' where target_id = ${s.draftId}`;
    const [r] = await s.accept(new Date());
    expect(r!.sendAt).toBeUndefined();
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });

    const s2 = await requested();
    const at = new Date();
    await s2.accept(at);
    await t.db.sql`update orbit.audit_log set created_at = now() - interval '31 days'
                    where target_id = ${s2.draftId} and action in ('draft.approve', 'draft.confirm')`;
    const held = await sendDraft(s2.services(new Date(at.getTime() + 6 * MIN)), s2.draftId);
    expect(held).toEqual({ status: 'held', reason: 'after_accept_not_approved' });
    expect(s2.messages()).toHaveLength(0);
  });

  it("the owner's stop button for sends: back to a draft, not sent later on its own", async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    await t.db.sql`update orbit_private.provider_switches set enabled = false where provider = 'sends'`;
    forgetSwitches(t.db);
    const out = await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId);
    expect(out).toEqual({ status: 'held', reason: SENDS_PAUSED_TAP });
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft' });
    expect(s.messages()).toHaveLength(0);
  });

  it('the student cancels it in Scheduled: a ready draft again, and the job finds nothing to send', async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    const r = await s.call<{ draft: { status: string; error?: string } }>('/drafts/cancel', s.token, {
      draftId: s.draftId,
    });
    expect(r.body.draft).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect((await sendDraft(s.services(new Date(at.getTime() + 6 * MIN)), s.draftId)).status).toBe('skipped');
    expect(s.messages()).toHaveLength(0);
  });
});

describe('the exception is narrow', () => {
  it('a LinkedIn message approved any other way still needs a tap within 15 minutes', async () => {
    const s = await requested();
    const at = new Date();
    await s.accept(at);
    const hash = messageHash({ channel: 'linkedin', subject: null, body: FOLLOW });
    // the same draft, but held as an ordinary approved send (no after_accept time), approved 20 minutes ago
    await t.db.sql`update orbit.drafts set ask = ask - 'send_time' where id = ${s.draftId}::uuid`;
    await t.db.sql`update orbit.audit_log set details = details - 'after_accept'
                    where target_id = ${s.draftId} and action in ('draft.approve', 'draft.confirm')`;
    const held = await sendDraft(s.services(new Date(at.getTime() + 20 * MIN)), s.draftId);
    expect(held).toEqual({ status: 'held', reason: 'linkedin_needs_fresh_approval' });

    // and an after_accept time with no after_accept approval behind it is a ready draft, never sent
    const s2 = await requested();
    await s2.accept(at);
    await t.db.sql`update orbit.audit_log set details = details - 'after_accept'
                    where target_id = ${s2.draftId} and action in ('draft.approve', 'draft.confirm')`;
    const held2 = await sendDraft(s2.services(new Date(at.getTime() + 20 * MIN)), s2.draftId);
    expect(held2).toEqual({ status: 'held', reason: 'after_accept_not_approved' });
    expect(s.messages()).toHaveLength(0);
    expect(s2.messages()).toHaveLength(0);
    expect(hash).toBeTruthy();
  });

  it('a tap within 5 minutes of the accept waits until 5 minutes after it', async () => {
    const s = await requested();
    // not approved with the request (words changed), so it is a ready draft once they accept
    await t.db.sql`update orbit.drafts set body = ${`${FOLLOW} Cheers.`} where id = ${s.draftId}::uuid`;
    const at = new Date(Date.now() - 2 * MIN);
    await s.accept(at, new Date());
    expect(await draft(s.draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    const r = await s.call<{ draft: { status: string; sendAt: string | null } }>('/drafts/approve', s.token, {
      draftId: s.draftId,
      body: `${FOLLOW} Cheers.`,
      confirm: true,
    });
    expect(r.body.draft.status).toBe('approved');
    const due = at.getTime() + AFTER_ACCEPT_MIN_DELAY_MS;
    expect(Date.parse(r.body.draft.sendAt!)).toBe(due);
    expect(s.messages()).toHaveLength(0);
    const sent = await sendDraft(s.services(new Date(due + SEC)), s.draftId);
    expect(sent.status).toBe('sent');
    expect(s.messages()).toHaveLength(1);
  });
});
