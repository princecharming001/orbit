/**
 * Searching a friend's network: the friend's own people, the closest first, whether or not the student knows them. The
 * words and the closeness are answered by the server over everyone, someone the student has too is marked, and an
 * intro is asked for from the row.
 */
import type { Friend, FriendShare, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { flushQueue } from '../../engine/serverSync';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ANA_USER_ID, type FakeOrbitApi, withFriend } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { FriendNetwork, networkNone, networkPlaceholder } from './FriendNetwork';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DASH_OR_BANG = /[—–!]/;
let host: HTMLDivElement;
let root: Root;
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  withFriend(api, { id: user.id, firstName: 'Maya' }, []);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  await flushQueue().catch(() => undefined);
  await leaveFakeApi();
});

const all = (id: string, at: ParentNode = document.body) => [
  ...at.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const q = (id: string, at: ParentNode = document.body) => all(id, at)[0] ?? null;
const settle = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
async function until(ok: () => boolean, tries = 60) {
  for (let i = 0; i < tries && !ok(); i++) await settle(15);
  expect(ok()).toBe(true);
}
async function type(id: string, value: string) {
  const el = q(id) as HTMLInputElement | HTMLTextAreaElement;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const tap = (el: HTMLElement) => act(async () => el.click());
const people = () => api.state.friends[0]!.people;
const names = () => all('friend-network-name').map((n) => n.textContent);

async function show(onAsk?: (t: FriendShare, n: string, failed: () => void) => Promise<boolean>) {
  const friend = { userId: ANA_USER_ID, name: 'Ana Okafor', shares: people().length } as Friend;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <FriendNetwork user={user} friend={friend} onAsk={onAsk ?? (async () => true)} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => all('friend-network-row').length > 0);
}

describe("a friend's network", () => {
  it('lists the friend’s people, the closest first, a page at a time', async () => {
    await show();
    expect((q('friend-network-search') as HTMLInputElement).placeholder).toBe(
      `Search the ${people().length} people Ana knows`,
    );
    expect(all('friend-network-row')).toHaveLength(50);
    const levels = all('friend-network-closeness').map((b) => Number(b.dataset.level));
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
    expect(levels[0]).toBe(4);
    expect(q('friend-network-closeness')!.getAttribute('aria-label')).toBe('How well Ana knows them: close');
    await tap(q('friend-network-more')!);
    await until(() => all('friend-network-row').length === 100);
    expect(new Set(all('friend-network-name').map((n) => n.textContent)).size).toBeGreaterThan(50);
    expect(q('friend-network')!.textContent).not.toMatch(DASH_OR_BANG);
  });

  it('searches everyone on the server, and narrows by how well the friend knows them', async () => {
    await show();
    const late = [...people()].sort((a, b) => a.closeness - b.closeness).at(0)!;
    await type('friend-network-search', late.displayName);
    await until(() => names().length > 0 && names().every((n) => n === late.displayName));
    await type('friend-network-search', '');
    await until(() => names().length === 50);
    const close = people().filter((p) => p.closeness === 3).length;
    await tap(q('friend-network-close')!);
    await until(
      () => q('friend-network-count')!.textContent === `${close} ${close === 1 ? 'person' : 'people'}`,
    );
    expect(all('friend-network-closeness').every((b) => b.dataset.level === '4')).toBe(true);
    expect(api.calls.filter((c) => c.route === '/friends/shares').at(-1)!.body).toEqual({
      friendUserId: ANA_USER_ID,
      minCloseness: 3,
    });
    await type('friend-network-search', 'nobody here');
    await until(() => !!q('friend-network-none'));
    expect(q('friend-network-none')!.textContent).toBe(
      'No one Ana knows matches “nobody here” at that closeness.',
    );
  });

  it('marks someone the student has too, and opens their page; a stranger is a plain name', async () => {
    const both = people().find((p) => p.closeness === 3 && p.linkedinSlug)!;
    await db.people.add({
      id: 'p_both',
      userId: user.id,
      displayName: both.displayName,
      nameNormalized: both.displayName.toLowerCase(),
      linkedinSlug: both.linkedinSlug!.toUpperCase(),
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as never);
    await show();
    await until(() => !!q('friend-network-mutual'));
    const marked = all('friend-network-row').filter((r) => q('friend-network-mutual', r));
    expect(marked).toHaveLength(1);
    expect(q('friend-network-name', marked[0]!)!.getAttribute('href')).toBe('/people/p_both');
    const other = all('friend-network-row').find((r) => !q('friend-network-mutual', r))!;
    expect(q('friend-network-name', other)!.hasAttribute('href')).toBe(false);
  });

  it('asks for an intro under the row: only the note, Asked at once, and back to Intro when it did not go', async () => {
    let fail: () => void = () => undefined;
    const asks: [string, string][] = [];
    await show(async (t, n, failed) => {
      asks.push([t.personId, n]);
      fail = failed;
      return true;
    });
    const row = () => all('friend-network-row')[1]!;
    await tap(q('friend-network-intro', row())!);
    expect(q('friend-ask-box', row())).not.toBeNull();
    expect(q('friend-ask-target')).toBeNull();
    expect((q('friend-ask-send') as HTMLButtonElement).disabled).toBe(true);
    await type('friend-ask-note', 'Junior at Cornell, would love 15 minutes.');
    await tap(q('friend-ask-send')!);
    expect(asks).toHaveLength(1);
    expect(asks[0]![1]).toBe('Junior at Cornell, would love 15 minutes.');
    expect(q('friend-ask-box')).toBeNull();
    expect(q('friend-network-asked', row())!.textContent).toBe('Asked');
    await act(async () => fail());
    expect(q('friend-network-intro', row())).not.toBeNull();
  });

  it('says plainly when nobody is there', () => {
    expect(networkPlaceholder('Ana', 1569)).toBe('Search the 1,569 people Ana knows');
    expect(networkNone('Ana', 'x', 'all')).toBe('No one Ana knows matches “x”.');
    expect(networkNone('Ana', '', '3')).toBe('No one at that closeness yet.');
  });
});
