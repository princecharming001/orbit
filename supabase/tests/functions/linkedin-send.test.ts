/**
 * An account's LinkedIn message sent from Orbit on the student's tap: into the chat they have, a new chat with a
 * connection, or a connection request with the message as its note when LinkedIn will not open a chat. What went is
 * tracked at once (the chat as a thread with the person, the message, the draft on the person's chat), and their answer,
 * read by the sync, lands on it and moves the chat to replied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import {
  addPerson,
  addThread,
  api,
  DAY,
  fakeNet,
  iso,
  jsonRes,
  type NetCall,
  signedInUser,
  UNIPILE,
} from '../helpers/agents.ts';
import { FakeUnipile, virtualTime } from '../helpers/fakeApis.ts';
import { clearQueues, drain, jobRuns } from '../helpers/ingest.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Answer = (c: NetCall) => Response | undefined;

async function setup(answer: Answer, person: { memberId?: string; linkedinUrl?: string; chat?: boolean }) {
  const net = fakeNet((c) => (c.url.startsWith(UNIPILE) ? answer(c) : undefined));
  const call = api(t, net, { env: { unipileKey: 'unipile-placeholder', unipileBase: UNIPILE } });
  const { userId, token } = await signedInUser(t);
  await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', 'acc-li', 'active')`;
  const p = await addPerson(t, userId, {
    name: 'Lou Link',
    memberId: person.memberId,
    linkedinUrl: person.linkedinUrl,
    score: 45,
  });
  if (person.chat)
    await addThread(
      t,
      userId,
      p,
      [{ direction: 'out', at: iso(10 * DAY), body: 'Hi Lou, great to connect.' }],
      {
        provider: 'linkedin',
        externalId: 'chat-lou',
      },
    );
  const c = await call<{ draft: { id: string } }>('/drafts/compose', token, {
    personId: p,
    kind: 'bump',
    channel: 'linkedin',
  });
  const send = (body = 'Hi Lou, would love 15 minutes to hear how you got into product.') =>
    call<{ draft: { status: string; error?: string | null } }>('/drafts/approve', token, {
      draftId: c.body.draft.id,
      body,
      confirm: true,
    });
  const unipile = () => net.calls.filter((x) => x.url.startsWith(UNIPILE));
  return { send, unipile, personId: p, draftId: c.body.draft.id, call, token, userId };
}

type Sent = { draft: { id: string; status: string; error?: string | null; cancelReason?: string | null } };
const OWN_WORDS = 'hey Lou, hope things are good.';

describe('LinkedIn sent from Orbit', () => {
  it('goes into the chat they already have', async () => {
    const s = await setup(
      (c) => (c.url.endsWith('/chats/chat-lou/messages') ? jsonRes(201, { message_id: 'm1' }) : undefined),
      {
        memberId: 'ACoAALou',
        chat: true,
      },
    );
    const r = await s.send();
    expect(r.body.draft.status).toBe('sent');
    expect(s.unipile().map((c) => `${c.method} ${c.url.slice(UNIPILE.length)}`)).toEqual([
      'POST /api/v1/chats/chat-lou/messages',
    ]);
  });

  it('starts a chat with a connection Orbit knows only by their profile address, and keeps the member id', async () => {
    const s = await setup(
      (c) =>
        c.method === 'GET' && c.url.includes('/api/v1/users/loulink')
          ? jsonRes(200, { provider_id: 'ACoAALou' })
          : c.url.endsWith('/api/v1/chats')
            ? jsonRes(201, { message_id: 'm2', chat_id: 'chat-new' })
            : undefined,
      { linkedinUrl: 'https://www.linkedin.com/in/loulink' },
    );
    expect((await s.send()).body.draft.status).toBe('sent');
    const chat = s.unipile().find((c) => c.url.endsWith('/api/v1/chats'))!;
    expect(chat.body).toMatchObject({ account_id: 'acc-li', attendees_ids: 'ACoAALou' });
    const [p] = await t.db.sql<{ linkedin_member_id: string | null }>`
      select linkedin_member_id from orbit.people where id = ${s.personId}::uuid`;
    expect(p!.linkedin_member_id).toBe('ACoAALou');
    const [d] = await t.db.sql<{ thread_external_id: string | null }>`
      select thread_external_id from orbit.drafts where id = ${s.draftId}::uuid`;
    expect(d!.thread_external_id).toBe('chat-new');
  });

  it('sends a connection request with the message as its note when they are not connected', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(422, { detail: 'recipient cannot be reached' })
          : c.url.endsWith('/api/v1/users/invite')
            ? jsonRes(201, { invitation_id: 'inv-1' })
            : undefined,
      { memberId: 'ACoAALou' },
    );
    expect((await s.send()).body.draft.status).toBe('sent');
    const invite = s.unipile().find((c) => c.url.endsWith('/users/invite'))!;
    expect(invite.body).toMatchObject({ account_id: 'acc-li', provider_id: 'ACoAALou' });
    const [d] = await t.db.sql<{ provider_message_id: string | null }>`
      select provider_message_id from orbit.drafts where id = ${s.draftId}::uuid`;
    expect(d!.provider_message_id).toBe('inv-1');
  });

  // A free account gets a few notes a month. LinkedIn answers a note over that limit (and a request over the weekly one)
  // with the same cannot_resend_yet, so a refused note reads as the note limit: the card then offers the request
  // with no note. A request already waiting is its own answer, so the card says that instead.
  it.each([
    [422, { type: 'errors/cannot_resend_yet', detail: 'Resend not possible yet' }, 'linkedin_note_limit'],
    [422, { type: 'errors/limit_exceeded', detail: 'Invitation limit reached' }, 'linkedin_note_limit'],
    [
      422,
      { type: 'errors/already_invited_recently', detail: 'Should not be reinvited so soon' },
      'linkedin_already_invited',
    ],
  ])('a note LinkedIn refuses with %s %j fails as %s, and nothing is retried', async (status, body, code) => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(422, { detail: 'recipient cannot be reached' })
          : c.url.endsWith('/api/v1/users/invite')
            ? jsonRes(status, body)
            : undefined,
      { memberId: 'ACoAALou' },
    );
    const r = await s.send();
    expect(r.body.draft).toMatchObject({ status: 'failed', error: code });
    expect(s.unipile().filter((c) => c.url.endsWith('/users/invite'))).toHaveLength(1);
  });

  it('a note over 300 characters is not sent as a request: it fails with the reason', async () => {
    const s = await setup((c) => (c.url.endsWith('/api/v1/chats') ? jsonRes(422, {}) : undefined), {
      memberId: 'ACoAALou',
    });
    const r = await s.send(`Hi Lou, ${'I would love to hear how you think about product. '.repeat(8)}`);
    expect(r.body.draft).toMatchObject({ status: 'failed', error: 'linkedin_note_too_long' });
    expect(s.unipile().some((c) => c.url.endsWith('/users/invite'))).toBe(false);
  });

  it('a connection who will not take a chat is not sent a request instead', async () => {
    const s = await setup((c) => (c.url.endsWith('/api/v1/chats') ? jsonRes(422, {}) : undefined), {
      memberId: 'ACoAALou',
    });
    await t.db.sql`update orbit.people set linkedin_connected_on = now() where id = ${s.personId}::uuid`;
    expect((await s.send()).body.draft).toMatchObject({ status: 'failed', error: 'unipile_422' });
    expect(s.unipile().some((c) => c.url.endsWith('/users/invite'))).toBe(false);
  });

  // ---- the one rule (core linkedin/reach.ts): a conversation already open is written into, whatever their degree --

  it('a 2nd degree person the student already writes with gets the message in that conversation, never a request', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/chats/chat-robert/messages') ? jsonRes(201, { message_id: 'm-open' }) : undefined,
      { memberId: 'ACoAALou' },
    );
    // not a connection: the two of them have written back and forth all the same
    await addThread(
      t,
      s.userId,
      s.personId,
      [
        { direction: 'out', at: iso(60 * DAY), body: 'Hi Lou, I saw the role your team posted.' },
        { direction: 'in', at: iso(59 * DAY), body: 'Happy to talk. What would you like to know?' },
      ],
      { provider: 'linkedin', externalId: 'chat-robert' },
    );
    // longer than a connection note could ever be: it is a message, so no note limit applies
    const long = `Hi Lou, ${'I would love to hear how you think about product. '.repeat(8)}`;
    expect(long.length).toBeGreaterThan(300);
    const r = await s.send(long);
    expect(r.body.draft.status).toBe('sent');
    expect(s.unipile().map((c) => `${c.method} ${c.url.slice(UNIPILE.length)}`)).toEqual([
      'POST /api/v1/chats/chat-robert/messages',
    ]);
    const [d] = await t.db.sql<{ thread_external_id: string | null }>`
      select thread_external_id from orbit.drafts where id = ${s.draftId}::uuid`;
    expect(d!.thread_external_id).toBe('chat-robert');
    // no request went, so none is marked as waiting
    const marks = await t.db.sql`select 1 from orbit.linkedin_connects where user_id = ${s.userId}::uuid`;
    expect(marks).toEqual([]);
  });

  it('the message goes into their one-to-one chat, never a group chat they are both in', async () => {
    const s = await setup(
      (c) => (c.url.endsWith('/chats/chat-one/messages') ? jsonRes(201, { message_id: 'm-one' }) : undefined),
      { memberId: 'ACoAALou' },
    );
    await addThread(
      t,
      s.userId,
      s.personId,
      [{ direction: 'in', at: iso(30 * DAY), body: 'Good to meet you at the panel.' }],
      { provider: 'linkedin', externalId: 'chat-one' },
    );
    // a newer chat with two other people in it
    const other = await addPerson(t, s.userId, { name: 'Gia Group', memberId: 'ACoAAGia' });
    const group = await addThread(
      t,
      s.userId,
      s.personId,
      [{ direction: 'in', at: iso(1 * DAY), body: 'See everyone Thursday.' }],
      { provider: 'linkedin', externalId: 'chat-group' },
    );
    await t.db.sql`
      update orbit.threads set participant_person_ids = ${[s.personId, other]}::uuid[]
       where id = ${group.threadId}::uuid`;
    expect((await s.send()).body.draft.status).toBe('sent');
    expect(s.unipile().map((c) => `${c.method} ${c.url.slice(UNIPILE.length)}`)).toEqual([
      'POST /api/v1/chats/chat-one/messages',
    ]);
  });

  it('someone who answered a chat that started on LinkedIn is never sent a request when LinkedIn refuses the chat', async () => {
    const s = await setup((c) => (c.url.endsWith('/api/v1/chats') ? jsonRes(422, {}) : undefined), {
      memberId: 'ACoAALou',
    });
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, data)
      values (${s.userId}::uuid, ${s.personId}::uuid, 'replied', ${{ bumpCount: 0, outreachChannel: 'linkedin' }}::jsonb)`;
    expect((await s.send()).body.draft).toMatchObject({ status: 'failed', error: 'unipile_422' });
    expect(s.unipile().some((c) => c.url.endsWith('/users/invite'))).toBe(false);
  });

  it('a bare note with no answer is not a conversation: with nothing else known the words still go as a request', async () => {
    // no thread, no reply, not connected: the rule says connect (the case every other test here starts from)
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(422, { detail: 'recipient cannot be reached' })
          : c.url.endsWith('/api/v1/users/invite')
            ? jsonRes(201, { invitation_id: 'inv-note' })
            : undefined,
      { memberId: 'ACoAALou' },
    );
    // they answered by email only: that says nothing about LinkedIn
    await addThread(t, s.userId, s.personId, [
      { direction: 'out', at: iso(20 * DAY), body: 'Hi Lou, quick question about your team.' },
      { direction: 'in', at: iso(19 * DAY), body: 'Sure, ask away.' },
    ]);
    expect((await s.send()).body.draft.status).toBe('sent');
    expect(s.unipile().some((c) => c.url.endsWith('/users/invite'))).toBe(true);
  });

  // ---- a message the student wrote in the app (a person's page, Drafts): the server never composed it -------------

  it('keeps a message the student wrote in the app and sends it on the tap, like one it composed', async () => {
    const s = await setup(
      (c) => (c.url.endsWith('/chats/chat-lou/messages') ? jsonRes(201, { message_id: 'm-own' }) : undefined),
      { memberId: 'ACoAALou', chat: true },
    );
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'reply', channel: 'linkedin' },
    });
    expect(r.status).toBe(200);
    expect(r.body.draft).toMatchObject({ id, status: 'sent' });
    const sent = s.unipile().filter((c) => c.method === 'POST');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ account_id: 'acc-li', text: OWN_WORDS });
    const [d] = await t.db.sql<{ body: string; generated_by: string; channel: string; kind: string }>`
      select body, generated_by, channel, kind from orbit.drafts where id = ${id}::uuid and user_id = ${s.userId}::uuid`;
    expect(d).toEqual({ body: OWN_WORDS, generated_by: 'user', channel: 'linkedin', kind: 'reply' });
    // the student's own words are not an edit of Orbit's
    const edits = await t.db.sql`select 1 from orbit.draft_edits where draft_id = ${id}::uuid`;
    expect(edits).toHaveLength(0);
    // the same tap again (a double click, a retry after a lost answer) never sends a second copy
    const again = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'reply', channel: 'linkedin' },
    });
    expect(again.body.draft.status).toBe('sent');
    expect(s.unipile().filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('a first message to someone who is not a connection goes as a request with the words as its note', async () => {
    const s = await setup(
      (c) =>
        c.method === 'GET' && c.url.includes('/api/v1/users/loulink')
          ? jsonRes(200, { provider_id: 'ACoAALou' })
          : c.url.endsWith('/api/v1/chats')
            ? jsonRes(422, { detail: 'recipient cannot be reached' })
            : c.url.endsWith('/api/v1/users/invite')
              ? jsonRes(201, { invitation_id: 'inv-own' })
              : undefined,
      { linkedinUrl: 'https://www.linkedin.com/in/loulink' },
    );
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'outreach', channel: 'linkedin' },
    });
    expect(r.body.draft.status).toBe('sent');
    const invite = s.unipile().find((c) => c.url.endsWith('/users/invite'))!;
    expect(invite.body).toMatchObject({ account_id: 'acc-li', provider_id: 'ACoAALou', message: OWN_WORDS });
  });

  it('nothing is kept or sent without the tap', async () => {
    const s = await setup(() => jsonRes(201, { message_id: 'never' }), { memberId: 'ACoAALou', chat: true });
    const id = crypto.randomUUID();
    for (const extra of [{}, { confirm: false }, { sendAt: new Date().toISOString() }]) {
      const r = await s.call<{ error?: { code?: string } }>('/drafts/approve', s.token, {
        draftId: id,
        body: OWN_WORDS,
        write: { personId: s.personId, kind: 'reply', channel: 'linkedin' },
        ...extra,
      });
      expect(r.status).toBe(409);
    }
    expect(await t.db.sql`select 1 from orbit.drafts where id = ${id}::uuid`).toHaveLength(0);
    expect(s.unipile()).toHaveLength(0);
  });

  it('only for one of the student own people, never another channel, and never over another account draft', async () => {
    const s = await setup(() => jsonRes(201, { message_id: 'never' }), { memberId: 'ACoAALou', chat: true });
    const other = await setup(() => jsonRes(201, { message_id: 'never' }), { memberId: 'ACoAAOther' });
    const write = { personId: s.personId, kind: 'reply', channel: 'linkedin' };
    const tries: [Record<string, unknown>, number][] = [
      // only LinkedIn and email are written this way (an email has its own tests)
      [{ draftId: crypto.randomUUID(), write: { ...write, channel: 'sms' } }, 400],
      [{ draftId: crypto.randomUUID(), write: { ...write, kind: 'not_a_kind' } }, 400],
      // someone in another account
      [{ draftId: crypto.randomUUID(), write: { ...write, personId: other.personId } }, 404],
      // an id another account's draft already has
      [{ draftId: other.draftId, write }, 404],
    ];
    for (const [req, status] of tries) {
      const r = await s.call('/drafts/approve', s.token, { body: OWN_WORDS, confirm: true, ...req });
      expect(r.status).toBe(status);
    }
    expect(s.unipile()).toHaveLength(0);
    expect(other.unipile()).toHaveLength(0);
    const [d] = await t.db.sql<{ user_id: string; status: string }>`
      select user_id, status from orbit.drafts where id = ${other.draftId}::uuid`;
    expect(d).toEqual({ user_id: other.userId, status: 'draft' });
  });

  it('without LinkedIn linked the words are kept and the answer says why they did not go', async () => {
    const s = await setup(() => jsonRes(201, { message_id: 'never' }), { memberId: 'ACoAALou', chat: true });
    await t.db.sql`update orbit.integration_accounts set status = 'parked', external_account_id = null
                    where user_id = ${s.userId}::uuid and provider = 'linkedin'`;
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'reply', channel: 'linkedin' },
    });
    expect(r.body.draft).toMatchObject({ status: 'failed', error: 'linkedin_not_connected' });
    expect(s.unipile()).toHaveLength(0);
  });

  it('a rule that stops the student own words says which, and the next tap is checked afresh', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/chats/chat-lou/messages') ? jsonRes(201, { message_id: 'm-own-2' }) : undefined,
      { memberId: 'ACoAALou', chat: true },
    );
    const id = crypto.randomUUID();
    const write = { personId: s.personId, kind: 'reply', channel: 'linkedin' };
    await t.db
      .sql`update orbit.people set headline = 'Sophomore at Lincoln High School' where id = ${s.personId}::uuid`;
    const stopped = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write,
    });
    expect(stopped.body.draft).toMatchObject({ status: 'cancelled', cancelReason: 'minor' });
    expect(s.unipile()).toHaveLength(0);
    // the reason is gone (the profile was read wrong): the same draft, tapped again, goes
    await t.db.sql`update orbit.people set headline = 'Product manager' where id = ${s.personId}::uuid`;
    const again = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write,
    });
    expect(again.body.draft.status).toBe('sent');
  });

  it('connection requests are counted, and the day limit stops the next one before it reaches LinkedIn', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(422, { detail: 'recipient cannot be reached' })
          : c.url.endsWith('/api/v1/users/invite')
            ? jsonRes(201, { invitation_id: 'inv-counted' })
            : undefined,
      { memberId: 'ACoAALou' },
    );
    const write = { personId: s.personId, kind: 'outreach', channel: 'linkedin' };
    const first = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: crypto.randomUUID(),
      body: OWN_WORDS,
      confirm: true,
      write,
    });
    expect(first.body.draft.status).toBe('sent');
    const counted = await t.db.sql`
      select 1 from orbit.audit_log where user_id = ${s.userId}::uuid and action = 'linkedin.invite'`;
    expect(counted).toHaveLength(1);
    // fourteen more today: the day is full
    for (let i = 0; i < 14; i++)
      await t.db.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${s.userId}::uuid, 'user', 'linkedin.invite', 'drafts', ${crypto.randomUUID()}, '{}'::jsonb)`;
    const invitesBefore = s.unipile().filter((c) => c.url.endsWith('/users/invite')).length;
    // the first request is still out: a second note to the same person is never a second request
    const again = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: crypto.randomUUID(),
      body: OWN_WORDS,
      confirm: true,
      write,
    });
    expect(again.body.draft).toMatchObject({ status: 'failed', error: 'linkedin_already_invited' });
    // with that request gone (withdrawn), the day limit is what stops the next one
    await t.db.sql`delete from orbit.linkedin_connects where user_id = ${s.userId}::uuid`;
    const next = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: crypto.randomUUID(),
      body: OWN_WORDS,
      confirm: true,
      write,
    });
    expect(next.body.draft).toMatchObject({ status: 'failed', error: 'linkedin_invite_daily_cap' });
    expect(s.unipile().filter((c) => c.url.endsWith('/users/invite'))).toHaveLength(invitesBefore);
  });
});

// ---- tracked: a message Orbit sends on LinkedIn is stored at once, and their answer lands on it ----------------------

describe('a LinkedIn message sent from Orbit is tracked', () => {
  const LOU_REPLY = 'Thanks for reaching out, happy to chat next week.';
  /** A chat the app opened for them before the student wrote: the student's own words are kept without it. */
  const openChat = async (userId: string, personId: string, stage = 'identified') => {
    const [c] = await t.db.sql<{ id: string }>`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
      values (${userId}::uuid, ${personId}::uuid, ${stage}, now() - interval '2 days',
              ${{ source: 'manual', goalTags: [], bumpCount: 0, priority: 2 }}::jsonb)
      returning id`;
    return c!.id;
  };
  const chatRow = async (id: string) =>
    (
      await t.db.sql<{ stage: string; data: Record<string, unknown> }>`
        select stage, data from orbit.chats where id = ${id}::uuid`
    )[0]!;

  it('stores the chat as a thread with the person on it, the message outbound, and links the draft and chat', async () => {
    const s = await setup(
      (c) =>
        c.method === 'GET' && c.url.includes('/api/v1/users/loulink')
          ? jsonRes(200, { provider_id: 'ACoAALou' })
          : c.url.endsWith('/api/v1/chats')
            ? jsonRes(201, { object: 'ChatStarted', message_id: 'm-first', chat_id: 'chat-first' })
            : undefined,
      { linkedinUrl: 'https://www.linkedin.com/in/loulink' },
    );
    const chatId = await openChat(s.userId, s.personId);
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'outreach', channel: 'linkedin' },
    });
    expect(r.body.draft.status).toBe('sent');
    const [d] = await t.db.sql<{ chat_id: string | null; thread_external_id: string; sent_at: Date }>`
      select chat_id, thread_external_id, sent_at from orbit.drafts where id = ${id}::uuid`;
    expect(d).toMatchObject({ chat_id: chatId, thread_external_id: 'chat-first' });
    const threads = await t.db.sql<{
      id: string;
      participant_person_ids: string[];
      chat_id: string | null;
      is_networking: boolean;
      message_count: number;
      last_direction: string;
    }>`
      select id, participant_person_ids, chat_id, is_networking, message_count, last_direction from orbit.threads
       where user_id = ${s.userId}::uuid and provider = 'linkedin' and external_id = 'chat-first'`;
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      participant_person_ids: [s.personId],
      chat_id: chatId,
      is_networking: true,
      message_count: 1,
      last_direction: 'out',
    });
    const msgs = await t.db.sql<{
      external_id: string;
      direction: string;
      to_person_ids: string[];
      body_text: string;
    }>`
      select external_id, direction, to_person_ids, body_text from orbit.messages
       where thread_id = ${threads[0]!.id}::uuid`;
    expect(msgs).toEqual([
      { external_id: 'm-first', direction: 'out', to_person_ids: [s.personId], body_text: OWN_WORDS },
    ]);
    // the chat counts the send: out of warming, with its first and last outbound times
    const c = await chatRow(chatId);
    expect(c.stage).toBe('outreach_sent');
    expect(c.data).toMatchObject({
      lastOutboundAt: new Date(d!.sent_at).toISOString(),
      firstOutreachAt: new Date(d!.sent_at).toISOString(),
      outreachChannel: 'linkedin',
    });
  });

  it('their reply, read by the LinkedIn sync, lands in that thread, sets the reply time and moves the chat to replied', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(201, { object: 'ChatStarted', message_id: 'm-hello', chat_id: 'chat-hello' })
          : undefined,
      { memberId: 'ACoAALou' },
    );
    const chatId = await openChat(s.userId, s.personId);
    const id = crypto.randomUUID();
    const sent = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'outreach', channel: 'linkedin' },
    });
    expect(sent.body.draft.status).toBe('sent');
    const [d] = await t.db.sql<{ sent_at: Date }>`select sent_at from orbit.drafts where id = ${id}::uuid`;
    const sentAt = new Date(d!.sent_at).getTime();
    const replyAt = new Date(sentAt + 3_600_000).toISOString();

    // an hour later Lou answers on LinkedIn; the hourly sync reads it through a fake Unipile (no webhook)
    await clearQueues(t);
    const unipile = new FakeUnipile();
    unipile.chats = [
      {
        id: 'chat-hello',
        attendees: [
          { id: 'att-me', provider_id: 'ACoMaya', name: 'Sam Rivera', is_self: 1 },
          { id: 'att-lou', provider_id: 'ACoAALou', name: 'Lou Link' },
        ],
        messages: [
          {
            id: 'm-hello',
            sender_id: 'ACoMaya',
            text: OWN_WORDS,
            timestamp: new Date(sentAt).toISOString(),
            is_sender: 1,
          },
          { id: 'm-lou-reply', sender_id: 'ACoAALou', text: LOU_REPLY, timestamp: replyAt, is_sender: 0 },
        ],
      },
    ];
    // a full pass ended a day ago: this hour's sync is a short one
    const passEnded = new Date(sentAt - 86_400_000).toISOString();
    await t.db.sql`
      update orbit.integration_accounts
         set sync_state = ${{ linkedin: { stage: 'done', syncedAt: passEnded, chatsSince: passEnded, selfMemberId: 'ACoMaya' } }}::jsonb
       where user_id = ${s.userId}::uuid and provider = 'linkedin'`;
    const time = virtualTime(sentAt + 3_700_000);
    const handlers = defaultHandlers({
      fetch: unipile.fetch,
      unipile: { apiKey: 'unipile-placeholder', baseUrl: 'https://api.unipile.test' },
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    await t.db
      .sql`select orbit.enqueue('orbit_sync', ${{ kind: 'sync.linkedin', userId: s.userId, payload: { mode: 'sync', reason: 'poll' } }}::jsonb, 0)`;
    await drain(t, handlers, () => new Date(sentAt + 3_700_000));
    expect(
      (await jobRuns(t.db, s.userId)).find((r) => r.kind === 'sync.linkedin')?.status,
      'the sync ran',
    ).toBe('ok');

    // one thread, the student's message once (the sync's copy has the same id), and the answer from Lou
    const msgs = await t.db.sql<{ external_id: string; direction: string; from_person_id: string | null }>`
      select m.external_id, m.direction, m.from_person_id from orbit.messages m
        join orbit.threads t on t.id = m.thread_id
       where m.user_id = ${s.userId}::uuid and t.external_id = 'chat-hello' order by m.sent_at`;
    expect(msgs).toEqual([
      { external_id: 'm-hello', direction: 'out', from_person_id: null },
      { external_id: 'm-lou-reply', direction: 'in', from_person_id: s.personId },
    ]);
    const c = await chatRow(chatId);
    expect(c.data.lastInboundAt).toBe(replyAt);
    expect(c.stage).toBe('replied');
    const [moved] = await t.db.sql<{ from_stage: string; reason: string }>`
      select from_stage, reason from orbit.stage_events where chat_id = ${chatId}::uuid and to_stage = 'replied'`;
    expect(moved!.from_stage).toBe('outreach_sent');
    expect(moved!.reason).toMatch(/^linkedin_reply:/);
  });

  it('a connection request links the draft and moves the chat; there is no conversation to store until they write', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(422, { detail: 'recipient cannot be reached' })
          : c.url.endsWith('/api/v1/users/invite')
            ? jsonRes(201, { invitation_id: 'inv-tracked' })
            : undefined,
      { memberId: 'ACoAALou' },
    );
    const chatId = await openChat(s.userId, s.personId, 'identified');
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'outreach', channel: 'linkedin' },
    });
    expect(r.body.draft.status).toBe('sent');
    const [d] = await t.db.sql<{ chat_id: string | null; thread_external_id: string | null }>`
      select chat_id, thread_external_id from orbit.drafts where id = ${id}::uuid`;
    expect(d).toEqual({ chat_id: chatId, thread_external_id: null });
    expect((await chatRow(chatId)).stage).toBe('outreach_sent');
    expect(
      await t.db.sql`select 1 from orbit.threads where user_id = ${s.userId}::uuid and provider = 'linkedin'`,
    ).toHaveLength(0);
  });

  it('a chat the app opens after the send, pushed up, takes the draft', async () => {
    const s = await setup(
      (c) =>
        c.url.endsWith('/api/v1/chats')
          ? jsonRes(201, { object: 'ChatStarted', message_id: 'm-push', chat_id: 'chat-push' })
          : undefined,
      { memberId: 'ACoAALou' },
    );
    const id = crypto.randomUUID();
    const r = await s.call<Sent>('/drafts/approve', s.token, {
      draftId: id,
      body: OWN_WORDS,
      confirm: true,
      write: { personId: s.personId, kind: 'outreach', channel: 'linkedin' },
    });
    expect(r.body.draft.status).toBe('sent');
    const chatId = crypto.randomUUID();
    const pushed = await s.call<{ results: { ok: boolean }[] }>('/sync/push', s.token, {
      changes: [
        {
          table: 'chats',
          op: 'upsert',
          id: chatId,
          row: {
            personId: s.personId,
            stage: 'outreach_sent',
            stageEnteredAt: new Date().toISOString(),
            data: { source: 'manual', goalTags: [], bumpCount: 0, priority: 2 },
          },
        },
      ],
    });
    expect(pushed.body.results[0]!.ok).toBe(true);
    const [d] = await t.db.sql<{ chat_id: string | null; sent_at: Date }>`
      select chat_id, sent_at from orbit.drafts where id = ${id}::uuid`;
    expect(d!.chat_id).toBe(chatId);
    // and what is stored with them counts on it at once
    expect((await chatRow(chatId)).data.lastOutboundAt).toBe(new Date(d!.sent_at).toISOString());
  });
});
