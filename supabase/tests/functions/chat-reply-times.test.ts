/**
 * A chat's reply and send times on the server (ingest/chatTimes.ts), and the backfill that sets them for what is
 * stored already (migrations/20261223_orbit_chat_reply_times.sql). The browser counts "Replies, last day" and the
 * reply rate from a chat's lastInboundAt; on an account nothing set it, so a student with a reply read 0.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepChatTimes, moveOnReply } from '../../functions/_shared/ingest/chatTimes.ts';
import { addPerson, addThread, DAY, iso, signedInUser } from '../helpers/agents.ts';
import { freshDb, migrationSql, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const BACKFILL = '20261223_orbit_chat_reply_times.sql';
/** one clock for the whole file, so a time written and the time expected are the same instant */
const T = Date.now();
const ago = (ms: number) => iso(ms, T);

async function chat(
  userId: string,
  personId: string,
  stage: string,
  data: Record<string, unknown> = {},
  o: { enteredAt?: string; createdAt?: string } = {},
): Promise<string> {
  const [c] = await t.db.sql<{ id: string }>`
    insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data, created_at)
    values (${userId}::uuid, ${personId}::uuid, ${stage}, ${o.enteredAt ?? ago(20 * DAY)}::timestamptz,
            ${{ source: 'manual', goalTags: [], bumpCount: 0, priority: 2, ...data }}::jsonb,
            ${o.createdAt ?? ago(21 * DAY)}::timestamptz)
    returning id`;
  return c!.id;
}

const chatRow = async (id: string) =>
  (
    await t.db.sql<{ stage: string; data: Record<string, unknown>; updated_at: Date }>`
      select stage, data, updated_at from orbit.chats where id = ${id}::uuid`
  )[0]!;

async function sentDraft(
  userId: string,
  personId: string,
  o: { channel?: string; kind?: string; sentAt: string; chatId?: string | null; thread?: string | null },
): Promise<string> {
  const [d] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, chat_id, channel, kind, body, status, sent_at, thread_external_id,
                              generated_by)
    values (${userId}::uuid, ${personId}::uuid, ${o.chatId ?? null}::uuid, ${o.channel ?? 'linkedin'},
            ${o.kind ?? 'outreach'}, 'Hi there, would love to hear how you got into product.', 'sent',
            ${o.sentAt}::timestamptz, ${o.thread ?? null}, 'user')
    returning id`;
  return d!.id;
}

describe('keepChatTimes', () => {
  it('sets the reply and send times from the messages of the threads that changed, forward only', async () => {
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ana Reply', email: 'ana@reply.test' });
    const c = await chat(userId, p, 'outreach_sent', { firstOutreachAt: ago(5 * DAY) });
    const th = await addThread(t, userId, p, [
      { direction: 'out', at: ago(5 * DAY), body: 'Hi Ana, would you have 15 minutes?' },
      { direction: 'in', at: ago(2 * DAY), body: 'Happy to, how is Thursday?' },
    ]);
    expect(await keepChatTimes(t.db, userId, { threadIds: [th.threadId] })).toEqual([c]);
    const row = await chatRow(c);
    expect(row.data.lastInboundAt).toBe(ago(2 * DAY));
    expect(row.data.lastOutboundAt).toBe(ago(5 * DAY));
    // the stage is the classifier's to move (moveOnReply), never the ingest's
    expect(row.stage).toBe('outreach_sent');
    // nothing new: nothing written, updated_at stays
    expect(await keepChatTimes(t.db, userId, { threadIds: [th.threadId] })).toEqual([]);
    expect((await chatRow(c)).updated_at).toEqual(row.updated_at);
  });

  it('someone who wrote first, or before the outreach, has not replied; a chat past its first reply takes any', async () => {
    const { userId } = await signedInUser(t);
    const first = await addPerson(t, userId, { name: 'Wen First', email: 'wen@first.test' });
    const early = await addPerson(t, userId, { name: 'Eli Early', email: 'eli@early.test' });
    const talking = await addPerson(t, userId, { name: 'Tia Talking', email: 'tia@talking.test' });
    const c1 = await chat(userId, first, 'identified');
    const c2 = await chat(
      userId,
      early,
      'outreach_sent',
      { firstOutreachAt: ago(3 * DAY) },
      { enteredAt: ago(3 * DAY) },
    );
    const c3 = await chat(userId, talking, 'scheduling');
    const threads = [
      await addThread(t, userId, first, [
        { direction: 'in', at: ago(1 * DAY), body: 'Hi, I saw your profile.' },
      ]),
      await addThread(t, userId, early, [
        { direction: 'in', at: ago(4 * DAY), body: 'An older note from Eli.' },
      ]),
      await addThread(t, userId, talking, [{ direction: 'in', at: ago(1 * DAY), body: 'See you then.' }]),
    ].map((x) => x.threadId);
    const written = await keepChatTimes(t.db, userId, { threadIds: threads });
    expect(written).toEqual([c3]);
    expect((await chatRow(c1)).data.lastInboundAt).toBeUndefined();
    expect((await chatRow(c2)).data.lastInboundAt).toBeUndefined();
    expect((await chatRow(c3)).data.lastInboundAt).toBe(ago(1 * DAY));
  });

  it('a LinkedIn connection request sent from Orbit counts as the outreach a reply answers', async () => {
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ray Request', memberId: 'ACoRay' });
    const c = await chat(userId, p, 'identified', {}, { createdAt: ago(4 * DAY) });
    await sentDraft(userId, p, { sentAt: ago(3 * DAY), chatId: c });
    // they accepted and wrote: a new chat at LinkedIn, stored by the sync
    const th = await addThread(
      t,
      userId,
      p,
      [{ direction: 'in', at: ago(1 * DAY), body: 'Thanks for connecting.' }],
      {
        provider: 'linkedin',
        externalId: 'chat-ray',
      },
    );
    await keepChatTimes(t.db, userId, { threadIds: [th.threadId] });
    expect((await chatRow(c)).data).toMatchObject({
      lastInboundAt: ago(1 * DAY),
      lastOutboundAt: ago(3 * DAY),
    });
  });
});

describe('moveOnReply', () => {
  it('moves the chat waiting on them to replied once, and never for an auto-reply or a message before the outreach', async () => {
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Mo Mover', email: 'mo@mover.test' });
    const c = await chat(
      userId,
      p,
      'outreach_sent',
      { firstOutreachAt: ago(5 * DAY) },
      { enteredAt: ago(5 * DAY) },
    );
    const th = await addThread(t, userId, p, [
      { direction: 'in', at: ago(6 * DAY), body: 'An older note.' },
      { direction: 'out', at: ago(5 * DAY), body: 'Hi Mo, would you have 15 minutes?' },
      { direction: 'in', at: ago(4 * DAY), body: 'I am out of the office until Monday.' },
      { direction: 'in', at: ago(3 * DAY), body: 'Back now, happy to chat.' },
    ]);
    const [older, , away, answer] = th.messageIds;
    const now = new Date();
    expect(await moveOnReply(t.db, userId, older!, 'interested', now)).toBeNull();
    expect(await moveOnReply(t.db, userId, away!, 'out_of_office', now)).toBeNull();
    expect(await moveOnReply(t.db, userId, answer!, 'decline', now)).toBeNull();
    expect((await chatRow(c)).stage).toBe('outreach_sent');
    expect(await moveOnReply(t.db, userId, answer!, 'interested', now)).toBe(c);
    expect((await chatRow(c)).stage).toBe('replied');
    // a second reply finds nothing waiting
    expect(await moveOnReply(t.db, userId, answer!, 'interested', now)).toBeNull();
    const events = await t.db.sql<{ from_stage: string; reason: string }>`
      select from_stage, reason from orbit.stage_events where chat_id = ${c}::uuid and to_stage = 'replied'`;
    expect(events).toEqual([{ from_stage: 'outreach_sent', reason: `gmail_reply:${answer}` }]);
  });
});

describe('the backfill migration', () => {
  it('links sent drafts and threads to chats and sets the times; a second run changes nothing', async () => {
    const { userId } = await signedInUser(t);
    // a LinkedIn request the student wrote (no chat on the draft), then the chat the app opened for it
    const lou = await addPerson(t, userId, { name: 'Lou Linked', memberId: 'ACoLou' });
    const louDraft = await sentDraft(userId, lou, { sentAt: ago(2 * DAY) });
    const louChat = await chat(userId, lou, 'outreach_sent', {}, { createdAt: ago(2 * DAY - 60_000) });
    // an email with its chat and thread, and the reply the sync stored
    const gus = await addPerson(t, userId, { name: 'Gus Mail', email: 'gus@mail.test' });
    const gusChat = await chat(userId, gus, 'outreach_sent', { firstOutreachAt: ago(3 * DAY) });
    const gusThread = await addThread(t, userId, gus, [
      { direction: 'out', at: ago(3 * DAY), body: 'Hi Gus, would you have 15 minutes?' },
      { direction: 'in', at: ago(1 * DAY), body: 'Sure, Friday works.' },
    ]);
    await sentDraft(userId, gus, {
      channel: 'gmail',
      sentAt: ago(3 * DAY),
      chatId: gusChat,
      thread: gusThread.externalId,
    });
    // someone who wrote first: no reply
    const wen = await addPerson(t, userId, { name: 'Wen Wrote', email: 'wen@wrote.test' });
    const wenChat = await chat(userId, wen, 'identified');
    await addThread(t, userId, wen, [{ direction: 'in', at: ago(1 * DAY), body: 'Hello there.' }]);

    await t.pg.exec(migrationSql(BACKFILL));
    const [d] = await t.db.sql<{
      chat_id: string | null;
    }>`select chat_id from orbit.drafts where id = ${louDraft}::uuid`;
    expect(d!.chat_id).toBe(louChat);
    expect((await chatRow(louChat)).data.lastOutboundAt).toBe(ago(2 * DAY));
    expect((await chatRow(gusChat)).data).toMatchObject({
      lastInboundAt: ago(1 * DAY),
      lastOutboundAt: ago(3 * DAY),
    });
    const [th] = await t.db.sql<{ chat_id: string | null }>`
      select chat_id from orbit.threads where id = ${gusThread.threadId}::uuid`;
    expect(th!.chat_id).toBe(gusChat);
    expect((await chatRow(wenChat)).data.lastInboundAt).toBeUndefined();
    // stages are left as they are
    expect((await chatRow(gusChat)).stage).toBe('outreach_sent');

    const snapshot = async () =>
      t.db.sql`
        select 'chat' as k, id::text, data::text as v, updated_at::text as at from orbit.chats where user_id = ${userId}::uuid
        union all
        select 'draft', id::text, coalesce(chat_id::text, ''), updated_at::text from orbit.drafts where user_id = ${userId}::uuid
        union all
        select 'thread', id::text, coalesce(chat_id::text, ''), updated_at::text from orbit.threads where user_id = ${userId}::uuid
        order by 1, 2`;
    const before = await snapshot();
    await t.pg.exec(migrationSql(BACKFILL));
    expect(await snapshot()).toEqual(before);
  });
});
