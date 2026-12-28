/**
 * POST /feedback and GET /admin/feedback (20270223_orbit_feedback.sql): what a student says about Orbit with "/fb",
 * kept once however often it is sent, and read back with who said it and when, by the owner and nobody else.
 */
import { FEEDBACK_LIMITS } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const uuid = () => crypto.randomUUID();

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

async function signedIn(name: string) {
  const sub = `s-${Math.random()}`;
  const email = `${sub}@example.com`;
  const userId = (await upsertGoogleUser(t.db, {
    sub,
    email,
    name,
    scopes: [],
    refreshToken: 'refresh-placeholder',
  }))!;
  return { userId, email, token: (await createSession(t.db, { secret: SECRET }, userId)).accessToken };
}
const handler = (ownerId?: string) =>
  makeApiHandler({
    env: { sessionSecret: SECRET, ...(ownerId ? { ownerId } : {}) } as never,
    db: t.db,
    take: memoryTake(),
  });
const post = (token: string | undefined, body: unknown) =>
  new Request(`${BASE}/feedback`, {
    method: 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const list = (token: string | undefined) =>
  new Request(`${BASE}/admin/feedback`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe('/fb', () => {
  it('gives the owner every note with who said it, when and where, newest first', async () => {
    const owner = await signedIn('The Owner');
    const a = await signedIn('Alex Kim');
    const b = await signedIn('Sam Lee');
    const h = handler(owner.userId);
    const first = { id: uuid(), text: ' the map is slow ', page: '/map', at: '2026-12-01T10:00:00.000Z' };
    expect((await h(post(a.token, first))).status).toBe(200);
    // the same note again, after an answer that was lost
    expect((await h(post(a.token, { ...first, text: 'changed' }))).status).toBe(200);
    expect((await h(post(b.token, { id: uuid(), text: 'love the map' }))).status).toBe(200);
    // someone else's id changes nothing of theirs
    expect((await h(post(b.token, { ...first, text: 'not mine' }))).status).toBe(200);
    const got = await h(list(owner.token));
    expect(got.status).toBe(200);
    const { rows } = (await got.json()) as { rows: Record<string, string>[] };
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ text: 'love the map', name: 'Sam Lee', email: b.email });
    expect(Math.abs(Date.now() - Date.parse(rows[0]!.at!))).toBeLessThan(60_000);
    expect(rows[1]).toMatchObject({
      id: first.id,
      text: 'the map is slow',
      name: 'Alex Kim',
      page: '/map',
      at: first.at,
    });
  });

  it('is the owner’s alone to read, and needs a session', async () => {
    const owner = await signedIn('The Owner');
    const a = await signedIn('Alex Kim');
    expect((await handler(owner.userId)(list(a.token))).status).toBe(404);
    expect((await handler()(list(a.token))).status).toBe(404);
    expect((await handler(owner.userId)(list(undefined))).status).toBe(401);
    expect((await handler()(post(undefined, { id: uuid(), text: 'hi' }))).status).toBe(401);
  });

  it('is never dated later than now', async () => {
    const owner = await signedIn('The Owner');
    const h = handler(owner.userId);
    const id = uuid();
    await h(post(owner.token, { id, text: 'from the future', at: '2090-01-01T00:00:00.000Z' }));
    const { rows } = (await (await h(list(owner.token))).json()) as { rows: { id: string; at: string }[] };
    expect(Date.parse(rows.find((r) => r.id === id)!.at)).toBeLessThanOrEqual(Date.now() + 5000);
  });

  it('refuses nothing said, too much said, a bad id and unknown fields', async () => {
    const a = await signedIn('Alex Kim');
    const h = handler();
    for (const body of [
      { id: uuid(), text: '   ' },
      { id: uuid(), text: 'x'.repeat(FEEDBACK_LIMITS.text + 1) },
      { id: 'nope', text: 'hi' },
      { id: uuid(), text: 'hi', userId: uuid() },
      { id: uuid(), text: 'hi', page: 'x'.repeat(FEEDBACK_LIMITS.page + 1) },
    ])
      expect((await h(post(a.token, body))).status, JSON.stringify(body).slice(0, 60)).toBe(400);
  });

  describe('screenshots', () => {
    const PNG =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const pic = { type: 'image/png', data: PNG, w: 1, h: 1 };
    const one = (token: string, id: string) =>
      new Request(`${BASE}/admin/feedback/shot`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      });

    it('are kept with the note once, in order, and only the owner can open them', async () => {
      const owner = await signedIn('The Owner');
      const a = await signedIn('Alex Kim');
      const h = handler(owner.userId);
      const note = {
        id: uuid(),
        text: 'looks off',
        shots: [
          { ...pic, w: 10 },
          { ...pic, w: 20 },
        ],
      };
      for (let i = 0; i < 2; i++)
        expect(await (await h(post(a.token, note))).json()).toEqual({ saved: true, shots: 2 });
      const { rows } = (await (await h(list(owner.token))).json()) as {
        rows: { id: string; shots?: { id: string; w: number }[] }[];
      };
      const shots = rows.find((r) => r.id === note.id)!.shots!;
      expect(shots.map((s) => s.w)).toEqual([10, 20]);
      expect(await (await h(one(owner.token, shots[1]!.id))).json()).toEqual({ ...pic, w: 20 });
      expect((await h(one(a.token, shots[1]!.id))).status).toBe(404);
      expect((await h(one(owner.token, uuid()))).status).toBe(404);
    });

    it('that are not pictures, too many or too big are refused', async () => {
      const a = await signedIn('Alex Kim');
      const h = handler();
      const big = PNG.slice(0, 12) + 'A'.repeat(Math.ceil(FEEDBACK_LIMITS.shotBytes / 3) * 4);
      for (const shots of [
        [{ ...pic, type: 'image/svg+xml' }],
        [{ ...pic, data: btoa('<svg onload=alert(1)>') }],
        [{ ...pic, type: 'image/jpeg' }],
        [{ ...pic, data: big }],
        Array(FEEDBACK_LIMITS.shots + 1).fill(pic),
      ])
        expect((await h(post(a.token, { id: uuid(), text: 'x', shots }))).status).toBe(400);
    });

    it('stop at the day’s limit, and the words are still kept', async () => {
      const owner = await signedIn('The Owner');
      const a = await signedIn('Alex Kim');
      const h = handler(owner.userId);
      const kept: number[] = [];
      for (let i = 0; i <= FEEDBACK_LIMITS.shotsADay / 4; i++) {
        const r = await h(post(a.token, { id: uuid(), text: `note ${i}`, shots: Array(4).fill(pic) }));
        kept.push(((await r.json()) as { shots: number }).shots);
      }
      expect(kept.reduce((x, y) => x + y)).toBe(FEEDBACK_LIMITS.shotsADay);
      expect(kept.at(-1)).toBe(0);
      const { rows } = (await (await h(list(owner.token))).json()) as { rows: { text: string }[] };
      expect(rows.some((r) => r.text === `note ${FEEDBACK_LIMITS.shotsADay / 4}`)).toBe(true);
    });
  });
});
