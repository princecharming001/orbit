import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Two tabs of one browser, as two copies of the module over one shared set of locks. Each copy has its own document
 * (so one can be hidden while the other is not) and they share one BroadcastChannel name, as tabs do.
 */

interface Waiter {
  name: string;
  run: () => void;
  aborted: boolean;
}

/** The part of the Web Locks API the module uses: one holder per name, the rest wait in line. */
function fakeLocks() {
  const held = new Map<string, object>();
  const line: Waiter[] = [];
  const next = (name: string) => {
    if (held.has(name)) return;
    const i = line.findIndex((w) => w.name === name && !w.aborted);
    if (i >= 0) line.splice(i, 1)[0]!.run();
  };
  const take = <T>(name: string, cb: (lock: unknown) => T | Promise<T>): Promise<T> => {
    const token = {};
    held.set(name, token);
    return Promise.resolve()
      .then(() => cb({ name }))
      .finally(() => {
        if (held.get(name) === token) held.delete(name);
        next(name);
      });
  };
  const request = (name: string, a: unknown, b?: unknown): Promise<unknown> => {
    const opts = (typeof a === 'function' ? {} : a) as { ifAvailable?: boolean; signal?: AbortSignal };
    const cb = (typeof a === 'function' ? a : b) as (lock: unknown) => unknown;
    if (!held.has(name)) return take(name, cb);
    if (opts.ifAvailable) return Promise.resolve().then(() => cb(null));
    return new Promise((resolve, reject) => {
      const w: Waiter = { name, aborted: false, run: () => resolve(take(name, cb)) };
      opts.signal?.addEventListener('abort', () => {
        w.aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
      line.push(w);
    });
  };
  return {
    request,
    query: async () => ({ held: [...held.keys()].map((name) => ({ name })), pending: [] }),
  } as unknown as LockManager;
}

function fakeDocument() {
  const listeners = new Set<() => void>();
  const doc = {
    hidden: false,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  const setHidden = (h: boolean) => {
    doc.hidden = h;
    for (const fn of [...listeners]) fn();
  };
  return { doc: doc as unknown as Document, setHidden };
}

type Leader = typeof import('./tabLeader');

/** A tab: its own copy of the module, loaded while its own document is the global one. */
async function openTab(locks: LockManager): Promise<{ tab: Leader; setHidden: (h: boolean) => void }> {
  const { doc, setHidden } = fakeDocument();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { locks });
  vi.resetModules();
  const tab = await import('./tabLeader');
  // the module finds its document and locks on first use
  await tab.leaderKnown();
  return { tab, setHidden };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('one tab leads (engine/tabLeader.ts)', () => {
  const opened: Leader[] = [];
  const open = async (locks: LockManager) => {
    const t = await openTab(locks);
    opened.push(t.tab);
    return t;
  };
  beforeEach(() => {
    opened.length = 0;
  });
  afterEach(() => {
    for (const t of opened) t.resetTabLeaderForTests();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('the first visible tab leads, the second follows, and takes over when the first closes', async () => {
    const locks = fakeLocks();
    const a = await open(locks);
    expect(a.tab.isLeader()).toBe(true);
    const b = await open(locks);
    expect(b.tab.isLeader()).toBe(false);
    expect(await b.tab.someTabLeads()).toBe(true);
    const heard = vi.fn();
    b.tab.onLeaderChange(heard);
    // the first tab goes away: its lock is given up, and the one in line gets it
    a.tab.resetTabLeaderForTests();
    await tick();
    expect(b.tab.isLeader()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a hidden tab gives the lead to a visible one, and does not take it back while hidden', async () => {
    const locks = fakeLocks();
    const a = await open(locks);
    const b = await open(locks);
    a.setHidden(true);
    await tick();
    expect(a.tab.isLeader()).toBe(false);
    expect(b.tab.isLeader()).toBe(true);
    // the visible one hides too: nobody leads, and nobody is in line
    b.setHidden(true);
    await tick();
    expect(a.tab.isLeader()).toBe(false);
    expect(b.tab.isLeader()).toBe(false);
    expect(await a.tab.someTabLeads()).toBe(false);
    // the first is looked at again: it leads
    a.setHidden(false);
    await tick();
    expect(a.tab.isLeader()).toBe(true);
    expect(await a.tab.leaderKnown()).toBe(true);
    b.setHidden(false);
    await tick();
    expect(b.tab.isLeader()).toBe(false);
  });

  it('what one tab says reaches the others, not itself', async () => {
    const locks = fakeLocks();
    const a = await open(locks);
    const b = await open(locks);
    const atA = vi.fn();
    const atB = vi.fn();
    a.tab.onTabMessage(atA);
    b.tab.onTabMessage(atB);
    b.tab.tellTabs({ t: 'poll' });
    await vi.waitFor(() => expect(atA).toHaveBeenCalledWith({ t: 'poll' }));
    expect(atB).not.toHaveBeenCalled();
  });

  it('without Web Locks every tab works for itself, as before', async () => {
    vi.stubGlobal('navigator', {});
    vi.resetModules();
    const tab = await import('./tabLeader');
    opened.push(tab);
    expect(tab.isLeader()).toBe(true);
    expect(await tab.leaderKnown()).toBe(true);
    let ran = 0;
    await tab.oneTabAtATime('x', async () => {
      ran++;
    });
    expect(ran).toBe(1);
  });
});
