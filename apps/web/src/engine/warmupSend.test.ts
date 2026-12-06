import { buildWarmUpPlan, type CoffeeChat, LINKEDIN_NOTE_TARGET, type Person, type User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../test/fakeOrbitApi';
import { followUpFor } from './afterAccept';
import { forgetNoteLimit, rememberNoteLimit } from './blankRequest';
import { connectWords } from './connectRequest';
import { pullNow, refreshSyncStatus } from './serverSync';
import { goAutoWarmUp } from './warmupAuto';
import { runByHandWarmUps } from './warmupOneClick';
import {
  byHandWarmUps,
  keepWarmUpFollowUp,
  needsConnectionRequest,
  personNeedsRequest,
  sendWarmUpRequestNow,
  setWarmUpWords,
  skipWarmUpToRequest,
  warmUpWords,
} from './warmupSend';

/**
 * How a warm-up ends: the one function that says whether a person needs a connection request, the words written for
 * the request when the warm-up starts (the note, at most 200 characters, and the follow-up, there by default), the
 * student's changes to them before the request goes, "Send request now", and handing by-hand plans to Orbit. The
 * server is the in-memory fake; no model is called (the words come from templates).
 */

const AT = '2026-11-16T15:00:00.000Z';
const TZ = 'America/New_York';
const BANNED = /[–—!]/;
const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';

const person = (id: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: '',
    displayName: 'Priya Rao',
    firstName: 'Priya',
    lastName: 'Rao',
    nameNormalized: 'priya rao',
    emails: [],
    linkedinSlug: 'priya-rao',
    linkedinUrl: 'https://www.linkedin.com/in/priya-rao',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
    currentTitle: 'Head of Analytics',
    currentOrganizationRaw: 'Northwind',
    ...over,
  }) as Person;

let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: TZ });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  await refreshSyncStatus();
  await db.people.put({ ...person(P), userId: user.id });
});
afterEach(async () => {
  await leaveFakeApi();
});

async function byHandChat(personId: string, id = `c-${personId}`): Promise<CoffeeChat> {
  const who = (await db.people.get(personId))!;
  const warmUp = buildWarmUpPlan(who.linkedinSlug!, new Date(Date.now() - 60_000), TZ, {
    needsRequest: true,
  });
  const chat = {
    id,
    userId: user.id,
    personId,
    stage: 'warming',
    stageEnteredAt: warmUp.startedAt,
    source: 'manual',
    goalTags: [],
    outreachChannel: 'linkedin',
    bumpCount: 0,
    priority: 2,
    warmUp,
    createdAt: warmUp.startedAt,
    updatedAt: warmUp.startedAt,
  } as CoffeeChat;
  await db.chats.put(chat);
  return chat;
}

describe('does this person need a connection request', () => {
  it('yes for someone the student is not connected to; no for a connection, or someone who answered on LinkedIn', () => {
    expect(needsConnectionRequest(person('a'))).toBe(true);
    expect(needsConnectionRequest(undefined)).toBe(true);
    expect(needsConnectionRequest(person('a', { linkedinConnectedOn: '2025-03-02' }))).toBe(false);
    // they wrote back on LinkedIn: the student can message them, whatever the import says
    const replied = [{ stage: 'replied', outreachChannel: 'linkedin' }] as CoffeeChat[];
    expect(needsConnectionRequest(person('a'), { chats: replied })).toBe(false);
    // a LinkedIn conversation they wrote in is open, whatever their degree: the one LinkedIn rule (core reach.ts)
    expect(needsConnectionRequest(person('a'), { threads: [{ inbound: 1, outbound: 0 }] })).toBe(false);
    // a single short note of the student's with no answer is not a conversation
    expect(needsConnectionRequest(person('a'), { threads: [{ inbound: 0, outbound: 1 }] })).toBe(true);
  });

  it('read from this browser: a chat they answered on LinkedIn means no request', async () => {
    expect(await personNeedsRequest(P)).toBe(true);
    await db.chats.put({
      id: 'c-answered',
      userId: user.id,
      personId: P,
      stage: 'replied',
      stageEnteredAt: '2026-11-01T12:00:00.000Z',
      source: 'manual',
      goalTags: [],
      outreachChannel: 'linkedin',
      bumpCount: 0,
      priority: 2,
      createdAt: '2026-11-01T12:00:00.000Z',
      updatedAt: '2026-11-01T12:00:00.000Z',
    } as CoffeeChat);
    expect(await personNeedsRequest(P)).toBe(false);
    expect(await personNeedsRequest('nobody')).toBe(true);
  });
});

describe('the words written when the warm-up starts', () => {
  it('a note that fits LinkedIn and a follow-up by default, in plain words', async () => {
    const who = (await db.people.get(P))!;
    const words = await warmUpWords(user, who);
    expect(words.note.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(words.followUp).toContain('Priya');
    expect(words.followUp.length).toBeGreaterThan(20);
    for (const t of [words.note, words.followUp]) {
      expect(t).not.toMatch(BANNED);
      // nothing with a gap left for the student to fill in is ever sent
      expect(t).not.toMatch(/[[\]{}]|\bTODO\b/);
    }
  });

  it('the note is the one a press of Connect starts with, so the two never differ for the same person', async () => {
    const who = (await db.people.get(P))!;
    const words = await warmUpWords(user, who);
    const composer = await connectWords(user, { personId: P });
    expect(words.note).toBe(composer.note);
    expect(words.note.length).toBeGreaterThan(20);
    // with nothing learned yet the follow-up is the composer's sentence too
    expect(words.followUp).toBe(composer.followUp);
  });

  it('out of notes on LinkedIn this month: no note is written, the follow-up still is', async () => {
    const who = (await db.people.get(P))!;
    await rememberNoteLimit(user.id);
    const words = await warmUpWords(user, who);
    expect(words.note).toBe('');
    expect(words.followUp).toContain('Priya');
    await forgetNoteLimit(user.id);
    expect((await warmUpWords(user, who)).note).not.toBe('');
  });

  it('the follow-up names what the warm-up learned, when there is something', async () => {
    const who = (await db.people.get(P))!;
    const plain = await warmUpWords(user, who);
    const named = await warmUpWords(user, who, { hook: 'new analysts shipping in week one' });
    expect(named.followUp).toContain('new analysts shipping in week one');
    expect(plain.followUp).not.toContain('new analysts shipping in week one');
    expect(named.followUp).not.toMatch(BANNED);
  });

  it('no follow-up only when there is nobody to address: no first name', async () => {
    const who = { ...(await db.people.get(P))!, firstName: '' };
    expect((await warmUpWords(user, who)).followUp).toBe('');
  });

  it('go with the press: the note, the follow-up and how it ends reach the server in the one call', async () => {
    const r = await goAutoWarmUp(user, P);
    expect(r.ok).toBe(true);
    const went = api.state.warmups.went[0]!;
    expect(went).toMatchObject({ personId: P, needsRequest: true });
    expect(went.followUp).toContain('Priya');
    expect((went.note ?? '').length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    // the post Orbit picked is known once the run starts: the follow-up is saved again, naming it
    const run = api.state.warmups.runs[0]!;
    expect(run.followUp).toContain('new analysts shipping in week one');
    expect(api.state.warmups.words).toHaveLength(1);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.warmUp?.auto?.followUp).toBe(run.followUp);
    expect(chat.warmUp?.auto?.note ?? '').toBe(run.note ?? '');
  });

  it('someone already a connection: no request, so no note and no follow-up are sent', async () => {
    await db.people.update(P, { linkedinConnectedOn: '2025-03-02' });
    const r = await goAutoWarmUp(user, P);
    expect(r.ok).toBe(true);
    const went = api.state.warmups.went[0]!;
    expect(went.needsRequest).toBe(false);
    expect('note' in went).toBe(false);
    expect('followUp' in went).toBe(false);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.warmUp?.actions.at(-1)?.kind).toBe('message');
  });
});

describe('the student’s changes before the request goes', () => {
  async function started() {
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    api.state.warmups.words.length = 0;
    return r;
  }

  it('a new note is saved on the server and is the one on the plan; the follow-up is left as it was', async () => {
    const { chat } = await started();
    const before = (await db.chats.get(chat.id))!.warmUp!.auto!.followUp;
    expect(await setWarmUpWords(user, chat.id, { note: '  Hi Priya, a short note of my own.  ' })).toEqual({
      ok: true,
    });
    expect(api.state.warmups.words).toEqual([
      { warmupId: api.state.warmups.runs[0]!.id, note: 'Hi Priya, a short note of my own.' },
    ]);
    const auto = (await db.chats.get(chat.id))!.warmUp!.auto!;
    expect(auto.note).toBe('Hi Priya, a short note of my own.');
    expect(auto.followUp).toBe(before);
  });

  it('an emptied field is cleared: no note, or no follow-up', async () => {
    const { chat } = await started();
    expect(await setWarmUpWords(user, chat.id, { note: '', followUp: '   ' })).toEqual({ ok: true });
    expect(api.state.warmups.words[0]).toMatchObject({ note: null, followUp: null });
    const auto = (await db.chats.get(chat.id))!.warmUp!.auto!;
    expect(auto.note ?? '').toBe('');
    expect(auto.followUp ?? '').toBe('');
  });

  it('a note over 200 characters is refused in plain words, and nothing is sent', async () => {
    const { chat } = await started();
    const r = await setWarmUpWords(user, chat.id, { note: 'x'.repeat(LINKEDIN_NOTE_TARGET + 1) });
    expect(r).toEqual({ ok: false, message: `Keep the note under ${LINKEDIN_NOTE_TARGET} characters.` });
    expect(api.calls.filter((c) => c.route === '/warmups/words')).toHaveLength(1); // the one from the start
    expect(api.state.warmups.words).toHaveLength(0);
  });

  it('once the request has gone the words can no longer be changed, and it says so', async () => {
    const { chat } = await started();
    advanceWarmup(api, api.state.warmups.runs[0]!.id, { steps: 3 });
    await pullNow(user.id);
    const r = await setWarmUpWords(user, chat.id, { note: 'Too late' });
    expect(r).toEqual({ ok: false, message: 'The request has already gone, so this was not saved.' });
    expect(api.state.warmups.words).toHaveLength(0);
    expect(await sendWarmUpRequestNow(user, chat.id)).toMatchObject({ ok: false });
    expect(api.state.warmups.nows).toHaveLength(0);
  });

  it('Send request now: the steps not yet run are left out, and the request is due at once', async () => {
    const { chat } = await started();
    const now = new Date();
    expect(await sendWarmUpRequestNow(user, chat.id, now)).toEqual({ ok: true });
    expect(api.state.warmups.nows).toEqual([api.state.warmups.runs[0]!.id]);
    const plan = (await db.chats.get(chat.id))!.warmUp!;
    expect(plan.auto?.status).toBe('running');
    expect(plan.actions.map((a) => [a.kind, !!a.skippedAt])).toEqual([
      ['view_profile', true],
      ['react_post', true],
      ['connect', false],
    ]);
    expect(Date.parse(plan.actions[2]!.dueAt)).toBeLessThanOrEqual(Date.now());
    // the steps left out say why, in plain words
    for (const a of plan.actions.slice(0, 2)) {
      expect(a.autoNote).toBeTruthy();
      expect(a.autoNote).not.toMatch(BANNED);
    }
  });
});

describe('a by-hand warm-up', () => {
  it('Send the request now skips the warm-up steps left and makes the request due; nothing is sent', async () => {
    const chat = await byHandChat(P);
    await skipWarmUpToRequest(user.id, chat.id);
    const plan = (await db.chats.get(chat.id))!.warmUp!;
    expect(plan.actions.map((a) => [a.kind, !!a.skippedAt, !!a.doneAt])).toEqual([
      ['view_profile', true, false],
      ['react_post', true, false],
      ['comment_post', true, false],
      ['connect', false, false],
    ]);
    expect(Date.parse(plan.actions[3]!.dueAt)).toBeLessThanOrEqual(Date.now());
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
    expect(await db.outbound.where('status').equals('sent').count()).toBe(0);
    // the card that opens the request is there at once, and it is the request, not a first message
    const cards = (await db.suggestions.where('chatId').equals(chat.id).toArray()).filter(
      (s) => s.status === 'pending',
    );
    expect(cards.map((s) => s.kind)).toEqual(['new_outreach']);
    expect(cards[0]!.signals?.warmUpSend).toBe('connect');
  });

  it('the follow-up is kept by default when the request is drafted, naming the post the student reacted to', async () => {
    const chat = await byHandChat(P);
    const plan = chat.warmUp!;
    plan.actions[1] = { ...plan.actions[1]!, doneAt: AT, note: 'pricing experiments' };
    const who = (await db.people.get(P))!;
    await db.outbound.put({
      id: 'o-note',
      userId: user.id,
      personId: P,
      chatId: chat.id,
      channel: 'linkedin',
      kind: 'outreach',
      bodyDraft: 'Hi Priya, I am a sophomore studying analytics.',
      status: 'draft',
      createdAt: AT,
      updatedAt: AT,
    } as never);
    await keepWarmUpFollowUp(who, { warmUp: plan }, { id: 'o-note', body: 'Hi Priya, I am a sophomore.' });
    const kept = await followUpFor(P);
    expect(kept?.text).toContain('Priya');
    expect(kept?.text).toContain('pricing experiments');
    expect(kept?.text).not.toMatch(BANNED);
    // words the student already has are never written over
    await keepWarmUpFollowUp(who, { warmUp: plan }, { id: 'o-note', body: 'Another note' });
    expect((await followUpFor(P))?.text).toBe(kept?.text);
  });

  it('"Run all": by-hand plans become runs with one press each time, never by themselves', async () => {
    const ids = ['7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c51', '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c52'];
    for (const [i, id] of ids.entries())
      await db.people.put({
        ...person(id, { displayName: `Sam ${i}`, firstName: 'Sam', linkedinSlug: `sam-${i}` }),
        userId: user.id,
      });
    const chats = [await byHandChat(P), await byHandChat(ids[0]!), await byHandChat(ids[1]!)];
    // one of them is already run by Orbit: it is not offered again
    const r0 = await goAutoWarmUp(user, ids[1]!);
    expect(r0.ok).toBe(true);
    const offered = await byHandWarmUps(user.id);
    expect(offered.map((c) => c.id).sort()).toEqual([chats[0]!.id, chats[1]!.id].sort());
    expect(api.state.warmups.went).toHaveLength(1);
    const out = await runByHandWarmUps(
      user,
      offered.map((c) => c.id),
    );
    expect(out).toMatchObject({ started: 2, failed: 0 });
    expect(out.notice).toEqual({ text: 'Orbit is running 2 warm-ups.', tone: 'good' });
    expect(api.state.warmups.went).toHaveLength(3);
    expect(await byHandWarmUps(user.id)).toEqual([]);
    // each run is on the chat that was already there: no second card for anyone
    expect(await db.chats.count()).toBe(3);
    for (const c of await db.chats.toArray()) expect(c.warmUp?.auto?.status).toBe('running');
  });

  it('"Run all" with LinkedIn not connected starts nothing and says how to get it', async () => {
    await byHandChat(P);
    api.state.linkedin.status = 'not_connected';
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a0' };
    await refreshSyncStatus();
    const offered = await byHandWarmUps(user.id);
    const out = await runByHandWarmUps(
      user,
      offered.map((c) => c.id),
    );
    expect(out.started).toBe(0);
    expect(out.notice).toMatchObject({
      text: 'Connect LinkedIn and Orbit runs this for you.',
      action: 'connect',
    });
    expect((await db.chats.get(offered[0]!.id))?.warmUp?.auto).toBeUndefined();
  });
});
