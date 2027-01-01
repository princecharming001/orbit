/**
 * Browser storage failsafes (launch audit item 10): a write refused for lack of space says so in one plain toast,
 * a database another tab upgraded or reset is let go of with a Reload, and the browser is asked once to keep the data.
 */
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageNotice } from '../components/StorageNotice';
import { ToastProvider } from '../ui';
import { OrbitDB } from './schema';
import {
  CLEARED_MESSAGE,
  isQuotaError,
  noteChangedElsewhere,
  noteStorageError,
  QUOTA_MESSAGE,
  requestPersistentStorage,
  resetStorageHealthForTests,
  storageProblem,
  UPDATED_MESSAGE,
} from './storageHealth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
async function showNotice() {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <StorageNotice />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

/** the error a browser raises when it has no room left for a write */
function quotaError(): Error {
  const e = new Error('The quota has been exceeded.');
  e.name = 'QuotaExceededError';
  return e;
}

beforeEach(() => {
  resetStorageHealthForTests();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetStorageHealthForTests();
  vi.restoreAllMocks();
});

describe('out of space', () => {
  it("knows the browser's quota error in every wrapping Dexie gives it", () => {
    expect(isQuotaError(quotaError())).toBe(true);
    // an aborted transaction carries the cause inside
    expect(
      isQuotaError(
        Object.assign(new Error('Transaction aborted'), { name: 'AbortError', inner: quotaError() }),
      ),
    ).toBe(true);
    // a bulk write that failed on space says so in its own words
    expect(isQuotaError(new Dexie.BulkError('3 of 9 operations failed', { 0: quotaError() }))).toBe(true);
    expect(isQuotaError(Object.assign(new Error('x'), { cause: { name: 'QuotaExceededError' } }))).toBe(true);
    // older Firefox, and the legacy code
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaError({ name: 'DOMException', code: 22 })).toBe(true);
    // anything else is not it
    expect(isQuotaError(new Error('ConstraintError: key already exists'))).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
    expect(isQuotaError('QuotaExceededError')).toBe(false);
  });

  it('a write the browser refuses for lack of space is reported, and still fails for whoever asked', async () => {
    const db = new OrbitDB(`quota-${Date.now()}`);
    await db.open();
    // the browser says no to the next write, the way it does when the disk is full
    const store = IDBObjectStore.prototype;
    const real = store.put;
    const spy = vi.spyOn(store, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name !== 'kv') return real.apply(this, args as Parameters<typeof real>);
      throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    });
    await expect(db.kv.put({ key: 'a', value: 'x'.repeat(10) })).rejects.toThrow();
    expect(storageProblem()).toBe('quota');
    spy.mockRestore();
    // a write that works is not a problem
    resetStorageHealthForTests();
    await db.kv.put({ key: 'a', value: 1 });
    expect(storageProblem()).toBeUndefined();
    db.close();
    await Dexie.delete(db.name);
  });

  it('says so once, in one plain toast with a way to reload', async () => {
    await showNotice();
    expect(host.textContent).not.toContain(QUOTA_MESSAGE);
    await act(async () => {
      expect(noteStorageError(quotaError())).toBe(true);
      // a burst of failed writes is still one message
      noteStorageError(quotaError());
      noteStorageError(quotaError());
    });
    await settle();
    const toasts = [...host.querySelectorAll('[data-testid="toasts"] [role="status"]')];
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.textContent).toContain(
      'Your browser is out of space for Orbit. Free some space, then reload.',
    );
    expect(toasts[0]!.textContent).toContain('Reload');
    expect(toasts[0]!.getAttribute('data-tone')).toBe('bad');
    // the page itself stays usable: no cover over it
    expect($('storage-reload')).toBeNull();
  });

  it('an error that is not about space is nobody else to report here', () => {
    expect(noteStorageError(new Error('boom'))).toBe(false);
    expect(storageProblem()).toBeUndefined();
  });
});

describe('the database changed in another tab', () => {
  it('a newer Orbit upgrading the database: this tab lets go at once and asks for a reload', async () => {
    const name = `versionchange-${Date.now()}`;
    const mine = new OrbitDB(name);
    await mine.open();
    expect(mine.isOpen()).toBe(true);
    await showNotice();
    // the other tab: the same database, one version on
    const newer = new Dexie(name);
    newer.version(mine.verno + 1).stores({ somethingNew: 'id' });
    await act(async () => {
      await newer.open();
    });
    await settle();
    // the upgrade was not blocked, and this tab holds the database no longer
    expect(newer.isOpen()).toBe(true);
    expect(mine.isOpen()).toBe(false);
    expect(storageProblem()).toBe('updated');
    // and never opens it again with its older code
    await expect(mine.kv.get('a')).rejects.toThrow();
    const cover = $('storage-reload')!;
    expect(cover.textContent).toContain('Orbit was updated in another tab. Reload.');
    expect(cover.textContent).toContain(UPDATED_MESSAGE);
    expect($('storage-reload-button')!.textContent).toBe('Reload');
    expect(cover.getAttribute('role')).toBe('alertdialog');
    newer.close();
    await Dexie.delete(name);
  });

  it('a reset in another tab says so, and wins over an earlier out-of-space message', async () => {
    await showNotice();
    await act(async () => {
      noteStorageError(quotaError());
      noteChangedElsewhere('cleared');
      // nothing after it replaces it
      noteChangedElsewhere('updated');
      noteStorageError(quotaError());
    });
    await settle();
    expect(storageProblem()).toBe('cleared');
    expect($('storage-reload')!.textContent).toContain(CLEARED_MESSAGE);
  });

  it('the words have no em dash and no exclamation mark', () => {
    for (const m of [QUOTA_MESSAGE, UPDATED_MESSAGE, CLEARED_MESSAGE]) expect(m).not.toMatch(/[—–!]/);
  });
});

describe('asking the browser to keep the data', () => {
  function storage(persisted: boolean, grant = true) {
    const persist = vi.fn(async () => grant);
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persisted: async () => persisted, persist },
    });
    return persist;
  }
  afterEach(() => Reflect.deleteProperty(navigator, 'storage'));

  it('asks once, and never again in this browser', async () => {
    const persist = storage(false);
    expect(await requestPersistentStorage()).toBe('granted');
    expect(await requestPersistentStorage()).toBe('asked-before');
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the browser already keeps it', async () => {
    const persist = storage(true);
    expect(await requestPersistentStorage()).toBe('granted');
    expect(persist).not.toHaveBeenCalled();
  });

  it('a no is a no: remembered, not asked again', async () => {
    const persist = storage(false, false);
    expect(await requestPersistentStorage()).toBe('denied');
    expect(await requestPersistentStorage()).toBe('asked-before');
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('a browser that decides by itself is asked again a week later, one that prompts never is', async () => {
    const persist = storage(false, false);
    await requestPersistentStorage();
    localStorage.setItem('orbit:storage-persist', new Date(Date.now() - 8 * 86_400_000).toISOString());
    expect(await requestPersistentStorage()).toBe('asked-before');
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: {} });
    try {
      expect(await requestPersistentStorage()).toBe('denied');
      expect(await requestPersistentStorage()).toBe('asked-before');
    } finally {
      Reflect.deleteProperty(navigator, 'userAgentData');
    }
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('is best effort where the browser has no such thing, or it throws', async () => {
    Reflect.deleteProperty(navigator, 'storage');
    expect(await requestPersistentStorage()).toBe('unsupported');
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        persisted: async () => {
          throw new Error('SecurityError');
        },
        persist: async () => true,
      },
    });
    expect(await requestPersistentStorage()).toBe('unsupported');
  });
});
