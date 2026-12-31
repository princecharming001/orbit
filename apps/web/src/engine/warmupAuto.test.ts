import {
  DRAFT_AFTER_ACCEPT,
  inWorkingHours,
  type Person,
  type User,
  WARMUP_REFUSAL_WORDS,
} from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../test/fakeOrbitApi';
import { createLocalUser } from './account';
import { startWarmUpOrOutreach } from './brief';
import { moveChat } from './move';
import { pullNow, refreshSyncStatus } from './serverSync';
import { updateLimits } from './settings';
import {
  approveAutoComment,
  autoWarmUpMode,
  demoRunNextStep,
  GO_RETRY,
  goAutoWarmUp,
  orbitRunsWarmUp,
  previewAutoWarmUp,
  startAutoWarmUp,
  stopMovedWarmUps,
  stopWarmUp,
  tellWarmUpDone,
  tickDemoWarmUps,
  warmUpsToTell,
} from './warmupAuto';
import { sendWarmUpRequestNow, setWarmUpWords } from './warmupSend';

/**
 * The warm-up Orbit runs, in the browser: one press starts it (two days at most, ending with the connection request),
 * the run is followed as the sync brings it, it can be stopped, and the student is told once when the request has
 * gone. The server is the in-memory fake; the demo's own simulation is tested at the end. A few tests keep what a run
 * from before still shows (`legacy` in the fake: a comment that waited for the student's OK).
 */

const AT = '2026-11-16T15:00:00.000Z';
const BANNED = /[–—!]/;
const nyDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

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

const chatOf = async (personId: string) => (await db.chats.where('personId').equals(personId).first())!;
const cards = async (userId: string, kind: string) =>
  (await db.suggestions.where('userId').equals(userId).toArray()).filter(
    (s) => s.kind === kind && s.status === 'pending',
  );

describe('an Orbit account with LinkedIn connected', () => {
  let api: FakeOrbitApi;
  let user: User;
  const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';

  beforeEach(async () => {
    // Pin the clock to a New York weekday morning before the fake server starts, since it copies
    // Date.now(). Late in the New York day the request rolls to the next working day, so the
    // same-day test failed whenever CI ran after about 4pm there.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T15:00:00Z') });
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
    user = (await db.users.get(signedIn.user.id))!;
    api.state.linkedin.status = 'active';
    api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
    await refreshSyncStatus();
    await db.people.put({ ...person(P), userId: user.id });
  });
  afterEach(async () => {
    vi.useRealTimers();
    setConnectorsMockForTests(undefined);
    await leaveFakeApi();
  });

  /** preview and start, as the sheet does */
  async function begin(comment?: string | null) {
    const pre = await previewAutoWarmUp(user, P);
    if (!pre.ok) throw new Error(pre.message);
    const r = await startAutoWarmUp(user, pre.preview, comment === undefined ? pre.preview.comment : comment);
    if (!r.ok) throw new Error(r.message);
    return { pre: pre.preview, run: r.run, chat: r.chat };
  }

  it('is offered only where Orbit can run it', async () => {
    expect(await autoWarmUpMode(user)).toBe('server');
    expect(await orbitRunsWarmUp(user, P)).toBe(true);
    // someone the student already knows is written to, not warmed up to
    await db.people.put({ ...person('p_warm', { strength: 0.6 }), userId: user.id });
    expect(await orbitRunsWarmUp(user, 'p_warm')).toBe(false);
    // the setting off: Orbit runs nothing, and the one click starts the manual reminders instead, with a way to turn
    // the setting on (engine/warmupOneClick.ts)
    await updateLimits(user.id, { warmUpAuto: false });
    expect(await autoWarmUpMode(user)).toBeUndefined();
    expect(await orbitRunsWarmUp(user, P)).toBe(true);
    expect(await goAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'off' });
    expect(api.calls.find((c) => c.route === '/settings/profile')?.body).toMatchObject({ warmUpAuto: false });
    await updateLimits(user.id, { warmUpAuto: true });
    expect(await autoWarmUpMode(user)).toBe('server');
    // warm-ups off altogether: nothing to run
    await updateLimits(user.id, { warmUpEnabled: false });
    expect(await orbitRunsWarmUp(user, P)).toBe(false);
  });

  it('is not offered while LinkedIn is not connected on the server, or in the local copy', async () => {
    for (const status of ['not_connected', 'needs_reauth', 'parked', 'revoked']) {
      await leaveFakeApi();
      await wipeDatabase();
      const s = await signInToFakeApi();
      s.api.state.linkedin.status = status;
      await refreshSyncStatus();
      expect(await autoWarmUpMode(s.user), status).toBeUndefined();
    }
    await leaveFakeApi();
    const local = await createLocalUser({ fullName: 'Local Student', email: 'local@example.edu' });
    expect(await autoWarmUpMode(local)).toBeUndefined();
    await db.people.put({ ...person('p_local'), userId: local.id });
    expect(await orbitRunsWarmUp(local, 'p_local')).toBe(false);
    const pre = await previewAutoWarmUp(local, 'p_local');
    expect(pre).toMatchObject({ ok: false, reason: 'not_connected' });
  });

  it('shows the plan, and nothing is started by looking', async () => {
    const pre = await previewAutoWarmUp(user, P);
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    expect(pre.mode).toBe('server');
    expect(pre.preview).toMatchObject({
      personId: P,
      post: { excerpt: 'New analysts should ship something real in their first week.' },
    });
    // two days at most, ending with the connection request
    expect(pre.preview.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(new Set(pre.preview.steps.map((s) => nyDay(s.dueAt))).size).toBe(2);
    // how it ends goes with the ask; the warm-up length is no longer a setting
    const body = api.calls.find((c) => c.route === '/warmups/preview')?.body as Record<string, unknown>;
    expect(body).toMatchObject({ personId: P, needsRequest: true });
    expect('warmUpDays' in body).toBe(false);
    expect(await db.chats.count()).toBe(0);
    expect(await db.warmups.count()).toBe(0);
    expect(api.state.warmups.started).toEqual([]);
  });

  it('starts with exactly the words the student approved, and the chat goes to Warming up with Orbit’s plan', async () => {
    // a run from before the request was the last step: its comment went with the Start
    api.state.warmups.legacy = true;
    const edited =
      'Day two in prod, wow.  Did that hold at 20+ people?\nAsking as a student, très curious 🙂 ';
    const { run, chat } = await begin(edited);
    // the server got the words as they were, to the byte
    expect(api.state.warmups.started).toEqual([{ warmupId: run.id, personId: P, comment: edited }]);
    // the person goes with it, so a plan that is gone on the server is made again rather than refused
    expect(api.calls.find((c) => c.route === '/warmups/start')?.body).toEqual({
      warmupId: run.id,
      personId: P,
      comment: edited,
    });
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toMatchObject({ runId: run.id, status: 'running', comment: edited });
    expect(chat.warmUp?.actions.map((a) => a.label)).toEqual([
      'Orbit views their profile',
      'Orbit likes one recent post',
      'Orbit leaves the comment you approve',
    ]);
    for (const a of chat.warmUp!.actions)
      expect(inWorkingHours(new Date(a.dueAt), 'America/New_York')).toBe(true);
    expect((await db.warmups.get(run.id))?.personId).toBe(P);
    // nothing is asked of the student: no step card, on any day
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
    const events = await db.stageEvents.where('chatId').equals(chat.id).toArray();
    expect(events.map((e) => e.reason)).toEqual(['warmup:started']);
  });

  it('leaves the comment out when the student says so', async () => {
    api.state.warmups.legacy = true;
    const { run, chat } = await begin(null);
    expect(api.state.warmups.started[0]).toMatchObject({ comment: null });
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post']);
    expect(chat.warmUp?.auto?.comment).toBeNull();
    expect(chat.warmUp?.actions).toHaveLength(2);
  });

  it('someone with no recent post gets no warm-up stages: the profile view, then the request the same day', async () => {
    api.state.warmups.post = null;
    const pre = await previewAutoWarmUp(user, P);
    expect(pre.ok && pre.preview).toMatchObject({ post: null, comment: null });
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    expect(r.run.activity).toBe('quiet');
    expect(r.chat.warmUp?.auto?.activity).toBe('quiet');
    const acts = r.chat.warmUp!.actions;
    expect(acts.map((a) => a.kind)).toEqual(['view_profile', 'connect']);
    expect(nyDay(acts[1]!.dueAt)).toBe(nyDay(acts[0]!.dueAt));
    for (const a of acts) expect(inWorkingHours(new Date(a.dueAt), 'America/New_York')).toBe(true);
  });

  it('posts that could not be read are treated the same, and the run says so', async () => {
    api.state.warmups.activity = 'unknown';
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    expect(r.chat.warmUp?.auto?.activity).toBe('unknown');
    expect(r.chat.warmUp!.actions.map((a) => a.kind)).toEqual(['view_profile', 'connect']);
  });

  it('says in words why it cannot start', async () => {
    for (const reason of ['busy', 'sign_in', 'no_profile', 'unconfigured', 'blocked'] as const) {
      api.state.warmups.refuse = reason;
      const pre = await previewAutoWarmUp(user, P);
      expect(pre).toEqual({ ok: false, reason, message: WARMUP_REFUSAL_WORDS[reason] });
    }
    for (const words of Object.values(WARMUP_REFUSAL_WORDS)) expect(words).not.toMatch(BANNED);
    api.state.warmups.refuse = undefined;
    // do not contact, hidden, already written to: refused here, without asking the server
    const before = api.calls.length;
    await db.people.update(P, { doNotContact: true });
    expect(await previewAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'blocked' });
    await db.people.update(P, { doNotContact: false, hiddenAt: AT });
    expect(await previewAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'blocked' });
    await db.people.update(P, { hiddenAt: undefined });
    await db.chats.put({
      id: 'c_sent',
      userId: user.id,
      personId: P,
      stage: 'outreach_sent',
      stageEnteredAt: AT,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: AT,
      updatedAt: AT,
    });
    const r = await previewAutoWarmUp(user, P);
    expect(r).toMatchObject({
      ok: false,
      message: 'You are already in touch with Priya, so there is nothing to warm up.',
    });
    expect(api.calls.slice(before).filter((c) => c.route.startsWith('/warmups'))).toEqual([]);
  });

  it('follows the run as the sync brings it: each step Orbit ran is done on the chat, once', async () => {
    const { run, chat } = await begin();
    advanceWarmup(api, run.id, { at: '2026-11-16T15:01:00.000Z' });
    await refreshSyncStatus();
    await pullNow(user.id);
    let now = (await db.chats.get(chat.id))!;
    expect(now.warmUp?.actions.map((a) => !!a.doneAt)).toEqual([true, false, false]);
    expect(now.warmUp?.actions[0]?.doneAt).toBe('2026-11-16T15:01:00.000Z');
    expect(now.warmUp?.auto?.status).toBe('running');
    expect(now.stage).toBe('warming');
    // a touch on their timeline, once, however often the run comes down
    advanceWarmup(api, run.id, { steps: 0 });
    await pullNow(user.id);
    await pullNow(user.id);
    const touches = await db.touchpoints.where('personId').equals(P).toArray();
    expect(touches.filter((t) => t.kind === 'linkedin_engaged')).toHaveLength(1);
    expect(touches[0]?.summary).toBe('Orbit viewed their LinkedIn profile for you');
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
    expect(await cards(user.id, 'new_outreach')).toEqual([]);
    // the like ran; the post's topic is kept for the first message
    advanceWarmup(api, run.id, { at: '2026-11-18T14:00:00.000Z' });
    await pullNow(user.id);
    now = (await db.chats.get(chat.id))!;
    expect(now.warmUp?.actions[1]).toMatchObject({
      doneAt: '2026-11-18T14:00:00.000Z',
      note: 'new analysts shipping in week one',
    });
  });

  it('when the request has gone: the chat says so, the student is told once, and no first message is asked for', async () => {
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    const { run, chat } = r;
    advanceWarmup(api, run.id, { steps: 3, at: '2026-11-19T14:00:00.000Z' });
    await pullNow(user.id);
    const done = (await db.chats.get(chat.id))!;
    expect(done.warmUp?.auto).toMatchObject({ status: 'done', finishedAt: '2026-11-19T14:00:00.000Z' });
    expect(done.warmUp?.actions.map((a) => [a.kind, !!a.doneAt])).toEqual([
      ['view_profile', true],
      ['react_post', true],
      ['connect', true],
    ]);
    // the request is out: the chat knows, and stays in the warm-up column until they answer
    expect(done.connectionRequestedAt).toBe('2026-11-19T14:00:00.000Z');
    expect(done.stage).toBe('warming');
    const touches = await db.touchpoints.where('personId').equals(P).toArray();
    expect(touches.map((t) => t.summary)).toContain('Orbit sent your connection request');
    const toTell = await warmUpsToTell(user.id);
    expect(toTell.map((x) => x.id)).toEqual([run.id]);
    const said = await tellWarmUpDone(user, toTell[0]!);
    // the request went, so there is nothing for the student to write: the toast leads to the plan, not to Drafts
    expect(said).toEqual({
      text: 'Orbit sent Priya your connection request. Your follow-up goes a few minutes after they accept.',
      first: 'Priya',
      personId: P,
      chatId: done.id,
      toSend: false,
      message: false,
    });
    expect(said!.text).not.toMatch(BANNED);
    // once: here, and on the server so no other device says it again
    expect(await tellWarmUpDone(user, toTell[0]!)).toBeUndefined();
    expect(await warmUpsToTell(user.id)).toEqual([]);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(api.state.warmups.told).toEqual([run.id]);
    const notes = await db.notifications.where('userId').equals(user.id).toArray();
    expect(notes.map((n) => [n.title, n.link])).toEqual([
      ['Orbit sent Priya your connection request.', `/people/${P}`],
    ]);
    // Orbit handled the outreach: no "write the first message" card, and nothing else was sent from here
    expect(await cards(user.id, 'new_outreach')).toEqual([]);
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
    expect((await db.outbound.toArray()).filter((d) => d.status !== 'draft')).toEqual([]);
    // another device told them first: nothing to say here
    const other = await begin2('8b2e3d4f-5c6a-4b7c-9d8e-0f1a2b3c4d5e');
    const r2 = advanceWarmup(api, other.run.id, { steps: 3 });
    r2.toldAt = '2026-11-19T15:00:00.000Z';
    api.state.pages[api.state.pages.length - 1] = { changes: { warmups: [{ ...r2 }] } };
    await pullNow(user.id);
    expect(await warmUpsToTell(user.id)).toEqual([]);
  });

  it('someone already a connection: the run ends by putting their message in Drafts, for their own press', async () => {
    await db.people.update(P, { linkedinConnectedOn: '2025-03-02' });
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    expect(r.run.steps.map((x) => x.kind)).toEqual(['view_profile', 'react_post', 'message']);
    advanceWarmup(api, r.run.id, { steps: 3, at: '2026-11-17T15:00:00.000Z' });
    await pullNow(user.id);
    const [toTell] = await warmUpsToTell(user.id);
    const said = await tellWarmUpDone(user, toTell!);
    expect(said?.text).toBe('Your message to Priya is ready.');
    expect(said?.toSend).toBe(true);
    // the line is true: the draft is there, unsent, and nothing went out on its own
    const drafts = (await db.outbound.where('personId').equals(P).toArray()).filter(
      (d) => d.kind === 'outreach',
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ status: 'draft', channel: 'linkedin' });
    expect((await chatOf(P)).connectionRequestedAt).toBeUndefined();
  });

  /** a second person and their warm-up */
  async function begin2(id: string) {
    await db.people.put({
      ...person(id, {
        displayName: 'Omar Haddad',
        firstName: 'Omar',
        lastName: 'Haddad',
        linkedinSlug: 'omar-h',
      }),
      userId: user.id,
    });
    const pre = await previewAutoWarmUp(user, id);
    if (!pre.ok) throw new Error(pre.message);
    const r = await startAutoWarmUp(user, pre.preview, pre.preview.comment);
    if (!r.ok) throw new Error(r.message);
    return r;
  }

  it('says so plainly when LinkedIn took nothing: the request is the student’s to send', async () => {
    const r0 = await goAutoWarmUp(user, P);
    if (!r0.ok) throw new Error(r0.message);
    advanceWarmup(api, r0.run.id, { steps: 2, skip: 'failed' });
    advanceWarmup(api, r0.run.id, { steps: 1, skip: 'request_refused' });
    await pullNow(user.id);
    const [r] = await warmUpsToTell(user.id);
    const said = await tellWarmUpDone(user, r!);
    expect(said?.text).toBe(
      'Orbit finished the warm-up for Priya. LinkedIn did not take the request. You can send it yourself.',
    );
    expect(said?.toSend).toBe(true);
    const chat = await chatOf(P);
    expect(chat.connectionRequestedAt).toBeUndefined();
    expect(chat.warmUp?.actions.slice(0, 2).map((a) => a.autoNote)).toEqual([
      'LinkedIn did not take this step, twice. Orbit skipped it.',
      'LinkedIn did not take this step, twice. Orbit skipped it.',
    ]);
    // the request is handed back: one card, and it is the request, not a first message
    const first = await cards(user.id, 'new_outreach');
    expect(first).toHaveLength(1);
    expect(first[0]!.signals?.warmUpSend).toBe('connect');
    expect(first[0]!.reasonText).toBe(
      'Orbit could not run the warm-up. Send Priya the connection request without it?',
    );
  });

  it('Stop: the server stops first, then the chat leaves the warm-up', async () => {
    const { run, chat } = await begin();
    advanceWarmup(api, run.id);
    await pullNow(user.id);
    expect(await stopWarmUp(user, chat.id)).toEqual({ ok: true });
    expect(api.state.warmups.stopped).toEqual([run.id]);
    expect(api.calls.find((c) => c.route === '/warmups/stop')?.body).toEqual({ warmupId: run.id });
    const after = (await db.chats.get(chat.id))!;
    expect(after.stage).toBe('identified');
    // what ran stays on the chat; nothing is left to do
    expect(after.warmUp?.auto).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
    expect(after.warmUp?.actions.map((a) => [!!a.doneAt, !!a.skippedAt])).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ]);
    expect((await db.warmups.get(run.id))?.status).toBe('stopped');
    const events = await db.stageEvents.where('chatId').equals(chat.id).toArray();
    expect(events.map((e) => e.reason).sort()).toEqual(['warmup:started', 'warmup:stopped']);
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
    expect(await warmUpsToTell(user.id)).toEqual([]);
    // a second Stop does nothing, and a warm-up can be started again
    expect(await stopWarmUp(user, chat.id)).toEqual({ ok: true });
    expect(api.calls.filter((c) => c.route === '/warmups/stop')).toHaveLength(1);
    const again = await begin();
    expect(again.chat.id).toBe(chat.id);
    expect(again.chat.stage).toBe('warming');
    expect(again.chat.warmUp?.auto?.runId).toBe(again.run.id);
  });

  it('does not pretend to have stopped when the server could not be reached', async () => {
    const { chat } = await begin();
    const real = api.fetch;
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    setOrbitApiFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/warmups/stop')) throw new TypeError('offline');
      return real(input, init);
    }) as typeof fetch);
    const r = await stopWarmUp(user, chat.id);
    expect(r).toEqual({
      ok: false,
      message: 'Orbit could not stop the warm-up. Check your connection and try again.',
    });
    expect((await db.chats.get(chat.id))?.stage).toBe('warming');
    expect((await db.chats.get(chat.id))?.warmUp?.auto?.status).toBe('running');
  });

  it('a card moved out of Warming up by hand stops the run on the server too', async () => {
    const { run, chat } = await begin();
    // in the pipeline, not with Stop: back to To contact
    await moveChat(user, chat, 'identified', 'user:select');
    expect((await db.chats.get(chat.id))?.warmUp?.auto?.status).toBe('running');
    expect(await stopMovedWarmUps(user)).toBe(1);
    expect(api.state.warmups.stopped).toEqual([run.id]);
    const after = (await db.chats.get(chat.id))!;
    expect(after.stage).toBe('identified');
    expect(after.warmUp?.auto).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
    // once: nothing is left to stop, and the stopped run coming down changes nothing
    expect(await stopMovedWarmUps(user)).toBe(0);
    advanceWarmup(api, run.id, { steps: 0 });
    await pullNow(user.id);
    expect((await db.chats.get(chat.id))?.stage).toBe('identified');
    expect(api.calls.filter((c) => c.route === '/warmups/stop')).toHaveLength(1);
    // a card still warming up is left alone
    const other = await begin2('9c3f4e5a-6d7b-4c8d-ae9f-1a2b3c4d5e6f');
    expect(await stopMovedWarmUps(user)).toBe(0);
    expect(api.state.warmups.runs.find((r) => r.id === other.run.id)?.status).toBe('running');
  });

  it('a warm-up stopped on another device leaves the warm-up here too', async () => {
    const { run, chat } = await begin();
    advanceWarmup(api, run.id, { stop: 'cancelled' });
    await pullNow(user.id);
    expect((await db.chats.get(chat.id))?.stage).toBe('identified');
  });

  it('a run the server stopped hands the steps left back to the student, with the reason', async () => {
    const { run, chat } = await begin();
    advanceWarmup(api, run.id, { at: '2026-11-16T15:01:00.000Z' });
    advanceWarmup(api, run.id, { stop: 'linkedin_sign_in', at: '2026-11-16T16:00:00.000Z' });
    await pullNow(user.id);
    const after = (await db.chats.get(chat.id))!;
    expect(after.stage).toBe('warming');
    expect(after.warmUp?.auto).toMatchObject({ status: 'stopped', stopReason: 'linkedin_sign_in' });
    // nothing more is run for it, and nobody is told it is done
    expect(await warmUpsToTell(user.id)).toEqual([]);
    expect(await autoWarmUpMode(user)).toBe('server');
  });

  it('turning "Run warm-ups for me" off stops what is under way', async () => {
    const { run, chat } = await begin();
    await updateLimits(user.id, { warmUpAuto: false });
    expect(api.state.warmups.runs.find((r) => r.id === run.id)).toMatchObject({
      status: 'stopped',
      stopReason: 'setting_off',
    });
    await pullNow(user.id);
    const after = (await db.chats.get(chat.id))!;
    expect(after.stage).toBe('warming');
    expect(after.warmUp?.auto?.status).toBe('stopped');
    // the manual labels are back on the steps left
    expect(after.warmUp?.actions[0]?.label).toBe('Look at their profile and what they post about');
  });

  it('hands a manual warm-up already under way to Orbit, on the same card', async () => {
    await updateLimits(user.id, { warmUpAuto: false });
    const manual = await startWarmUpOrOutreach(user, P, 'linkedin', 'manual');
    expect(manual.chat?.stage).toBe('warming');
    expect(manual.chat?.warmUp?.auto).toBeUndefined();
    expect(await cards(user.id, 'warm_up_engage')).toHaveLength(1);
    await updateLimits(user.id, { warmUpAuto: true });
    const { chat, run } = await begin();
    expect(chat.id).toBe(manual.chat!.id);
    expect(chat.warmUp?.auto?.runId).toBe(run.id);
    expect(await db.chats.count()).toBe(1);
    // the reminder card is gone: Orbit does the steps now
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
  });

  it('a second Start for someone already being warmed up shows the run under way', async () => {
    const { run } = await begin();
    const pre = await previewAutoWarmUp(user, P);
    expect(pre).toMatchObject({ ok: false, reason: 'running' });
    expect((await db.warmups.get(run.id))?.status).toBe('running');
  });
});

describe('the sample student (the demo simulates the run in this browser)', () => {
  let user: User;
  const NOW = new Date('2026-11-16T15:00:00.000Z'); // Monday 10:00 in New York

  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    user = await createLocalUser({
      fullName: 'Sam Demo',
      email: 'sam@example.edu',
      timezone: 'America/New_York',
      onboardingCompletedAt: AT,
    });
    await db.people.put({ ...person('p_demo'), userId: user.id });
  });
  afterEach(() => {
    setConnectorsMockForTests(undefined);
  });

  const connect = () =>
    db.integrations.put({
      id: 'int_li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'demo-linkedin-account',
      status: 'active',
      syncState: {},
    } as never);

  it('keeps the manual flow until the sample LinkedIn is connected', async () => {
    expect(await autoWarmUpMode(user)).toBeUndefined();
    const r = await startWarmUpOrOutreach(user, 'p_demo', 'linkedin', 'manual');
    expect(r.chat?.warmUp?.auto).toBeUndefined();
    expect(r.chat?.warmUp?.actions[0]?.url).toBe('https://www.linkedin.com/in/priya-rao/');
  });

  it('simulates the whole run: two days, the request last, the follow-up kept for the accept, told once', async () => {
    await connect();
    expect(await autoWarmUpMode(user)).toBe('demo');
    // someone the demo gives a post to
    let id = 'p_demo';
    let pre = await previewAutoWarmUp(user, id, NOW);
    for (let i = 0; pre.ok && !pre.preview.post && i < 8; i++) {
      id = `p_demo_${i}`;
      await db.people.put({ ...person(id, { linkedinSlug: `priya-${i}` }), userId: user.id });
      pre = await previewAutoWarmUp(user, id, NOW);
    }
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    expect(pre.mode).toBe('demo');
    expect(pre.preview.post).not.toBeNull();
    // no comment is drafted any more: a run never posts one
    expect(pre.preview.comment).toBeNull();
    const r = await startAutoWarmUp(user, pre.preview, undefined, 'manual', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.chat.warmUp?.auto).toMatchObject({ status: 'running', activity: 'active' });
    expect(r.run.steps.map((x) => x.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(new Set(r.run.steps.map((x) => nyDay(x.dueAt))).size).toBe(2);
    // the words are there from the first minute, in plain words
    expect(r.run.followUp).toContain('Priya');
    expect((r.run.note ?? '').length).toBeLessThanOrEqual(200);
    expect(`${r.run.note ?? ''} ${r.run.followUp}`).not.toMatch(BANNED);
    // nothing has run a second after the press
    expect(await tickDemoWarmUps(user, new Date(NOW.getTime() + 1000))).toBe(0);
    // when the profile view is due it has run; the like follows it by half an hour at least, so it has not yet
    // (the times are drawn at random inside Orbit's limits, so the check reads them from the run, not from a guess)
    const [view, like] = r.run.steps;
    expect(Date.parse(like!.dueAt) - Date.parse(view!.dueAt)).toBeGreaterThanOrEqual(30 * 60_000);
    expect(await tickDemoWarmUps(user, new Date(Date.parse(view!.dueAt) + 1000))).toBe(1);
    let chat = (await db.chats.get(r.chat.id))!;
    expect(chat.warmUp?.actions.map((a) => !!a.doneAt)).toEqual([true, false, false]);
    // two days on, everything has, and the request went on the second day
    expect(await tickDemoWarmUps(user, new Date(NOW.getTime() + 2 * 86_400_000))).toBe(1);
    chat = (await db.chats.get(r.chat.id))!;
    expect(chat.warmUp?.auto?.status).toBe('done');
    const days = chat.warmUp!.actions.map((a) => nyDay(a.doneAt!));
    expect(new Set(days).size).toBe(2);
    expect(chat.connectionRequestedAt).toBeTruthy();
    // the follow-up waits for the accept, approved by the press that started the warm-up
    const kept = (await db.outbound.where('personId').equals(id).toArray()).filter(
      (o) => o.error === DRAFT_AFTER_ACCEPT,
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]!.bodyDraft).toBe(r.run.followUp);
    expect(kept[0]!.afterAccept?.approvedAt).toBeTruthy();
    expect(kept[0]!.status).toBe('draft');
    const [toTell] = await warmUpsToTell(user.id);
    expect((await tellWarmUpDone(user, toTell!))?.text).toBe(
      'Orbit sent Priya your connection request. Your follow-up goes a few minutes after they accept.',
    );
    expect(await warmUpsToTell(user.id)).toEqual([]);
    expect(await cards(user.id, 'new_outreach')).toEqual([]);
  });

  it('can be watched in a minute, stopped, and stops by itself when the setting goes off', async () => {
    await connect();
    const pre = await previewAutoWarmUp(user, 'p_demo', NOW);
    if (!pre.ok) throw new Error(pre.message);
    const r = await startAutoWarmUp(user, pre.preview, pre.preview.comment, 'manual', NOW);
    if (!r.ok) throw new Error(r.message);
    await demoRunNextStep(user, r.run.id, NOW);
    expect((await db.chats.get(r.chat.id))?.warmUp?.actions[0]?.doneAt).toBe(NOW.toISOString());
    expect(await stopWarmUp(user, r.chat.id, NOW)).toEqual({ ok: true });
    expect((await db.chats.get(r.chat.id))?.stage).toBe('identified');
    expect(await db.warmups.get(r.run.id)).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
    // a new one, then the setting turned off
    const pre2 = await previewAutoWarmUp(user, 'p_demo', NOW);
    if (!pre2.ok) throw new Error(pre2.message);
    const r2 = await startAutoWarmUp(user, pre2.preview, null, 'manual', NOW);
    if (!r2.ok) throw new Error(r2.message);
    await updateLimits(user.id, { warmUpAuto: false });
    await tickDemoWarmUps(user, NOW);
    expect(await db.warmups.get(r2.run.id)).toMatchObject({ status: 'stopped', stopReason: 'setting_off' });
    expect((await db.chats.get(r2.chat.id))?.warmUp?.auto?.status).toBe('stopped');
    expect(await autoWarmUpMode(user)).toBeUndefined();
  });
});

describe('the one click (goAutoWarmUp) and the OK of the comment', () => {
  let api: FakeOrbitApi;
  let user: User;
  const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';

  beforeEach(async () => {
    GO_RETRY.ms = 0;
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
    user = (await db.users.get(signedIn.user.id))!;
    api.state.linkedin.status = 'active';
    api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
    await refreshSyncStatus();
    await db.people.put({ ...person(P), userId: user.id });
  });
  afterEach(async () => {
    GO_RETRY.ms = 800;
    await leaveFakeApi();
  });

  it('makes the plan and starts it in one call, with the words of the request; no comment is ever drafted', async () => {
    const r = await goAutoWarmUp(user, P);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // one call starts it; the second only names the post Orbit picked in the follow-up
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/')).map((c) => c.route)).toEqual([
      '/warmups/go',
      '/warmups/words',
    ]);
    expect(api.calls.find((c) => c.route === '/warmups/go')?.body).toMatchObject({
      personId: P,
      source: 'manual',
      needsRequest: true,
    });
    expect(r.chat.stage).toBe('warming');
    expect(r.chat.warmUp?.auto).toMatchObject({ status: 'running', comment: null, activity: 'active' });
    expect(r.chat.warmUp?.auto?.commentDraft).toBeUndefined();
    expect(r.chat.warmUp?.auto?.followUp).toContain('new analysts shipping in week one');
    expect(r.chat.warmUp?.actions.map((a) => a.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(r.chat.warmUp?.actions.some((a) => a.kind === 'comment_post')).toBe(false);
    // nothing is asked of the student
    expect(await cards(user.id, 'warm_up_engage')).toEqual([]);
    expect(await cards(user.id, 'new_outreach')).toEqual([]);
    // pressed again: the run under way, and nothing new
    const again = await goAutoWarmUp(user, P);
    expect(again).toMatchObject({ ok: true, already: true, run: { id: r.run.id } });
    expect(api.calls.filter((c) => c.route === '/warmups/go')).toHaveLength(1);
  });

  it('an old run: the OK sends exactly the approved words; a second OK with other words is refused in plain words', async () => {
    api.state.warmups.legacy = true;
    const r = await goAutoWarmUp(user, P);
    if (!r.ok) throw new Error(r.message);
    expect(await approveAutoComment(user, r.chat.id, '   ')).toEqual({
      ok: false,
      message: 'Write the comment, or leave it out.',
    });
    expect(api.calls.filter((c) => c.route === '/warmups/comment')).toEqual([]);
    const mine = 'Did it hold at twenty?  Asking as a student 🙂';
    expect(await approveAutoComment(user, r.chat.id, mine)).toEqual({ ok: true });
    expect(api.state.warmups.approved).toEqual([{ warmupId: r.run.id, comment: mine }]);
    expect((await chatOf(P)).warmUp?.auto?.comment).toBe(mine);
    expect(await approveAutoComment(user, r.chat.id, 'Other words')).toEqual({
      ok: false,
      message: 'You already decided on this comment.',
    });
  });

  it('a server that cannot start it: one quiet retry, then a reason, never the server’s words', async () => {
    api.state.warmups.failOnce = 503;
    expect((await goAutoWarmUp(user, P)).ok).toBe(true);
    expect(api.calls.filter((c) => c.route === '/warmups/go')).toHaveLength(2);
    await db.chats.clear();
    await db.warmups.clear();
    api.state.warmups.runs = [];
    api.state.warmups.failOnce = 500;
    api.state.warmups.refuseOnce = 'busy';
    const r = await goAutoWarmUp(user, P);
    expect(r).toMatchObject({ ok: false, reason: 'busy' });
    if (!r.ok) expect(r.message).not.toMatch(/upstream|_/);
    api.state.warmups.refuse = 'sign_in';
    expect(await goAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'sign_in' });
  });

  it('a Start whose preview is gone on the server starts all the same', async () => {
    const pre = await previewAutoWarmUp(user, P);
    if (!pre.ok) throw new Error(pre.message);
    api.state.warmups.previews.clear();
    const r = await startAutoWarmUp(user, pre.preview, pre.preview.comment);
    expect(r.ok).toBe(true);
    expect(api.calls.find((c) => c.route === '/warmups/start')?.body).toMatchObject({ personId: P });
  });
});

describe('the sample student: the words of the request, and sending it sooner', () => {
  let user: User;
  const NOW = new Date('2026-11-16T15:00:00.000Z'); // Monday 10:00 in New York

  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    user = await createLocalUser({
      fullName: 'Sam Demo',
      email: 'sam@example.edu',
      timezone: 'America/New_York',
      onboardingCompletedAt: AT,
    });
    await db.integrations.put({
      id: 'int_li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'demo-linkedin-account',
      status: 'active',
      syncState: {},
    } as never);
  });
  afterEach(() => {
    setConnectorsMockForTests(undefined);
  });

  /** someone the demo gives a post to (`active`), or someone it says posts nothing lately */
  async function someone(active: boolean): Promise<string> {
    for (let i = 0; i < 24; i++) {
      const id = `p_demo_${active ? 'a' : 'q'}_${i}`;
      await db.people.put({ ...person(id, { linkedinSlug: `priya-${i}` }), userId: user.id });
      const pre = await previewAutoWarmUp(user, id, NOW);
      if (pre.ok && !!pre.preview.post === active) return id;
    }
    throw new Error('no such demo person');
  }

  it('one press: the run starts with the note and the follow-up, and asks nothing of the student', async () => {
    const id = await someone(true);
    const r = await goAutoWarmUp(user, id, 'manual', NOW);
    if (!r.ok) throw new Error(r.message);
    expect(r.run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(r.run.comment).toBeNull();
    expect(r.run.commentDraft).toBeUndefined();
    expect(r.run.followUp).toContain('Priya');
    expect(r.chat.warmUp?.auto?.followUp).toBe(r.run.followUp);
    const mine = await db.suggestions.where('userId').equals(user.id).toArray();
    expect(mine.filter((s) => s.status === 'pending' && s.personId === id)).toEqual([]);
  });

  it('someone the demo says is not active: one profile view, then the request the same day', async () => {
    const id = await someone(false);
    const r = await goAutoWarmUp(user, id, 'manual', NOW);
    if (!r.ok) throw new Error(r.message);
    expect(r.run.activity).toBe('quiet');
    expect(r.run.steps.map((s) => s.kind)).toEqual(['view_profile', 'connect']);
    expect(nyDay(r.run.steps[1]!.dueAt)).toBe(nyDay(r.run.steps[0]!.dueAt));
    const gap = Date.parse(r.run.steps[1]!.dueAt) - Date.parse(r.run.steps[0]!.dueAt);
    expect(gap).toBeGreaterThanOrEqual(30 * 60_000);
    expect(gap).toBeLessThanOrEqual(91 * 60_000);
    // the verdict is kept on the person, for the next surface that asks
    expect((await db.people.get(id))?.linkedinActivity?.verdict).toBe('quiet');
  });

  it('the student’s change of the words is what goes: the edited follow-up is the one kept for the accept', async () => {
    const id = await someone(true);
    const r = await goAutoWarmUp(user, id, 'manual', NOW);
    if (!r.ok) throw new Error(r.message);
    expect(
      await setWarmUpWords(
        user,
        r.chat.id,
        { note: 'Hi Priya, my own note.', followUp: 'My own follow-up, Priya.' },
        NOW,
      ),
    ).toEqual({ ok: true });
    expect((await db.chats.get(r.chat.id))?.warmUp?.auto).toMatchObject({
      note: 'Hi Priya, my own note.',
      followUp: 'My own follow-up, Priya.',
    });
    await tickDemoWarmUps(user, new Date(NOW.getTime() + 2 * 86_400_000));
    const kept = (await db.outbound.where('personId').equals(id).toArray()).filter(
      (o) => o.error === DRAFT_AFTER_ACCEPT,
    );
    expect(kept.map((o) => o.bodyDraft)).toEqual(['My own follow-up, Priya.']);
    // too late now: the request has gone
    expect(await setWarmUpWords(user, r.chat.id, { note: 'Later' }, NOW)).toMatchObject({ ok: false });
  });

  it('a cleared follow-up keeps none, and Send request now leaves the warm-up steps out', async () => {
    const id = await someone(true);
    const r = await goAutoWarmUp(user, id, 'manual', NOW);
    if (!r.ok) throw new Error(r.message);
    expect(await setWarmUpWords(user, r.chat.id, { followUp: '' }, NOW)).toEqual({ ok: true });
    expect(await sendWarmUpRequestNow(user, r.chat.id, NOW)).toEqual({ ok: true });
    let run = (await db.warmups.get(r.run.id))!;
    expect(run.steps.map((s) => [s.kind, s.status, s.note ?? null])).toEqual([
      ['view_profile', 'skipped', 'sent_sooner'],
      ['react_post', 'skipped', 'sent_sooner'],
      ['connect', 'pending', null],
    ]);
    await tickDemoWarmUps(user, new Date(NOW.getTime() + 60_000));
    run = (await db.warmups.get(r.run.id))!;
    expect(run.status).toBe('done');
    expect(run.steps[2]).toMatchObject({ kind: 'connect', status: 'done' });
    expect((await db.chats.get(r.chat.id))?.connectionRequestedAt).toBeTruthy();
    const kept = (await db.outbound.where('personId').equals(id).toArray()).filter(
      (o) => o.error === DRAFT_AFTER_ACCEPT,
    );
    expect(kept).toEqual([]);
    const [toTell] = await warmUpsToTell(user.id);
    expect((await tellWarmUpDone(user, toTell!))?.text).toBe(
      'Orbit sent Priya your connection request. It went from your LinkedIn.',
    );
  });
});
