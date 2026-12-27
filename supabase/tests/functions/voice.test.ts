/**
 * The voice on the server (plan 29 §B2.4, §B7): the style card through /settings/profile, the student's sent mail
 * embedded as it is ingested and on demand, so the drafts' exemplars are real; every edit kept as a typed row,
 * whether it came with the approval, through /sync/push on the draft, or as the browser's own record.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadUserRow, styleCardOf } from '../../functions/_shared/compose/context.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { distillVoice, relearnCard } from '../../functions/_shared/voice/voice.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import {
  addPerson,
  agentConfig,
  anthropic,
  api,
  fakeEmbed,
  fakeNet,
  signedInUser,
  userText,
} from '../helpers/agents.ts';
import { FakeGoogle, virtualTime } from '../helpers/fakeApis.ts';
import { clearQueues, connectedUser, drain, fakeTokens } from '../helpers/ingest.ts';
import { fixtureMailbox, NOW } from '../helpers/mailFixtures.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
});

const CARD = {
  greetingPatterns: ['Hi {first},'],
  signoffs: ['Thanks,\nMaya'],
  formality: 0.4,
  avgSentenceWords: 12,
  avgMessageWords: 60,
  contractions: true,
  exclamationsPerMessage: 0,
  emoji: false,
  characteristicPhrases: ['quick question about'],
  avoid: ['circle back'],
  notes: '',
  builtFromCount: 14,
  version: 2,
  sources: { email: 14 },
};

describe('the style card through /settings/profile', () => {
  it('keeps a card of the right shape, refuses a malformed one and removes it on null', async () => {
    const net = fakeNet();
    const call = api(t, net);
    const { userId, token } = await signedInUser(t);
    const ok = await call('/settings/profile', token, { styleCard: CARD });
    expect(ok.status).toBe(200);
    const [u] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${userId}::uuid`;
    expect(u!.settings.style_card).toEqual(CARD);
    const bad = await call('/settings/profile', token, { styleCard: { ...CARD, avoid: 'circle back' } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('styleCard.avoid');
    const gone = await call('/settings/profile', token, { styleCard: null });
    expect(gone.status).toBe(200);
    const [after] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${userId}::uuid`;
    expect(after!.settings.style_card).toBeUndefined();
  });
});

describe('sent mail into embeddings', () => {
  it('embeds the student’s own sent mail as Gmail is ingested, and nobody else’s', async () => {
    const u = await connectedUser(t.db, { email: 'maya@example.com' });
    const time = virtualTime(NOW);
    const google = new FakeGoogle(time, 'maya@example.com');
    google.add(...fixtureMailbox());
    const handlers = defaultHandlers({
      google: fakeTokens(),
      fetch: google.fetch,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
      embed: fakeEmbed,
    });
    await t.db.sql`select orbit.enqueue('orbit_sync', ${{
      kind: 'sync.gmail.backfill',
      userId: u,
      payload: { phase: 'recent' },
      dedupeKey: `gmail-backfill:${u}:recent`,
    }}::jsonb, 0)`;
    await drain(t, handlers, time.now);
    const rows = await t.db.sql<{ direction: string; n: number }>`
      select direction, count(*)::int as n from orbit.messages
       where user_id = ${u}::uuid and embedding is not null group by direction`;
    expect(rows.find((r) => r.direction === 'out')?.n ?? 0).toBeGreaterThan(0);
    expect(rows.find((r) => r.direction === 'in')).toBeUndefined();
  });

  it('voice.embed_sent embeds the newest sent mail that has none, and a missing model changes nothing', async () => {
    const u = await connectedUser(t.db);
    const [th] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id, subject) values (${u}::uuid, 'gmail', 'T-1', 's')
      returning id`;
    const body =
      'Hi Leo,\n\nI am a junior at State and I read your post about the payments team with real interest. Would you have twenty minutes next week to tell me how you got there and what you look for?\n\nThanks,\nMaya';
    for (let i = 0; i < 3; i++)
      await t.db.sql`
        insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, body_text)
        values (${u}::uuid, ${th!.id}::uuid, 'gmail', ${`x-${i}`}, 'out', now() - ${`${i} days`}::interval, ${body})`;
    const none = defaultHandlers({ env: {}, embed: async () => null });
    await t.db
      .sql`select orbit.enqueue('orbit_enrich', ${{ kind: 'voice.embed_sent', userId: u, payload: {} }}::jsonb, 0)`;
    await drain(t, none, () => new Date(NOW));
    const before = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.messages where user_id = ${u}::uuid and embedding is not null`;
    expect(before[0]!.n).toBe(0);
    const handlers = defaultHandlers(agentConfig(fakeNet()));
    await t.db
      .sql`select orbit.enqueue('orbit_enrich', ${{ kind: 'voice.embed_sent', userId: u, payload: {} }}::jsonb, 0)`;
    await drain(t, handlers, () => new Date(NOW));
    const after = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.messages where user_id = ${u}::uuid and embedding is not null`;
    expect(after[0]!.n).toBe(3);
  });
});

const ORBIT_WROTE =
  "Hi Dana,\n\nI'm a junior at State and would love to hear how you got to Stripe. Would you be open to a quick call next week? Thanks either way.\n\nBest,\nSam";
const SAM_SENT =
  "Hi Dana,\n\nI'm a junior at State and would love to hear how you got to Stripe. Would you be open to a call next week?\n\nThanks,\nSam";

async function aDraft(userId: string, personId: string, body = ORBIT_WROTE) {
  const [d] = await t.db.sql<{ id: string; body_original: string }>`
    insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status)
    values (${userId}::uuid, ${personId}::uuid, 'gmail', 'first_touch', 'Stripe', ${body}, 'draft')
    returning id, body_original`;
  return d!;
}

const editsOf = (userId: string) =>
  t.db.sql<{
    id: string;
    draft_id: string | null;
    kind: string;
    before: string;
    after: string;
    distance: number;
  }>`
    select id, draft_id, kind, before, after, distance from orbit.draft_edits where user_id = ${userId}::uuid
     order by created_at`;

describe('edits, typed, whichever way they arrive', () => {
  it('a draft keeps the words Orbit wrote, and an approve with edited words writes one draft_edits row', async () => {
    const net = fakeNet();
    const call = api(t, net);
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Dana Ruiz', email: 'dana@example.com' });
    const d = await aDraft(userId, p);
    expect(d.body_original).toBe(ORBIT_WROTE);
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const r = await call<{ draft: { body: string; status: string } }>('/drafts/approve', token, {
      draftId: d.id,
      body: SAM_SENT,
      sendAt: later,
      pickedTime: true,
    });
    expect(r.status).toBe(200);
    expect(r.body.draft.body).toBe(SAM_SENT);
    const edits = await editsOf(userId);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({
      draft_id: d.id,
      kind: 'first_touch',
      before: ORBIT_WROTE,
      after: SAM_SENT,
    });
    expect(edits[0]!.distance).toBeGreaterThan(3);
    // approving again, unchanged, writes nothing new
    await call('/drafts/approve', token, { draftId: d.id, sendAt: later, pickedTime: true });
    expect(await editsOf(userId)).toHaveLength(1);
  });

  it('an approve of the words as written records nothing', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Lee Park', email: 'lee@example.com' });
    const d = await aDraft(userId, p);
    await call('/drafts/approve', token, {
      draftId: d.id,
      sendAt: new Date(Date.now() + 86_400_000).toISOString(),
      pickedTime: true,
    });
    expect(await editsOf(userId)).toHaveLength(0);
  });

  it('an edit pushed on the draft is one row, and the browser’s own record folds into it', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ana Cole', email: 'ana@example.com' });
    const d = await aDraft(userId, p);
    const push = await call<{ results: { ok: boolean }[] }>('/sync/push', token, {
      changes: [{ table: 'drafts', op: 'upsert', id: d.id, row: { body: SAM_SENT } }],
    });
    expect(push.body.results[0]!.ok).toBe(true);
    expect(await editsOf(userId)).toHaveLength(1);
    const again = `${SAM_SENT}\n`;
    const own = crypto.randomUUID();
    const r = await call<{ results: { ok: boolean }[] }>('/sync/push', token, {
      changes: [
        {
          table: 'draft_edits',
          op: 'upsert',
          id: own,
          row: { draftId: d.id, kind: 'first_touch', before: ORBIT_WROTE, after: again, distance: 6 },
        },
        // an edit to a draft only that browser had: kept, with no draft named
        {
          table: 'draft_edits',
          op: 'upsert',
          id: crypto.randomUUID(),
          row: {
            draftId: crypto.randomUUID(),
            kind: 'bump',
            before: 'Just bumping this.',
            after: 'Bumping this.',
            distance: 1,
          },
        },
        {
          table: 'draft_edits',
          op: 'upsert',
          id: crypto.randomUUID(),
          row: { kind: 'bump', before: '', after: 'x', distance: 1 },
        },
      ],
    });
    expect(r.body.results.map((x) => x.ok)).toEqual([true, true, false]);
    const edits = await editsOf(userId);
    expect(edits).toHaveLength(2);
    expect(edits.find((e) => e.draft_id === d.id)!.after).toBe(again);
    expect(edits.find((e) => e.kind === 'bump')!.draft_id).toBeNull();
  });

  it('a user’s edits go with the account', async () => {
    const { userId } = await signedInUser(t);
    await t.db.sql`
      insert into orbit.draft_edits (user_id, kind, before, after, distance) values (${userId}::uuid, 'bump', 'a b', 'a', 1)`;
    await t.db.sql`select orbit.delete_user(${userId}::uuid)`;
    expect(await editsOf(userId)).toHaveLength(0);
  });
});

async function someEdits(userId: string, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [r] = await t.db.sql<{ id: string }>`
      insert into orbit.draft_edits (user_id, kind, before, after, distance, created_at)
      values (${userId}::uuid, 'first_touch', ${`${ORBIT_WROTE} ${i}`}, ${`${SAM_SENT} ${i}`}, 6,
              now() - ${`${i} hours`}::interval)
      returning id`;
    ids.push(r!.id);
  }
  return ids;
}

const settingsOf = async (userId: string) =>
  (
    await t.db.sql<{
      settings: Record<string, unknown>;
    }>`select settings from orbit.users where id = ${userId}::uuid`
  )[0]!.settings;

describe('who an edit was to', () => {
  it('is kept with the edit, from the draft on the server and from the browser, and only for the student’s own people', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t);
    const other = await signedInUser(t);
    const theirs = await addPerson(t, other.userId, { name: 'Lee Ko' });
    const p = await addPerson(t, userId, { name: 'Ana Cole', email: 'ana@example.com' });
    const d = await aDraft(userId, p);
    await t.db.sql`
      update orbit.drafts set plan = '{"stage":"active","move":"reply","basis":"person"}'::jsonb where id = ${d.id}::uuid`;
    const row = (personId: string) => ({
      kind: 'bump',
      before: 'Just bumping this.',
      after: 'Bumping this.',
      distance: 1,
      personId,
      channel: 'linkedin',
      stage: 'dormant',
      move: 'restart',
      basis: 'channel',
    });
    const mine = crypto.randomUUID();
    const notMine = crypto.randomUUID();
    const r = await call<{ results: { ok: boolean }[] }>('/sync/push', token, {
      changes: [
        { table: 'drafts', op: 'upsert', id: d.id, row: { body: SAM_SENT } },
        { table: 'draft_edits', op: 'upsert', id: mine, row: row(p) },
        { table: 'draft_edits', op: 'upsert', id: notMine, row: row(theirs) },
      ],
    });
    expect(r.body.results.map((x) => x.ok)).toEqual([true, true, true]);
    const rows = await t.db.sql<Record<string, unknown>>`
      select id, draft_id, person_id, channel, stage, move, basis from orbit.draft_edits where user_id = ${userId}::uuid`;
    expect(rows.find((x) => x.draft_id === d.id)).toMatchObject({
      person_id: p,
      channel: 'gmail',
      stage: 'active',
      move: 'reply',
      basis: 'person',
    });
    expect(rows.find((x) => x.id === mine)).toMatchObject({
      person_id: p,
      channel: 'linkedin',
      stage: 'dormant',
    });
    expect(rows.find((x) => x.id === notMine)).toMatchObject({ person_id: null });
  });

  it('a lesson holds only where its edits were', async () => {
    const { userId } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ana Cole', email: 'ana@example.com' });
    const ids = await someEdits(userId, 3);
    await t.db.sql`
      update orbit.draft_edits set person_id = ${p}::uuid, channel = 'linkedin', stage = 'active'
       where id = any(${ids.slice(0, 2)}::uuid[])`;
    const net = fakeNet();
    const claude = anthropic(() => ({
      notes: [
        { text: 'You skip the greeting', avoid: '', evidence: ids.slice(0, 2), scope: 'person' },
        { text: 'You ask for less time', avoid: '', evidence: ids, scope: 'person' },
      ],
    }));
    net.use(claude.answer);
    const s = makeServices(agentConfig(net), { db: t.db, now: () => new Date(NOW) });
    const r = await distillVoice(s, userId);
    expect(r.added.map((n) => n.scope)).toEqual([{ personId: p, name: 'Ana' }, undefined]);
    // who it was to is a number to the model, never a name or an id
    expect(userText(claude.requests[0]!)).toContain('to="person 1"');
    expect(userText(claude.requests[0]!)).not.toContain('Ana');
    expect(styleCardOf(await loadUserRow(t.db, userId)).notes).not.toContain('greeting');
  });

  it('why a draft was thrown away is kept with it, said with the press or after', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ana Cole', email: 'ana@example.com' });
    const push = (id: string, row: Record<string, unknown>) =>
      call<{ results: { ok: boolean }[] }>('/sync/push', token, {
        changes: [{ table: 'drafts', op: 'upsert', id, row }],
      });
    const why = async (id: string) =>
      (
        await t.db.sql<{ discard_reason: string | null }>`
        select discard_reason from orbit.drafts where id = ${id}::uuid`
      )[0]!.discard_reason;
    const d = await aDraft(userId, p);
    expect((await push(d.id, { status: 'discarded' })).body.results[0]!.ok).toBe(true);
    expect(await why(d.id)).toBeNull();
    expect((await push(d.id, { status: 'discarded', discardReason: 'too_long' })).body.results[0]!.ok).toBe(
      true,
    );
    expect(await why(d.id)).toBe('too_long');
    expect((await push(d.id, { status: 'discarded', discardReason: 'rude' })).body.results[0]!.ok).toBe(
      false,
    );
  });
});

describe('how the student writes to one person', () => {
  it('is set, read back with the notes and undone; another student’s person is not found', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ana Cole', email: 'ana@example.com' });
    type Notes = { notes: { text: string; tone?: string; length?: string; scope?: { name?: string } }[] };
    const set = await call<Notes>('/voice/tone', token, { personId: p, tone: 'casual' });
    expect(set.status).toBe(200);
    expect(set.body.notes).toMatchObject([{ tone: 'casual', scope: { personId: p, name: 'Ana' } }]);
    await call('/voice/tone', token, { personId: p, length: 'shorter' });
    expect((await call<Notes>('/voice', token)).body.notes).toMatchObject([
      { tone: 'casual', length: 'shorter' },
    ]);
    expect((await call<Notes>('/voice/tone', token, { personId: p, tone: null })).body.notes).toEqual([]);
    expect((await call('/voice/tone', token, { personId: p })).status).toBe(400);
    expect((await call('/voice/tone', token, { personId: p, tone: 'rude' })).status).toBe(400);
    const other = await signedInUser(t);
    expect((await call('/voice/tone', other.token, { personId: p, tone: 'casual' })).status).toBe(404);
  });
});

describe('notes learned from the edits', () => {
  it('voice.distill keeps at most eight, each backed by real edits, and never learns a forgotten one again', async () => {
    const { userId } = await signedInUser(t, {
      settings: {
        voice_notes: [
          {
            id: 'vn_gone',
            text: "You cut 'Thanks either way' every time",
            avoid: 'Thanks either way',
            evidence: [],
            createdAt: '2026-10-01T00:00:00.000Z',
            keptAt: null,
            forgottenAt: '2026-10-20T00:00:00.000Z',
          },
        ],
      },
    });
    const ids = await someEdits(userId, 5);
    const net = fakeNet();
    const claude = anthropic(() => ({
      notes: [
        // the forgotten note, reworded: never back
        {
          text: 'You cut "thanks either way" every time.',
          avoid: 'Thanks either way',
          evidence: [ids[0], ids[1]],
          scope: 'everyone',
        },
        ...Array.from({ length: 11 }, (_, i) => ({
          text: `You keep rule ${i} in mind`,
          avoid: '',
          evidence: [ids[i % 5], ids[(i + 1) % 5]],
          scope: 'everyone',
        })),
        // evidence Claude made up: dropped
        { text: 'You always mention the weather', avoid: '', evidence: ['not-an-edit'], scope: 'everyone' },
      ],
    }));
    net.use(claude.answer);
    const s = makeServices(agentConfig(net), { db: t.db, now: () => new Date(NOW) });
    const r = await distillVoice(s, userId);
    expect(r.by).toBe('claude');
    expect(userText(claude.requests[0]!)).toContain('<forgotten_notes');
    expect(userText(claude.requests[0]!)).toContain(ids[0]!);
    const notes = (await settingsOf(userId)).voice_notes as {
      text: string;
      forgottenAt: string | null;
      evidence: string[];
    }[];
    const live = notes.filter((n) => !n.forgottenAt);
    expect(live.length).toBeLessThanOrEqual(8);
    expect(live.some((n) => /thanks either way/i.test(n.text))).toBe(false);
    expect(live.some((n) => /weather/.test(n.text))).toBe(false);
    for (const n of live) for (const e of n.evidence) expect(ids).toContain(e);
    expect(notes.find((n) => n.text.includes("'Thanks either way'"))!.forgottenAt).toBeTruthy();
  });

  it('without Claude it reads the edits as plain observations', async () => {
    const { userId } = await signedInUser(t);
    await someEdits(userId, 3);
    const s = makeServices(agentConfig(fakeNet(), {}), { db: t.db, now: () => new Date(NOW) });
    const r = await distillVoice(s, userId);
    expect(r.by).toBe('observations');
    expect(r.added.map((n) => n.text)).toContain("You cut 'Thanks either way' in 3 edits");
  });

  it('plan 35 C1: a later distill reads only the edits since the last one, and nothing new means no call', async () => {
    const { userId } = await signedInUser(t);
    const first = await someEdits(userId, 3);
    const net = fakeNet();
    const claude = anthropic(() => ({ notes: [] }));
    net.use(claude.answer);
    const s = makeServices(agentConfig(net), { db: t.db, now: () => new Date(NOW) });
    expect((await distillVoice(s, userId)).by).toBe('claude');
    for (const id of first) expect(userText(claude.requests[0]!)).toContain(id);
    // nothing since: no model call
    expect((await distillVoice(s, userId)).by).toBe('too_few_edits');
    expect(claude.requests).toHaveLength(1);
    // two new edits: the next read has them and none of the old
    const fresh: string[] = [];
    for (let i = 0; i < 2; i++) {
      const [r] = await t.db.sql<{ id: string }>`
        insert into orbit.draft_edits (user_id, kind, before, after, distance, created_at)
        values (${userId}::uuid, 'bump', ${`${ORBIT_WROTE} new ${i}`}, ${`${SAM_SENT} new ${i}`}, 6,
                now() + ${`${i + 1} minutes`}::interval)
        returning id`;
      fresh.push(r!.id);
    }
    expect((await distillVoice(s, userId)).by).toBe('claude');
    const second = userText(claude.requests[1]!);
    for (const id of fresh) expect(second).toContain(id);
    for (const id of first) expect(second).not.toContain(id);
    // a relearn reads them all again
    await distillVoice(s, userId, { full: true });
    for (const id of [...first, ...fresh]) expect(userText(claude.requests[2]!)).toContain(id);
  });

  it('drafting reads the notes in force into the card, and never a forgotten one', async () => {
    const { userId } = await signedInUser(t, {
      settings: {
        style_card: CARD,
        voice_notes: [
          {
            id: 'a',
            text: "You cut 'Thanks either way' every time",
            evidence: ['e'],
            createdAt: 'x',
            keptAt: null,
            forgottenAt: null,
          },
          {
            id: 'b',
            text: "You cut 'Hope you are well'",
            evidence: ['e'],
            createdAt: 'x',
            keptAt: null,
            forgottenAt: 'y',
          },
        ],
      },
    });
    const card = styleCardOf(await loadUserRow(t.db, userId));
    expect(card.avoid).toEqual(['circle back', 'Thanks either way']);
    expect(card.notes).toContain("You cut 'Thanks either way' every time");
    expect(card.notes).not.toContain('Hope you are well');
  });
});

describe('the /voice routes', () => {
  it('reads the card in sentences and the notes, keeps and forgets one, and queues a relearn', async () => {
    const call = api(t, fakeNet());
    const { userId, token } = await signedInUser(t, {
      settings: {
        style_card: CARD,
        voice_notes: [
          {
            id: 'vn_a',
            text: "You cut 'Thanks either way' every time",
            evidence: ['e'],
            createdAt: 'x',
            keptAt: null,
            forgottenAt: null,
          },
          {
            id: 'vn_b',
            text: 'You sign with your first name only',
            evidence: ['e'],
            createdAt: 'x',
            keptAt: null,
            forgottenAt: null,
          },
        ],
      },
    });
    const p = await addPerson(t, userId, { name: 'Dana Ruiz', email: 'dana@example.com' });
    await aDraft(userId, p, SAM_SENT);
    const v = await call<{ cardProse: string[]; notes: { id: string }[]; soundsLikeYou: number | null }>(
      '/voice',
      token,
    );
    expect(v.status).toBe(200);
    expect(v.body.cardProse[0]).toBe('You greet with Hi and sign off with Thanks.');
    expect(v.body.notes.map((n) => n.id)).toEqual(['vn_a', 'vn_b']);
    expect(v.body.soundsLikeYou).toBe(3);
    const kept = await call<{ note: { keptAt: string | null } }>('/voice/notes', token, {
      id: 'vn_b',
      action: 'keep',
    });
    expect(kept.body.note.keptAt).toBeTruthy();
    const gone = await call<{ note: { forgottenAt: string | null } }>('/voice/notes', token, {
      id: 'vn_a',
      action: 'forget',
    });
    expect(gone.body.note.forgottenAt).toBeTruthy();
    expect((await call<{ notes: { id: string }[] }>('/voice', token)).body.notes.map((n) => n.id)).toEqual([
      'vn_b',
    ]);
    expect((await call('/voice/notes', token, { id: 'nope', action: 'forget' })).status).toBe(404);
    expect((await call('/voice/notes', token, { id: 'vn_b', action: 'delete' })).status).toBe(400);
    const r = await call<{ queued: boolean }>('/voice/relearn', token);
    expect(r.body.queued).toBe(true);
    const kinds = await t.db.sql<{ kind: string }>`
      select message->>'kind' as kind from pgmq.q_orbit_enrich where message->>'userId' = ${userId}
      union all select message->>'kind' from pgmq.q_orbit_cadence where message->>'userId' = ${userId}`;
    expect(kinds.map((k) => k.kind).sort()).toEqual(['voice.card', 'voice.distill', 'voice.embed_sent']);
  });
});

describe('the voice is learned on its own, from a sample', () => {
  const EMAIL = (i: number) =>
    `Hi Leo,\n\nI'm a junior at State and I read your post about the payments team, number ${i}. Would you have twenty minutes next week to tell me how you got there? Happy to work around your day.\n\nThanks,\nSam`;
  const DM = (i: number) =>
    `hey, thanks for the note about the team, number ${i}. would love to hear more when you have a minute`;
  /** Sent messages of one kind, the newest first in time. */
  const sent = async (
    userId: string,
    provider: 'gmail' | 'linkedin',
    n: number,
    text: (i: number) => string,
  ) => {
    const [th] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id, subject)
      values (${userId}::uuid, ${provider}, ${`T-${provider}-${Math.random()}`}, 's') returning id`;
    for (let i = 0; i < n; i++)
      await t.db.sql`
        insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, body_text)
        values (${userId}::uuid, ${th!.id}::uuid, ${provider}, ${`${provider}-${i}-${Math.random()}`}, 'out',
                now() - ${`${i} hours`}::interval, ${text(i)})`;
  };
  const queued = async (userId: string) =>
    (
      await t.db.sql<{ kind: string }>`
        select message->>'kind' as kind from pgmq.q_orbit_cadence
         where message->>'userId' = ${userId} and message->>'kind' = 'voice.card'`
    ).length;

  it('reads the newest 60 emails and the newest 60 LinkedIn messages, not everything, and says where it learned', async () => {
    const { userId } = await signedInUser(t);
    await sent(userId, 'gmail', 70, EMAIL);
    await sent(userId, 'linkedin', 90, DM);
    const card = (await relearnCard(t.db, userId, new Date(NOW)))!;
    // a sample of each kind: 90 LinkedIn messages do not drown out the emails, and 160 are not all read
    expect(card.sources).toEqual({ email: 60, linkedin: 60 });
    expect(card.builtFromCount).toBe(120);
    expect(card.greetingPatterns[0]).toMatch(/^Hi/);
    const s = await settingsOf(userId);
    expect((s.style_card as { builtFromCount: number }).builtFromCount).toBe(120);
    expect(s.voice_relearned_at).toBe(new Date(NOW).toISOString());
    expect(s.voice_checked_at).toBe(new Date(NOW).toISOString());
  });

  it('what the student set by hand still wins over what is learned', async () => {
    const { userId } = await signedInUser(t, {
      settings: { style_card: { ...CARD, greetingPatterns: ['Yo {first},'], custom: true } },
    });
    await sent(userId, 'gmail', 5, EMAIL);
    const card = (await relearnCard(t.db, userId, new Date(NOW)))!;
    expect(card.greetingPatterns).toEqual(['Yo {first},']);
    expect(card.sources).toEqual({ email: 5 });
  });

  it('nobody presses a button: the nightly job queues a look only for the students with something to learn from', async () => {
    const a = (await signedInUser(t)).userId; // five sent emails, never looked at
    const b = (await signedInUser(t)).userId; // two: too few to hear a voice
    const c = (await signedInUser(t)).userId; // nothing sent
    await sent(a, 'gmail', 5, EMAIL);
    await sent(b, 'gmail', 2, EMAIL);
    await t.db.sql`select orbit.enqueue_voice_cards()`;
    expect([await queued(a), await queued(b), await queued(c)]).toEqual([1, 0, 0]);
    // the job learns the card with no button pressed
    await drain(t, defaultHandlers(agentConfig(fakeNet())), () => new Date());
    const learned = await settingsOf(a);
    expect((learned.style_card as { builtFromCount: number; sources: unknown }).sources).toEqual({
      email: 5,
    });
    expect(styleCardOf(await loadUserRow(t.db, a)).builtFromCount).toBe(5);

    // looked at, nothing new since: the next night queues nothing (no job with nothing to do)
    await clearQueues(t);
    await t.db.sql`select orbit.enqueue_voice_cards()`;
    expect(await queued(a)).toBe(0);

    // new messages inside the week: the card they have is still good
    await sent(a, 'gmail', 3, EMAIL);
    await t.db.sql`select orbit.enqueue_voice_cards()`;
    expect(await queued(a)).toBe(0);

    // a week on, with new writing since the last look: learned again
    await t.db.sql`
      update orbit.users set settings = settings || jsonb_build_object('voice_checked_at', (now() - interval '8 days')::text)
       where id = ${a}::uuid`;
    await t.db.sql`select orbit.enqueue_voice_cards()`;
    expect(await queued(a)).toBe(1);
  });

  it('the first draft already sounds like them: with no card yet, drafting learns it first', async () => {
    const claude = anthropic(() => ({}));
    const call = api(t, fakeNet(claude.answer), { env: { anthropicKey: 'sk-ant-placeholder' } });
    const { userId, token } = await signedInUser(t);
    await sent(userId, 'gmail', 6, (i) =>
      EMAIL(i).replace('Hi Leo,', 'Hey Leo,').replace('Thanks,\nSam', 'Cheers,\nSam'),
    );
    const p = await addPerson(t, userId, {
      name: 'Dana Ruiz',
      email: 'dana@example.com',
      title: 'Engineer',
      org: 'Figma',
    });
    expect((await settingsOf(userId)).style_card).toBeUndefined();
    const r = await call('/drafts/compose', token, { personId: p, kind: 'outreach', channel: 'gmail' });
    expect(r.status).toBe(200);
    const after = await settingsOf(userId);
    expect((after.style_card as { sources: unknown }).sources).toEqual({ email: 6 });
    // the model is asked to write in their greeting and sign-off, not the preset's
    const voice = userText(claude.requests[0]!);
    expect(voice).toMatch(/greeting: [a-z ]+\("hey \{first\}"\)/i);
    expect(voice).toMatch(/sign-off: [a-z ]+\("cheers/i);
    expect(voice).not.toContain('greetings: Hi {first},');
  });

  it('with nothing to learn from yet, drafting looks once and not again for an hour', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, {
      name: 'Dana Ruiz',
      email: 'dana@example.com',
      title: 'Engineer',
      org: 'Figma',
    });
    const compose = () => call('/drafts/compose', token, { personId: p, kind: 'outreach', channel: 'gmail' });
    expect((await compose()).status).toBe(200);
    const first = (await settingsOf(userId)).voice_checked_at as string;
    expect(first).toBeTruthy();
    expect((await settingsOf(userId)).style_card).toBeUndefined();
    await t.db.sql`delete from orbit.drafts where user_id = ${userId}::uuid`;
    await compose();
    expect((await settingsOf(userId)).voice_checked_at).toBe(first);
  });
});
