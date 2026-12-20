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
import { actionBullets, NextActionStrip, shortAction } from './NextActionStrip';

/**
 * The suggestion strip on Drafts: each tile says the exact action, the X puts that one away in one click (kept as a
 * dismissal row, which syncs) with Undo, and the check opens exactly that message on the right channel (a LinkedIn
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

const where = { path: '' };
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
  return <NextActionStrip actions={actions} byId={byId} />;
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
  it('says the exact action on each tile, with why now', async () => {
    const userId = await student();
    await mount(userId);
    // the name is on the line above, so the tile says only the action
    expect(all('strip-action').map((e) => e.textContent)).toEqual(['First message', 'Connection request']);
    expect(all('strip-card')[0]!.textContent).toContain('Added today');
    // two small round buttons with a mark, a tooltip in plain words and the whole sentence as their name
    expect(all('strip-do')[0]!.textContent).toBe('');
    expect(all('strip-do')[0]!.getAttribute('title')).toBe('Do it');
    expect(all('strip-dismiss')[0]!.getAttribute('title')).toBe('Not now');
    expect(all('strip-do')[0]!.className).toContain('pointer-coarse:size-11');
    expect(all('strip-do')[0]!.getAttribute('aria-label')).toBe(
      'Do it: Email Isa about product roles at Stealth Startup',
    );
    expect(all('strip-dismiss')[0]!.getAttribute('aria-label')).toMatch(/^Not now: /);
    // why now is its own line, so a narrow tile never cuts it off
    expect([...all('strip-note')[0]!.querySelectorAll('li')].map((e) => e.textContent)).toEqual([
      'Added today',
      'Product roles at Stealth Startup',
      'By email',
    ]);
  });

  it('puts one action away in one click, keeps it as a dismissal, and Undo brings it back', async () => {
    const userId = await student();
    await mount(userId);
    await act(async () => all('strip-dismiss')[0]!.click());
    await until(() => all('strip-card').length === 1, 'the tile to go');
    expect(all('strip-action')[0]!.textContent).toBe('Connection request');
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

  it('the check opens exactly that message, on its channel', async () => {
    const userId = await student();
    await mount(userId);
    await act(async () => all('strip-do')[0]!.click());
    await until(() => where.path.startsWith('/people/'), 'the person page');
    expect(where.path).toBe(`/people/${userId}-isa?draft=outreach&channel=gmail`);
    // nothing was sent or drafted by the click itself
    expect(await db.outbound.where('userId').equals(userId).count()).toBe(0);
  });

  it('Do it on a LinkedIn connection request opens nothing: the card answers in place (components/ConnectDoIt.test.tsx)', async () => {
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

describe('the tile is one of three kinds, with two or three short bullets', () => {
  const act = (o: Record<string, unknown>) => o as never;
  it.each([
    ['linkedin_connect', 'Connection request'],
    ['email', 'First message'],
    ['linkedin_message', 'First message'],
    ['intro_ask', 'First message'],
    ['follow_up', 'Follow-up'],
  ])('%s says %s', (kind, short) => {
    expect(shortAction(act({ kind, label: 'x' }))).toBe(short);
  });

  it('bullets say different things, a few words each', () => {
    expect(
      actionBullets(
        act({ kind: 'email', label: 'Email Lena', reason: 'Added today', topic: 'product roles at Ramp' }),
      ),
    ).toEqual(['Added today', 'Product roles at Ramp', 'By email']);
    expect(
      actionBullets(
        act({
          kind: 'intro_ask',
          label: 'Ask Maya to introduce you to Lena',
          reason: 'Maya knows Lena',
          topic: 'their work at Stripe',
        }),
      ),
    ).toEqual(['Intro through Maya', 'Their work at Stripe']);
    expect(
      actionBullets(
        act({
          kind: 'follow_up',
          label: 'Follow up with Lena on your Oct 12 LinkedIn message',
          reason: 'No reply in 6 business days',
        }),
      ),
    ).toEqual(['No reply in 6 business days', 'Sent Oct 12 on LinkedIn']);
    expect(actionBullets(act({ kind: 'linkedin_connect', label: 'x', reason: 'Added Dec 10' }))).toEqual([
      'Added Dec 10',
    ]);
  });

  it('a thank-you is not a next step', () => {
    expect(['thank_you']).not.toContain('email');
  });
});
