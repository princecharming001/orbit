/** POST /people/history: a person's whole story for their page, past the pull's networking and 180-day filters. */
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

const post = (token: string, body: unknown) =>
  new Request(`${BASE}/people/history`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('/people/history', () => {
  it('returns every thread with them, whatever its category or age, its messages and their meetings, as the pull shapes them', async () => {
    const { userId, token } = await signedIn();
    const handler = makeApiHandler({ env: { sessionSecret: SECRET }, db: t.db, take: memoryTake() });
    const [eric] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, strength, primary_email)
      values (${userId}::uuid, 'Eric Cheng', 'eric cheng', 0.4, 'eric@jobright.ai') returning id`;
    const [other] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, strength) values (${userId}::uuid, 'Bo', 'bo', 0.1) returning id`;
    const thread = async (cat: string, networking: boolean, lastAt: string, who: string) =>
      (
        await t.db.sql<{ id: string }>`
          insert into orbit.threads (user_id, provider, external_id, subject, participant_person_ids, participant_count,
                                     first_at, last_at, message_count, category, is_networking)
          values (${userId}::uuid, 'gmail', ${`x-${Math.random()}`}, ${`About ${cat}`}, ${[who]}::uuid[], 1,
                  ${lastAt}::timestamptz, ${lastAt}::timestamptz, 1, ${cat}, ${networking}) returning id`
      )[0]!.id;
    const recruiting = await thread('recruiting_process', false, '2025-01-10T10:00:00Z', eric!.id);
    const networking = await thread('networking', true, '2026-10-01T10:00:00Z', eric!.id);
    await thread('networking', true, '2026-10-02T10:00:00Z', other!.id);
    for (const [threadId, dir, at] of [
      [recruiting, 'in', '2025-01-10T10:00:00Z'],
      [networking, 'out', '2026-10-01T10:00:00Z'],
    ] as const)
      await t.db.sql`
        insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_addr, to_addrs,
                                    from_person_id, to_person_ids, sent_at, subject, body_text)
        values (${userId}::uuid, ${threadId}::uuid, 'gmail', ${`m-${Math.random()}`}, ${dir},
                ${dir === 'in' ? 'eric@jobright.ai' : 'me@example.com'},
                ${dir === 'in' ? ['me@example.com'] : ['eric@jobright.ai']}::text[],
                ${dir === 'in' ? eric!.id : null}::uuid, ${dir === 'out' ? [eric!.id] : []}::uuid[],
                ${at}::timestamptz, 'Hello', 'Hi Eric')`;
    await t.db.sql`
      insert into orbit.calendar_events (user_id, external_id, title, start_at, end_at, attendees, attendee_person_ids)
      values (${userId}::uuid, 'ev-1', 'Coffee with Eric', '2026-09-01T16:00:00Z', '2026-09-01T16:30:00Z', '[]'::jsonb,
              ${[eric!.id]}::uuid[])`;
    const r = await handler(post(token, { personId: eric!.id }));
    expect(r.status).toBe(200);
    const h = (await r.json()) as {
      threads: Record<string, unknown>[];
      messages: Record<string, unknown>[];
      events: Record<string, unknown>[];
    };
    // both of his threads, the newest first, never someone else's
    expect(h.threads.map((x) => x.id)).toEqual([networking, recruiting]);
    expect(h.threads[1]).toMatchObject({ category: 'recruiting_process', lastMessageAt: expect.any(String) });
    expect(h.messages).toHaveLength(2);
    expect(h.messages.map((m) => m.direction).sort()).toEqual(['inbound', 'outbound']);
    expect(h.messages[0]).not.toHaveProperty('embedding');
    expect(h.events).toEqual([
      expect.objectContaining({ title: 'Coffee with Eric', externalEventId: 'ev-1' }),
    ]);
  });

  it('answers only for the signed-in student’s own people', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const handler = makeApiHandler({ env: { sessionSecret: SECRET }, db: t.db, take: memoryTake() });
    const [theirs] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, strength) values (${b.userId}::uuid, 'Zed', 'zed', 0.1) returning id`;
    expect((await handler(post(a.token, { personId: theirs!.id }))).status).toBe(404);
    expect((await handler(post(a.token, {}))).status).toBe(400);
  });
});

describe('/profile/history', () => {
  it('gives when every networking message and past small meeting was, whatever its age, and no text', async () => {
    const { userId, token } = await signedIn();
    const handler = makeApiHandler({ env: { sessionSecret: SECRET }, db: t.db, take: memoryTake() });
    const person = async (name: string, email: string | null = null) =>
      (
        await t.db.sql<{ id: string }>`
          insert into orbit.people (user_id, display_name, name_norm, strength, primary_email)
          values (${userId}::uuid, ${name}, ${name.toLowerCase()}, 0.4, ${email}) returning id`
      )[0]!.id;
    const eric = await person('Eric Cheng');
    const noted = await person('Nia Noted');
    await t.db
      .sql`update orbit.people set linkedin_connected_on = '2026-10-04T10:00:20Z' where id = ${noted}::uuid`;
    await t.db
      .sql`update orbit.people set linkedin_connected_on = '2025-01-09T10:00:00Z' where id = ${eric}::uuid`;
    const bo = await person('Bo Li');
    const recruiter = await person('Recruiter Rae');
    // the student's own school mailbox
    const me = await person('test user', 'me@school.edu');
    const say = async (
      who: string,
      dir: 'in' | 'out',
      at: string,
      o: { net?: boolean; auto?: boolean; also?: string[]; category?: string } = {},
    ) => {
      const [th] = await t.db.sql<{ id: string }>`
        insert into orbit.threads (user_id, provider, external_id, participant_person_ids, participant_count,
                                   first_at, last_at, message_count, category, is_networking)
        values (${userId}::uuid, 'linkedin', ${`x-${Math.random()}`}, ${[who]}::uuid[], 1, ${at}::timestamptz,
                ${at}::timestamptz, 1, ${o.category ?? 'networking'}, ${o.net ?? true}) returning id`;
      await t.db.sql`
        insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id,
                                    to_person_ids, sent_at, body_text, is_automated)
        values (${userId}::uuid, ${th!.id}::uuid, 'linkedin', ${`m-${Math.random()}`}, ${dir},
                ${dir === 'in' ? who : null}::uuid, ${dir === 'out' ? [who, ...(o.also ?? [])] : []}::uuid[],
                ${at}::timestamptz, 'SECRET WORDS', ${o.auto ?? false})`;
    };
    await say(noted, 'out', '2026-10-04T10:00:00Z');
    await say(eric, 'out', '2025-01-10T10:00:00Z');
    await say(eric, 'in', '2025-01-11T10:00:00Z');
    await say(bo, 'in', '2024-05-01T10:00:00Z', { net: false });
    await say(bo, 'out', '2026-10-01T10:00:00Z');
    await say(recruiter, 'in', '2026-10-02T10:00:00Z', { auto: true });
    await say(me, 'out', '2026-10-03T10:00:00Z');
    // the year grid: a mail to two people is one thing done, whatever the thread is about; a receipt is not one
    const day = 86_400_000;
    // read once: a second ticking over before the checks below would move every one of these
    const today = Math.floor(Date.now() / 1000) * 1000;
    const ago = (d: number) => new Date(today - d * day).toISOString();
    await say(eric, 'out', ago(9), { net: false, category: 'personal', also: [bo] });
    await say(eric, 'out', ago(8), { net: false, category: 'transactional' });
    await say(eric, 'out', ago(400), { net: false, category: 'personal' });
    const meet = (who: string[], start: string, status: string, attendees: unknown[]) => t.db.sql`
      insert into orbit.calendar_events (user_id, external_id, title, start_at, end_at, status, attendees, attendee_person_ids)
      values (${userId}::uuid, ${`e-${Math.random()}`}, 'x', ${start}::timestamptz,
              ${start}::timestamptz + interval '30 minutes', ${status}, ${JSON.stringify(attendees)}::jsonb, ${who}::uuid[])`;
    const yes = { email: 'e@x.co', responseStatus: 'accepted' };
    await meet([eric], '2026-09-01T16:00:00Z', 'confirmed', [yes]);
    await meet([eric, bo], ago(7), 'confirmed', [yes]);
    await meet([eric], '2026-09-02T16:00:00Z', 'cancelled', [yes]);
    await meet([eric], '2026-09-03T16:00:00Z', 'confirmed', [
      { email: 'e@x.co', responseStatus: 'declined' },
    ]);
    await meet([eric], '2026-09-04T16:00:00Z', 'confirmed', [
      yes,
      { self: true, responseStatus: 'declined' },
    ]);
    await meet([eric], '2999-09-05T16:00:00Z', 'confirmed', [yes]);

    const r = await handler(
      new Request(`${BASE}/profile/history`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain('SECRET');
    const h = JSON.parse(text) as {
      self: string[];
      people: [string, number][];
      touches: number[][];
      activity: number[][];
    };
    const sec = (iso: string) => Date.parse(iso) / 1000;
    expect(h.self).toContain(me);
    expect(h.self).not.toContain(eric);
    const recent = h.activity.filter(([, at]) => at! >= sec(ago(9.5)));
    expect(recent).toEqual([
      [1, sec(ago(7))],
      [0, sec(ago(9))],
    ]);
    expect(h.activity.some(([, at]) => at === sec(ago(400)))).toBe(false);
    // the note on a connection request is dated by its acceptance: no day of the year is lit by it
    expect(h.activity.some(([, at]) => at === sec('2026-10-04T10:00:00Z'))).toBe(false);
    const readable = h.touches
      .filter(([, , at]) => at! < sec(ago(9.5)))
      .map(([i, code, at]) => [h.people[i!]![0], code, at]);
    expect(readable).toEqual([
      // the note on a connection request, dated by its acceptance; then a first message with no connection date
      [noted, 5, sec('2026-10-04T10:00:00Z')],
      [bo, 6, sec('2026-10-01T10:00:00Z')],
      [eric, 4, sec('2026-09-01T16:00:00Z')],
      [eric, 2, sec('2025-01-11T10:00:00Z')],
      [eric, 3, sec('2025-01-10T10:00:00Z')],
    ]);
    // mail that is not networking is not counted, but it does say they already knew each other
    expect(new Map(h.people).get(bo)).toBe(sec('2024-05-01T10:00:00Z'));
  });
});
