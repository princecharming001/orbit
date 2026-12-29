import 'fake-indexeddb/auto';
import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { dismissedKeys, loadNextActions, TO_WRITE_SKIP, useNextActions } from '../engine/nextActions';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { NextActionStrip } from './NextActionStrip';

/**
 * The suggestion strip on Drafts: each tile says the exact action, the X puts that one away in one click (kept as a
 * dismissal row, which syncs) with Undo, and the press writes exactly that message on the right channel and opens it on the same page (a LinkedIn
 * connection request is done on the tile itself instead).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string, tries = 400) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

const where = { path: '', row: '' };
function Probe() {
  const l = useLocation();
  where.path = l.pathname + l.search;
  return null;
}

let n = 0;
async function student() {
  const userId = `u-strip-${++n}`;
  const now = new Date().toISOString();
  await db.users.put({
    id: userId,
    email: `${userId}@example.com`,
    name: 'Sam Lee',
    timezone: 'UTC',
    majors: [],
  } as unknown as User);
  const person = (o: Partial<Person> & Pick<Person, 'id' | 'displayName'>): Person =>
    ({
      userId,
      firstName: o.displayName.split(' ')[0],
      isHuman: true,
      sources: ['manual'],
      emails: [],
      tags: [],
      strength: 0,
      createdAt: now,
      updatedAt: now,
      ...o,
    }) as Person;
  await db.people.bulkPut([
    person({
      id: `${userId}-isa`,
      displayName: 'Isa Jailani',
      currentTitle: 'Product Manager',
      currentOrganizationRaw: 'Stealth Startup',
      primaryEmail: 'isa@stealth.dev',
    }),
    // added a minute before Isa: the newest comes first
    person({
      id: `${userId}-lena`,
      displayName: 'Lena Ortiz',
      linkedinUrl: 'https://www.linkedin.com/in/lena-o',
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    }),
  ]);
  await db.goals.put({ userId, targetRoles: ['Product'] } as never);
  return userId;
}

/** Drafts' use of the strip: the actions read live, the people from the database. */
function Strip({ userId }: { userId: string }) {
  const actions = useNextActions(userId) ?? [];
  const byId = new Map((peopleCache.get(userId) ?? []).map((p) => [p.id, p]));
  return <NextActionStrip actions={actions} byId={byId} onOpen={(id) => (where.row = id)} />;
}
const peopleCache = new Map<string, Person[]>();

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = '';
});

async function mount(userId: string) {
  peopleCache.set(userId, await db.people.where('userId').equals(userId).toArray());
  await setCurrentUserId(userId);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/inbox']}>
        <SessionProvider>
          <ToastProvider>
            <Strip userId={userId} />
            <Probe />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  await until(() => all('strip-card').length > 0, 'the tiles');
}

describe('the next actions strip', () => {
  it('each card is a photo, a name and what they do; the press and the X say the exact action', async () => {
    const userId = await student();
    await mount(userId);
    expect(all('strip-card')[0]!.textContent).toMatch(/Isa Jailani.*Product Manager at Stealth Startup$/);
    expect(all('strip-do').map((e) => e.getAttribute('aria-label'))).toEqual([
      'Email Isa about product roles at Stealth Startup',
      'LinkedIn connection request to Lena',
    ]);
    expect(all('strip-dismiss')[0]!.getAttribute('title')).toBe('Not now');
    expect(all('strip-dismiss')[0]!.className).toContain('pointer-coarse:!size-11');
    expect(all('strip-dismiss')[0]!.getAttribute('aria-label')).toMatch(/^Not now: /);
    expect(document.body.textContent).not.toMatch(/Added |First message|Connection request/);
  });

  it('puts one action away in one click, keeps it as a dismissal, and Undo brings it back', async () => {
    const userId = await student();
    await mount(userId);
    await act(async () => all('strip-dismiss')[0]!.click());
    await until(() => all('strip-card').length === 1, 'the tile to go');
    expect(all('strip-card')[0]!.textContent).toContain('Lena Ortiz');
    const rows = await db.actionDismissals.where('userId').equals(userId).toArray();
    expect(rows).toMatchObject([
      { actionKey: `first:${userId}-isa`, kind: 'email', personId: `${userId}-isa` },
    ]);
    expect(await dismissedKeys(userId)).toEqual(new Set([`first:${userId}-isa`]));
    const undo = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Undo',
    );
    expect(undo).toBeDefined();
    await act(async () => undo!.click());
    await until(() => all('strip-card').length === 2, 'the tile to come back');
    expect((await db.actionDismissals.get(rows[0]!.id))?.deletedAt).toBeDefined();
  });

  it('the press writes exactly that message, on its channel, and opens it here: the page never changes', async () => {
    const userId = await student();
    where.row = '';
    await mount(userId);
    await act(async () => all('strip-do')[0]!.click());
    await until(() => !!where.row, 'the draft to open');
    expect(where.path).toBe('/inbox');
    const rows = await db.outbound.where('userId').equals(userId).toArray();
    // one draft, not sent, and it is the row that opens
    expect(rows).toMatchObject([
      { id: where.row, personId: `${userId}-isa`, kind: 'outreach', channel: 'gmail', status: 'draft' },
    ]);
  });

  it('a press on a LinkedIn connection request opens nothing: the card answers in place (components/ConnectDoIt.test.tsx)', async () => {
    const userId = await student();
    await mount(userId);
    await act(async () => all('strip-do')[1]!.click());
    // this student has no LinkedIn connected: one plain line and the one step, on the card, no page
    await until(() => !!document.querySelector('[data-testid="connect-refused"]'), 'the card line');
    expect(where.path).toBe('/inbox');
    expect(document.querySelector('[data-testid="connect-fix"]')!.textContent).toBe('Connect LinkedIn');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(await db.outbound.where('userId').equals(userId).count()).toBe(0);
  });

  it('keeps honouring people put away from the old card', async () => {
    const userId = await student();
    await db.kv.put({ key: TO_WRITE_SKIP(userId), value: [`${userId}-lena`] });
    expect((await loadNextActions(userId)).map((a) => a.label)).toEqual([
      'Email Isa about product roles at Stealth Startup',
    ]);
  });
});
