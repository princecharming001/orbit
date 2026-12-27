import { messageHash } from '@orbit/core/safety/rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCadence } from '../../functions/_shared/cadence/cadence.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { answerReply, DRAFT_CLASSES, maybeAutoReply } from '../../functions/_shared/replies/replies.ts';
import { sendDraft } from '../../functions/_shared/sending/send.ts';
import { makeServices, RESEND_URL } from '../../functions/_shared/services.ts';
import { funnelReplyHandler, rollOutcomes } from '../../functions/orbit-worker/handlers/funnel.ts';
import {
  addPerson,
  addThread,
  agentConfig,
  anthropic,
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

// Tuesday 13 October 2026, 16:00 UTC: noon in New York
const NOW = new Date('2026-10-13T16:00:00Z');
// Thursday 15 October, 14:00 in New York: the slot the student offered
const SLOT = '2026-10-15T18:00:00.000Z';
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

/** Gmail, Calendar (free, then the created event) and Resend. */
function google(busy: { start: string; end: string }[] = []) {
  let n = 0;
  return (c: NetCall) => {
    if (c.url === GMAIL_SEND) {
      n++;
      return jsonRes(200, { id: `gm-${n}`, threadId: `gt-${n}` });
    }
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/threads/'))
      return jsonRes(200, { messages: [{ id: 'x', labelIds: ['SENT'], internalDate: String(Date.now()) }] });
    if (c.url === 'https://www.googleapis.com/calendar/v3/freeBusy')
      return jsonRes(200, { calendars: { primary: { busy } } });
    if (c.url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events'))
      return jsonRes(200, { id: `evt-${++n}`, status: 'confirmed' });
    if (c.url === RESEND_URL) return jsonRes(200, { id: 're_1' });
    return undefined;
  };
}

const REPLY = {
  subject: null,
  body: 'Hi Maya,\n\nThat works for me. Thanks for making the time, and I look forward to talking then.\n\nBest,\nSam',
  ask: { kind: 'none', text: '' },
  hooks: [],
};

async function goalFor(userId: string, title = 'Summer internships') {
  const [g] = await t.db.sql<{ id: string }>`
    insert into orbit.goals (user_id, kind, title) values (${userId}::uuid, 'recruiting', ${title}) returning id`;
  return g!.id;
}

async function chatFor(userId: string, personId: string, goalId: string | null, stage = 'outreach_sent') {
  const [c] = await t.db.sql<{ id: string }>`
    insert into orbit.chats (user_id, person_id, goal_id, stage, stage_entered_at, data)
    values (${userId}::uuid, ${personId}::uuid, ${goalId}::uuid, ${stage}, now(), '{}'::jsonb) returning id`;
  return c!.id;
}

/**
 * A student with a goal, and one person with a two-way Gmail thread whose newest message has `cls`. `level` is the
 * autonomy level an older build could store (2 was autopilot): it must change nothing now.
 */
async function replyOf(
  cls: string,
  body: string,
  over: { level?: number; score?: number; name?: string; offered?: string[] } = {},
) {
  const { userId, token } = await signedInUser(t, { scopes: SCOPES });
  await t.db
    .sql`update orbit.users set autonomy_level = ${over.level ?? 2}::smallint where id = ${userId}::uuid`;
  const goalId = await goalFor(userId);
  const name = over.name ?? 'Maya Chen';
  const personId = await addPerson(t, userId, {
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '.')}.${Math.random().toString(36).slice(2, 6)}@example.com`,
    org: 'Ramp',
    score: over.score ?? 55,
    timezone: 'America/New_York',
  });
  const chatId = await chatFor(userId, personId, goalId);
  const th = await addThread(t, userId, personId, [
    { direction: 'out', at: '2026-10-12T15:00:00Z', body: 'Would you have time for a short call next week?' },
    { direction: 'in', at: '2026-10-13T15:00:00Z', body, replyClass: cls },
  ]);
  // the sent draft the reply answers, with the slots it offered when the test says so
  const [sent] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, chat_id, goal_id, channel, kind, body, status, sent_at,
                              thread_external_id, provider_message_id, offered_slots, ask)
    values (${userId}::uuid, ${personId}::uuid, ${chatId}::uuid, ${goalId}::uuid, 'gmail', 'reply',
            'Would any of these times work?', 'sent', '2026-10-12T15:00:00Z'::timestamptz, ${th.externalId},
            ${`${th.externalId}-m0`}, ${over.offered ? JSON.stringify(over.offered) : null}::jsonb,
            ${{ kind: 'call', text: 'times', slots: over.offered ?? [] }}::jsonb)
    returning id`;
  return { userId, token, goalId, personId, chatId, messageId: th.messageIds[1]!, sentDraftId: sent!.id };
}

const drafts = (userId: string) =>
  t.db.sql<{ id: string; status: string; kind: string; needs: string[]; outcome: string | null }>`
    select id, status, kind, needs, outcome from orbit.drafts where user_id = ${userId}::uuid and kind = 'reply'
       and status not in ('sent') order by created_at`;
const cards = (userId: string) =>
  t.db.sql<{ kind: string; status: string; reason_text: string; payload: Record<string, unknown> }>`
    select kind, status, reason_text, payload from orbit.suggestions where user_id = ${userId}::uuid order by created_at`;
const audit = (userId: string) =>
  t.db.sql<{ actor: string; action: string }>`
    select actor, action from orbit.audit_log where user_id = ${userId}::uuid order by id`;

describe('the class table on the server (plan 29 §B2.3)', () => {
  it('DRAFT_CLASSES is every class with a drafted next action', () => {
    expect([...DRAFT_CLASSES].sort()).toEqual(
      ['interested', 'not_now', 'objection', 'referral', 'scheduling', 'thanks'].sort(),
    );
  });

  it("nothing is approved, sent or booked on Orbit's own, whatever level or switch an older build stored", async () => {
    const claude = anthropic(() => REPLY);
    const net = fakeNet(claude.answer, google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const handler = funnelReplyHandler(agentConfig(net));
    for (const [cls, text, offered] of [
      ['interested', 'This sounds great, happy to help however I can.', undefined],
      ['scheduling', 'Thursday at 2pm works for me. Send an invite.', [SLOT]],
      ['thanks', 'Thanks for the note, appreciate you reaching out. Good luck.', undefined],
    ] as const) {
      const r = await replyOf(cls, text, { level: 2, offered: offered ? [...offered] : undefined });
      // the old autopilot settings, as a student could have left them
      await t.db.sql`
        update orbit.users set settings = settings || ${{ autopilot_mode: 'autopilot', auto_replies: true, auto_kinds: ['bump', 'thank_you', 'schedule'] }}::jsonb
         where id = ${r.userId}::uuid`;
      const out = await maybeAutoReply(t.db, r.userId, r.messageId, { services: s });
      // a reply is drafted only when the student asks: nothing was asked here
      expect(out, cls).toEqual({ action: 'none', reason: 'not_asked' });
      // the worker's funnel job for an interested or scheduling reply books nothing either
      await handler(
        { id: 1, kind: 'funnel.reply', userId: r.userId, payload: { messageId: r.messageId } } as never,
        {
          db: t.db,
          now: () => NOW,
          queue: sqlQueue(t.db),
        } as never,
      );
      expect(await drafts(r.userId), cls).toEqual([]);
      const actions = (await audit(r.userId)).map((a) => a.action);
      expect(actions, cls).not.toContain('draft.auto_approve');
      expect(actions, cls).not.toContain('reply.auto');
      expect(actions, cls).not.toContain('call.booked');
      const [events] = await t.db.sql<{ n: number }>`
        select count(*)::int as n from orbit.calendar_events where user_id = ${r.userId}::uuid`;
      expect(events!.n, cls).toBe(0);
    }
    // nothing went to Gmail or Google Calendar
    expect(net.calls.filter((c) => c.url === GMAIL_SEND)).toEqual([]);
    expect(net.calls.filter((c) => c.url.includes('/calendar/v3/calendars/primary/events'))).toEqual([]);
  });

  it("someone in a Send to many group gets a drafted answer with the group's words, which waits for the student", async () => {
    const claude = anthropic(() => REPLY);
    const net = fakeNet(claude.answer, google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const r = await replyOf('interested', 'Sure, happy to talk.', { level: 2 });
    await t.db.sql`
      update orbit.users set settings = settings || ${{
        auto_replies: true,
        scheduling_link: 'https://cal.com/sam/15',
        reply_funnels: [
          {
            id: 'g1',
            name: 'Recruiters',
            personIds: [r.personId],
            interested: 'link',
            createdAt: NOW.toISOString(),
          },
        ],
      }}::jsonb
       where id = ${r.userId}::uuid`;
    const out = await maybeAutoReply(t.db, r.userId, r.messageId, { services: s });
    expect(out).toMatchObject({ action: 'drafted', reasons: ['Orbit does not send on its own'] });
    const [d] = await drafts(r.userId);
    expect(d).toMatchObject({ status: 'draft', kind: 'reply' });
    const [row] = await t.db.sql<{ body: string }>`select body from orbit.drafts where id = ${d!.id}::uuid`;
    expect(row!.body).toContain('https://cal.com/sam/15');
    expect((await audit(r.userId)).map((a) => a.action)).not.toContain('draft.auto_approve');
    expect(net.calls.filter((c) => c.url === GMAIL_SEND)).toEqual([]);
  });

  it('a yes that also asks something keeps the answer with the group\u2019s link in it; an answer without the link is the group\u2019s words', async () => {
    for (const [body, keeps] of [
      [
        'Hi Dana,\n\nI started in fintech last spring at a payments team. You can grab any time here: https://cal.com/sam/15\n\nThanks,\nSam',
        true,
      ],
      ['Hi Dana,\n\nI started in fintech last spring at a payments team.\n\nThanks,\nSam', false],
    ] as const) {
      const claude = anthropic(() => ({ ...REPLY, body }));
      const s = makeServices(agentConfig(fakeNet(claude.answer, google())), { db: t.db, now: () => NOW });
      const r = await replyOf('interested', 'Sure, happy to talk. How did you get into fintech?', {
        name: 'Dana Wells',
      });
      await t.db.sql`
        update orbit.users set settings = settings || ${{
          scheduling_link: 'https://cal.com/sam/15',
          reply_funnels: [
            {
              id: 'g1',
              name: 'Recruiters',
              personIds: [r.personId],
              interested: 'link',
              createdAt: NOW.toISOString(),
            },
          ],
        }}::jsonb where id = ${r.userId}::uuid`;
      expect(await maybeAutoReply(t.db, r.userId, r.messageId, { services: s })).toMatchObject({
        action: 'drafted',
      });
      // the writer was told what the group says and shown what was asked
      expect(JSON.stringify(claude.requests[0])).toContain('How did you get into fintech?');
      expect(JSON.stringify(claude.requests[0]!.system)).toContain('https://cal.com/sam/15');
      const [d] = await drafts(r.userId);
      const [row] = await t.db.sql<{ body: string }>`select body from orbit.drafts where id = ${d!.id}::uuid`;
      expect(row!.body).toContain('https://cal.com/sam/15');
      expect(row!.body.includes('payments team')).toBe(keeps);
    }
  });

  it('question: no draft, a Needs you card with the question quoted, a notification, and the bumps wait', async () => {
    const net = fakeNet(google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const q = await replyOf(
      'question',
      'Happy to. Quick one first: have you applied through the portal yet?',
      {
        name: 'Daniel Okafor',
      },
    );
    const r = await maybeAutoReply(t.db, q.userId, q.messageId, { services: s });
    expect(r.action).toBe('needs_you');
    expect(await drafts(q.userId)).toEqual([]);
    const [card] = await cards(q.userId);
    expect(card).toMatchObject({ kind: 'needs_you', status: 'pending' });
    expect(card!.reason_text).toContain('Daniel Okafor asked: "');
    expect(card!.reason_text).toContain('applied through the portal yet?');
    expect(card!.payload.question).toContain('applied through the portal');
    const notes = await t.db.sql<{ kind: string; title: string; body: string | null }>`
      select kind, title, body from orbit.notifications where user_id = ${q.userId}::uuid`;
    expect(notes).toEqual([
      {
        kind: 'reply_received',
        title: 'Daniel asked one thing',
        body: 'Answer it in one line and Orbit drafts the reply.',
      },
    ]);
    // idempotent: a second pass raises nothing new
    await maybeAutoReply(t.db, q.userId, q.messageId, { services: s });
    expect(await cards(q.userId)).toHaveLength(1);
    // the cadence holds this person's bump while the question is open
    await t.db.sql`update orbit.chats set data = ${{
      lastOutboundAt: '2026-10-01T15:00:00Z',
      firstOutreachAt: '2026-10-01T15:00:00Z',
      outreachChannel: 'email',
    }}::jsonb where id = ${q.chatId}::uuid`;
    await t.db.sql`delete from orbit.messages where user_id = ${q.userId}::uuid and direction = 'in'`;
    const summary = await runCadence(s, q.userId);
    const bumps = await t.db.sql<{ id: string }>`
      select id from orbit.drafts where user_id = ${q.userId}::uuid and kind = 'bump'`;
    expect(bumps).toEqual([]);
    expect(summary.drafted).toBe(0);
  });

  it('objection, not_now, referral, out of office and other draft nothing on their own: the student asks for a draft', async () => {
    const claude = anthropic(() => REPLY);
    const net = fakeNet(claude.answer, google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    for (const [cls, text] of [
      ['objection', "I'm not sure a referral makes sense before you've applied."],
      ['not_now', 'Swamped until after the launch. Ping me in November and I will make time.'],
      ['referral', 'Not really my area, but my colleague Raj runs that team.'],
    ] as const) {
      const r = await replyOf(cls, text);
      expect(await maybeAutoReply(t.db, r.userId, r.messageId, { services: s }), cls).toEqual({
        action: 'none',
        reason: 'not_asked',
      });
      expect(await drafts(r.userId), cls).toEqual([]);
    }
    const ooo = await replyOf('out_of_office', 'I am out of the office until October 20.');
    expect(await maybeAutoReply(t.db, ooo.userId, ooo.messageId, { services: s })).toEqual({
      action: 'none',
      reason: 'class out_of_office',
    });
    const other = await replyOf('other', 'Noted.');
    expect(await maybeAutoReply(t.db, other.userId, other.messageId, { services: s })).toEqual({
      action: 'none',
      reason: 'class other',
    });
    expect(await drafts(other.userId)).toEqual([]);
  });

  it('decline: the chat moves to declined and the student is told; a plain no is not do not contact, no draft is touched, and nothing is paused', async () => {
    const net = fakeNet(google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const first = await replyOf('decline', "I'll pass on this one. Best of luck with the search.", {
      name: 'Jonah Reyes',
    });
    // a note the student is still writing to them, and a bump approved to go later, both written before the reply
    const draftTo = (status: string) => t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, chat_id, goal_id, channel, kind, body, status, created_at)
      values (${first.userId}::uuid, ${first.personId}::uuid, ${first.chatId}::uuid, ${first.goalId}::uuid, 'gmail',
              'bump', 'Circling back on this.', ${status}, '2026-10-13T14:00:00Z'::timestamptz)
      returning id`;
    const [mine] = await draftTo('draft');
    const [queued] = await draftTo('approved');
    const out = await maybeAutoReply(t.db, first.userId, first.messageId, { services: s });
    expect(out).toEqual({ action: 'closed', reason: 'decline' });
    const [p] = await t.db.sql<{ do_not_contact: boolean }>`
      select do_not_contact from orbit.people where id = ${first.personId}::uuid`;
    expect(p!.do_not_contact).toBe(false);
    expect((await audit(first.userId)).map((a) => a.action)).not.toContain('person.do_not_contact');
    const [c] = await t.db.sql<{
      stage: string;
    }>`select stage from orbit.chats where id = ${first.chatId}::uuid`;
    expect(c!.stage).toBe('declined');
    // nothing was drafted in answer, and the close itself cancelled nothing: a plain no is not a request to stop
    expect(await drafts(first.userId)).toEqual([]);
    const status = async (id: string) =>
      (await t.db.sql<{ status: string }>`select status from orbit.drafts where id = ${id}::uuid`)[0]!.status;
    expect(await status(mine!.id)).toBe('draft');
    expect(await status(queued!.id)).toBe('approved');
    // still, what was written before the reply does not go out: the send path holds it back
    expect(await sendDraft(s, queued!.id)).toEqual({ status: 'cancelled', reason: 'replied' });
    expect(net.calls.filter((c) => c.url === GMAIL_SEND)).toHaveLength(0);
    const told = await cards(first.userId);
    expect(told.map((x) => x.kind)).toEqual(['needs_you']);
    expect(told[0]!.reason_text).toBe('Jonah Reyes said no. Moved to Declined.');
    // a second decline the same day closes that thread too, and pauses nothing: nothing goes on its own to pause
    const second = await addPerson(t, first.userId, {
      name: 'Victor Castro',
      email: 'victor@example.com',
      score: 50,
    });
    await chatFor(first.userId, second, first.goalId);
    const th = await addThread(t, first.userId, second, [
      { direction: 'out', at: '2026-10-12T15:00:00Z', body: 'Could we talk?' },
      { direction: 'in', at: '2026-10-13T15:30:00Z', body: 'No thanks, not for me.', replyClass: 'decline' },
    ]);
    await maybeAutoReply(t.db, first.userId, th.messageIds[1]!, { services: s });
    const [after] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${first.userId}::uuid`;
    expect(after!.settings.autopilot_paused_goals).toBeUndefined();
    expect((await cards(first.userId)).map((x) => x.kind)).toEqual(['needs_you', 'needs_you']);
  });

  it('unsubscribe: closed and do not contact at once, with no breaker card and nothing paused', async () => {
    const net = fakeNet(google());
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const r = await replyOf('unsubscribe', 'Please stop emailing me.', { name: 'Chloe Dubois' });
    // a draft the student had not sent yet: an explicit request to stop cancels it
    const [mine] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, chat_id, goal_id, channel, kind, body, status)
      values (${r.userId}::uuid, ${r.personId}::uuid, ${r.chatId}::uuid, ${r.goalId}::uuid, 'gmail', 'bump',
              'Circling back on this.', 'draft')
      returning id`;
    expect(await maybeAutoReply(t.db, r.userId, r.messageId, { services: s })).toEqual({
      action: 'unsubscribed',
    });
    const [stopped] = await t.db.sql<{ do_not_contact: boolean }>`
      select do_not_contact from orbit.people where id = ${r.personId}::uuid`;
    expect(stopped!.do_not_contact).toBe(true);
    const [gone] = await t.db.sql<{ status: string; cancel_reason: string }>`
      select status, cancel_reason from orbit.drafts where id = ${mine!.id}::uuid`;
    expect(gone).toEqual({ status: 'cancelled', cancel_reason: 'unsubscribe' });
    const told = (await cards(r.userId)).find((x) => x.kind === 'needs_you')!;
    expect(told.reason_text).toBe('Chloe Dubois asked to stop. Moved to Declined and marked do not contact.');
    // nothing is paused and no breaker card is raised: Orbit never sends on its own, so there is nothing to pause
    expect((await cards(r.userId)).map((x) => x.kind)).toEqual(['needs_you']);
    expect((await audit(r.userId)).map((a) => a.action)).not.toContain('autopilot.breaker');
    const [u] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${r.userId}::uuid`;
    expect(u!.settings.autopilot_paused_goals).toBeUndefined();
  });

  it('a Gmail send error fails that send and pauses nothing else', async () => {
    const net = fakeNet((c) =>
      c.url === GMAIL_SEND ? jsonRes(400, { error: { message: 'Invalid To header' } }) : google()(c),
    );
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const r = await replyOf('interested', 'Sure.', { level: 0 });
    const [d] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, chat_id, goal_id, channel, kind, body, status, send_at, autonomy_level)
      values (${r.userId}::uuid, ${r.personId}::uuid, ${r.chatId}::uuid, ${r.goalId}::uuid, 'gmail', 'bump', 'Hi again',
              'approved', ${NOW}::timestamptz, 0) returning id`;
    const hash = messageHash({ channel: 'gmail', subject: null, body: 'Hi again' });
    await t.db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${r.userId}::uuid, 'user', 'draft.approve', 'drafts', ${d!.id}, ${{ hash }}::jsonb)`;
    const out = await sendDraft(s, d!.id);
    expect(out.status).toBe('failed');
    const [u] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${r.userId}::uuid`;
    expect(u!.settings.autopilot_paused_goals).toBeUndefined();
    expect((await cards(r.userId)).map((x) => x.kind)).not.toContain('breaker');
  });
});

describe('Needs you and /replies/answer (plan 29 §B2.3)', () => {
  it('a reply Orbit cannot fully answer is whole all the same and says so; the answer drafts it again', async () => {
    const asked = anthropic(() => ({
      ...REPLY,
      body: 'Hi Daniel,\n\nThanks for getting back to me, and for the pointer on the portal. Is applying there first the usual way in? I would love to compare notes on the team for fifteen minutes next week, whenever suits you.\n\nBest,\nSam',
      unanswered: ['whether you applied through the portal yet'],
    }));
    const net = fakeNet(asked.answer, google());
    const call = api(t, net);
    const s = makeServices(agentConfig(net), { db: t.db, now: () => NOW });
    const q = await replyOf('question', 'Quick one first: have you applied through the portal yet?', {
      name: 'Daniel Okafor',
    });
    await maybeAutoReply(t.db, q.userId, q.messageId, { services: s });
    // the student asks for a draft before answering: nothing in it is left to fill in, and it can be sent as it is
    const drafted = await call<{ draft: { id: string; needsInput: string[]; body: string } }>(
      '/replies/draft',
      q.token,
      {
        messageId: q.messageId,
      },
    );
    expect(drafted.body.draft.needsInput).toEqual([]);
    expect(drafted.body.draft.body).not.toContain('[');
    const [row] = await t.db.sql<{
      needs: string[];
      ask: { question?: string };
      validator: { ok: boolean; note?: string };
    }>`
      select needs, ask, validator from orbit.drafts where id = ${drafted.body.draft.id}::uuid`;
    expect(row).toEqual({
      needs: [],
      ask: expect.objectContaining({ question: 'whether you applied through the portal yet' }),
      validator: expect.objectContaining({
        ok: true,
        note: "Orbit doesn't know whether you applied through the portal yet, so this leaves it open",
      }),
    });
    // the answer: the model now writes it in; the old draft steps aside, the card is done
    asked.requests.length = 0;
    net.use((c) =>
      c.url.startsWith('https://api.anthropic.com/')
        ? jsonRes(200, {
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ...REPLY,
                  body: 'Hi Daniel,\n\nYes, I applied on Monday through the portal, so the referral path is open. Thanks for checking, and I would still love fifteen minutes to compare notes on the team next week.\n\nBest,\nSam',
                }),
              },
            ],
            stop_reason: 'end_turn',
            stop_sequence: null,
            stop_details: null,
            usage: {
              input_tokens: 10,
              output_tokens: 10,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          })
        : undefined,
    );
    const answered = await call<{
      draft: { id: string; needsInput: string[]; body: string; status: string };
    }>('/replies/answer', q.token, { draftId: drafted.body.draft.id, answer: 'yes, applied Monday' });
    expect(answered.status).toBe(200);
    expect(answered.body.draft.needsInput).toEqual([]);
    expect(answered.body.draft.body).toContain('applied on Monday');
    expect(answered.body.draft.status).toBe('draft');
    const prompt = net.calls.filter((c) => c.url.startsWith('https://api.anthropic.com/')).at(-1)!;
    expect(JSON.stringify(prompt.body)).toContain(
      "answer to what they asked, in Sam's words: yes, applied Monday",
    );
    const [old] = await t.db.sql<{ status: string; cancel_reason: string }>`
      select status, cancel_reason from orbit.drafts where id = ${drafted.body.draft.id}::uuid`;
    expect(old).toEqual({ status: 'cancelled', cancel_reason: 'answered' });
    const [m] = await t.db.sql<{
      answer: string;
    }>`select answer from orbit.messages where id = ${q.messageId}::uuid`;
    expect(m!.answer).toBe('yes, applied Monday');
    expect((await cards(q.userId)).map((c) => [c.kind, c.status])).toEqual([['needs_you', 'done']]);
    // by messageId works too, and an empty answer is refused
    const again = await call<{ draft: { body: string } }>('/replies/answer', q.token, {
      messageId: q.messageId,
      answer: 'yes, Monday',
    });
    expect(again.status).toBe(200);
    const empty = await call<{ error: { code: string } }>('/replies/answer', q.token, {
      messageId: q.messageId,
      answer: '  ',
    });
    expect(empty.status).toBe(400);
  });

  it('without a model the answer still carries the reply, and the template never leaves a blank', async () => {
    const net = fakeNet(google());
    const s = makeServices(agentConfig(net, {}), { db: t.db, now: () => NOW });
    const q = await replyOf('question', 'Are you a junior or a senior?', { name: 'Priya Shah' });
    const r = await answerReply(s, q.userId, {
      messageId: q.messageId,
      answer: "I'm a junior, graduating in 2027",
    });
    expect(r.draft.body).toContain("I'm a junior, graduating in 2027");
    expect(r.draft.body).not.toMatch(/\[ASK USER/);
    expect(r.draft.needs).toEqual([]);
  });

  it('the Needs you card carries the question, and the email goes only when the app has been closed four hours', async () => {
    const net = fakeNet(google());
    const resend = (c: NetCall) => c.url === RESEND_URL;
    const withKey = makeServices(agentConfig(net, { resendKey: 're_test' }), { db: t.db, now: () => NOW });
    const q = await replyOf('question', 'Which team are you aiming for?', { name: 'Omar Haddad' });
    // the session was just used: no email
    await maybeAutoReply(t.db, q.userId, q.messageId, { services: withKey });
    expect(net.calls.filter(resend)).toHaveLength(0);
    const [card] = await cards(q.userId);
    expect(card).toMatchObject({ kind: 'needs_you', status: 'pending' });
    expect(card!.payload.question).toBe('Which team are you aiming for?');
    // the app has been closed for five hours: one email, with the name and nothing of the reply
    await t.db
      .sql`update orbit.sessions set last_used_at = ${new Date(NOW.getTime() - 5 * 3_600_000)}::timestamptz,
                    created_at = ${new Date(NOW.getTime() - 6 * 3_600_000)}::timestamptz where user_id = ${q.userId}::uuid`;
    await t.db.sql`delete from orbit.suggestions where user_id = ${q.userId}::uuid`;
    await maybeAutoReply(t.db, q.userId, q.messageId, { services: withKey });
    const mails = net.calls.filter(resend);
    expect(mails).toHaveLength(1);
    const body = mails[0]!.body as { to: string[]; subject: string; text: string; html: string };
    expect(body.subject).toBe('Omar asked one thing');
    expect(body.text).toContain('Omar asked one thing. Reply in Orbit.');
    expect(body.text).not.toContain('team');
    // the HTML part is the same nudge in Orbit's layout: the name, the inbox link, and nothing of the reply either
    expect(body.html).toContain('Omar asked one thing');
    expect(body.html).toContain('href="https://tryorbit.today/inbox"');
    expect(body.html).not.toContain('team');
    expect(mails[0]!.headers.authorization).toBe('Bearer re_test');
    // without a key, nothing is mailed and nothing fails
    const noKey = makeServices(agentConfig(net, {}), { db: t.db, now: () => NOW });
    expect(noKey.mailer.configured).toBe(false);
    await t.db.sql`delete from orbit.suggestions where user_id = ${q.userId}::uuid`;
    await maybeAutoReply(t.db, q.userId, q.messageId, { services: noKey });
    expect(net.calls.filter(resend)).toHaveLength(1);
  });
});

describe('outcomes, and no autopilot routes (plan 29 §B2.5)', () => {
  it('outcomes.roll marks sent drafts silent after QUIET_DAYS without a reply; classify sets replied or declined', async () => {
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Quiet Person', email: 'quiet@example.com' });
    const chat = await chatFor(userId, p, null);
    const rows = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, chat_id, channel, kind, body, status, sent_at)
      values (${userId}::uuid, ${p}::uuid, ${chat}::uuid, 'gmail', 'first_touch', 'old', 'sent', ${new Date(NOW.getTime() - 8 * 86_400_000)}::timestamptz),
             (${userId}::uuid, ${p}::uuid, ${chat}::uuid, 'gmail', 'bump', 'new', 'sent', ${new Date(NOW.getTime() - 2 * 86_400_000)}::timestamptz),
             (${userId}::uuid, ${p}::uuid, ${chat}::uuid, 'gmail', 'bump', 'answered', 'sent', ${new Date(NOW.getTime() - 9 * 86_400_000)}::timestamptz)
      returning id`;
    await t.db
      .sql`update orbit.drafts set replied_at = ${NOW}::timestamptz, outcome = 'replied' where id = ${rows[2]!.id}::uuid`;
    expect(await rollOutcomes(t.db, NOW)).toBeGreaterThanOrEqual(1);
    const after = await t.db.sql<{ body: string; outcome: string | null }>`
      select body, outcome from orbit.drafts where user_id = ${userId}::uuid order by sent_at`;
    expect(after).toEqual([
      { body: 'answered', outcome: 'replied' },
      { body: 'old', outcome: 'silent' },
      { body: 'new', outcome: null },
    ]);
  });

  it('the autopilot routes are gone from the api', async () => {
    const net = fakeNet(google());
    const call = api(t, net, { now: () => NOW });
    const { token } = await signedInUser(t);
    for (const route of [
      '/autopilot/status',
      '/autopilot/mode',
      '/autopilot/hold',
      '/autopilot/pause',
      '/autopilot/dismiss',
      '/settings/autonomy',
    ]) {
      const res = await call(
        route,
        token,
        route === '/autopilot/mode' ? { mode: 'autopilot' } : { level: 2 },
      );
      expect(res.status, route).toBe(404);
    }
  });
});
