import type { CoffeeChat, MeetingNote, Person, Resume, ResumeFacet, User } from '@orbit/core';
import { newId } from '@orbit/core';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { resetOnlineForTests } from '../state/useOnline';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { markContact } from './contact';
import { starDrafts } from './draftPicks';
import { removeResume } from './resume';
import {
  autoRetryStuck,
  describeChange,
  discardStuckChanges,
  expectNews,
  flushQueue,
  IDLE_AFTER_MS,
  IDLE_LOOK_EVERY,
  installOutboxHooks,
  isMissingRef,
  NEWS_EVERY_MS,
  NEWS_FOR_MS,
  paceSignals,
  pullNow,
  pushablePhoto,
  pushOutbox,
  refreshSyncStatus,
  rememberAlias,
  repairContactStates,
  repairStoredCompanies,
  resetSyncState,
  retryStuckChanges,
  STATUS_EVERY_MS,
  STUCK_RETRY_MS,
  serverIdOf,
  startServerSync,
  stuckChanges,
  stuckRetryDelay,
  syncStatusNow,
  writeFromServer,
} from './serverSync';

let api: FakeOrbitApi;
let user: User;
const at = '2026-10-06T12:00:00.000Z';
const P1 = '0b8f6a0e-1111-4c2e-8d1a-000000000001';
const P2 = '0b8f6a0e-1111-4c2e-8d1a-000000000002';

function personRow(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, userId: user.id, displayName: name, createdAt: at, updatedAt: at, ...extra };
}

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  installOutboxHooks();
});

afterEach(async () => {
  await leaveFakeApi();
});

describe('pull', () => {
  it('pages through /sync/pull with the stored cursor, in dependency order, and fills what screens need', async () => {
    api.state.pages.push(
      {
        changes: {
          // the server sends tables in any order; people land before the chat that points at them
          chats: [
            {
              id: 'c0000000-0000-4000-8000-000000000001',
              userId: user.id,
              personId: P1,
              stage: 'identified',
              stageEnteredAt: at,
              createdAt: at,
            },
          ],
          people: [personRow(P1, 'Priya Shah', { tieScore: 78, currentTitle: null })],
        },
      },
      {
        changes: {
          people: [personRow(P2, 'Dan Ortiz')],
          tie_scores: [
            {
              personId: P2,
              userId: user.id,
              score: 42,
              band: 'warm',
              explanation: ['3 meetings in the last 2 years'],
            },
          ],
        },
      },
    );
    const out = await pullNow(user.id);
    expect(out).toMatchObject({ ok: true, pages: 2 });
    expect(out.tables.sort()).toEqual(['chats', 'people', 'tie_scores']);
    const priya = (await db.people.get(P1)) as Person;
    // defaults for what a server row leaves out; a null becomes absent
    expect(priya).toMatchObject({
      firstName: 'Priya',
      lastName: 'Shah',
      emails: [],
      tags: [],
      isHuman: true,
    });
    expect(priya.strength).toBeCloseTo(0.78);
    expect('currentTitle' in priya).toBe(false);
    // the tie score lands on the person too
    expect(await db.people.get(P2)).toMatchObject({ tieScore: 42, tieBand: 'warm', strength: 0.42 });
    expect((await db.people.get(P2))?.tieExplanation).toEqual(['3 meetings in the last 2 years']);
    expect(await db.chats.count()).toBe(1);
    // the cursor is kept: the next pull asks from where this one ended
    expect((await db.kv.get('serverSync.cursor'))?.value).toBe('c2');
    api.calls.length = 0;
    await pullNow(user.id);
    expect(api.calls[0]).toMatchObject({ route: '/sync/pull', body: { cursor: 'c2' } });
  });

  it('the larger photo Orbit stores stays when a later copy of the person carries LinkedIn’s small one', async () => {
    const small = 'https://media.licdn.com/dms/image/v2/a/profile-displayphoto-shrink_100_100/x?e=4000000000';
    const stored = 'https://orbit.test/storage/v1/object/public/people-photos/abc.jpg';
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah', { photoUrl: small })] } });
    await pullNow(user.id);
    expect((await db.people.get(P1))?.photoUrl).toBe(small);
    await db.people.update(P1, { photoUrl: stored });
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya S.', { photoUrl: small })] } });
    await pullNow(user.id);
    expect(await db.people.get(P1)).toMatchObject({ displayName: 'Priya S.', photoUrl: stored });
  });

  describe('whether the student has talked to them (plan 48)', () => {
    const score = (contactState: string | null, extra: Record<string, unknown> = {}) => ({
      personId: P1,
      userId: user.id,
      score: 42,
      band: 'warm',
      contactState,
      ...extra,
    });

    it('lands on the person, and a later copy of the person keeps it', async () => {
      api.state.pages.push({
        changes: {
          people: [personRow(P1, 'Priya Shah')],
          tie_scores: [score('talked', { lastContactAt: at, contactVia: 'email' })],
        },
      });
      await pullNow(user.id);
      const fact = { state: 'talked', lastAt: at, via: 'email' };
      expect((await db.people.get(P1))?.contact).toEqual(fact);
      api.state.pages.push({ changes: { people: [personRow(P1, 'Priya S.')] } });
      await pullNow(user.id);
      expect(await db.people.get(P1)).toMatchObject({ displayName: 'Priya S.', contact: fact, tieScore: 42 });
    });

    it('a newer answer replaces it, also downwards, and nothing is queued to go back up', async () => {
      api.state.pages.push({
        changes: {
          people: [personRow(P1, 'Priya Shah')],
          tie_scores: [score('talked', { lastContactAt: at, contactVia: 'email' })],
        },
      });
      await pullNow(user.id);
      api.state.pages.push({
        changes: { tie_scores: [score('none', { lastContactAt: null, contactVia: null })] },
      });
      await pullNow(user.id);
      expect((await db.people.get(P1))?.contact).toEqual({ state: 'none' });
      await flushQueue();
      expect(await db.outbox.count()).toBe(0);
    });

    it('a score an older tab took in without the state is copied onto the person, once, with no request', async () => {
      api.state.pages.push({
        changes: {
          people: [personRow(P1, 'Priya Shah')],
          tie_scores: [score('talked', { lastContactAt: at, contactVia: 'email' })],
        },
      });
      await pullNow(user.id);
      // as that tab left it: the score kept with its state, the person without
      await db.people.update(P1, { contact: undefined });
      await flushQueue();
      await db.outbox.clear();
      api.calls.length = 0;
      expect(await repairContactStates()).toBe(1);
      expect((await db.people.get(P1))?.contact).toEqual({ state: 'talked', lastAt: at, via: 'email' });
      expect(await repairContactStates()).toBe(0);
      await flushQueue();
      expect(await db.outbox.count()).toBe(0);
      expect(api.calls).toEqual([]);
    });

    it('what the student says goes up with the person', async () => {
      api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah')] } });
      await pullNow(user.id);
      expect(await markContact(P1, 'talked', new Date(at))).toBeUndefined();
      await flushQueue();
      api.calls.length = 0;
      await pushOutbox();
      const sent = JSON.stringify(api.calls.filter((c) => c.route === '/sync/push').map((c) => c.body));
      expect(sent).toContain('"contactMark":{"verdict":"talked","by":"student"');
    });
  });

  it('deletes the ids the server says are gone', async () => {
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah'), personRow(P2, 'Dan Ortiz')] } });
    await pullNow(user.id);
    api.state.pages.push({ changes: {}, deleted: { people: [P2] } });
    await pullNow(user.id);
    expect(await db.people.get(P2)).toBeUndefined();
    expect(await db.people.get(P1)).toBeDefined();
  });

  it('never queues pulled rows to go back up', async () => {
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah')] } });
    await pullNow(user.id);
    await flushQueue();
    expect(await db.outbox.count()).toBe(0);
  });

  it('gives a company its nameNormalized, pulled or already stored, so picking it turns the map to its wedge', async () => {
    await writeFromServer('organizations', [{ id: 'o1', name: 'Amazon', nameNorm: 'amazon' }], user.id);
    expect((await db.organizations.get('o1'))?.nameNormalized).toBe('amazon');
    // a company pulled before the field was named: repaired once, and nothing queued to go back up
    await db.organizations.put({ id: 'o2', name: 'Stripe', nameNorm: 'stripe' } as never);
    await flushQueue();
    const before = await db.outbox.count();
    expect(await repairStoredCompanies()).toBe(1);
    expect((await db.organizations.get('o2'))?.nameNormalized).toBe('stripe');
    await flushQueue();
    expect(await db.outbox.count()).toBe(before);
  });

  it('keeps the status the poll reads', async () => {
    api.state.status.counts.messages = 1240;
    await refreshSyncStatus();
    expect(syncStatusNow()?.counts.messages).toBe(1240);
  });
});

describe('the loop (plan 35 B3)', () => {
  /**
   * The first look is over, its pull written down as read to the end, and both timers are set (the poll's and the
   * outbox's). They are set before that look ends, and a tick while it is under way is no look of its own.
   */
  const settled = async () => {
    await vi.waitFor(async () => {
      expect(vi.getTimerCount()).toBe(2);
      expect(await db.kv.get('serverSync.pulled')).toBeTruthy();
    });
    await new Promise((r) => setTimeout(r, 30));
  };

  let hidden = false;
  let stop: (() => void) | undefined;
  const count = (route: string) => api.calls.filter((c) => c.route === route).length;
  const setHidden = (h: boolean) => {
    hidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  beforeEach(() => {
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    // only the intervals are faked: Dexie and the fake API keep their real timers
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    api.state.status.google.backfill = { phase: 'done', done: 10, total: 10 };
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'hidden');
  });

  it('pulls when the changed mark moves, and not while it stays the same', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    // the status first; it says there is something new, so one pull
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    expect(count('/sync/status')).toBe(1);
    await settled();
    // five minutes on, the same mark: a status read and no pull
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/status')).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(count('/sync/pull')).toBe(1);
    // a change on the server moves the mark: the next read pulls
    api.state.status.marks = { changed: 'm2', linkedin: 'l1', autopilot: 'a1' };
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(2));
    // only LinkedIn's mark moved: its card reads it, the loop does not pull
    api.state.status.marks = { changed: 'm2', linkedin: 'l2', autopilot: 'a1' };
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(syncStatusNow()?.marks?.linkedin).toBe('l2'));
    await new Promise((r) => setTimeout(r, 20));
    expect(count('/sync/pull')).toBe(2);
  });

  it('opening again with nothing new reads the status and pulls nothing; a moved mark or a moved cursor pulls', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    const kept = async () =>
      ((await db.kv.get('serverSync.pulled'))?.value as { key?: string } | undefined)?.key;
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(async () => expect(await kept()).toBe('m:m1'));
    expect([count('/sync/status'), count('/sync/pull')]).toEqual([1, 1]);
    stop();
    // Orbit opened again (what the loop keeps in memory is new): the same mark, so one status read and no pull
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/status')).toBe(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(count('/sync/pull')).toBe(1);
    stop();
    // something changed on the server while Orbit was closed: the next opening pulls it
    api.state.status.marks = { changed: 'm2', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(async () => expect(await kept()).toBe('m:m2'));
    expect(count('/sync/pull')).toBe(2);
    stop();
    // the cursor is not the one that pull left (a pull cut short, or started over): pulled again, same mark or not
    await db.kv.put({ key: 'serverSync.cursor', value: 'c7' });
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(3));
  });

  it('what changed comes with the status that says so: a change is one request, not two (plan 56)', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    // the first pull of all has no cursor yet: asked for by itself
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    expect(api.calls.find((c) => c.route === '/sync/pull')?.withStatus).toBeUndefined();
    await settled();
    api.calls.length = 0;
    api.state.pages.push({ changes: {} }, { changes: { people: [personRow(P1, 'Priya Shah')] } });
    await db.kv.put({ key: 'serverSync.cursor', value: 'c1' });
    api.state.status.marks = { changed: 'm2', linkedin: 'l1', autopilot: 'a1' };
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(async () => expect((await db.people.get(P1))?.displayName).toBe('Priya Shah'));
    expect(api.calls.map((c) => [c.route, !!c.withStatus])).toEqual([
      ['/sync/status', false],
      ['/sync/pull', true],
    ]);
  });

  it('a page from before an edit went up is not used: the server is asked again', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await settled();
    stop();
    stop = undefined;
    await writeFromServer('people', [personRow(P1, 'Priya Shah')], user.id);
    await db.people.update(P1, { currentTitle: 'Head of Product' });
    api.calls.length = 0;
    const given = {
      from: (await db.kv.get('serverSync.cursor'))?.value as string,
      pushes: 0,
      page: { changes: {}, deleted: {}, cursor: 'c99', hasMore: false },
    };
    await pullNow(user.id, { given: given as never });
    expect(count('/sync/push')).toBe(1);
    expect(api.calls.filter((c) => c.route === '/sync/pull' && !c.withStatus)).toHaveLength(1);
    expect((await db.kv.get('serverSync.cursor'))?.value).not.toBe('c99');
  });

  it('by the counts of a server that sends no marks, every opening pulls: counts can stay the same through an edit', async () => {
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await vi.waitFor(async () => expect(await db.kv.get('serverSync.pulled')).toBeTruthy());
    stop();
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(2));
  });

  it('a pull the server wants repeated is not written down as done until the repeat is', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    const real = api.fetch;
    let again = true;
    setOrbitApiFetchForTests(async (input, init) => {
      const res = await real(input, init);
      if (!String(input).endsWith('/sync/pull') || !again) return res;
      again = false;
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, again: true }), { status: 200 });
    });
    vi.useRealTimers();
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(await db.kv.get('serverSync.pulled')).toBeUndefined();
    // the repeat (PULL_AGAIN_MS later) reads to the end: now it is kept
    await vi.waitFor(async () => expect(await db.kv.get('serverSync.pulled')).toBeTruthy(), {
      timeout: 6000,
    });
    expect(count('/sync/pull')).toBe(2);
  });

  it('a page nobody has touched for a while is polled rarely, and at once when someone is back', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await settled();
    // touched a moment ago: the five-minute poll runs
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/status')).toBe(2));
    // a quarter of an hour with no touch: the next five ticks make no request, the sixth looks
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + IDLE_AFTER_MS + 1);
    try {
      vi.advanceTimersByTime(STATUS_EVERY_MS * (IDLE_LOOK_EVERY - 1));
      await new Promise((r) => setTimeout(r, 30));
      expect(count('/sync/status')).toBe(2);
      vi.advanceTimersByTime(STATUS_EVERY_MS);
      await vi.waitFor(() => expect(count('/sync/status')).toBe(3));
      // someone moves the pointer: the status is read now, and the poll is back to every five minutes
      window.dispatchEvent(new Event('pointermove'));
      await vi.waitFor(() => expect(count('/sync/status')).toBe(4));
      vi.advanceTimersByTime(STATUS_EVERY_MS);
      await vi.waitFor(() => expect(count('/sync/status')).toBe(5));
    } finally {
      clock.mockRestore();
    }
  });

  it('mends what older versions left once, not on every open, and again after a sign-out', async () => {
    const old = (id: string) =>
      db.organizations.put({ id, name: 'Stripe', nameNorm: 'stripe', createdAt: at } as never);
    const named = async (id: string) => (await db.organizations.get(id))?.nameNormalized;
    const done = () => db.kv.get('serverSync.repairs');
    await old('o1');
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(async () => expect(await done()).toBeTruthy());
    expect(await named('o1')).toBe('stripe');
    stop();
    await old('o2');
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await new Promise((r) => setTimeout(r, 150));
    expect(await named('o2')).toBeUndefined();
    stop();
    await resetSyncState();
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(async () => expect(await named('o2')).toBe('stripe'));
  });

  it('runs no poll while the tab is hidden, and reads the status at once when it is back', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await settled();
    setHidden(true);
    const timers = vi.getTimerCount();
    vi.advanceTimersByTime(STATUS_EVERY_MS * 6);
    await new Promise((r) => setTimeout(r, 20));
    expect(count('/sync/status')).toBe(1);
    // back: one read straight away, and the poll's timer again
    setHidden(false);
    await vi.waitFor(() => expect(count('/sync/status')).toBe(2));
    expect(vi.getTimerCount()).toBe(timers + 1);
  });

  it('looks every few seconds for a minute after the student does something the server finishes', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await settled();
    const before = vi.getTimerCount();
    expectNews();
    expectNews();
    expect(vi.getTimerCount()).toBe(before + 1);
    api.state.status.marks = { changed: 'm2', linkedin: 'l1', autopilot: 'a1' };
    vi.advanceTimersByTime(NEWS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(2));
    const later = Date.now() + NEWS_FOR_MS + 1;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    vi.advanceTimersByTime(NEWS_EVERY_MS);
    clock.mockRestore();
    expect(vi.getTimerCount()).toBe(before);
  });

  it('pulls by the counts from a server that sends no marks', async () => {
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
    await settled();
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/status')).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(count('/sync/pull')).toBe(1);
    api.state.status.counts.people = 5;
    vi.advanceTimersByTime(STATUS_EVERY_MS);
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(2));
  });

  it('when the connection comes back, what waited goes up and the server is read at once, with no timer tick', async () => {
    const browser = (online: boolean) => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    };
    try {
      api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
      stop = startServerSync({ user: { id: user.id }, onboarding: false });
      await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
      browser(false);
      // an edit made while offline: queued in this browser, nothing sent
      await writeFromServer('people', [personRow(P1, 'Priya Shah')], user.id);
      await db.people.update(P1, { tags: ['typed offline'] });
      await flushQueue();
      expect(await db.outbox.count()).toBe(1);
      const pushes = count('/sync/push');
      const statuses = count('/sync/status');
      browser(true);
      await vi.waitFor(() => expect(count('/sync/push')).toBeGreaterThan(pushes));
      await vi.waitFor(() => expect(count('/sync/status')).toBeGreaterThan(statuses));
      await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0));
      expect(api.state.pushed.at(-1)).toMatchObject({
        table: 'people',
        id: P1,
        row: { tags: ['typed offline'] },
      });
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      resetOnlineForTests();
    }
  });
});

describe('live signals during an import (plan 56)', () => {
  let looks: number[];
  let hurry: boolean;
  const start = () =>
    paceSignals({
      look: () => looks.push(Date.now()),
      lookedAt: () => looks.at(-1) ?? 0,
      hurry: () => hurry,
    });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    looks = [];
    hurry = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a signal a second for five minutes is about four looks a minute, and the last is followed', () => {
    const p = start();
    for (let i = 0; i < 300; i++) {
      p.signal();
      vi.advanceTimersByTime(1000);
    }
    expect(looks.length).toBeGreaterThanOrEqual(20);
    expect(looks.length).toBeLessThanOrEqual(23);
    const last = Date.now() - 1000;
    vi.advanceTimersByTime(15_000);
    expect(looks.at(-1)).toBeGreaterThanOrEqual(last);
    const settled = looks.length;
    vi.advanceTimersByTime(120_000);
    expect(looks).toHaveLength(settled);
  });

  it('one on its own is followed at once, and so is every one while the student waits for something', () => {
    const p = start();
    p.signal();
    expect(looks).toHaveLength(1);
    hurry = true;
    for (let i = 0; i < 10; i++) p.signal();
    expect(looks).toHaveLength(11);
    p.stop();
  });
});

describe('push', () => {
  beforeEach(async () => {
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah')] } });
    await pullNow(user.id);
  });

  it('queues a chat, its stage event and a note made in this browser, and pushes them under uuids in order', async () => {
    const chatId = newId('chat');
    const chat = {
      id: chatId,
      userId: user.id,
      personId: P1,
      stage: 'outreach_sent',
      stageEnteredAt: at,
      createdAt: at,
      updatedAt: at,
      source: 'manual',
    } as unknown as CoffeeChat;
    await db.chats.add(chat);
    await db.stageEvents.add({
      id: newId('se'),
      userId: user.id,
      chatId,
      fromStage: 'identified',
      toStage: 'outreach_sent',
      status: 'applied',
      actor: 'user:select',
      createdAt: at,
    } as never);
    const note: MeetingNote = {
      id: newId('note'),
      userId: user.id,
      personIds: [P1],
      chatId,
      source: 'manual',
      occurredAt: at,
      rawText: 'Coffee with Priya.',
      matchStatus: 'matched',
      createdAt: at,
    } as unknown as MeetingNote;
    await db.notes.add(note);
    // an edit to the same chat is one change, not two
    await db.chats.update(chatId, { stage: 'replied' });
    await flushQueue();
    expect(await db.outbox.count()).toBe(3);
    const out = await pushOutbox();
    expect(out).toMatchObject({ ok: true, sent: 3 });
    expect(api.state.pushed.map((c) => c.table)).toEqual(['chats', 'stage_events', 'notes']);
    const pushedChat = api.state.pushed[0]!;
    expect(pushedChat.id).toBe(serverIdOf(chatId));
    expect(pushedChat.row).toMatchObject({ personId: P1, stage: 'replied' });
    expect((pushedChat.row!.data as Record<string, unknown>).source).toBe('manual');
    expect(api.state.pushed[1]!.row).toMatchObject({ chatId: serverIdOf(chatId), actor: 'user' });
    expect(api.state.pushed[2]!.row).toMatchObject({ personIds: [P1], chatId: serverIdOf(chatId) });
    expect(await db.outbox.count()).toBe(0);
    // the copy that comes back keeps the local id
    api.state.pages.push({
      changes: { chats: [{ ...chatToServer(chat, serverIdOf(chatId)!), stage: 'scheduled' }] },
    });
    await pullNow(user.id);
    expect(await db.chats.count()).toBe(1);
    expect((await db.chats.get(chatId))?.stage).toBe('scheduled');
  });

  it('sends only the hand-edited fields of a person the server knows', async () => {
    await db.people.update(P1, { tags: ['payments'], relationshipType: 'mentor', summary: 'x' });
    await pushOutbox();
    expect(api.state.pushed).toEqual([
      expect.objectContaining({
        table: 'people',
        id: P1,
        row: expect.objectContaining({ tags: ['payments'], relationshipType: 'mentor' }),
      }),
    ]);
    expect(api.state.pushed[0]!.row).not.toHaveProperty('summary');
  });

  it('pushes a person added in this browser with what was typed, before the chat that points at them', async () => {
    const localId = newId('p');
    const person = {
      id: localId,
      userId: user.id,
      displayName: 'Liz Chen',
      firstName: 'Liz',
      lastName: 'Chen',
      nameNormalized: 'liz chen',
      primaryEmail: 'liz@stripe.com',
      emails: ['liz@stripe.com'],
      currentTitle: 'Product Lead',
      currentOrganizationRaw: 'Stripe',
      linkedinUrl: 'https://www.linkedin.com/in/liz-chen',
      location: 'San Francisco',
      tags: ['fintech'],
      relationshipType: 'unknown',
      sources: ['manual'],
      isHuman: true,
      strength: 0,
      interactionCount: 0,
      createdAt: at,
      updatedAt: at,
    } as unknown as Person;
    await db.people.add(person);
    const chatId = newId('chat');
    await db.chats.add({
      id: chatId,
      userId: user.id,
      personId: localId,
      stage: 'identified',
      stageEnteredAt: at,
      createdAt: at,
      updatedAt: at,
    } as unknown as CoffeeChat);
    const out = await pushOutbox();
    expect(out).toMatchObject({ ok: true, sent: 2, dropped: 0 });
    expect(api.state.pushed.map((c) => c.table)).toEqual(['people', 'chats']);
    expect(api.state.pushed[0]).toEqual({
      table: 'people',
      op: 'upsert',
      id: serverIdOf(localId),
      row: {
        displayName: 'Liz Chen',
        tags: ['fintech'],
        relationshipType: 'unknown',
        firstName: 'Liz',
        lastName: 'Chen',
        primaryEmail: 'liz@stripe.com',
        title: 'Product Lead',
        orgRaw: 'Stripe',
        linkedinUrl: 'https://www.linkedin.com/in/liz-chen',
        location: 'San Francisco',
      },
    });
    expect(api.state.pushed[1]!.row).toMatchObject({ personId: serverIdOf(localId) });
    // a later edit goes up under the same id; the copy that comes back keeps the local id and the email
    await db.people.update(localId, { tags: ['fintech', 'mentor'] });
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toMatchObject({
      id: serverIdOf(localId),
      row: { tags: ['fintech', 'mentor'] },
    });
    api.state.pages.push({
      changes: {
        people: [
          personRow(serverIdOf(localId)!, 'Liz Chen', {
            primaryEmail: 'liz@stripe.com',
            currentTitle: 'Product Lead',
            tags: ['fintech', 'mentor'],
          }),
        ],
      },
    });
    await pullNow(user.id);
    expect(await db.people.get(serverIdOf(localId)!)).toBeUndefined();
    expect(await db.people.get(localId)).toMatchObject({
      currentTitle: 'Product Lead',
      emails: ['liz@stripe.com'],
    });
  });

  it('leaves out what the server would refuse about a new person', async () => {
    const localId = newId('p');
    await db.people.add({
      ...(personRow(localId, 'Sam Lee') as unknown as Person),
      firstName: 'Sam',
      lastName: 'Lee',
      primaryEmail: 'not an email',
      currentTitle: 'x'.repeat(301),
    });
    await pushOutbox();
    expect(api.state.pushed[0]!.row).toEqual({ displayName: 'Sam Lee', firstName: 'Sam', lastName: 'Lee' });
  });

  it('pushes a resume as an upload, with the facets read from it', async () => {
    const resumeId = newId('r');
    await db.resumes.add({
      id: resumeId,
      userId: user.id,
      filename: 'maya.pdf',
      text: 'Maya Lin\nCornell University',
      isCurrent: true,
      createdAt: at,
    } satisfies Resume);
    await db.resumeFacets.add({
      id: newId('f'),
      resumeId,
      kind: 'education',
      organizationName: 'Cornell University',
      text: 'BS Computer Science',
      keywords: [],
      confirmed: false,
    } satisfies ResumeFacet);
    await db.resumes.update(resumeId, { parsedAt: at, parseSource: 'heuristic' });
    await pushOutbox();
    expect(api.state.pushed).toEqual([
      {
        table: 'uploads',
        op: 'upsert',
        id: serverIdOf(resumeId),
        row: {
          kind: 'resume',
          filename: 'maya.pdf',
          text: 'Maya Lin\nCornell University',
          parsed: {
            parseSource: 'heuristic',
            parsedAt: at,
            // the server's drafting reads `org`
            facets: [expect.objectContaining({ kind: 'education', org: 'Cornell University' })],
          },
          isCurrent: true,
        },
      },
    ]);
    expect(
      (api.state.pushed[0]!.row!.parsed as { facets: Record<string, unknown>[] }).facets[0],
    ).not.toHaveProperty('resumeId');
    // a line the student fixes goes up with the upload; a line they untick is left out
    const facetId = (await db.resumeFacets.where('resumeId').equals(resumeId).first())!.id;
    await db.resumeFacets.add({
      id: newId('f'),
      resumeId,
      kind: 'experience',
      title: 'Intern',
      organizationName: 'Amma Health Inc.',
      text: 'Built a pipeline',
      keywords: [],
      confirmed: false,
    } satisfies ResumeFacet);
    await db.resumeFacets.update(facetId, { excluded: true });
    await pushOutbox();
    const facets = (api.state.pushed.at(-1)!.row!.parsed as { facets: Record<string, unknown>[] }).facets;
    expect(facets.map((f) => f.org)).toEqual(['Amma Health Inc.']);
    expect(facets[0]).not.toHaveProperty('organizationName');
    expect(facets[0]).not.toHaveProperty('excluded');
    // a newer resume makes this one no longer current; a delete goes up as a delete
    await db.resumes.update(resumeId, { isCurrent: false });
    await db.resumes.delete(resumeId);
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toEqual({ table: 'uploads', op: 'delete', id: serverIdOf(resumeId) });
  });

  it('a resume taken away is deleted on the account too, and Undo sends it up again', async () => {
    const resumeId = newId('r');
    const resume = { id: resumeId, userId: user.id, filename: 'maya.pdf', text: 'Maya Lin', isCurrent: true };
    await db.resumes.add({ ...resume, createdAt: at, parsedAt: at } satisfies Resume);
    await db.resumeFacets.add({
      id: newId('f'),
      resumeId,
      kind: 'experience',
      organizationName: 'Brex',
      text: 'Intern',
      keywords: [],
      confirmed: false,
    } satisfies ResumeFacet);
    await pushOutbox();
    const undo = await removeResume(user.id);
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toEqual({ table: 'uploads', op: 'delete', id: serverIdOf(resumeId) });
    await undo();
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toMatchObject({
      table: 'uploads',
      op: 'upsert',
      id: serverIdOf(resumeId),
    });
  });

  it('a star goes up when it is set or taken off here, and comes down from another device', async () => {
    const D = 'd0000000-0000-4000-8000-000000000002';
    const row = {
      id: D,
      userId: user.id,
      personId: P1,
      channel: 'gmail',
      kind: 'reply',
      body: 'Hi',
      status: 'draft',
      createdAt: at,
    };
    await writeFromServer('drafts', [row], user.id);
    await starDrafts([D], true, new Date(at));
    await pushOutbox();
    expect(api.state.pushed.at(-1)?.row).toMatchObject({ body: 'Hi', starredAt: at });
    await starDrafts([D], false);
    await pushOutbox();
    expect(api.state.pushed.at(-1)?.row).toMatchObject({ starredAt: null });
    // starred on the phone, then taken off there
    await writeFromServer('drafts', [{ ...row, starredAt: at }], user.id);
    expect((await db.outbound.get(D))?.starredAt).toBe(at);
    await writeFromServer('drafts', [{ ...row, starredAt: null }], user.id);
    expect((await db.outbound.get(D))?.starredAt).toBeUndefined();
  });

  it('pushes a draft body edit and a discard, never a local-only draft', async () => {
    const D = 'd0000000-0000-4000-8000-000000000001';
    await writeFromServer(
      'drafts',
      [
        {
          id: D,
          userId: user.id,
          personId: P1,
          channel: 'gmail',
          kind: 'reply',
          body: 'Hi',
          status: 'draft',
          createdAt: at,
        },
      ],
      user.id,
    );
    expect((await db.outbound.get(D))?.bodyDraft).toBe('Hi');
    await db.outbound.update(D, { bodyFinal: 'Hi Priya, Tuesday works.' });
    await db.outbound.add({
      id: newId('out'),
      userId: user.id,
      personId: P1,
      channel: 'gmail',
      kind: 'outreach',
      bodyDraft: 'x',
      status: 'draft',
      generatedBy: 'template',
      createdAt: at,
    });
    await pushOutbox();
    expect(api.state.pushed).toEqual([
      { table: 'drafts', op: 'upsert', id: D, row: { body: 'Hi Priya, Tuesday works.', subject: null } },
    ]);
    await db.outbound.update(D, { status: 'cancelled' });
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toEqual({
      table: 'drafts',
      op: 'upsert',
      id: D,
      row: { status: 'discarded' },
    });
  });

  it('pushes a next action put away from the strip, and its Undo, under a uuid; a pulled one and its deletion land', async () => {
    const id = newId('dis');
    await db.actionDismissals.add({
      id,
      userId: user.id,
      personId: P1,
      actionKey: `first:${P1}`,
      kind: 'email',
      dismissedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    await pushOutbox();
    const sid = serverIdOf(id)!;
    expect(api.state.pushed.at(-1)).toEqual({
      table: 'action_dismissals',
      op: 'upsert',
      id: sid,
      row: { actionKey: `first:${P1}`, kind: 'email', personId: P1, dismissedAt: at, deletedAt: null },
    });
    await db.actionDismissals.update(id, { deletedAt: at });
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toMatchObject({
      table: 'action_dismissals',
      id: sid,
      row: { deletedAt: at },
    });
    // one made on another device comes down, and so does its Undo
    const other = '0b8f6a0e-1111-4c2e-8d1a-0000000000d1';
    api.state.pages.push({
      changes: {
        action_dismissals: [
          {
            id: other,
            userId: user.id,
            personId: P1,
            actionKey: 'thank_you:c1',
            kind: 'thank_you',
            dismissedAt: at,
          },
        ],
      },
    });
    await pullNow(user.id);
    expect(await db.actionDismissals.get(other)).toMatchObject({ actionKey: 'thank_you:c1' });
    api.state.pages.push({ changes: {}, deleted: { action_dismissals: [other] } });
    await pullNow(user.id);
    expect(await db.actionDismissals.get(other)).toBeUndefined();
  });

  it('keeps a change the server refuses for good, flagged, and keeps one that failed for now', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'not_found');
    const refused = await pushOutbox();
    expect(refused).toMatchObject({ ok: false, rejected: 1, dropped: 0, sent: 0 });
    // nothing is dropped without a word: it waits, flagged, for the student to retry or discard
    expect(await db.outbox.toArray()).toMatchObject([
      { table: 'tie_labels', id: P1, stuck: 'rejected', code: 'not_found' },
    ]);
    // and is not sent again on every tick while it waits
    const pushes = () => api.routes().filter((r) => r === '/sync/push').length;
    const before = pushes();
    await pushOutbox();
    expect(pushes()).toBe(before);
    // a new edit to the same row starts it afresh
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 5, updatedAt: at });
    api.state.rejectPush.set(P1, 'failed');
    const later = await pushOutbox();
    expect(later).toMatchObject({ failed: 1 });
    const queued = (await db.outbox.toArray())[0]!;
    expect(queued).toMatchObject({ table: 'tie_labels', attempts: 1 });
    expect(queued.stuck).toBeUndefined();
    api.state.rejectPush.clear();
    expect(await pushOutbox()).toMatchObject({ sent: 1 });
    expect(api.state.pushed.at(-1)).toEqual({
      table: 'tie_labels',
      op: 'upsert',
      id: P1,
      row: { closeness: 5 },
    });
  });

  it('never deletes a queued edit after five failed pushes: it is kept, flagged, and tried at long intervals', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'failed');
    for (let i = 0; i < 5; i++) expect(await pushOutbox()).toMatchObject({ failed: 1 });
    const [stuck] = await db.outbox.toArray();
    expect(stuck).toMatchObject({
      table: 'tie_labels',
      id: P1,
      attempts: 5,
      stuck: 'failing',
      code: 'failed',
    });
    // the next try is minutes away, not on the next ten-second tick
    const wait = Date.parse(stuck!.nextAttemptAt!) - Date.now();
    expect(wait).toBeGreaterThan(STUCK_RETRY_MS - 5_000);
    expect(wait).toBeLessThanOrEqual(STUCK_RETRY_MS);
    const pushes = () => api.routes().filter((r) => r === '/sync/push').length;
    const before = pushes();
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 0, failed: 0 });
    expect(pushes()).toBe(before);
    expect(await db.outbox.count()).toBe(1);
    // it is one of the changes the app says were not saved, in plain words
    const listed = await stuckChanges();
    expect(listed.map((e) => e.key)).toEqual([`tie_labels:${P1}`]);
    expect(await describeChange(listed[0]!)).toBe('how close you are to Priya Shah');
    // when its time comes it goes again, and each further failure waits twice as long, up to six hours
    await db.outbox.update(stuck!.key, { nextAttemptAt: new Date(Date.now() - 1000).toISOString() });
    expect(await pushOutbox()).toMatchObject({ failed: 1 });
    const again = (await db.outbox.get(stuck!.key))!;
    expect(again.attempts).toBe(6);
    expect(Date.parse(again.nextAttemptAt!) - Date.now()).toBeGreaterThan(2 * STUCK_RETRY_MS - 5_000);
    expect(stuckRetryDelay(5)).toBe(STUCK_RETRY_MS);
    expect(stuckRetryDelay(6)).toBe(2 * STUCK_RETRY_MS);
    expect(stuckRetryDelay(40)).toBe(6 * 3_600_000);
    // the server takes it at last: gone from the queue, nothing left to say
    api.state.rejectPush.clear();
    await db.outbox.update(stuck!.key, { nextAttemptAt: new Date(Date.now() - 1000).toISOString() });
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 1 });
    expect(await stuckChanges()).toEqual([]);
  });

  it('a stuck change does not hold the others back', async () => {
    await writeFromServer('people', [personRow(P2, 'Dan Ortiz')], user.id);
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'invalid');
    await pushOutbox();
    await db.people.update(P2, { tags: ['later'] });
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 1 });
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'people', id: P2 });
    expect((await db.outbox.toArray()).map((e) => e.key)).toEqual([`tie_labels:${P1}`]);
  });

  it('Try again keeps the change listed until the server takes it; a refused one that then fails is tried again', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'invalid');
    await pushOutbox();
    expect(await stuckChanges()).toHaveLength(1);
    // the flag stays on while Try again is out, so the line listing it never blinks away
    const retry = retryStuckChanges();
    expect(await stuckChanges()).toHaveLength(1);
    expect(await retry).toMatchObject({ rejected: 1 });
    // the server cannot take it right now (not a refusal): still listed, and due for the push timer
    api.state.rejectPush.set(P1, 'unavailable');
    expect(await retryStuckChanges()).toMatchObject({ failed: 1 });
    expect(await db.outbox.get(`tie_labels:${P1}`)).toMatchObject({ stuck: 'failing' });
    expect(await stuckChanges()).toHaveLength(1);
    api.state.rejectPush.clear();
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 1 });
    expect(await stuckChanges()).toEqual([]);
  });

  it('Try again sends it; Discard lets it go and pulls from the beginning', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'conflict');
    await pushOutbox();
    // refused again: still there, still flagged
    expect(await retryStuckChanges()).toMatchObject({ rejected: 1 });
    expect(await stuckChanges()).toHaveLength(1);
    // the server takes it this time
    api.state.rejectPush.clear();
    expect(await retryStuckChanges()).toMatchObject({ ok: true, sent: 1 });
    expect(await db.outbox.count()).toBe(0);

    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 2, updatedAt: at });
    api.state.rejectPush.set(P1, 'invalid');
    await pushOutbox();
    await pullNow(user.id);
    expect((await db.kv.get('serverSync.cursor'))?.value).toBeTruthy();
    expect(await discardStuckChanges()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
    // the cursor is forgotten, so the next pull brings the account's own copy of everything back
    expect(await db.kv.get('serverSync.cursor')).toBeUndefined();
  });

  it('a delete the server no longer has is dropped: nothing of the student is lost', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    await pushOutbox();
    await db.tieLabels.delete(P1);
    api.state.rejectPush.set(P1, 'not_found');
    expect(await pushOutbox()).toMatchObject({ ok: true, dropped: 1, rejected: 0 });
    expect(await db.outbox.count()).toBe(0);
  });

  it('when the server refuses a whole push, the next sends fewer, and the change at fault is the one flagged', async () => {
    await writeFromServer('people', [personRow(P2, 'Dan Ortiz')], user.id);
    await db.people.update(P1, { tags: ['a'] });
    await db.people.update(P2, { tags: ['b'] });
    const real = api.fetch;
    // a server that refuses any push holding Priya (too big, say), whatever else rides along
    setOrbitApiFetchForTests(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/sync/push') && typeof init?.body === 'string' && init.body.includes(P1))
        return new Response(JSON.stringify({ error: { code: 'bad_request', message: 'too large' } }), {
          status: 413,
          headers: { 'content-type': 'application/json' },
        });
      return real(input, init);
    });
    expect(await pushOutbox()).toMatchObject({ ok: false, failed: 2 });
    // half as many: Priya alone, refused, and flagged
    expect(await pushOutbox()).toMatchObject({ ok: false, rejected: 1 });
    expect(await db.outbox.get(`people:${P1}`)).toMatchObject({ stuck: 'rejected' });
    // the other change goes up
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 1 });
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'people', id: P2 });
    setOrbitApiFetchForTests(api.fetch);
  });

  it('pushes a local edit before pulling, and never writes the server copy over one still queued', async () => {
    await db.people.update(P1, { tags: ['payments'] });
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah', { tags: ['stale'] })] } });
    await pullNow(user.id);
    const routes = api.routes();
    expect(routes.lastIndexOf('/sync/push')).toBeLessThan(routes.lastIndexOf('/sync/pull'));
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'people', id: P1 });
    // the push failed for now: the edit stays queued and the pulled row leaves it alone
    await db.people.update(P1, { tags: ['fintech'] });
    api.state.rejectPush.set(P1, 'failed');
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah', { tags: ['stale'] })] } });
    await pullNow(user.id);
    expect((await db.people.get(P1))?.tags).toEqual(['fintech']);
    expect(await db.outbox.count()).toBe(1);
  });

  it('a chat the server still has in the stage that is gone (Warming up) comes in at To contact', async () => {
    const chat = {
      id: 'c0000000-0000-4000-8000-000000000008',
      userId: user.id,
      personId: P1,
      stage: 'warming',
      stageEnteredAt: at,
      connectionRequestedAt: at,
      bumpCount: 0,
      createdAt: at,
      updatedAt: at,
    };
    const card = {
      userId: user.id,
      personId: P1,
      chatId: chat.id,
      status: 'pending',
      reasonText: 'Orbit finished the warm-up. Send Priya your message.',
      signals: {},
      payload: {},
      createdAt: at,
      expiresAt: at,
    };
    const move = { userId: user.id, chatId: chat.id, actor: 'user', status: 'applied', createdAt: at };
    api.state.pages.push({
      changes: {
        chats: [chat],
        suggestions: [
          {
            ...card,
            id: 'd0000000-0000-4000-8000-000000000001',
            kind: 'warm_up_engage',
            dedupeKey: 'warm:1',
          },
          { ...card, id: 'd0000000-0000-4000-8000-000000000002', kind: 'new_outreach', dedupeKey: 'new:1' },
        ],
        stage_events: [
          {
            ...move,
            id: 'e0000000-0000-4000-8000-000000000001',
            fromStage: 'identified',
            toStage: 'warming',
          },
          {
            ...move,
            id: 'e0000000-0000-4000-8000-000000000002',
            fromStage: 'warming',
            toStage: 'outreach_sent',
          },
        ],
      },
    });
    await pullNow(user.id);
    // and so does its history, so an Undo never goes back to a stage that is gone
    const moves = await db.stageEvents.where('chatId').equals(chat.id).toArray();
    expect(moves.map((e) => [e.fromStage, e.toStage]).sort()).toEqual([
      ['identified', 'identified'],
      ['identified', 'outreach_sent'],
    ]);
    // a step's card has nothing to do, and a first message that waited for it says it is ready
    expect((await db.suggestions.get('d0000000-0000-4000-8000-000000000001'))?.status).toBe('expired');
    expect(await db.suggestions.get('d0000000-0000-4000-8000-000000000002')).toMatchObject({
      status: 'pending',
      reasonText: 'Your first message is ready.',
    });
    // the request that is out stays on it
    expect(await db.chats.get(chat.id)).toMatchObject({ stage: 'identified', connectionRequestedAt: at });
  });

  it('an edit made while a pull is being written stays: someone taken off the pipeline just then is not put back', async () => {
    const chat = {
      id: 'c0000000-0000-4000-8000-000000000009',
      userId: user.id,
      personId: P1,
      stage: 'outreach_sent',
      stageEnteredAt: at,
      bumpCount: 0,
      createdAt: at,
      updatedAt: at,
    };
    api.state.pages.push({ changes: { chats: [chat] } });
    await pullNow(user.id);
    expect((await db.chats.get(chat.id))?.stage).toBe('outreach_sent');
    // the next page has a new person and the chat as the server still knows it; the student takes them off the
    // pipeline while the person is being written, after the pull looked at what was waiting to go up
    let removed: Promise<unknown> | undefined;
    const during = () => {
      removed ??= Dexie.ignoreTransaction(() => db.chats.update(chat.id, { stage: 'archived' }));
    };
    db.people.hook('creating', during);
    api.state.pages.push({
      changes: { people: [personRow(P2, 'Dan Ortiz')], chats: [{ ...chat, outreachChannel: 'linkedin' }] },
    });
    await pullNow(user.id).finally(() => db.people.hook('creating').unsubscribe(during));
    expect(removed).toBeDefined();
    await removed;
    expect((await db.chats.get(chat.id))?.stage).toBe('archived');
    // and that is what goes up
    await pushOutbox();
    expect(api.state.pushed.filter((c) => c.table === 'chats').at(-1)?.row).toMatchObject({
      stage: 'archived',
    });
  });

  it('keeps everything queued when the server cannot be reached', async () => {
    await db.people.update(P1, { tags: ['a'] });
    api.state.access.clear();
    api.state.refresh = undefined;
    const out = await pushOutbox();
    expect(out.ok).toBe(false);
    expect(await db.outbox.count()).toBe(1);
  });

  it('does nothing for rows that are not the signed-in account', async () => {
    await db.people.add({
      ...(personRow('p_local', 'Local Only') as unknown as Person),
      userId: 'someone-else',
    });
    await flushQueue();
    expect(await db.outbox.count()).toBe(0);
  });
});

function chatToServer(c: CoffeeChat, id: string) {
  return { ...c, id, personId: c.personId };
}

describe('changes heal themselves (stuck changes)', () => {
  const pushes = () => api.routes().filter((r) => r === '/sync/push').length;

  beforeEach(async () => {
    api.state.pages.push({ changes: { people: [personRow(P1, 'Priya Shah')] } });
    await pullNow(user.id);
  });

  /** someone added in this browser, with a chat and its stage change */
  async function addedHere(name: string) {
    const personId = newId('p');
    await db.people.add({ ...(personRow(personId, name) as unknown as Person), firstName: name });
    const chatId = newId('chat');
    await db.chats.add({
      id: chatId,
      userId: user.id,
      personId,
      stage: 'identified',
      stageEnteredAt: at,
      createdAt: at,
      updatedAt: at,
    } as unknown as CoffeeChat);
    const stageId = newId('se');
    await db.stageEvents.add({
      id: stageId,
      userId: user.id,
      chatId,
      fromStage: 'identified',
      toStage: 'outreach_sent',
      status: 'applied',
      actor: 'user',
      createdAt: at,
    } as never);
    await flushQueue();
    return { personId, chatId, stageId };
  }

  it('a chat whose person never went up sends the person first, in the same push', async () => {
    api.state.serverRows = new Set([P1]);
    const { personId } = await addedHere('Nico Zed');
    // the person's own change was never queued (lost, or from before the outbox watched people)
    await db.outbox.delete(`people:${personId}`);
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 3 });
    expect(api.state.pushed.map((c) => c.table)).toEqual(['people', 'chats', 'stage_events']);
    expect(await db.outbox.count()).toBe(0);
    // a person the server already has is not sent again with the next change to their chat
    const chat = (await db.chats.toArray())[0]!;
    await db.chats.update(chat.id, { stage: 'replied' });
    await pushOutbox();
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'chats' });
    expect(api.state.pushed.filter((c) => c.table === 'people')).toHaveLength(1);
  });

  it('a chat whose person is not on the server heals in the next pushes, never listed as not saved', async () => {
    api.state.serverRows = new Set([P1]);
    const { personId, chatId, stageId } = await addedHere('Nico Zed');
    // the person went up once (its id is known) but the server does not have it: discarded, or refused
    await db.outbox.delete(`people:${personId}`);
    await rememberAlias(serverIdOf(personId)!, personId);
    const first = await pushOutbox();
    expect(first).toMatchObject({ ok: false, failed: 2, rejected: 0 });
    // nothing is refused for good: both wait for the next push, and the person is queued to go before them
    expect(await stuckChanges()).toEqual([]);
    expect(await db.outbox.get(`chats:${chatId}`)).toMatchObject({ attempts: 1, code: 'missing_ref' });
    await flushQueue();
    expect(await db.outbox.get(`people:${personId}`)).toBeDefined();
    // the next push sends the person, then the chat, then its stage change
    expect(await pushOutbox()).toMatchObject({ ok: true, failed: 0 });
    expect(api.state.serverRows.has(serverIdOf(personId)!)).toBe(true);
    expect(api.state.serverRows.has(serverIdOf(chatId)!)).toBe(true);
    expect(api.state.serverRows.has(serverIdOf(stageId)!)).toBe(true);
    expect(await db.outbox.count()).toBe(0);
  });

  it('reads an older server’s "a referenced … row was not found" the same way', () => {
    expect(isMissingRef({ code: 'missing_ref', message: 'a referenced people row was not found' })).toBe(
      true,
    );
    expect(isMissingRef({ code: 'not_found', message: 'a referenced chats row was not found' })).toBe(true);
    expect(isMissingRef({ code: 'not_found', message: 'chats 1 was not found' })).toBe(false);
    expect(isMissingRef({ code: 'invalid', message: 'a referenced people row was not found' })).toBe(false);
    expect(isMissingRef(undefined)).toBe(false);
  });

  it('a photo link the server would refuse is left out, and the person saves', async () => {
    await db.people.update(P1, { photoUrl: 'https://evil.example/x.png', tags: ['mentor'] });
    expect(await pushOutbox()).toMatchObject({ ok: true, sent: 1 });
    expect(api.state.pushed.at(-1)!.row).toMatchObject({ tags: ['mentor'] });
    expect(api.state.pushed.at(-1)!.row).not.toHaveProperty('photoUrl');
    // too long, or not https: left out too
    const long = `https://media.licdn.com/dms/image/${'a'.repeat(2000)}`;
    expect(pushablePhoto(long)).toBe(false);
    expect(pushablePhoto('http://media.licdn.com/dms/image/x')).toBe(false);
    expect(pushablePhoto('https://www.gravatar.com/avatar/abc')).toBe(true);
  });

  it('a change refused under an older build is tried once by itself, and stays listed if refused again', async () => {
    await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'invalid');
    await pushOutbox();
    expect(await stuckChanges()).toHaveLength(1);
    // this build tries it once: refused again, so it stays listed, marked as tried by this build
    const before = pushes();
    expect(await autoRetryStuck('build-2')).toMatchObject({ rejected: 1 });
    expect(pushes()).toBe(before + 1);
    expect(await db.outbox.get(`tie_labels:${P1}`)).toMatchObject({
      stuck: 'rejected',
      autoRetryBuild: 'build-2',
    });
    // not again under the same build: no loop
    expect(await autoRetryStuck('build-2')).toBeUndefined();
    expect(pushes()).toBe(before + 1);
    expect(await stuckChanges()).toHaveLength(1);
    // the next build tries it once more, and this time the server takes it
    api.state.rejectPush.clear();
    expect(await autoRetryStuck('build-3')).toMatchObject({ ok: true, sent: 1 });
    expect(await stuckChanges()).toEqual([]);
  });

  it('on start, after the first pull, the changes an older build left stuck are saved unasked', async () => {
    api.state.serverRows = new Set([P1]);
    const { personId, chatId, stageId } = await addedHere('Nico Zed');
    // as an older build left them: the person refused over a field, the chat and stage change over the missing rows
    const old = { attempts: 1, autoRetryBuild: 'old-build' };
    await db.outbox.update(`people:${personId}`, { ...old, stuck: 'rejected', code: 'invalid' });
    await db.outbox.update(`chats:${chatId}`, {
      ...old,
      stuck: 'rejected',
      code: 'not_found',
      lastError: 'a referenced people row was not found',
    });
    await db.outbox.update(`stage_events:${stageId}`, {
      ...old,
      stuck: 'rejected',
      code: 'not_found',
      lastError: 'a referenced chats row was not found',
    });
    expect(await stuckChanges()).toHaveLength(3);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stop = startServerSync({ user: { id: user.id }, onboarding: false });
    try {
      await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0), { timeout: 5000 });
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(api.state.pushed.map((c) => c.table).slice(-3)).toEqual(['people', 'chats', 'stage_events']);
  });

  it('a stuck change is reported once per table and code, with no ids, names or row contents', async () => {
    await writeFromServer('people', [personRow(P2, 'Dan Ortiz')], user.id);
    const real = api.fetch;
    // a server whose refusal names the row and quotes what it holds
    setOrbitApiFetchForTests(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.endsWith('/sync/push')) return real(input, init);
      const { changes } = JSON.parse(String(init?.body)) as { changes: { table: string; id: string }[] };
      return new Response(
        JSON.stringify({
          results: changes.map((c) => ({
            table: c.table,
            id: c.id,
            ok: false,
            error: { code: 'invalid', message: `tie_labels ${c.id} for "Priya Shah": closeness too big` },
          })),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    try {
      await db.tieLabels.put({ personId: P1, userId: user.id, closeness: 4, updatedAt: at });
      await pushOutbox();
      await db.tieLabels.put({ personId: P2, userId: user.id, closeness: 3, updatedAt: at });
      await pushOutbox();
    } finally {
      setOrbitApiFetchForTests(api.fetch);
    }
    expect(await stuckChanges()).toHaveLength(2);
    await vi.waitFor(() => expect(api.state.clientErrors).toHaveLength(1));
    const report = api.state.clientErrors[0]!;
    expect(report).toMatchObject({ name: 'sync_stuck' });
    expect(String(report.message)).toMatch(/^tie_labels upsert invalid: tie_labels \[id\] for \[value\]/);
    const sent = JSON.stringify(report);
    for (const secret of [P1, P2, user.id, 'Priya', 'Dan']) expect(sent).not.toContain(secret);
  });
});
