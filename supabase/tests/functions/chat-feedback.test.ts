/**
 * POST /chat/feedback and orbit.chat_feedback (20261225_orbit_chat_feedback.sql): a thumbs up or down on one chat
 * answer, one row per student and answer (a new rating replaces it, 0 takes it back), with the context kept as sent,
 * every field checked and limited, and the table closed to everyone but the service role.
 */
import { CHAT_FEEDBACK_LIMITS } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

async function signedIn() {
  const sub = `s-${Math.random()}`;
  const userId = (await upsertGoogleUser(t.db, {
    sub,
    email: `${sub}@example.com`,
    name: 'Test User',
    scopes: [],
    refreshToken: 'refresh-placeholder',
  }))!;
  const tokens = await createSession(t.db, { secret: SECRET }, userId);
  return { userId, token: tokens.accessToken };
}

const handler = () => makeApiHandler({ env: { sessionSecret: SECRET }, db: t.db, take: memoryTake() });
const post = (token: string | undefined, body: unknown) =>
  new Request(`${BASE}/chat/feedback`, {
    method: 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const CONTEXT = {
  question: 'who do I know at Stripe',
  answer: 'Two people: Dana Lee and Kai Ito.',
  tools: [{ name: 'search_network', kind: 'people_table' }],
  model: 'claude-opus-5-5',
  promptVersion: 34,
  turnAt: '2026-12-03T10:00:00.000Z',
};

const rows = (userId: string) =>
  t.db.sql<{
    conversation_id: string;
    turn_id: string;
    rating: number;
    comment: string | null;
    context: Record<string, unknown>;
    created_at: string;
    updated_at: string;
  }>`select conversation_id, turn_id, rating, comment, context, created_at::text, updated_at::text
       from orbit.chat_feedback where user_id = ${userId}::uuid order by turn_id`;

describe('POST /chat/feedback', () => {
  it('keeps a rating with its context, replaces it on a second rating, and deletes it on 0', async () => {
    const { userId, token } = await signedIn();
    const h = handler();
    const up = await h(
      post(token, { conversationId: 'conv_1', turnId: 'toolu_1', rating: 1, context: CONTEXT }),
    );
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ saved: true, rating: 1 });
    let r = await rows(userId);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ conversation_id: 'conv_1', turn_id: 'toolu_1', rating: 1, comment: null });
    expect(r[0]!.context).toEqual(CONTEXT);
    // switching to down, with a line: the same row, replaced
    const down = await h(
      post(token, {
        conversationId: 'conv_1',
        turnId: 'toolu_1',
        rating: -1,
        comment: '  Missed Priya at Stripe  ',
        context: CONTEXT,
      }),
    );
    expect(down.status).toBe(200);
    r = await rows(userId);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ rating: -1, comment: 'Missed Priya at Stripe' });
    // another answer is another row
    await h(
      post(token, { conversationId: 'conv_1', turnId: 'a2', rating: 1, context: { promptVersion: 34 } }),
    );
    expect(await rows(userId)).toHaveLength(2);
    // taking it back deletes it
    const back = await h(post(token, { conversationId: 'conv_1', turnId: 'toolu_1', rating: 0 }));
    expect(await back.json()).toEqual({ saved: true, rating: 0 });
    expect((await rows(userId)).map((x) => x.turn_id)).toEqual(['a2']);
  });

  it('keeps one student apart from another', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const h = handler();
    await h(post(a.token, { conversationId: 'c', turnId: 't', rating: 1 }));
    await h(post(b.token, { conversationId: 'c', turnId: 't', rating: -1 }));
    // b taking theirs back leaves a's
    await h(post(b.token, { conversationId: 'c', turnId: 't', rating: 0 }));
    expect((await rows(a.userId)).map((x) => x.rating)).toEqual([1]);
    expect(await rows(b.userId)).toHaveLength(0);
  });

  it('needs a session', async () => {
    const r = await handler()(post(undefined, { conversationId: 'c', turnId: 't', rating: 1 }));
    expect(r.status).toBe(401);
  });

  it('refuses a bad rating, a bad id, unknown fields and text past its limit', async () => {
    const { userId, token } = await signedIn();
    const h = handler();
    const bad = [
      { conversationId: 'c', turnId: 't', rating: 2 },
      { conversationId: 'c', turnId: 't', rating: '1' },
      { conversationId: '', turnId: 't', rating: 1 },
      { conversationId: 'c d', turnId: 't', rating: 1 },
      { conversationId: 'c'.repeat(CHAT_FEEDBACK_LIMITS.id + 1), turnId: 't', rating: 1 },
      { conversationId: 'c', turnId: 't', rating: -1, comment: 'x'.repeat(CHAT_FEEDBACK_LIMITS.comment + 1) },
      {
        conversationId: 'c',
        turnId: 't',
        rating: 1,
        context: { answer: 'x'.repeat(CHAT_FEEDBACK_LIMITS.answer + 1) },
      },
      { conversationId: 'c', turnId: 't', rating: 1, context: { secret: 'sk-ant-xyz' } },
      { conversationId: 'c', turnId: 't', rating: 1, userId: '00000000-0000-0000-0000-000000000000' },
      {
        conversationId: 'c',
        turnId: 't',
        rating: 1,
        context: { tools: Array.from({ length: CHAT_FEEDBACK_LIMITS.tools + 1 }, () => ({ name: 'x' })) },
      },
    ];
    for (const body of bad) {
      const r = await h(post(token, body));
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    // a body past the size limit is refused before it is read
    const huge = await h(
      post(token, { conversationId: 'c', turnId: 't', rating: 1, pad: 'x'.repeat(40_000) }),
    );
    expect(huge.status).toBe(413);
    expect(await rows(userId)).toHaveLength(0);
  });
});

describe('orbit.chat_feedback', () => {
  it('holds one row per student and answer, ratings of -1 or 1 only, and touches updated_at', async () => {
    const { userId } = await signedIn();
    await t.db.sql`
      insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating) values (${userId}::uuid, 'c', 't', 1)`;
    await expect(
      t.db.sql`
        insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating) values (${userId}::uuid, 'c', 't', -1)`,
    ).rejects.toThrow();
    await expect(
      t.db.sql`
        insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating) values (${userId}::uuid, 'c', 'u', 0)`,
    ).rejects.toThrow();
    const [before] = await rows(userId);
    await new Promise((r) => setTimeout(r, 5));
    await t.db.sql`update orbit.chat_feedback set rating = -1 where user_id = ${userId}::uuid`;
    const [after] = await rows(userId);
    expect(after!.rating).toBe(-1);
    expect(after!.updated_at >= before!.updated_at).toBe(true);
  });

  it('has RLS on and is the service role only', async () => {
    const [rls] = await t.db.sql<{ relrowsecurity: boolean }>`
      select relrowsecurity from pg_class where oid = 'orbit.chat_feedback'::regclass`;
    expect(rls!.relrowsecurity).toBe(true);
    const grants = await t.db.sql<{ grantee: string }>`
      select distinct grantee from information_schema.role_table_grants
       where table_schema = 'orbit' and table_name = 'chat_feedback'`;
    const who = grants.map((g) => g.grantee);
    expect(who).not.toContain('anon');
    expect(who).not.toContain('authenticated');
  });

  it('goes when the account goes', async () => {
    const { userId } = await signedIn();
    await t.db.sql`
      insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating) values (${userId}::uuid, 'c', 't', 1)`;
    await t.db.sql`select orbit.delete_user(${userId}::uuid)`;
    expect(await rows(userId)).toHaveLength(0);
  });
});
