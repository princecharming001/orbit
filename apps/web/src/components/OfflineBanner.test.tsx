/**
 * The offline line across the top of the app (launch audit item 7): it says nothing typed is lost, how many changes
 * wait when there are any, and "Back online" for a moment once the connection returns. And the line that says a
 * change was not saved (item 9), with Try again and Discard.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { installOutboxHooks, pushOutbox, stuckChanges } from '../engine/serverSync';
import { resetOnlineForTests } from '../state/useOnline';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { BACK_ONLINE_MS, OfflineBanner, waitingWords } from './OfflineBanner';
import { listWords, UnsavedNotice } from './sync/UnsavedNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const P1 = '0b8f6a0e-1111-4c2e-8d1a-000000000001';
const at = '2026-10-06T12:00:00.000Z';

function browser(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
async function show(el: React.ReactElement) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>{el}</ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeEach(async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
  await wipeDatabase();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  await leaveFakeApi();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
});

describe('the offline line', () => {
  it('is not there while the browser is online', async () => {
    await show(<OfflineBanner />);
    expect($('offline-banner')).toBeNull();
  });

  it('without an account, says the changes are kept in this browser', async () => {
    await show(<OfflineBanner />);
    await act(async () => browser(false));
    expect($('offline-banner')!.textContent).toBe(
      "You're offline. Orbit keeps your changes in this browser.",
    );
    expect($('offline-banner')!.getAttribute('role')).toBe('status');
    expect($('offline-waiting')).toBeNull();
  });

  describe('with an Orbit account', () => {
    let user: User;
    beforeEach(async () => {
      ({ user } = await signInToFakeApi());
      installOutboxHooks();
    });

    it('says the changes are kept and sent later, with how many wait', async () => {
      await show(<OfflineBanner />);
      await act(async () => browser(false));
      expect($('offline-banner')!.textContent).toBe(
        "You're offline. Orbit keeps your changes and sends them when you're back.",
      );
      // the student keeps working: each change is counted as it is queued
      const me = user.id;
      await act(async () => {
        await db.people.put({
          id: P1,
          userId: me,
          displayName: 'Priya Shah',
          createdAt: at,
          updatedAt: at,
        } as never);
      });
      await settle();
      expect($('offline-waiting')!.textContent).toBe('1 change waiting.');
      // a conversation, a card, or another student's change left in this browser is not theirs to hear about
      const row = { op: 'upsert' as const, attempts: 0, createdAt: at, updatedAt: at };
      await act(async () => {
        await db.outbox.bulkPut([
          { ...row, key: 'chat_messages:x', table: 'chat_messages', id: 'x', userId: user.id },
          { ...row, key: 'action_items:y', table: 'action_items', id: 'y', userId: 'someone-else' },
          { ...row, key: 'action_items:z', table: 'action_items', id: 'z', userId: user.id },
        ]);
      });
      await settle();
      expect($('offline-waiting')!.textContent).toBe('2 changes waiting.');
      await db.outbox.clear();
      await db.outbox.put({ ...row, key: 'people:p', table: 'people', id: 'p' });
      await settle();
      expect($('offline-banner')!.textContent).toMatch(/when you're back\. 1 change waiting\.$/);
    });

    it('says "Back online" for a moment when the connection returns, then leaves', async () => {
      await show(<OfflineBanner />);
      await act(async () => browser(false));
      expect($('offline-banner')!.getAttribute('data-state')).toBe('offline');
      vi.useFakeTimers();
      await act(async () => browser(true));
      expect($('offline-banner')!.getAttribute('data-state')).toBe('back');
      expect($('offline-banner')!.textContent).toBe('Back online.');
      await act(async () => vi.advanceTimersByTime(BACK_ONLINE_MS + 50));
      expect($('offline-banner')).toBeNull();
    });
  });

  it('counts in plain words', () => {
    expect(waitingWords(0)).toBe('');
    expect(waitingWords(1)).toBe('1 change waiting.');
    expect(waitingWords(1200)).toBe('1,200 changes waiting.');
  });

  it('uses no em dash and no exclamation mark', async () => {
    await show(<OfflineBanner />);
    await act(async () => browser(false));
    expect(host.textContent).not.toMatch(/[—–!]/);
  });
});

describe('a change that was not saved', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    ({ api, user } = await signInToFakeApi());
    installOutboxHooks();
  });

  async function refusedRating() {
    const me = user.id;
    await db.people.put({
      id: P1,
      userId: me,
      displayName: 'Priya Shah',
      createdAt: at,
      updatedAt: at,
    } as never);
    await pushOutbox();
    await db.tieLabels.put({ personId: P1, userId: me, closeness: 4, updatedAt: at });
    api.state.rejectPush.set(P1, 'invalid');
    await pushOutbox();
  }

  it('says what it was, in one line, with Try again and Discard', async () => {
    await refusedRating();
    await show(<UnsavedNotice />);
    const line = $('unsaved-notice')!;
    expect(line.textContent).toContain(
      'One change was not saved to your account: how close you are to Priya Shah. It is still in this browser.',
    );
    expect($('unsaved-retry')!.textContent).toBe('Try again');
    expect($('unsaved-discard')!.textContent).toBe('Discard');
    expect(line.textContent).not.toMatch(/[—–!]/);
  });

  it('Try again sends it once more, and the line goes when the server takes it', async () => {
    await refusedRating();
    await show(<UnsavedNotice />);
    api.state.rejectPush.clear();
    await act(async () => $('unsaved-retry')!.click());
    await settle();
    expect($('unsaved-notice')).toBeNull();
    expect(await db.outbox.count()).toBe(0);
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'tie_labels', id: P1 });
    expect(host.textContent).toContain('Saved.');
  });

  it('Try again that is refused again keeps the line', async () => {
    await refusedRating();
    await show(<UnsavedNotice />);
    await act(async () => $('unsaved-retry')!.click());
    await settle();
    expect($('unsaved-notice')).not.toBeNull();
    expect(await stuckChanges()).toHaveLength(1);
  });

  it('Discard lets it go and says so', async () => {
    await refusedRating();
    await show(<UnsavedNotice />);
    await act(async () => $('unsaved-discard')!.click());
    await settle();
    expect($('unsaved-notice')).toBeNull();
    expect(await db.outbox.count()).toBe(0);
    expect(host.textContent).toContain('Discarded. Orbit shows what your account has.');
  });

  it('is not there when nothing is stuck', async () => {
    await show(<UnsavedNotice />);
    expect($('unsaved-notice')).toBeNull();
  });

  it('lists a few and counts the rest', () => {
    expect(listWords(['a note'])).toBe('a note');
    expect(listWords(['a note', 'your resume'])).toBe('a note and your resume');
    expect(listWords(['a note', 'your resume', 'a goal', 'a chat'])).toBe('a note, your resume and 2 more');
    expect(listWords(['a note', 'a note'])).toBe('a note');
  });
});
