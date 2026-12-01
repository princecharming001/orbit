import type { CoffeeChat, MeetingNote, Person, Resume, ResumeFacet, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { resetOnlineForTests } from '../state/useOnline';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import {
  describeChange,
  discardStuckChanges,
  flushQueue,
  installOutboxHooks,
  pullNow,
  pushOutbox,
  refreshSyncStatus,
  repairStoredCompanies,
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

  it('runs no poll while the tab is hidden, and reads the status at once when it is back', async () => {
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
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

  it('pulls by the counts from a server that sends no marks', async () => {
    stop = startServerSync({ user: { id: user.id }, onboarding: false });
    await vi.waitFor(() => expect(count('/sync/pull')).toBe(1));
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
