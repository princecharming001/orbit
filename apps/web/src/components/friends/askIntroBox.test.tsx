/**
 * The ask box and the friend's row (plan 29 §A1). The box read one page of a friend's people (the first fifty by
 * name) and searched that: with a network of thousands, almost nobody could be found, and a person chosen on the Map
 * who was past that page arrived unchosen. Now it lists who the friend knows best before a word is typed, searches
 * everyone on the server, and reads a chosen person by id. The row says how many people the friend is close to, and
 * its switch offers what it can do: everyone or nothing.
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
import { ASK_MATCHES, ASK_SEARCH_WAIT_MS, AskIntroBox, sayableTitle, shareTagline } from './AskIntroBox';
import { FriendRow, friendLine, shareModeChoices } from './FriendRow';
import { FriendSharePreview, previewPlaceholder, previewSummary } from './SharePreview';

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

const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const settle = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
async function until(ok: () => boolean, tries = 40) {
  for (let i = 0; i < tries && !ok(); i++) await settle(15);
  expect(ok()).toBe(true);
}
async function type(value: string) {
  const input = q('friend-ask-target') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function write(value: string) {
  const note = q('friend-ask-note') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, value);
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const press = (el: HTMLElement, key: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

const ana = (): Pick<Friend, 'userId' | 'name'> => ({ userId: ANA_USER_ID, name: 'Ana Okafor' });

async function show(props: {
  initialTarget?: string;
  onSend?: (t: FriendShare, n: string, linkedin: boolean) => Promise<boolean>;
}) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <AskIntroBox
            user={user}
            friend={ana()}
            initialTarget={props.initialTarget}
            onSend={props.onSend ?? (async () => true)}
            onClose={() => undefined}
          />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
}

/** Ana's people as the server orders them: the closest first, those at the student's targets ahead, then by name. */
const ordered = () => {
  const wanted = new Set(api.state.targets.map((t) => t.toLowerCase()));
  const off = (c: string | null) => (c && wanted.has(c.toLowerCase()) ? 0 : 1);
  return api.state.friends[0]!.people.slice().sort(
    (a, b) =>
      b.closeness - a.closeness ||
      off(a.company) - off(b.company) ||
      a.displayName.localeCompare(b.displayName),
  );
};

describe('the ask box', () => {
  it('lists who the friend knows best before anything is typed', async () => {
    await show({});
    await until(() => !!q('friend-ask-matches'));
    expect(q('friend-ask-closest')?.textContent).toBe('Ana knows best');
    const rows = [...q('friend-ask-matches')!.querySelectorAll('li')];
    expect(rows).toHaveLength(ASK_MATCHES);
    const want = ordered().slice(0, ASK_MATCHES);
    for (const [i, s] of want.entries()) expect(rows[i]!.textContent).toContain(s.displayName);
    // each says how well Ana knows them, the closest at the top, and among them the one at a target company first
    expect(rows[0]!.querySelector('[data-testid="friend-ask-closeness"]')?.getAttribute('aria-label')).toBe(
      'Ana is close to Dan',
    );
    expect(rows[0]!.textContent).toContain('Dan Lee');
    expect(rows[0]!.textContent).toContain('Stripe');
    // every row is a face, a name and a one line tagline
    for (const r of rows) {
      expect(r.querySelector('[data-testid="friend-ask-match"] > span:first-child')).not.toBeNull();
      expect(r.querySelector('.font-medium')?.textContent?.length).toBeGreaterThan(0);
    }
    expect(rows[0]!.querySelector('[data-testid="friend-ask-tagline"]')?.textContent).toMatch(/Stripe/);
    expect(q('friend-ask-box')!.textContent).not.toMatch(DASH_OR_BANG);
  });

  it('writes a short tagline: title at company, never the company twice', () => {
    expect(shareTagline({ title: 'Engineer', company: 'Stripe', school: null })).toBe('Engineer at Stripe');
    expect(shareTagline({ title: 'Engineer at Stripe', company: 'Stripe', school: null })).toBe(
      'Engineer at Stripe',
    );
    expect(shareTagline({ title: null, company: null, school: 'UC Berkeley' })).toBe('UC Berkeley');
    expect(shareTagline({ title: null, company: null, school: null })).toBe('');
  });

  it('finds someone past the first page of a large network, by name, on the server', async () => {
    const late = ordered().at(-1)!;
    await show({});
    await until(() => !!q('friend-ask-matches'));
    await type(late.displayName);
    const only = () => [...document.body.querySelectorAll('[data-testid="friend-ask-match"]')];
    await until(() => only().length === 1 && only()[0]!.textContent!.includes(late.displayName), 80);
    // Enter takes the one at the top, and the card goes on to their note
    await press(q('friend-ask-target')!, 'Enter');
    expect(q('friend-ask-picked')!.textContent).toContain(late.displayName);
    // the search went to the server with the words, not to a page held in the browser
    const searches = api.calls.filter((c) => c.route === '/friends/shares' && (c.body as { q?: string }).q);
    expect(searches.at(-1)!.body).toMatchObject({ friendUserId: ANA_USER_ID, q: late.displayName });
    // back to who it is for, and a name nobody has says so
    await act(async () => q('friend-ask-change')!.click());
    await type('zzzz nobody');
    await until(() => !!q('friend-ask-none'), 80);
    expect(q('friend-ask-none')!.textContent).toBe('Ana does not share anyone by that name.');
  });

  it('one request for the words typed, however fast they come', async () => {
    await show({});
    await until(() => !!q('friend-ask-matches'));
    const before = api.calls.filter((c) => c.route === '/friends/shares').length;
    for (const part of ['D', 'Da', 'Dan', 'Dan ', 'Dan L']) await type(part);
    await settle(ASK_SEARCH_WAIT_MS + 120);
    const after = api.calls.filter((c) => c.route === '/friends/shares').slice(before);
    expect(after.map((c) => (c.body as { q?: string }).q)).toEqual(['Dan L']);
  });

  it('a person chosen on the Map arrives chosen, wherever they sort, and the ask names them', async () => {
    const late = ordered().at(-1)!;
    const sent: { id: string; note: string }[] = [];
    await show({
      initialTarget: late.personId,
      onSend: async (t, note) => {
        sent.push({ id: t.personId, note });
        return true;
      },
    });
    await until(() => !!q('friend-ask-picked'));
    expect(q('friend-ask-picked')!.textContent).toContain(late.displayName);
    // and says how well Ana knows them, as a sentence ("Ana close to them" was what it said of her closest people)
    expect(q('friend-ask-through')!.textContent).toMatch(/^Ana (is close to \S+|knows \S+( well)?)$/);
    expect(q('friend-ask-box')!.dataset.step).toBe('note');
    await until(() => !!q('friend-ask-note'));
    await write('Could you introduce us?');
    await act(async () => q('friend-ask-send')!.click());
    expect(sent).toEqual([{ id: late.personId, note: 'Could you introduce us?' }]);
  });

  const rows = () => [
    ...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="friend-ask-match"]'),
  ];
  const noteText = () => (q('friend-ask-note') as HTMLTextAreaElement).value;

  it('the note is already written, and what the student types is kept for each person', async () => {
    await show({});
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[0]!.click());
    await until(() => !!q('friend-ask-note'));
    const orbits = noteText();
    expect(orbits).toMatch(/^Hi Dan, .* would love 15 minutes to hear about your path to staff engineer/);
    expect(q('friend-ask-restore')).toBeNull();
    await write('Hi Dan, Maya here.');
    // someone else gets a note of their own, never one that greets Dan
    await act(async () => q('friend-ask-change')!.click());
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[1]!.click());
    await until(() => !!q('friend-ask-note'));
    expect(noteText()).not.toMatch(/Dan/);
    // and Dan's words are there on the way back, with Orbit's one press away
    await act(async () => q('friend-ask-step-person')!.click());
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[0]!.click());
    expect(noteText()).toBe('Hi Dan, Maya here.');
    await act(async () => q('friend-ask-restore')!.click());
    expect(noteText()).toBe(orbits);
  });

  it('says what is wrong with a note once the typing stops, and an empty one cannot go', async () => {
    await show({});
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[0]!.click());
    await until(() => !!q('friend-ask-note'));
    expect(q('friend-ask-foot')!.textContent).toBe(
      'Goes to Ana in Orbit only: you and Ana are not connected on LinkedIn.',
    );
    await write('I am looking for a job, says Maya');
    expect(q('friend-ask-foot')!.textContent).toBe(
      'Goes to Ana in Orbit only: you and Ana are not connected on LinkedIn.',
    );
    await settle(1000);
    expect(q('friend-ask-foot')!.textContent).toMatch(/third person/);
    expect((q('friend-ask-send') as HTMLButtonElement).disabled).toBe(false);
    await write('  ');
    expect((q('friend-ask-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says where the ask goes before the press: LinkedIn on the button when the two are connected there', async () => {
    const went: boolean[] = [];
    const onSend = async (_t: FriendShare, _n: string, linkedin: boolean) => {
      went.push(linkedin);
      return true;
    };
    // not connected on LinkedIn: the button asks, the foot says it stays in Orbit and why, and nothing is to go there
    await show({ onSend });
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[0]!.click());
    await until(() => !!q('friend-ask-note'));
    expect(q('friend-ask-send')!.textContent).toBe('Ask Ana');
    expect(q('friend-ask-foot')!.textContent).toBe(
      'Goes to Ana in Orbit only: you and Ana are not connected on LinkedIn.',
    );
    await act(async () => q('friend-ask-send')!.click());
    expect(went).toEqual([false]);
    // connected: the button names LinkedIn, and the press carries it
    act(() => root.unmount());
    root = createRoot(host);
    api.state.linkedinFriends.push(ANA_USER_ID);
    await show({ onSend });
    await until(() => rows().length === ASK_MATCHES);
    await act(async () => rows()[0]!.click());
    await until(() => !!q('friend-ask-note'));
    await until(() => q('friend-ask-send')!.textContent === 'Ask Ana on LinkedIn');
    expect(q('friend-ask-foot')!.textContent).toBe(
      'Goes to Ana on LinkedIn and in Orbit. Ana can forward it to Dan.',
    );
    expect(q('friend-ask-foot')!.textContent).not.toMatch(DASH_OR_BANG);
    await act(async () => q('friend-ask-send')!.click());
    expect(went).toEqual([false, true]);
  });

  it('an ask that went on LinkedIn says so where it is shown again', async () => {
    const dan = ordered()[0]!;
    await db.friendAsks.put({
      id: 'ask_dan_li',
      ownerId: user.id,
      pulledAt: new Date().toISOString(),
      friendshipId: 'fr_ana',
      askerUserId: user.id,
      askerName: 'Maya',
      friendUserId: ANA_USER_ID,
      friendName: 'Ana Okafor',
      targetPersonId: dan.personId,
      targetName: dan.displayName,
      targetCompany: dan.company,
      askerPersonId: null,
      note: 'The note that went',
      status: 'asked',
      createdAt: new Date().toISOString(),
      answeredAt: null,
      forwardedDraftId: null,
      sent: { channel: 'linkedin', at: new Date().toISOString() },
    });
    await show({ initialTarget: dan.personId });
    await until(() => !!q('friend-ask-sent-note'));
    expect(q('friend-ask-foot')!.textContent).toBe('Sent on LinkedIn just now. Waiting on Ana.');
  });

  it('someone already asked for cannot be asked for again: the list says so, and their note is shown', async () => {
    const dan = ordered()[0]!;
    await db.friendAsks.put({
      id: 'ask_dan',
      ownerId: user.id,
      pulledAt: new Date().toISOString(),
      friendshipId: 'fr_ana',
      askerUserId: user.id,
      askerName: 'Maya',
      friendUserId: ANA_USER_ID,
      friendName: 'Ana Okafor',
      targetPersonId: dan.personId,
      targetName: dan.displayName,
      targetCompany: dan.company,
      askerPersonId: null,
      note: 'The note that went',
      status: 'asked',
      createdAt: new Date().toISOString(),
      answeredAt: null,
      forwardedDraftId: null,
    });
    await show({});
    await until(() => !!q('friend-ask-match-asked'));
    expect(rows()[0]!.disabled).toBe(true);
    expect(rows()[1]!.disabled).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    await show({ initialTarget: dan.personId });
    await until(() => !!q('friend-ask-sent-note'));
    expect(q('friend-ask-sent-note')!.textContent).toBe('The note that went');
    // never "asked" with nowhere named: this one went to Orbit alone
    expect(q('friend-ask-foot')!.textContent).toBe('In Orbit only, asked just now. Waiting on Ana.');
    expect(q('friend-ask-send')).toBeNull();
  });

  it('says back only a title someone would say', () => {
    expect(sayableTitle('Staff Engineer, Payments')).toBe('Staff Engineer, Payments');
    expect(sayableTitle('Cell & Gene Therapy: Supply Chain Management')).toBeUndefined();
    expect(sayableTitle('Founder | Investor | Speaker')).toBeUndefined();
    expect(sayableTitle(null)).toBeUndefined();
  });
});

describe('a friend’s row', () => {
  const friend = (over: Partial<Friend> = {}): Friend => ({
    friendshipId: 'fr_ana',
    userId: ANA_USER_ID,
    name: 'Ana Okafor',
    school: 'Cornell',
    gradYear: 2025,
    avatarUrl: null,
    shares: 312,
    close: 40,
    atTargets: 14,
    knowsAt: [{ company: 'Stripe', count: 3 }],
    myMode: 'all',
    myCompanyDomains: [],
    since: '2026-09-28T15:00:00.000Z',
    ...over,
  });

  it('says how many people the friend shares, how many they are close to, and how many are at the targets', () => {
    expect(friendLine(friend())).toBe('312 people · 14 at your targets');
    expect(friendLine(friend({ close: 0, atTargets: 0, shares: 1 }))).toBe('1 person');
    expect(friendLine(friend({ shares: 6473, atTargets: 29 }))).toBe('6,473 people · 29 at your targets');
    // a server that does not say how many they are close to: the line as it was
    expect(friendLine(friend({ close: undefined }))).toBe('312 people · 14 at your targets');
    expect(friendLine(friend())).not.toMatch(DASH_OR_BANG);
  });

  it('the switch offers everyone or nothing; companies only where it is already set', () => {
    expect(shareModeChoices('all')).toEqual(['all', 'none']);
    expect(shareModeChoices('none')).toEqual(['all', 'none']);
    expect(shareModeChoices('companies')).toEqual(['all', 'companies', 'none']);
  });

  it('shows what that friend sees, one tap away, unless nothing is shared', async () => {
    const seen: string[] = [];
    const searched: string[] = [];
    const render = (f: Friend) =>
      act(async () =>
        root.render(
          <MemoryRouter>
            <ToastProvider>
              <ul>
                <FriendRow
                  friend={f}
                  onSearch={(x) => searched.push(x.name)}
                  onAsk={() => undefined}
                  onShareMode={() => undefined}
                  onPreview={(x) => seen.push(x.name)}
                  onEnd={() => undefined}
                />
              </ul>
            </ToastProvider>
          </MemoryRouter>,
        ),
      );
    await render(friend());
    // the magnifier opens a search of her whole network, named for whose it is; nobody shared, nothing to search
    expect(q('friend-search-network')!.getAttribute('aria-label')).toBe("Search Ana's network");
    await act(async () => q('friend-search-network')!.click());
    expect(searched).toEqual(['Ana Okafor']);
    await render(friend({ shares: 0 }));
    expect((q('friend-search-network') as HTMLButtonElement).disabled).toBe(true);
    await render(friend());
    // the row is one line: the rest waits in its menu
    expect(q('friend-row-preview')).toBeNull();
    await act(async () => q('friend-row-menu')!.click());
    expect(q('friend-row-preview')!.textContent).toBe('What you share with Ana');
    await act(async () => q('friend-row-preview')!.click());
    expect(seen).toEqual(['Ana Okafor']);
    // stopping is one item, and ending is always there
    await act(async () => q('friend-row-menu')!.click());
    expect(q('friend-row-share-toggle')!.textContent).toBe('Stop sharing my people');
    expect(q('friend-end')).not.toBeNull();
    await act(async () => q('friend-row-menu')!.click());
    await render(friend({ myMode: 'none' }));
    await act(async () => q('friend-row-menu')!.click());
    expect(q('friend-row-preview')).toBeNull();
    expect(q('friend-row-share-toggle')!.textContent).toBe('Share my people');
  });

  it('what a friend sees lists the student’s people, and one of them is kept out with Hide and brought back with Show', async () => {
    const person = (id: string, name: string, company: string) => ({
      id,
      userId: user.id,
      displayName: name,
      firstName: name.split(' ')[0],
      lastName: name.split(' ')[1],
      nameNormalized: name.toLowerCase(),
      currentOrganizationRaw: company,
      emails: [],
      relationshipType: 'unknown',
      strength: 0.5,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    await db.people.bulkPut([
      person('p_maya_chen', 'Maya Chen', 'Stripe'),
      person('p_lena_novak', 'Lena Novak', 'Ramp'),
    ] as never[]);
    withFriend(api, { id: user.id, firstName: 'Maya' }, [
      { id: 'p_maya_chen', displayName: 'Maya Chen', currentOrganizationRaw: 'Stripe' },
      { id: 'p_lena_novak', displayName: 'Lena Novak', currentOrganizationRaw: 'Ramp' },
    ]);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <FriendSharePreview user={user} friend={friend()} />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    await until(() => !!q('share-preview-summary'));
    expect(q('share-preview-summary')!.textContent).toMatch(/^Ana sees 2 people:/);
    const rows = () => [...document.body.querySelectorAll('[data-testid="share-preview-row"]')];
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('Maya Chen'),
      expect.stringContaining('Lena Novak'),
    ]);
    expect(q('share-preview-hidden')).toBeNull();
    // the search box says how many Ana sees; each row has its closeness as bars, not a word
    expect((q('share-preview-search') as HTMLInputElement).placeholder).toBe('Search the 2 people Ana sees');
    expect(q('share-preview-closeness')?.getAttribute('aria-label')).toMatch(/^How well you know them: /);
    // a search goes to the server over everyone, and the count in the box stays the whole number
    const box = q('share-preview-search') as HTMLInputElement;
    const type = async (v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, v);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('ramp');
    await until(() => rows().length === 1);
    expect(rows()[0]!.textContent).toContain('Lena Novak');
    expect(box.placeholder).toBe('Search the 2 people Ana sees');
    await type('nobody here');
    await until(() => !!q('share-preview-none'));
    expect(q('share-preview-none')!.textContent).toBe('No one Ana sees matches “nobody here”.');
    await type('');
    await until(() => rows().length === 2);
    // how close, on its own and with a search: the server is asked for the range, and the rows then say their score
    api.state.ownShares[0]!.score = 82;
    api.state.ownShares[1]!.score = 14;
    const drag = async (id: string, v: number) =>
      act(async () => {
        const h = q(id) as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(h, String(v));
        h.dispatchEvent(new Event('input', { bubbles: true }));
      });
    expect(q('closeness-value')!.textContent).toBe('0 to 100');
    expect(q('share-preview-score')).toBeNull();
    await drag('closeness-min', 40);
    await until(() => rows().length === 1);
    expect(rows()[0]!.textContent).toContain('Maya Chen');
    expect(q('share-preview-score')!.textContent).toBe('82');
    expect(q('share-preview-count')!.textContent).toBe('1 person');
    expect(api.calls.filter((c) => c.route === '/friends/preview').at(-1)!.body).toMatchObject({
      minScore: 40,
      maxScore: 100,
    });
    expect(box.placeholder).toBe('Search the 2 people Ana sees');
    await type('ramp');
    await until(() => !!q('share-preview-none'));
    expect(q('share-preview-none')!.textContent).toBe(
      'No one Ana sees matches “ramp” with closeness 40 to 100.',
    );
    // the handles stop at each other
    await drag('closeness-max', 20);
    expect(q('closeness-value')!.textContent).toBe('40');
    await drag('closeness-min', 0);
    await until(() => rows().length === 1);
    expect(rows()[0]!.textContent).toContain('Lena Novak');
    await act(async () => q('closeness-reset')!.click());
    await type('');
    await until(() => rows().length === 2);
    // Hide Lena: her row goes, the count follows, and she is listed as hidden with a way back
    const hide = [...document.body.querySelectorAll('[data-testid="share-preview-hide"]')] as HTMLElement[];
    expect(hide[1]!.getAttribute('aria-label')).toBe('Hide Lena Novak from friends');
    await act(async () => hide[1]!.click());
    await until(() => rows().length === 1);
    expect(q('share-preview-summary')!.textContent).toMatch(/^Ana sees 1 person:/);
    expect((await db.people.get('p_lena_novak'))?.private).toBe(true);
    expect(q('share-preview-hidden')!.textContent).toContain('Hidden from friends');
    expect(q('share-preview-hidden')!.textContent).toContain('Lena Novak');
    await act(async () => q('share-preview-show')!.click());
    await until(() => !q('share-preview-hidden'));
    expect((await db.people.get('p_lena_novak'))?.private).toBe(false);
    expect(document.body.textContent).not.toMatch(DASH_OR_BANG);
  });

  it('the search box says how many people the friend sees, the number as people read it', () => {
    expect(previewPlaceholder('Anishka', 6611)).toBe('Search the 6,611 people Anishka sees');
    expect(previewPlaceholder('Ana', 1)).toBe('Search the 1 person Ana sees');
  });

  it('the preview says who sees how many, and what of each, in one plain line', () => {
    expect(previewSummary('Ana', 'all', 120)).toBe(
      'Ana sees 120 people: name, title, company, school and how well you know them. Nothing else.',
    );
    expect(previewSummary('Ana', 'all', 1)).toMatch(/^Ana sees 1 person:/);
    expect(previewSummary('Ana', 'none', 0)).toBe('Ana sees none of your people.');
    expect(previewSummary('Ana', 'companies', 0)).toBe('Ana sees none of your people.');
    for (const s of [previewSummary('Ana', 'all', 120), previewSummary('Ana', 'none', 0)])
      expect(s).not.toMatch(DASH_OR_BANG);
  });
});
