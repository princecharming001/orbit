/**
 * Searching a friend's network: the friend's own people, the closest first, whether or not the student knows them. The
 * words and the closeness are answered by the server over everyone, someone the student has too is marked, and an
 * intro is asked for from the row.
 */
import type { Friend, FriendShare, User } from '@orbit/core';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { flushQueue } from '../../engine/serverSync';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ANA_USER_ID, type FakeOrbitApi, withFriend } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { FriendNetwork, namesOf, networkNone, networkPlaceholder, networkTitle } from './FriendNetwork';
import { type Picked, pickFriend } from './NetworkPicker';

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

type Ask = (f: Friend, t: FriendShare, n: string, failed: () => void) => Promise<boolean>;
const ana = () => ({ userId: ANA_USER_ID, name: 'Ana Okafor', shares: people().length }) as Friend;

/** The panel as the Friends page holds it: who is picked is the page's. */
function Panel({ onAsk }: { onAsk?: Ask }) {
  const [picked, setPicked] = useState<Picked[]>([pickFriend(ana())]);
  return (
    <FriendNetwork
      user={user}
      picked={picked}
      friends={[ana()]}
      onPick={setPicked}
      onAsk={onAsk ?? (async () => true)}
    />
  );
}
async function show(onAsk?: Ask) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Panel onAsk={onAsk} />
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
    expect(api.calls.filter((c) => c.route === '/friends/network').at(-1)!.body).toEqual({
      friendUserIds: [ANA_USER_ID],
      people: [],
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

  it('asks for an intro under the row: only the message, Asked at once, and back to Intro when it did not go', async () => {
    let fail: () => void = () => undefined;
    const asks: [string, string][] = [];
    await show(async (_f, t, n, failed) => {
      asks.push([t.personId, n]);
      fail = failed;
      return true;
    });
    const row = () => all('friend-network-row')[1]!;
    await tap(q('friend-network-intro', row())!);
    expect(q('friend-ask-box', row())).not.toBeNull();
    expect(q('friend-ask-target')).toBeNull();
    // a short message to the friend is there to start from; an empty one cannot go
    expect((q('friend-ask-note') as HTMLTextAreaElement).value).toMatch(/^Hey \S+, /);
    await type('friend-ask-note', ' ');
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

  const sam = (more: Record<string, unknown> = {}) =>
    db.people.add({
      id: 'p_sam',
      userId: user.id,
      displayName: 'Sam Ortiz',
      firstName: 'Sam',
      lastName: 'Ortiz',
      nameNormalized: 'sam ortiz',
      currentTitle: 'Recruiter',
      strength: 40,
      emails: [],
      sources: ['linkedin'],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      ...more,
    } as never);
  const pickSam = async () => {
    await tap(q('network-add')!);
    await type('network-add-search', 'sam');
    await until(() => all('network-add-option').length === 1);
    await tap(q('network-add-option')!);
  };

  it('adds someone who is not a friend: one list, one row a person, and only the friend carries the ring', async () => {
    await sam();
    const close = people().find((p) => p.closeness === 3 && p.linkedinSlug)!;
    const base = { title: null, company: null, companyDomain: null, school: null, isAlumni: false };
    api.state.ownNetworks.p_sam = [
      {
        ...base,
        personId: 'p_both',
        displayName: close.displayName,
        linkedinSlug: close.linkedinSlug,
        closeness: 1,
        reason: 'Connected to Sam on LinkedIn',
        youKnow: true,
      },
      {
        ...base,
        personId: 'p_lena',
        displayName: 'Lena Ode',
        linkedinSlug: 'lena-ode',
        closeness: 3,
        reason: 'Introduced by Sam',
        youKnow: false,
      },
    ];
    await show();
    // one friend alone: nobody's face on the rows, and no way to take the last one out
    expect(all('friend-network-knowers')).toHaveLength(0);
    expect(q('network-unpick')).toBeNull();
    await pickSam();
    await until(() => names().includes('Lena Ode'));
    expect(all('network-picked').map((x) => [x.dataset.kind, x.textContent!.includes('Friend')])).toEqual([
      ['friend', true],
      ['person', false],
    ]);
    // known by both: one row, first among equals, with both of them on it
    expect(names().filter((n) => n === close.displayName)).toHaveLength(1);
    expect(names()[0]).toBe(close.displayName);
    expect(q('friend-network-knowers')!.getAttribute('aria-label')).toBe('Known by Ana and Sam');
    const lena = all('friend-network-row').find((r) => r.textContent!.includes('Lena Ode'))!;
    expect(q('friend-network-closeness', lena)!.getAttribute('aria-label')).toBe('Introduced by Sam');
    expect(q('friend-network-intro', lena)!.getAttribute('aria-label')).toBe(
      'Ask Sam to introduce you to Lena Ode',
    );
    expect(q('friend-network')!.textContent).not.toMatch(DASH_OR_BANG);
    // taking Ana out leaves Sam's few, and the panel says so without a dead end
    await tap(all('network-unpick')[0]!);
    await until(() => names().length === 2);
    // someone the student knows already needs no intro from their own contact
    const both = all('friend-network-row').find((r) => r.textContent!.includes(close.displayName))!;
    expect(q('friend-network-intro', both)).toBeNull();
  });

  it('through one of the student’s own people, Intro drafts the ask to them and sends nothing', async () => {
    await sam({ primaryEmail: 'sam@example.com' });
    await db.people.add({
      id: 'p_lena',
      userId: user.id,
      displayName: 'Lena Ode',
      firstName: 'Lena',
      lastName: 'Ode',
      nameNormalized: 'lena ode',
      strength: 0,
      emails: [],
      sources: ['linkedin'],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as never);
    api.state.ownNetworks.p_sam = [
      {
        personId: 'p_lena',
        displayName: 'Lena Ode',
        title: null,
        company: null,
        companyDomain: null,
        linkedinSlug: null,
        school: null,
        isAlumni: false,
        closeness: 3,
        reason: 'Introduced by Sam',
        youKnow: false,
      },
    ];
    await show();
    await pickSam();
    await until(() => names().includes('Lena Ode'));
    const lena = () => all('friend-network-row').find((r) => r.textContent!.includes('Lena Ode'))!;
    await tap(q('friend-network-intro', lena())!);
    expect(q('friend-network-asked', lena())!.textContent).toBe('Drafted');
    for (let i = 0; i < 60 && !(await db.suggestions.count()); i++) await settle(15);
    const [card] = await db.suggestions.toArray();
    expect(card).toMatchObject({ kind: 'intro_request', personId: 'p_sam', status: 'pending' });
    await until(() => document.body.textContent!.includes('Your ask to Sam about Lena is in Drafts.'), 400);
    expect(api.calls.some((c) => c.route === '/friends/asks' && 'targetPersonId' in c.body)).toBe(false);
  });

  it('the list of who to add closes on Escape by itself, and never offers someone twice', async () => {
    await sam();
    await show();
    await tap(q('network-add')!);
    await until(() => all('network-add-option').length === 1);
    expect(q('network-add-option')!.textContent).toContain('Sam Ortiz');
    const escaped = vi.fn();
    window.addEventListener('keydown', escaped);
    await act(async () =>
      q('network-add-search')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    window.removeEventListener('keydown', escaped);
    expect(q('network-add-search')).toBeNull();
    // the panel around it never hears that key
    expect(escaped).not.toHaveBeenCalled();
  });

  it('says plainly who is searched and when nobody is there', () => {
    const friend = pickFriend({ userId: 'u', name: 'Ana Okafor', shares: 1569 } as Friend);
    const own = (name: string) => ({ kind: 'person', id: name, name, person: {} }) as unknown as Picked;
    expect(networkPlaceholder([friend])).toBe('Search the 1,569 people Ana knows');
    expect(networkPlaceholder([own('Sam Ortiz')])).toBe('Search the people Sam knows');
    expect(networkPlaceholder([friend, own('Sam Ortiz')])).toBe('Search everyone they know');
    expect(networkTitle([friend])).toBe("Ana's network");
    expect(networkTitle([friend, own('Sam Ortiz')])).toBe('2 networks');
    expect(namesOf(['Ana O', 'Sam P', 'Lee Q', 'Kim R'].map(own))).toBe('Ana, Sam and 2 others');
    expect(networkNone([friend], 'x', 'all')).toBe('No one Ana knows matches “x”.');
    expect(networkNone([friend], '', '3')).toBe('No one at that closeness yet.');
    expect(networkNone([own('Sam Ortiz')], '', 'all')).toBe('Orbit cannot see who Sam knows yet.');
  });
});
