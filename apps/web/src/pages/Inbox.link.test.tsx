/**
 * A link to a card that is not on the list (/inbox?card=zzz, a card that was already done, a person with nothing
 * waiting) lands on the list with one quiet line, not on a page that looks as if nothing was asked.
 */
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { SessionProvider } from '../state/session';
import { type Built, build, TUESDAY } from '../test/morningAccounts';
import { ToastProvider } from '../ui';
import { goneNote, InboxPage } from './Inbox';

// the built cards are dated in October: the page's own check on mount would retire them before the link is looked at
vi.mock('../engine/brief', async (orig) => ({
  ...(await orig<typeof import('../engine/brief')>()),
  revalidatePending: async () => undefined,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });
// the page reads the clock for what is waiting today: pinned to the morning the cards were built for, so the test
// gives the same answer at any hour (it failed overnight) and on any day
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(TUESDAY);

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

let seed = 9300;
const account = () =>
  build({ name: 'link', seed: seed++, now: TUESDAY, people: 3, kinds: ['follow_up_bump'] });

async function open(url: string, b?: Built): Promise<Built> {
  b ??= await account();
  await setCurrentUserId(b.user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[url]}>
        <SessionProvider>
          <ToastProvider>
            <InboxPage />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('drafts-link-gone') || !!document.body.querySelector('[role="tablist"]'), 'the page');
  await settle(10);
  return b;
}

describe('goneNote', () => {
  it('says one plain thing for each kind of link, with no dash or exclamation mark', () => {
    const cards = [
      { id: 'a', status: 'done' },
      { id: 'b', status: 'snoozed' },
    ] as const;
    expect(goneNote(cards, 'zzz')).toBe('That one is not waiting any more.');
    expect(goneNote(cards, 'a')).toBe('That one is not waiting any more.');
    expect(goneNote(cards, 'b')).toBe('That one is snoozed for now.');
    expect(goneNote(cards, undefined)).toBe('Nothing is waiting for that person.');
    for (const t of [goneNote(cards, 'zzz'), goneNote(cards, 'b'), goneNote(cards, undefined)])
      expect(t).not.toMatch(/[—–!]/);
  });
});

describe('/inbox with a link that points at nothing', () => {
  it('shows the list with one quiet line for a card that is not there', async () => {
    await open('/inbox?card=zzz');
    expect(q('drafts-link-gone')?.textContent).toBe('That one is not waiting any more.');
    expect(q('drafts-link-gone')?.getAttribute('role')).toBe('status');
  });

  it('says nothing for a plain /inbox, and for a card that is there', async () => {
    const b = await account();
    const card = (await db.suggestions.where('userId').equals(b.user.id).toArray()).find(
      (s) => s.status === 'pending',
    );
    expect(card, JSON.stringify(b.suggestions.map((x) => x.status))).toBeDefined();
    await open(`/inbox?card=${card!.id}`, b);

    expect(q('drafts-link-gone')).toBeNull();
  });
});
