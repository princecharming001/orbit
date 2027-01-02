/**
 * Find people as a table: one sentence is read into filters and criteria, the results list the student's own people
 * and new ones together with a match, a path and an answer per criterion; the two dialogs change the search and run
 * it again; a new person is saved alone or with others, or, when the student's LinkedIn can send, asked to connect
 * with one click (the button says which); an address is looked up only when asked (plan 35 C3), and the mail mark
 * opens Orbit's own draft to them over the table (never the computer's mail app). Under the table there is no count
 * of who is known and who is new, and no line about how far the reading got: a "Show more" button reads on.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_FILTERS,
  newCriterion,
  type PeopleSearchResult,
  type ResultRow,
  type SearchForm,
} from '../../engine/peopleSearch';

const search = vi.hoisted(() => ({ interpretAsk: vi.fn(), runPeopleSearch: vi.fn(), widenContact: vi.fn() }));
const sourcing = vi.hoisted(() => ({
  findEmail: vi.fn(),
  addSourced: vi.fn(),
  connectSourced: vi.fn(),
  canConnectOnLinkedIn: vi.fn(),
  requestsWaiting: vi.fn(),
}));
const hints = vi.hoisted(() => ({ suggestFilter: vi.fn() }));
const mail = vi.hoisted(() => ({ emailDraftFor: vi.fn() }));
vi.mock('../../engine/emailDraft', () => mail);
// the draft panel is tested on its own (DraftDrawer.panel.test.tsx): here it only says which draft is open
vi.mock('../DraftDrawer', async (orig) => ({
  ...(await orig<typeof import('../DraftDrawer')>()),
  DraftPanel: ({ id, onClose }: { id?: string; onClose: () => void }) =>
    id ? (
      <div data-testid="draft-panel" data-draft={id}>
        <button type="button" data-testid="draft-panel-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
const batch = vi.hoisted(() => ({ createBatch: vi.fn(), linkedInBatchReady: vi.fn() }));
vi.mock('../../engine/batch', () => batch);
const warm = vi.hoisted(() => ({
  autoWarmUpMode: vi.fn(),
  goAutoWarmUp: vi.fn(),
}));
vi.mock('../../engine/warmupAuto', () => warm);
vi.mock('../search/filterSuggest', () => hints);
vi.mock('../../engine/peopleSearch', async (orig) => ({
  ...(await orig<typeof import('../../engine/peopleSearch')>()),
  ...search,
}));
vi.mock('../../engine/sourcing', async (orig) => ({
  ...(await orig<typeof import('../../engine/sourcing')>()),
  ...sourcing,
}));
vi.mock('../../state/session', () => ({
  useSession: () => ({ user: { id: 'u1', school: 'Berkeley' }, userId: 'u1' }),
}));
vi.mock('../../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../../integrations/orbitApi')>()),
  isServerUser: () => true,
}));
// LinkedIn is connected and sending, as far as the composer asks
vi.mock('../../engine/serverSync', async (orig) => ({
  ...(await orig<typeof import('../../engine/serverSync')>()),
  freshLinkedinStatus: async () => ({ status: 'active', asked: true }),
}));
// a logo is a lookup of its own; the table only needs the name beside it
vi.mock('../CompanyLogo', () => ({ CompanyLogo: () => null }));

import { useLocation } from 'react-router-dom';
import { readPeopleTable } from '../../chat/ui/cards/shapes';
import { db } from '../../db/schema';
import { ToastProvider } from '../../ui';
import { carryFindPeople, FindPeople } from './FindPeople';

/** Where the page went: Send to many opens on a navigation, never a send. */
function Where() {
  const at = useLocation();
  return <span data-testid="where">{`${at.pathname}${at.search}`}</span>;
}

const crit = newCriterion('Works at a venture capital firm', 'must');
const FORM: SearchForm = {
  ask: 'seed investors',
  filters: { ...EMPTY_FILTERS, titles: ['investor', 'partner'], families: ['investing'], keywords: ['seed'] },
  criteria: [crit],
};
const own: ResultRow = {
  key: 'p:p1',
  personId: 'p1',
  name: 'Ana Own',
  title: 'Partner',
  company: 'Accel',
  linkedinUrl: 'https://www.linkedin.com/in/ana',
  path: { kind: 'direct', label: 'You know them', level: 3 },
  match: 100,
  checks: [{ id: crit.id, answer: 'yes', evidence: 'Partner at Accel' }],
};
const fresh: ResultRow = {
  key: 'r:r1',
  recommendationId: 'r1',
  name: 'Maya Chen',
  title: 'Principal',
  company: 'Seed Fund',
  path: { kind: 'intro', label: 'Sam Warm', personId: 'p9', level: 2 },
  match: 82,
  checks: [{ id: crit.id, answer: 'unknown' }],
  emailStatus: 'not looked up',
};
const other: ResultRow = {
  ...fresh,
  key: 'r:r2',
  recommendationId: 'r2',
  name: 'Leo Grant',
  path: undefined,
  match: 60,
};

const result = (rows: ResultRow[], over: Partial<PeopleSearchResult> = {}): PeopleSearchResult => ({
  form: FORM,
  rows,
  counts: { network: rows.filter((r) => r.personId).length, outside: rows.filter((r) => !r.personId).length },
  notes: [],
  unchecked: false,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  search.interpretAsk.mockResolvedValue({ form: FORM, by: 'model' });
  hints.suggestFilter.mockResolvedValue([]);
  // LinkedIn cannot send unless a test says it can: the button on someone new is Save
  sourcing.canConnectOnLinkedIn.mockResolvedValue(false);
  sourcing.requestsWaiting.mockResolvedValue(new Set());
  batch.linkedInBatchReady.mockResolvedValue(false);
  // Orbit runs no warm-ups unless a test says it does
  warm.autoWarmUpMode.mockResolvedValue(undefined);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

const $ = (id: string, within: ParentNode = document.body) =>
  within.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const $$ = (id: string, within: ParentNode = document.body) => [
  ...within.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
/** Waits for what a click started in the browser's database (a card, a hidden person) to land. */
async function until(ok: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 300; i++) {
    if (await ok()) return;
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function searchFor(rows: ResultRow[], over: Partial<PeopleSearchResult> = {}) {
  search.runPeopleSearch.mockResolvedValue(result(rows, over));
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <FindPeople userId="u1" />
          <Where />
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await type($('find-query') as HTMLInputElement, 'seed investors');
  await click($('find-search'));
}

describe('Find people: the results table', () => {
  it('Stop: the Search button turns into Stop while it runs; Stop cancels it and keeps the page as it was', async () => {
    let signal: AbortSignal | undefined;
    search.runPeopleSearch.mockImplementation(
      (_u: unknown, _f: unknown, o?: { signal?: AbortSignal }) =>
        new Promise(() => {
          signal = o?.signal;
        }),
    );
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <FindPeople userId="u1" />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    await type($('find-query') as HTMLInputElement, 'seed investors');
    await click($('find-search'));
    expect($('find-search')).toBeNull();
    expect($('find-stop')!.textContent).toContain('Stop');
    await click($('find-stop'));
    expect(signal?.aborted).toBe(true);
    expect($('find-stop')).toBeNull();
    expect($('find-search')).not.toBeNull();
    expect($('find-stopped')!.textContent).toBe('Search stopped.');
    expect($('find-busy')).toBeNull();
    // Escape in the box stops it too
    await click($('find-search'));
    await act(async () => {
      ($('find-query') as HTMLInputElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect($('find-stop')).toBeNull();
    expect($('find-stopped')).not.toBeNull();
  });

  it('has no purpose pills, and the tools appear only once a search has been read', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
    expect(host.querySelector('[data-testid^="find-purpose-"]')).toBeNull();
    expect($('find-tools')).toBeNull();
    expect(($('find-search') as HTMLButtonElement).disabled).toBe(true);
  });

  it('reads the sentence, runs the search, and lists everyone in one table with its columns', async () => {
    await searchFor([own, fresh]);
    expect(search.interpretAsk).toHaveBeenCalledWith('seed investors');
    expect(search.runPeopleSearch).toHaveBeenCalledWith({ id: 'u1', school: 'Berkeley' }, FORM, {
      signal: expect.any(AbortSignal),
    });
    expect($('find-count')!.textContent).toBe('2 matches');
    // titles and groups are one filter, keywords another
    expect($('find-filters')!.textContent).toBe('2');
    expect($('find-criteria')!.textContent).toBe('1');
    const heads = [...host.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(heads).toEqual([
      'Name',
      'Profiles',
      'Paths',
      'Title',
      'Company',
      'Match',
      'Works at a venture capital firm',
      'Connect or save',
    ]);
    const [a, b] = $$('find-result');
    expect(a!.dataset.own).toBe('true');
    expect($('find-name', a!)!.getAttribute('href')).toBe('/people/p1');
    expect($('find-linkedin', a!)!.getAttribute('href')).toBe('https://www.linkedin.com/in/ana');
    expect($('find-match', a!)!.textContent).toBe('100%');
    expect($('find-thumb', a!)!.dataset.answer).toBe('yes');
    expect($('find-thumb', a!)!.getAttribute('aria-label')).toBe('Yes: Partner at Accel');
    expect($('result-path', a!)!.dataset.kind).toBe('direct');
    expect($('result-path-bars', a!)!.dataset.level).toBe('3');
    // someone the student already has is never offered Connect or Save; they can be picked like anyone, and start unpicked
    expect($('find-add', a!)).toBeNull();
    expect(($('find-pick', a!) as HTMLInputElement).checked).toBe(false);
    // the company opens its page in Orbit, or who the student knows there when Orbit has no page for it
    expect($('find-company', a!)!.getAttribute('href')).toBe('/map?reach=1&company=Accel');
    // the new person: a path through someone warm, a dash where nothing is known, and the button (Save here)
    expect(b!.dataset.own).toBe('false');
    expect($('find-name', b!)!.tagName).toBe('SPAN');
    expect($('result-path', b!)!.textContent).toContain('Sam Warm');
    expect($('find-thumb', b!)!.dataset.answer).toBe('unknown');
    expect($('find-add', b!)).not.toBeNull();
    // nothing under the table counts who is known and who is new (the line was removed), and with nothing else to
    // say there is nothing there at all
    expect($('find-split')).toBeNull();
    expect(document.body.textContent).not.toMatch(/you already know/);
    expect($('find-quiet')!.textContent).toBe('');
    expect($('find-more')).toBeNull();
  });

  it('a row says who they are under their name, and the path names who to go through and why', async () => {
    await searchFor([
      {
        ...fresh,
        headline: 'Seed investor. First cheques into developer tools.',
        path: {
          kind: 'intro',
          label: 'Sam Warm',
          personId: 'p9',
          level: 1,
          note: 'Sam, a connection of yours, works at Seed Fund',
        },
      },
      {
        ...other,
        path: { kind: 'shared', label: 'Also from UC Berkeley', level: 1, note: 'Also from UC Berkeley' },
      },
    ]);
    const rows = [...document.querySelectorAll('[data-testid="find-result"]')];
    const first = rows[0] as HTMLElement;
    const second = rows[1] as HTMLElement;
    const inside = (el: HTMLElement, id: string) =>
      el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    expect(inside(first, 'find-headline')!.textContent).toBe(
      'Seed investor. First cheques into developer tools.',
    );
    // no headline, no second line
    expect(inside(second, 'find-headline')).toBeNull();
    const via = inside(first, 'result-path')!;
    expect(via.getAttribute('data-kind')).toBe('intro');
    expect(via.textContent).toContain('Sam Warm');
    expect(via.querySelector('a')!.getAttribute('href')).toBe('/people/p9');
    expect(via.querySelector('a')!.getAttribute('title')).toContain(
      'Sam, a connection of yours, works at Seed Fund',
    );
    const shared = inside(second, 'result-path')!;
    expect(shared.getAttribute('data-kind')).toBe('shared');
    expect(shared.textContent).toContain('Also from UC Berkeley');
  });

  it('someone with no way in says so instead of an empty cell', async () => {
    await searchFor([other]);
    expect($$('find-result')[0]!.textContent).toContain('No one yet');
  });

  it('nobody found: says so with what to try; the notes and a failed outside search are said under the table', async () => {
    await searchFor([], { notes: [] });
    expect($('find-empty')!.textContent).toContain('No one found yet');
    expect($('find-results')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await searchFor([own], {
      notes: ['Not searched yet: Apollo.'],
      outsideMessage: 'Orbit could not reach its server.',
      unchecked: true,
    });
    expect($('find-quiet')!.textContent).toContain('Not searched yet: Apollo.');
    expect($('find-outside-error')!.textContent).toBe('Orbit could not reach its server.');
    expect($('find-unchecked')).not.toBeNull();
  });
});

describe('Find people: the search is still there after the page was away', () => {
  const mount = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
  // leaving the tab or opening someone's page unmounts the component; coming back mounts a new one
  const leave = () => {
    act(() => root.unmount());
    root = createRoot(host);
  };

  it('V-15: a card that lists the first rows says how many there are in all', async () => {
    // the chat keeps 3 of 60 people it knows: the header says both numbers, and no line under the table says another
    await searchFor([own, fresh, other], { counts: { network: 60, outside: 0 } });
    expect($('find-count')?.textContent).toBe('3 of 60 matches');
    expect($('find-split')).toBeNull();
    // nothing left out: the plain count
    leave();
    await searchFor([own, other], { counts: { network: 2, outside: 0 } });
    expect($('find-count')?.textContent).toBe('2 matches');
  });

  it('back from a profile, or back to the tab: the sentence, the rows, the picks and what was added', async () => {
    sourcing.addSourced.mockResolvedValue({ ok: true, here: Promise.resolve(true), people: [{ id: 'p77' }] });
    await searchFor([own, fresh, other]);
    await click($('find-add', $$('find-result')[1]!));
    await click($('find-pick', $$('find-result')[2]!));
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(1);

    leave();
    await mount();
    // nothing is searched again: what was on the page is on the page
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(1);
    expect(search.interpretAsk).toHaveBeenCalledTimes(1);
    expect(($('find-query') as HTMLInputElement).value).toBe('seed investors');
    expect($$('find-result').map((r) => $('find-name', r)?.textContent)).toEqual([
      'Ana Own',
      'Maya Chen',
      'Leo Grant',
    ]);
    expect($('find-count')?.textContent).toBe('3 matches');
    expect($('find-tools')).not.toBeNull();
    expect($('find-open', $$('find-result')[1]!)?.getAttribute('href')).toBe('/people/p77');
    expect($('find-act')?.textContent).toBe('Act on 1');
    await click($('find-act'));
    // one way to add the new one: To contact, never a separate Save to People
    expect($('find-add-picked')).toBeNull();
    expect($('find-act-pipeline')?.textContent).toBe('Add to To contact');
  });

  it('a search still running when the student left goes on, and its rows are there on return', async () => {
    let finish: (r: PeopleSearchResult) => void = () => {};
    search.runPeopleSearch.mockReturnValue(new Promise<PeopleSearchResult>((res) => (finish = res)));
    await mount();
    await type($('find-query') as HTMLInputElement, 'seed investors');
    await click($('find-search'));
    expect($('find-busy')).not.toBeNull();

    // to "Your network" and back while it loads: still loading, the same search, not a second one
    leave();
    await mount();
    expect($('find-busy')?.textContent).toMatch(/Searching/);
    expect(($('find-query') as HTMLInputElement).value).toBe('seed investors');
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(1);

    // it finishes while the page is away
    leave();
    await act(async () => finish(result([own, fresh])));
    await mount();
    expect($('find-busy')).toBeNull();
    expect($$('find-result')).toHaveLength(2);
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(1);
  });

  it("one person's search is never shown to another", async () => {
    await searchFor([own]);
    leave();
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u2" />
        </MemoryRouter>,
      );
    });
    expect(($('find-query') as HTMLInputElement).value).toBe('');
    expect($$('find-result')).toHaveLength(0);
  });
});

describe('Find people inside a chat card: a search that already ran', () => {
  const seed = { query: 'seed investors', result: result([own, fresh, other]) };
  const mountCard = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" storeKey="chat-find:tool-1" seed={seed} embedded />
        </MemoryRouter>,
      );
    });

  it('shows the table as it came back, with no second search and no search box of its own', async () => {
    await mountCard();
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
    expect(search.interpretAsk).not.toHaveBeenCalled();
    expect($$('find-result').map((r) => $('find-name', r)?.textContent)).toEqual([
      'Ana Own',
      'Maya Chen',
      'Leo Grant',
    ]);
    expect($('find-count')?.textContent).toBe('3 matches');
    // the sentence was said in the chat: the box is not shown, the filters and criteria still are
    expect(($('find-query') as HTMLInputElement).closest('form')!.className).toContain('hidden');
    expect($('find-filters')).not.toBeNull();
    expect($('find-criteria')).not.toBeNull();
  });

  it('works like the one in Discover: add, pick, and a filter change searches again in place', async () => {
    sourcing.addSourced.mockResolvedValue({ ok: true, here: Promise.resolve(true), people: [{ id: 'p77' }] });
    search.runPeopleSearch.mockResolvedValue(result([own]));
    await mountCard();
    await click($('find-add', $$('find-result')[1]!));
    expect($('find-open', $$('find-result')[1]!)?.getAttribute('href')).toBe('/people/p77');
    await click($$('find-pick')[0]!);
    expect($('find-bar')!.textContent).toContain('1');
    await click($('find-criteria'));
    await click($('criteria-save'));
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(1);
    expect($$('find-result')).toHaveLength(1);
  });

  it('two cards keep their own tables, and neither is Discover’s', async () => {
    await mountCard();
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople
            userId="u1"
            storeKey="chat-find:tool-2"
            seed={{ query: 'designers', result: result([other]) }}
            embedded
          />
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
    expect($$('find-result').map((r) => $('find-name', r)?.textContent)).toEqual(['Leo Grant']);
    expect($$('find-people')).toHaveLength(2);
  });

  it('a search that found nobody is the same table: the closest people, each saying why, none called a match', async () => {
    const near: ResultRow = {
      ...own,
      key: 'p:p5',
      personId: 'p5',
      name: 'Noa Near',
      match: 40,
      aside: 'Not at Accel',
    };
    const ask: ResultRow = {
      ...own,
      key: 'p:p6',
      personId: 'p6',
      name: 'Kit Close',
      match: 0,
      checks: [],
      aside: 'You are close, so they may know an investor',
    };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople
            userId="u1"
            storeKey="chat-find:tool-closest"
            seed={{ query: 'seed investors', result: result([near, ask]) }}
            embedded
            heading="seed investors"
          />
        </MemoryRouter>,
      );
    });
    const rows = $$('find-result');
    expect(rows.map((r) => $('find-name', r)?.textContent)).toEqual(['Noa Near', 'Kit Close']);
    // why each is listed, where the way in would be
    expect($$('find-aside').map((x) => x.textContent)).toEqual([
      'Not at Accel',
      'You are close, so they may know an investor',
    ]);
    // never counted as matches, and no match number behind a photo
    expect($('find-count')?.textContent).toBe('2 closest');
    expect($$('find-match')).toHaveLength(0);
    // no card of its own kind: no sections, no headings
    expect($('people-fallback')).toBeNull();
    expect(host.textContent).not.toContain('Closest in your network');
  });

  it('"Discover" opens the same search there, picks and added people and all', async () => {
    sourcing.addSourced.mockResolvedValue({ ok: true, here: Promise.resolve(true), people: [{ id: 'p77' }] });
    await mountCard();
    await click($('find-add', $$('find-result')[1]!));
    await click($$('find-pick')[2]!);
    carryFindPeople('chat-find:tool-1', 'u1', seed);
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
    expect(($('find-query') as HTMLInputElement).value).toBe('seed investors');
    expect(($('find-query') as HTMLInputElement).closest('form')!.className).not.toContain('hidden');
    expect($$('find-result')).toHaveLength(3);
    expect($('find-open', $$('find-result')[1]!)?.getAttribute('href')).toBe('/people/p77');
    expect($('find-act')!.textContent).toBe('Act on 1');
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
  });

  it('the card Discover link carries the search even when the chat stops the click to open its side panel', async () => {
    const { FoundTableCard } = await import('../../chat/ui/cards/PeopleCards');
    // the chat column catches link clicks on the way down and stops them there (chat/ui/ChatWithPanel.tsx)
    const stop = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
      e.preventDefault();
      e.stopPropagation();
    };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <div onClickCapture={stop}>
              <FoundTableCard
                env={{ href: '/discover?tab=find' } as never}
                block={{ toolUseId: 'tool-carry' } as never}
                table={seed}
              />
            </div>
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    const link = host.querySelector<HTMLElement>('[data-testid="open-in-app"]')!;
    await act(async () => {
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      link.click();
    });
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
    expect(($('find-query') as HTMLInputElement).value).toBe('seed investors');
    expect($$('find-result')).toHaveLength(3);
  });

  it('a card never opened in this visit still carries its search to Discover from what the message kept', async () => {
    carryFindPeople('chat-find:never-mounted', 'u1', seed);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FindPeople userId="u1" />
        </MemoryRouter>,
      );
    });
    expect($$('find-result')).toHaveLength(3);
  });

  it('what the message keeps is read back as the table, and anything else is not one', () => {
    const kept = JSON.parse(JSON.stringify({ ui: { items: [], table: seed }, forModel: {} }));
    const back = readPeopleTable(kept)!;
    expect(back.query).toBe('seed investors');
    expect(back.result.rows.map((r) => r.name)).toEqual(['Ana Own', 'Maya Chen', 'Leo Grant']);
    expect(back.result.form.criteria[0]!.text).toBe('Works at a venture capital firm');
    expect(readPeopleTable({ ui: { items: [] }, forModel: {} })).toBeUndefined();
    expect(
      readPeopleTable({ ui: { table: { query: 'x', result: { rows: [], form: FORM } } } }),
    ).toBeUndefined();
    expect(
      readPeopleTable({ ui: { table: { query: 'x', result: { rows: [{ nope: 1 }], form: FORM } } } }),
    ).toBeUndefined();
    expect(readPeopleTable(undefined)).toBeUndefined();
  });
});

describe('Find people: criteria and filters change the search', () => {
  it('Criteria: edit one, add a nice to have, Update runs the search again with them', async () => {
    await searchFor([own, fresh]);
    await click($('find-criteria'));
    const dialog = $('criteria-dialog')!;
    expect(($('criterion-text', dialog) as HTMLInputElement).value).toBe('Works at a venture capital firm');
    expect($('criterion-need-must', dialog)!.getAttribute('aria-pressed')).toBe('true');
    await click($('criterion-add', dialog));
    const texts = $$('criterion-text', dialog) as HTMLInputElement[];
    expect(texts).toHaveLength(2);
    await type(texts[1]!, '  Invests at seed stage ');
    await click($$('criterion-need-nice', dialog)[1]!);
    search.runPeopleSearch.mockClear();
    await click($('criteria-save', dialog));
    expect($('criteria-dialog')).toBeNull();
    const next = search.runPeopleSearch.mock.calls[0]![1] as SearchForm;
    expect(next.criteria.map((c) => [c.text, c.need])).toEqual([
      ['Works at a venture capital firm', 'must'],
      ['Invests at seed stage', 'nice'],
    ]);
    // the filters were not touched
    expect(next.filters).toEqual(FORM.filters);
  });

  it('Criteria: removing one and leaving an empty line saves only what is written; Cancel changes nothing', async () => {
    await searchFor([own]);
    await click($('find-criteria'));
    await click($('criterion-add'));
    await click($('criterion-remove'));
    search.runPeopleSearch.mockClear();
    await click($('criteria-save'));
    expect((search.runPeopleSearch.mock.calls[0]![1] as SearchForm).criteria).toEqual([]);
    search.runPeopleSearch.mockClear();
    await click($('find-criteria'));
    await click($('criteria-cancel'));
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
  });

  it('Filters: shows what the search has, by section; add a place as nice to have and Save changes runs again', async () => {
    await searchFor([own, fresh]);
    await click($('find-filters'));
    const dialog = $('filters-dialog')!;
    expect($$('filter-titles-box-chip', dialog).map((c) => c.textContent)).toEqual(['investor', 'partner']);
    // the title groups tab holds the group the search already has
    await click($('filters-role-tab-groups', dialog));
    expect($('filter-families-investing', dialog)!.getAttribute('aria-pressed')).toBe('true');
    await click($('filter-seniority-options-vp', dialog));
    const place = $('filter-places-box-input', dialog) as HTMLInputElement;
    await type(place, 'London');
    await act(async () => {
      place.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect($$('filter-places-box-chip', dialog).map((c) => c.textContent)).toEqual(['London']);
    await click($('filter-places-need-nice', dialog));
    // another section: the keyword the search has, and who to search
    await click($('filters-section-advanced', dialog));
    expect($$('filter-keywords-box-chip', dialog).map((c) => c.textContent)).toEqual(['seed']);
    await click($('filter-reach-mine', dialog));
    search.runPeopleSearch.mockClear();
    await click($('filters-save', dialog));
    expect($('filters-dialog')).toBeNull();
    const next = search.runPeopleSearch.mock.calls[0]![1] as SearchForm;
    expect(next.filters).toEqual({
      ...FORM.filters,
      seniority: ['vp'],
      places: ['London'],
      placesNeed: 'nice',
      reach: 'mine',
    });
    expect(next.criteria).toEqual(FORM.criteria);
  });

  it('Filters: Clear empties a group, the section search narrows the list, and closing saves nothing', async () => {
    await searchFor([own]);
    await click($('find-filters'));
    await click($('filter-titles-clear'));
    expect($$('filter-titles-box-chip')).toHaveLength(0);
    await type($('filters-find') as HTMLInputElement, 'school');
    expect($('filters-section-education')).not.toBeNull();
    expect($('filters-section-role')).toBeNull();
    expect($('filter-schools')).not.toBeNull();
    search.runPeopleSearch.mockClear();
    await click($('filters-close'));
    expect($('filters-dialog')).toBeNull();
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
    // opened again, it starts from the search as it is: the cleared titles are back
    await click($('find-filters'));
    expect($$('filter-titles-box-chip')).toHaveLength(2);
  });
});

describe('Find people: adding and emails', () => {
  it('Filters: a field suggests as you type; a click picks one, Enter adds what is typed, Escape closes only the list', async () => {
    hints.suggestFilter.mockImplementation(async (_user: string, field: string, q: string) =>
      field === 'schools' && q.toLowerCase().startsWith('uc b')
        ? [{ value: 'University of California, Berkeley', sub: 'Berkeley, CA' }]
        : field === 'schools' && !q
          ? [{ value: 'Stanford University', sub: '4 people you know' }]
          : [],
    );
    await searchFor([own]);
    await click($('find-filters'));
    const dialog = $('filters-dialog')!;
    await click($('filters-section-education', dialog));
    const school = $('filter-schools-box-input', dialog) as HTMLInputElement;
    const options = () => $$('suggest-option').map((o) => o.textContent);
    const key = (k: string) =>
      act(async () => {
        school.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      });
    const settle = () => act(async () => {});
    // before a letter is typed: the common choices, to pick from
    await act(async () => school.focus());
    await settle();
    expect(options()).toEqual(['Stanford University4 people you know']);
    await type(school, 'uc berkeley');
    await settle();
    expect(hints.suggestFilter).toHaveBeenLastCalledWith('u1', 'schools', 'uc berkeley');
    // what is typed leads, then the matches
    expect(options()).toEqual(['Add "uc berkeley"', 'University of California, BerkeleyBerkeley, CA']);
    // Escape closes the list and leaves the dialog open
    await key('Escape');
    expect($('suggest-menu')).toBeNull();
    expect($('filters-dialog')).not.toBeNull();
    // a click on a suggestion adds it as a chip and empties the box
    await type(school, 'uc b');
    await settle();
    await click($$('suggest-option')[1]!);
    const chips = () => $$('filter-schools-box-chip', dialog).map((c) => c.textContent);
    expect(chips()).toEqual(['University of California, Berkeley']);
    expect(school.value).toBe('');
    // what is already chosen is not offered again
    await type(school, 'uc b');
    await settle();
    expect(options()).toEqual(['Add "uc b"']);
    // Enter adds exactly what is typed
    await key('Enter');
    expect(chips()).toEqual(['University of California, Berkeley', 'uc b']);
    // the arrows move to a suggestion and Enter picks it
    hints.suggestFilter.mockResolvedValue([{ value: 'Harvard University' }]);
    await type(school, 'harv');
    await settle();
    await key('ArrowDown');
    await key('Enter');
    expect(chips()).toEqual(['University of California, Berkeley', 'uc b', 'Harvard University']);
    search.runPeopleSearch.mockClear();
    await click($('filters-save', dialog));
    expect((search.runPeopleSearch.mock.calls[0]![1] as SearchForm).filters.schools).toEqual([
      'University of California, Berkeley',
      'uc b',
      'Harvard University',
    ]);
  });

  it('every text filter asks for suggestions for its own field', async () => {
    await searchFor([own]);
    await click($('find-filters'));
    const dialog = $('filters-dialog')!;
    const asked = async (section: string, input: string) => {
      if (section !== 'role') await click($(`filters-section-${section}`, dialog));
      hints.suggestFilter.mockClear();
      await type($(input, dialog) as HTMLInputElement, 'a');
      await act(async () => {});
      return hints.suggestFilter.mock.calls.at(-1)?.[1];
    };
    expect(await asked('role', 'filter-titles-box-input')).toBe('titles');
    expect(await asked('role', 'filter-places-box-input')).toBe('places');
    expect(await asked('companies', 'filter-current-box-input')).toBe('companies');
    expect(await asked('companies', 'filter-companies-box-input')).toBe('companies');
    expect(await asked('education', 'filter-schools-box-input')).toBe('schools');
    expect(await asked('advanced', 'filter-keywords-box-input')).toBe('keywords');
  });

  it('Save puts one person in People at To contact, says so, and the row then opens their page', async () => {
    sourcing.addSourced.mockResolvedValue({
      ok: true,
      here: Promise.resolve(true),
      people: [{ id: 'new1', displayName: 'Maya Chen', chatId: 'c' }],
    });
    await searchFor([own, fresh]);
    // LinkedIn cannot send here: the button says Save, and it adds them to To contact (nothing is sent)
    expect($('find-add')!.textContent!.trim()).toBe('Save');
    expect($('find-add')!.getAttribute('data-action')).toBe('save');
    expect($('find-add')!.title).toBe('Add them to People, under To contact. Nothing is sent');
    await click($('find-add'));
    // a save always carries its card: no flag asks the server for anything less
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1'], { soon: true });
    expect(sourcing.connectSourced).not.toHaveBeenCalled();
    const row = $$('find-result')[1]!;
    expect($('find-add', row)).toBeNull();
    expect($('find-open', row)!.textContent).toBe('Saved, open');
    expect($('find-open', row)!.getAttribute('data-state')).toBe('saved');
    expect($('find-open', row)!.getAttribute('href')).toBe('/people/new1');
    expect($('find-name', row)!.getAttribute('href')).toBe('/people/new1');
    expect($('toasts')!.textContent).toContain('Added Maya Chen to To contact.');
    // nothing says People and the pipeline are two things
    expect(document.body.textContent).not.toMatch(/Saved .* to People|Not added|People only/);
  });

  const li = (r: ResultRow, slug: string): ResultRow => ({
    ...r,
    linkedinUrl: `https://www.linkedin.com/in/${slug}`,
  });
  const sentTo = (id: string, name: string) => ({
    ok: true,
    person: { id, displayName: name, chatId: `c-${id}` },
    sent: true,
    requested: true,
  });

  it('the button says what it does: Connect when LinkedIn can send to them, Save when it cannot', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    await searchFor([
      own,
      li(fresh, 'maya-chen'),
      // no LinkedIn profile on the row: nothing to send a request to
      other,
      // already a 1st-degree connection on LinkedIn: nothing to request
      { ...li(other, 'cy-near'), key: 'r:r3', recommendationId: 'r3', name: 'Cy Near', connected: true },
    ]);
    expect(sourcing.canConnectOnLinkedIn).toHaveBeenCalledWith({ id: 'u1' });
    const rows = $$('find-result');
    // someone the student already has gets no button at all
    expect($('find-add', rows[0]!)).toBeNull();
    expect($('find-add', rows[1]!)!.textContent!.trim()).toBe('Connect');
    expect($('find-add', rows[1]!)!.getAttribute('data-action')).toBe('connect');
    expect($('find-add', rows[2]!)!.textContent!.trim()).toBe('Save');
    expect($('find-add', rows[3]!)!.textContent!.trim()).toBe('Save');
    expect($('find-add', rows[3]!)!.getAttribute('data-action')).toBe('save');
  });

  it('LinkedIn not connected, paused or signed out: every button is Save', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(false);
    await searchFor([li(fresh, 'maya-chen'), li(other, 'leo-grant')]);
    expect($$('find-add').map((b) => b.textContent!.trim())).toEqual(['Save', 'Save']);
  });

  /** Connect opens the composer by the row: both boxes filled in, nothing sent until Send request. */
  async function openComposer(row: ParentNode = document.body) {
    await click($('find-add', row));
    await until(
      () => !!$('connect-send') && !($('connect-send') as HTMLButtonElement).disabled,
      'the composer, filled in',
    );
  }
  async function setBox(el: HTMLElement | null, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
      el!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  /** Both boxes cleared: a bare request, which the server saves and sends in one call. */
  async function sendBare() {
    await setBox($('connect-note'), '');
    await setBox($('connect-follow-up'), '');
    await click($('connect-send'));
  }

  it('Connect opens the composer by the row, both boxes filled in, and sends nothing until Send request', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    await searchFor([own, li(fresh, 'maya-chen')]);
    await openComposer($$('find-result')[1]!);
    const panel = $('connect-composer')!;
    expect(panel.getAttribute('data-mode')).toBe('popover');
    expect(panel.textContent).toContain('Connect with Maya');
    const note = ($('connect-note') as HTMLTextAreaElement).value;
    expect(note).toContain('Maya');
    expect(note.length).toBeGreaterThan(0);
    expect(note.length).toBeLessThanOrEqual(200);
    expect(($('connect-follow-up') as HTMLTextAreaElement).value).toContain('Maya');
    expect($('connect-send')!.textContent).toBe('Send request');
    // nothing went and nothing was saved by opening it
    expect(sourcing.connectSourced).not.toHaveBeenCalled();
    expect(sourcing.addSourced).not.toHaveBeenCalled();
    // Escape closes it, still with nothing sent
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect($('connect-composer')).toBeNull();
    expect(sourcing.connectSourced).not.toHaveBeenCalled();
    expect(sourcing.addSourced).not.toHaveBeenCalled();
    expect($('find-add', $$('find-result')[1]!)!.textContent!.trim()).toBe('Connect');
  });

  it('Send request with both boxes empty sends one bare request and saves them: the row reads "Request sent, open"', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    sourcing.connectSourced.mockResolvedValue(sentTo('new1', 'Maya Chen'));
    await searchFor([own, li(fresh, 'maya-chen')]);
    await openComposer($$('find-result')[1]!);
    await sendBare();
    expect(sourcing.connectSourced).toHaveBeenCalledTimes(1);
    expect(sourcing.connectSourced).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }), 'r1');
    // Connect is its own call: nothing is saved a second time through Save
    expect(sourcing.addSourced).not.toHaveBeenCalled();
    expect($('connect-composer')).toBeNull();
    const row = $$('find-result')[1]!;
    expect($('find-add', row)).toBeNull();
    expect($('find-open', row)!.textContent).toBe('Request sent, open');
    expect($('find-open', row)!.getAttribute('data-state')).toBe('requested');
    expect($('find-open', row)!.getAttribute('href')).toBe('/people/new1');
    expect($('find-name', row)!.getAttribute('href')).toBe('/people/new1');
    expect($('toasts')!.textContent).toContain('Request sent to Maya.');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('two fast clicks on Connect open one composer, and two fast presses of Send request send one call', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    let finish: (v: unknown) => void = () => {};
    sourcing.connectSourced.mockReturnValue(new Promise((res) => (finish = res)));
    await searchFor([li(fresh, 'maya-chen')]);
    const button = $('find-add')!;
    await act(async () => {
      button.click();
      button.click();
    });
    await until(
      () => !!$('connect-send') && !($('connect-send') as HTMLButtonElement).disabled,
      'the composer',
    );
    expect($$('connect-composer')).toHaveLength(1);
    await setBox($('connect-note'), '');
    await setBox($('connect-follow-up'), '');
    const send = $('connect-send')!;
    // both presses land before the screen has redrawn: the first closes the composer and says it went at once
    await act(async () => {
      send.click();
      send.click();
    });
    expect(sourcing.connectSourced).toHaveBeenCalledTimes(1);
    expect($('connect-composer')).toBeNull();
    expect($('toasts')!.textContent).toContain('Request sent to Maya.');
    await act(async () => finish(sentTo('new1', 'Maya Chen')));
    await until(() => $('find-open')?.textContent === 'Request sent, open', 'the row');
    expect(sourcing.connectSourced).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['weekly_limit', "LinkedIn's weekly limit on connection requests is reached. Saved to People instead."],
    ['profile_not_found', 'LinkedIn could not find their profile. Saved to People instead.'],
    ['linkedin_not_active', 'LinkedIn is paused because you were away. Saved to People instead.'],
  ])(
    'LinkedIn refuses (%s): a toast says why in its own words and the row falls back to saved',
    async (code, reason) => {
      sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
      sourcing.connectSourced.mockResolvedValue({
        ok: true,
        person: { id: 'new1', displayName: 'Maya Chen', chatId: 'c' },
        sent: false,
        requested: false,
        code,
        reason,
      });
      await searchFor([li(fresh, 'maya-chen')]);
      await openComposer();
      await sendBare();
      // the composer closed at once; the refusal comes behind, exactly as the server said it
      expect($('connect-composer')).toBeNull();
      await until(() => !!$('toasts')?.textContent?.includes(reason), 'the refusal');
      expect($('toasts')!.textContent).toContain(`The request to Maya did not go. ${reason}`);
      const row = $$('find-result')[0]!;
      await until(() => $('find-open', row)?.textContent === 'Saved, open', 'the row saved');
      // saved, never shown as a request that went
      expect($('find-open', row)!.textContent).toBe('Saved, open');
      expect($('find-open', row)!.getAttribute('data-state')).toBe('saved');
      expect($('find-open', row)!.getAttribute('href')).toBe('/people/new1');
      // no button is left on the row to press a second time
      expect($('find-add', row)).toBeNull();
      expect(sourcing.connectSourced).toHaveBeenCalledTimes(1);
    },
  );

  it('a request already out is not sent again: the row reads "Request sent, open"', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    sourcing.connectSourced.mockResolvedValue({
      ok: true,
      person: { id: 'new1', displayName: 'Maya Chen', chatId: 'c' },
      sent: false,
      requested: true,
      code: 'already_requested',
      reason: 'You already sent them a connection request. Saved to People.',
    });
    await searchFor([li(fresh, 'maya-chen')]);
    await openComposer();
    await sendBare();
    await until(() => $('find-open')?.textContent === 'Request sent, open', 'the row');
    expect($('toasts')!.textContent).toContain('Request sent to Maya.');
  });

  it('Connect that could not reach Orbit says why, and the row keeps its Connect for one more try', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    sourcing.connectSourced.mockResolvedValue({
      ok: false,
      message: 'Orbit could not be reached. Try again.',
    });
    await searchFor([li(fresh, 'maya-chen')]);
    await openComposer();
    await sendBare();
    await until(
      () => !!$('toasts')?.textContent?.includes('Orbit could not be reached. Try again.'),
      'the reason',
    );
    expect($('find-add')!.textContent!.trim()).toBe('Connect');
    expect($('find-open')).toBeNull();
  });

  it('someone the student already has with a request still waiting says "Request sent", with no button', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    sourcing.requestsWaiting.mockResolvedValue(new Set(['p1']));
    await searchFor([own, { ...own, key: 'p:p2', personId: 'p2', name: 'Bo Own' }]);
    expect(sourcing.requestsWaiting).toHaveBeenCalledWith(['p1', 'p2']);
    const rows = $$('find-result');
    expect($('find-requested', rows[0]!)!.textContent).toBe('Request sent');
    expect($('find-add', rows[0]!)).toBeNull();
    // a connection, or someone never asked, shows nothing there
    expect($('find-requested', rows[1]!)).toBeNull();
    expect($('find-add', rows[1]!)).toBeNull();
  });

  it('Add to To contact from the menu only ever saves, even when Connect is on the rows', async () => {
    sourcing.canConnectOnLinkedIn.mockResolvedValue(true);
    sourcing.addSourced.mockResolvedValue({
      ok: true,
      here: Promise.resolve(true),
      people: [
        { id: 'n1', displayName: 'Maya Chen', chatId: 'c1' },
        { id: 'n2', displayName: 'Leo Grant', chatId: 'c2' },
      ],
    });
    await searchFor([li(fresh, 'maya-chen'), li(other, 'leo-grant')]);
    expect($$('find-add').map((b) => b.textContent!.trim())).toEqual(['Connect', 'Connect']);
    await click($('find-pick-all'));
    await click($('find-act'));
    await click($('find-act-pipeline'));
    await until(() => sourcing.addSourced.mock.calls.length > 0, 'the save');
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1', 'r2']);
    expect(sourcing.connectSourced).not.toHaveBeenCalled();
    await until(() => $$('find-open').length === 2, 'the saved rows');
    expect($$('find-open').map((a) => a.textContent)).toEqual(['Saved, open', 'Saved, open']);
    expect($('toasts')!.textContent).toContain('Added 2 people to To contact.');
  });

  it('picking everyone and Add to To contact saves the new ones in one go, each row to its own person', async () => {
    sourcing.addSourced.mockResolvedValue({
      ok: true,
      here: Promise.resolve(true),
      people: [
        { id: 'n1', displayName: 'Maya Chen', chatId: 'c1' },
        { id: 'n2', displayName: 'Leo Grant', chatId: 'c2' },
      ],
    });
    await searchFor([own, fresh, other]);
    // nothing picked: no menu at all
    expect($('find-act')).toBeNull();
    await click($('find-pick-all'));
    await click($('find-act'));
    // no Save to People beside it: saving is the add to To contact
    expect($('find-add-picked')).toBeNull();
    await click($('find-act-pipeline'));
    await until(() => sourcing.addSourced.mock.calls.length > 0, 'the save');
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1', 'r2']);
    await until(() => $$('find-open').length === 2, 'the saved rows');
    expect($$('find-open').map((a) => a.getAttribute('href'))).toEqual(['/people/n1', '/people/n2']);
  });

  it('nobody starts picked, whoever they are; any row can be picked and the count says how many', async () => {
    await searchFor([own, { ...own, key: 'p:p2', personId: 'p2', name: 'Bo Own', companyId: 'o1' }, fresh]);
    expect($$('find-pick').map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false]);
    expect(($('find-pick-all') as HTMLInputElement).checked).toBe(false);
    expect($('find-act')).toBeNull();
    // nothing in the first column looks like a tick until the student makes one
    expect($$('find-result').every((r) => r.querySelector('td svg.lucide-check') === null)).toBe(true);
    expect($('find-company', $$('find-result')[1]!)!.getAttribute('href')).toBe('/companies/o1');
    await click($$('find-pick')[0]!);
    expect($$('find-pick').map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, false]);
    // one button and no count or Clear beside it
    expect($('find-act')!.textContent).toBe('Act on 1');
    expect($('find-picked')).toBeNull();
    expect($('find-pick-clear')).toBeNull();
    // someone already in Orbit is never offered Save, picked or not
    await click($('find-act'));
    expect($('find-add-picked')).toBeNull();
    // the first Escape closes the menu only; the next clears the picks
    const pressEscape = () =>
      act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
    await pressEscape();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect($$('find-pick').map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, false]);
    (document.activeElement as HTMLElement | null)?.blur();
    await pressEscape();
    expect($$('find-pick').map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false]);
    expect($('find-act')).toBeNull();
    // Escape also clears from the circle just ticked, which keeps the focus after the click (it is not a text box)
    await click($$('find-pick')[1]!);
    $$('find-pick')[1]!.focus();
    await pressEscape();
    expect($$('find-pick').map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false]);
    // unticking clears one as well
    await click($$('find-pick')[2]!);
    await click($$('find-pick')[2]!);
    expect($('find-act')).toBeNull();
  });

  it('Shift-click picks everyone from the last row clicked to this one, and unpicks a range the same way', async () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map(
      (k): ResultRow => ({ ...own, key: `p:${k}`, personId: k, name: `Person ${k.toUpperCase()}` }),
    );
    await searchFor(five);
    const picks = () => $$('find-pick').map((b) => (b as HTMLInputElement).checked);
    const shiftClick = (el: Element) =>
      act(async () => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
      });
    await click($$('find-pick')[1]!);
    await shiftClick($$('find-pick')[3]!);
    expect(picks()).toEqual([false, true, true, true, false]);
    expect($('find-act')!.textContent).toBe('Act on 3');
    // upward works too, from the row last clicked
    await shiftClick($$('find-pick')[0]!);
    expect(picks()).toEqual([true, true, true, true, false]);
    // a Shift-click on a picked row unpicks the range back to the last one clicked, that one included
    await click($$('find-pick')[4]!);
    await shiftClick($$('find-pick')[2]!);
    expect(picks()).toEqual([true, true, false, false, false]);
    // the box in the header picks everyone, then no one
    await click($('find-pick-all'));
    expect(picks()).toEqual([true, true, true, true, true]);
    await click($('find-pick-all'));
    expect(picks()).toEqual([false, false, false, false, false]);
  });

  it('Message on LinkedIn: those on LinkedIn are saved first and go to Send to many for review; nothing is sent', async () => {
    batch.linkedInBatchReady.mockResolvedValue(true);
    sourcing.addSourced.mockResolvedValue({
      ok: true,
      here: Promise.resolve(true),
      people: [{ id: 'n1', displayName: 'Maya Chen' }],
    });
    batch.createBatch.mockImplementation(async (_u: unknown, personIds: string[]) => {
      const b = { id: 'b7', userId: 'u1', name: 'x', createdAt: '', personIds, draftIds: [], pace: 'steady' };
      await db.batches.put(b as never);
      return b;
    });
    await searchFor([own, li(fresh, 'maya-chen'), other]);
    await click($('find-pick-all'));
    expect($('find-act')!.textContent).toBe('Act on 3');
    await click($('find-act'));
    // Leo is not on LinkedIn: the menu says how many it takes
    expect($('find-write-picked')!.textContent).toBe('Message on LinkedIn2 of 3');
    await click($('find-write-picked'));
    // on the way to writing to them, each keeps the chat the send page works from
    await until(() => sourcing.addSourced.mock.calls.length > 0, 'the save');
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1']);
    // Send to many opens at once with the people the student has; Maya joins it once she is saved
    expect(batch.createBatch).toHaveBeenCalledWith({ id: 'u1', school: 'Berkeley' }, ['p1']);
    expect($('where')!.textContent).toBe('/send?batch=b7&via=linkedin');
    await until(async () => (await db.batches.get('b7'))?.personIds.includes('n1') ?? false, 'Maya joins');
    expect((await db.batches.get('b7'))!.personIds).toEqual(['p1', 'n1']);
    // nothing went anywhere: no connection request, no message
    expect(sourcing.connectSourced).not.toHaveBeenCalled();
  });

  it('Message on LinkedIn is greyed with the reason while LinkedIn cannot send', async () => {
    await searchFor([own]);
    await click($$('find-pick')[0]!);
    await click($('find-act'));
    const item = $('find-write-picked') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.textContent).toBe('Message on LinkedInNot connected');
    expect(item.title).toBe('Connect LinkedIn in Settings to send from Orbit');
  });

  it('Email: says how many can be emailed, looks up a missing address, and opens Send to many by email', async () => {
    sourcing.addSourced.mockResolvedValue({
      ok: true,
      here: Promise.resolve(true),
      people: [{ id: 'n1', displayName: 'Maya Chen' }],
    });
    sourcing.findEmail.mockResolvedValue({ ok: true, value: { email: 'ana@accel.com' } });
    batch.createBatch.mockResolvedValue({ id: 'b8' });
    // Ana has no address yet but one can be looked up; Maya's is looked up as she is saved; Leo's was not found
    await searchFor([own, fresh, { ...other, emailStatus: 'not found' }]);
    await click($('find-pick-all'));
    await click($('find-act'));
    // nobody has an address yet: two can be looked up, and the menu says so
    expect($('find-email-picked')!.textContent).toBe('Email2 to look up');
    await click($('find-email-picked'));
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1']);
    expect(sourcing.findEmail).toHaveBeenCalledWith({ id: 'u1' }, { personId: 'p1' });
    // the lookups never hold the page: it opens with the people the student has, before any address is back
    expect(batch.createBatch).toHaveBeenCalledWith({ id: 'u1', school: 'Berkeley' }, ['p1']);
    expect($('where')!.textContent).toBe('/send?batch=b8&via=email');
  });

  it('Write to the picked says so when a new person could not be added, and they do not join', async () => {
    batch.linkedInBatchReady.mockResolvedValue(true);
    batch.createBatch.mockResolvedValue({ id: 'b9' });
    sourcing.addSourced.mockResolvedValue({ ok: false, message: 'Orbit could not add them just now.' });
    await searchFor([li(fresh, 'maya-chen')]);
    await click($$('find-pick')[0]!);
    await click($('find-act'));
    await click($('find-write-picked'));
    await until(() => /Could not save/.test($('toasts')?.textContent ?? ''), 'the failure');
    expect($('toasts')!.textContent).toContain(
      'Could not save Maya Chen, so Orbit cannot write to them yet.',
    );
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Orbit could not add them just now.');
    expect(batch.createBatch).toHaveBeenCalledWith({ id: 'u1', school: 'Berkeley' }, []);
  });

  describe('the pick menu', () => {
    const person = (id: string, name: string) => ({
      id,
      userId: 'u1',
      displayName: name,
      firstName: name.split(' ')[0],
      nameNormalized: name.toLowerCase(),
      emails: [],
      tieScore: 40,
      relationshipType: 'unknown' as const,
      strength: 0.4,
      interactionCount: 0,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: '2026-11-20T12:00:00.000Z',
      updatedAt: '2026-11-20T12:00:00.000Z',
    });
    beforeEach(async () => {
      await Promise.all([db.people.clear(), db.chats.clear(), db.stageEvents.clear()]);
    });
    afterEach(async () => {
      await Promise.all([db.people.clear(), db.chats.clear(), db.stageEvents.clear()]);
    });

    it('lists every action, with counts only where they differ, and one calm button in the bar', async () => {
      batch.linkedInBatchReady.mockResolvedValue(true);
      await searchFor([li(own, 'ana'), li(fresh, 'maya-chen'), other]);
      await click($('find-pick-all'));
      // one button in the bar, with no count or Clear beside it
      expect($('find-act')!.textContent).toBe('Act on 3');
      expect($('find-picked')).toBeNull();
      expect($('find-write-picked')).toBeNull();
      expect($('find-add-picked')).toBeNull();
      expect($('find-download')).toBeNull();
      await click($('find-act'));
      const items = [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
      expect(items).toEqual([
        'Add to To contact',
        'Message on LinkedIn2 of 3',
        'Email3 to look up',
        'Export CSV',
      ]);
      // no warm-ups here: Orbit does not run them for this student
      expect($('find-act-warmup')).toBeNull();
      for (const t of items) expect(t).not.toMatch(/[—–!]/);
    });

    it('Add to To contact: someone new is saved with a card, the rest get one, those on it already are skipped and said, and Undo takes it back', async () => {
      await db.people.bulkPut([person('p1', 'Ana Own'), person('p2', 'Bo Own')] as never);
      await db.chats.put({
        id: 'c_p2',
        userId: 'u1',
        personId: 'p2',
        stage: 'identified',
        stageEnteredAt: '2026-11-20T12:00:00.000Z',
        source: 'manual',
        goalTags: [],
        outreachChannel: 'gmail',
        bumpCount: 0,
        priority: 2,
        createdAt: '2026-11-20T12:00:00.000Z',
        updatedAt: '2026-11-20T12:00:00.000Z',
      } as never);
      sourcing.addSourced.mockResolvedValue({
        ok: true,
        here: Promise.resolve(true),
        people: [{ id: 'n1', displayName: 'Maya Chen', chatId: 'c_n1' }],
      });
      await searchFor([own, { ...own, key: 'p:p2', personId: 'p2', name: 'Bo Own' }, fresh]);
      await click($('find-pick-all'));
      await click($('find-act'));
      // Bo is on the pipeline already
      await until(() => $('find-act-pipeline')!.textContent === 'Add to To contact2 of 3', 'the count');
      await click($('find-act-pipeline'));
      // the toast answers at once; the saves and cards follow
      await until(() => /Added/.test($('toasts')!.textContent ?? ''), 'the toast');
      await until(async () => (await db.chats.where('personId').equals('p1').count()) > 0, 'the cards');
      expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1']);
      const ana = await db.chats.where('personId').equals('p1').toArray();
      expect(ana.map((c) => c.stage)).toEqual(['identified']);
      expect(await db.chats.where('personId').equals('p2').count()).toBe(1);
      const toast = $('toasts')!;
      expect(toast.textContent).toContain('Added 2 people to To contact. 1 was on your pipeline already.');
      await click([...toast.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!);
      await until(() => /Taken out/.test($('toasts')!.textContent ?? ''), 'the undo');
      expect(await db.chats.where('personId').equals('p1').count()).toBe(0);
      // the card Bo had is left as it was
      expect(await db.chats.where('personId').equals('p2').count()).toBe(1);
      expect($('toasts')!.textContent).toContain('Taken out of To contact.');
      expect(sourcing.connectSourced).not.toHaveBeenCalled();
    });

    it('Add to To contact with everyone on the pipeline already says so and changes nothing', async () => {
      await db.people.put(person('p1', 'Ana Own') as never);
      await db.chats.put({
        id: 'c_p1',
        userId: 'u1',
        personId: 'p1',
        stage: 'reached_out',
        createdAt: '2026-11-20T12:00:00.000Z',
        updatedAt: '2026-11-20T12:00:00.000Z',
      } as never);
      await searchFor([own]);
      await click($$('find-pick')[0]!);
      await click($('find-act'));
      await until(() => ($('find-act-pipeline') as HTMLButtonElement).disabled, 'the card read');
      expect($('find-act-pipeline')!.textContent).toBe('Add to To contactOn it');
    });

    it('Save says it added them to To contact, and Undo takes the person and the card back', async () => {
      await db.people.put(person('n1', 'Maya Chen') as never);
      await db.chats.put({
        id: 'c_n1',
        userId: 'u1',
        personId: 'n1',
        stage: 'identified',
        stageEnteredAt: '2026-11-20T12:00:00.000Z',
        source: 'recommendation',
        goalTags: [],
        outreachChannel: 'linkedin',
        bumpCount: 0,
        priority: 2,
        createdAt: '2026-11-20T12:00:00.000Z',
        updatedAt: '2026-11-20T12:00:00.000Z',
      } as never);
      sourcing.addSourced.mockResolvedValue({
        ok: true,
        here: Promise.resolve(true),
        people: [{ id: 'n1', displayName: 'Maya Chen', chatId: 'c_n1' }],
      });
      await searchFor([own, fresh]);
      await click($('find-add', $$('find-result')[1]!));
      await until(() => !!$('find-open', $$('find-result')[1]!), 'the saved row');
      expect($('find-open', $$('find-result')[1]!)!.textContent).toBe('Saved, open');
      const toast = $('toasts')!;
      expect(toast.textContent).toContain('Added Maya Chen to To contact.');
      expect(toast.textContent).not.toMatch(/Not added|People only/);
      await click([...toast.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!);
      await until(() => /Undone/.test($('toasts')!.textContent ?? ''), 'the undo');
      // the row reads as before, Maya is out of People again, and her card is gone
      expect($('find-add', $$('find-result')[1]!)).not.toBeNull();
      expect((await db.people.get('n1'))?.hiddenAt).toBeTruthy();
      expect(await db.chats.get('c_n1')).toBeUndefined();
      expect($('toasts')!.textContent).toContain('Undone. Maya Chen is out of To contact.');
    });

    it('Export CSV downloads only the picked, and sends nothing', async () => {
      const made: Blob[] = [];
      const create = vi.fn((b: Blob) => {
        made.push(b);
        return 'blob:find';
      });
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
      const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      await searchFor([own, fresh, other]);
      await click($$('find-pick')[1]!);
      await click($('find-act'));
      await click($('find-download'));
      expect(create).toHaveBeenCalledTimes(1);
      const csv = await new Promise<string>((done) => {
        const read = new FileReader();
        read.onload = () => done(String(read.result));
        read.readAsText(made[0]!);
      });
      expect(csv).toContain('Maya Chen');
      expect(csv).not.toContain('Ana Own');
      expect(csv).not.toContain('Leo Grant');
      expect(clicked).toHaveBeenCalled();
      expect(sourcing.addSourced).not.toHaveBeenCalled();
      clicked.mockRestore();
    });

    it('Warm up shows only when Orbit runs warm-ups, and one press starts one per person on LinkedIn', async () => {
      warm.autoWarmUpMode.mockResolvedValue('server');
      warm.goAutoWarmUp.mockResolvedValue({ ok: true, run: {}, chat: {} });
      await searchFor([li(own, 'ana'), fresh]);
      await click($('find-pick-all'));
      await click($('find-act'));
      expect($('find-act-warmup')!.textContent).toBe('Warm up1 of 2');
      await click($('find-act-warmup'));
      await until(() => /Warming up/.test($('toasts')!.textContent ?? ''), 'the warm-up');
      // the one press: no plan to read first and nothing to approve, and it is the start that carries the request
      expect(warm.goAutoWarmUp).toHaveBeenCalledTimes(1);
      expect(warm.goAutoWarmUp.mock.calls[0]![1]).toBe('p1');
      expect($('toasts')!.textContent).toContain('Warming up Ana Own.');
      // the owner's rule changed: the warm-up the student started now ends with its connection request, and says so
      expect($('toasts')!.textContent).toContain('then sends the connection request. Two days at most.');
      expect($('toasts')!.textContent).not.toMatch(/comment/i);
      // Maya is not on LinkedIn here, so she is not saved for it
      expect(sourcing.addSourced).not.toHaveBeenCalled();
    });
  });

  it('a failed add says why and leaves the row as it was', async () => {
    sourcing.addSourced.mockResolvedValue({ ok: false, message: 'Orbit could not add them just now.' });
    await searchFor([fresh]);
    await click($('find-add'));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Orbit could not add them just now.');
    expect($('find-add')).not.toBeNull();
  });

  it('an address is looked up only on the tap; found, they are saved and the draft to them opens over the table', async () => {
    sourcing.findEmail.mockResolvedValue({
      ok: true,
      value: { email: 'maya@seedfund.vc', emailConfidence: 'verified', emailStatus: 'found' },
    });
    sourcing.addSourced.mockResolvedValue({ ok: true, here: Promise.resolve(true), people: [{ id: 'p77' }] });
    mail.emailDraftFor.mockResolvedValue({ kind: 'draft', draft: { id: 'd1' }, reopened: false });
    await searchFor([fresh]);
    expect(sourcing.findEmail).not.toHaveBeenCalled();
    expect($('find-email-lookup')!.getAttribute('title')).toBe('Find their email and write to them');
    await click($('find-email-lookup'));
    await until(() => !!$('draft-panel'), 'the draft to open');
    expect(sourcing.findEmail).toHaveBeenCalledWith({ id: 'u1' }, { recommendationId: 'r1' });
    expect($('find-email-lookup')).toBeNull();
    // the mark is a button that opens the draft in Orbit, no longer a mailto link that opened the computer's mail app
    const mark = $('find-email')!;
    expect(mark.tagName).toBe('BUTTON');
    expect(mark.getAttribute('href')).toBeNull();
    expect(mark.getAttribute('title')).toBe('Write to maya@seedfund.vc');
    expect(document.body.querySelector('a[href^="mailto:"]')).toBeNull();
    // a draft is written to a person: someone new is saved on the way, with no "saved" toast of its own
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r1']);
    expect(mail.emailDraftFor).toHaveBeenCalledTimes(1);
    expect(mail.emailDraftFor.mock.calls[0]!.slice(0, 2)).toEqual([{ id: 'u1', school: 'Berkeley' }, 'p77']);
    expect($('draft-panel')!.dataset.draft).toBe('d1');
    // closing the panel leaves the table as it was
    await click($('draft-panel-close'));
    expect($('draft-panel')).toBeNull();
    expect($$('find-result')).toHaveLength(1);
  });

  it('someone already in Orbit with no address has the greyed logo too; a click looks theirs up and opens the draft', async () => {
    sourcing.findEmail.mockResolvedValue({
      ok: true,
      value: { email: 'ana@accel.com', emailConfidence: 'pattern', emailStatus: 'found' },
    });
    mail.emailDraftFor.mockResolvedValue({ kind: 'draft', draft: { id: 'd2' }, reopened: false });
    await searchFor([own]);
    const lookup = $('find-email-lookup')!;
    expect(lookup.getAttribute('title')).toBe('Find their email and write to them');
    expect(lookup.querySelector('svg')!.getAttribute('class')).toContain('grayscale');
    await click(lookup);
    await until(() => !!$('draft-panel'), 'the draft to open');
    expect(sourcing.findEmail).toHaveBeenCalledWith({ id: 'u1' }, { personId: 'p1' });
    // found: the logo in colour, a button that writes to them
    expect($('find-email')!.tagName).toBe('BUTTON');
    expect($('find-email')!.getAttribute('title')).toBe(
      "Write to ana@accel.com (the company's usual pattern)",
    );
    expect($('find-email')!.querySelector('svg')!.getAttribute('class')).not.toContain('grayscale');
    // they are in People already: nobody is saved again
    expect(sourcing.addSourced).not.toHaveBeenCalled();
    expect(mail.emailDraftFor.mock.calls[0]![1]).toBe('p1');
    expect($('draft-panel')!.dataset.draft).toBe('d2');
  });

  it('a miss says no email was found and opens nothing; someone with an address needs no lookup', async () => {
    sourcing.findEmail.mockResolvedValue({ ok: true, value: { emailStatus: 'not found' } });
    sourcing.addSourced.mockResolvedValue({ ok: true, here: Promise.resolve(true), people: [{ id: 'p88' }] });
    mail.emailDraftFor.mockResolvedValue({ kind: 'draft', draft: { id: 'd3' }, reopened: true });
    await searchFor([
      fresh,
      { ...other, email: 'leo@fund.vc', emailConfidence: 'guess', emailStatus: undefined },
    ]);
    expect($$('find-email-lookup')).toHaveLength(1);
    expect($('find-email')!.getAttribute('title')).toBe('Write to leo@fund.vc (a guess, not confirmed)');
    await click($('find-email-lookup'));
    await until(() => !!$('find-email-none'), 'the miss to show');
    // still the greyed logo, and a click looks again
    expect($('find-email-none')!.getAttribute('aria-label')).toBe(
      'No email found for Maya Chen yet. Look again',
    );
    expect($('find-email-none')!.querySelector('svg')!.getAttribute('class')).toContain('grayscale');
    // the miss is said, nobody is saved, and no draft opens
    expect($('toasts')!.textContent).toContain('No email found for Maya Chen yet.');
    expect(sourcing.addSourced).not.toHaveBeenCalled();
    expect(mail.emailDraftFor).not.toHaveBeenCalled();
    expect($('draft-panel')).toBeNull();
    await click($('find-email-none'));
    await until(() => sourcing.findEmail.mock.calls.length === 2, 'the second lookup');
    // the one with an address: the draft opens, and nothing is looked up
    await click($('find-email'));
    await until(() => !!$('draft-panel'), 'the draft to open');
    expect(sourcing.findEmail).toHaveBeenCalledTimes(2);
    expect(sourcing.addSourced).toHaveBeenCalledWith({ id: 'u1' }, ['r2']);
    expect(mail.emailDraftFor.mock.calls[0]![1]).toBe('p88');
    expect($('draft-panel')!.dataset.draft).toBe('d3');
  });

  it('two fast presses on the mail mark write one draft, and the rest of the table stays in use meanwhile', async () => {
    let done: (v: unknown) => void = () => {};
    mail.emailDraftFor.mockReturnValue(new Promise((res) => (done = res)));
    await searchFor([{ ...own, email: 'ana@accel.com', emailStatus: undefined }, fresh]);
    await click($('find-email'));
    await click($('find-email'));
    expect(mail.emailDraftFor).toHaveBeenCalledTimes(1);
    // only that mark waits: it spins, and the other rows can still be picked
    expect($('find-email')!.hasAttribute('disabled')).toBe(true);
    await click($('find-pick', $$('find-result')[1]!));
    expect($('find-act')!.textContent).toBe('Act on 1');
    await act(async () => done({ kind: 'draft', draft: { id: 'd4' }, reopened: false }));
    await until(() => !!$('draft-panel'), 'the draft to open');
    expect($('find-email')!.hasAttribute('disabled')).toBe(false);
  });

  it('an email that could not be started says so, and nothing opens', async () => {
    mail.emailDraftFor.mockResolvedValue({ kind: 'no_way_to_reach' });
    await searchFor([{ ...own, email: 'ana@accel.com', emailStatus: undefined }]);
    await click($('find-email'));
    await until(() => !!$('toasts')?.textContent, 'the toast');
    expect($('toasts')!.textContent).toContain('Orbit could not start an email to Ana Own.');
    expect($('draft-panel')).toBeNull();
  });
});

describe('Find people: under the table, and while it loads', () => {
  const READ =
    'Orbit has read 0 of 3 people who pass the filters against "woman name" so far. Search again to read more.';

  it('how far the reading got is never said; "Show more" reads on with the same search and keeps the picks', async () => {
    await searchFor([own, fresh], { notes: [READ, 'Not searched yet: Apollo.'], unread: 3 });
    // the line is gone, and what else there is to say stays
    expect(document.body.textContent).not.toContain('Orbit has read');
    expect(document.body.textContent).not.toContain('Search again to read more');
    expect($('find-quiet')!.textContent).toBe('Not searched yet: Apollo.');
    expect($('find-more')!.textContent).toBe('Show more');
    await click($('find-pick', $$('find-result')[1]!));
    expect($('find-act')!.textContent).toBe('Act on 1');

    search.runPeopleSearch.mockResolvedValue(result([own, fresh, other]));
    await click($('find-more'));
    await until(() => $$('find-result').length === 3, 'the longer list');
    // the same filters and criteria, searched again: that is what reads more of them
    expect(search.runPeopleSearch).toHaveBeenCalledTimes(2);
    expect(search.runPeopleSearch.mock.calls[1]![1]).toEqual(search.runPeopleSearch.mock.calls[0]![1]);
    expect(search.interpretAsk).toHaveBeenCalledTimes(1);
    expect($('find-act')!.textContent).toBe('Act on 1');
    // everyone has been read now: the button goes
    expect($('find-more')).toBeNull();
  });

  it('a table kept in an older chat still has the line in its notes: it is not shown, and the button is', async () => {
    const seed = { query: 'seed investors', result: result([own, fresh], { notes: [READ] }) };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <FindPeople userId="u1" storeKey="chat-find:tool-old" seed={seed} embedded />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    expect($$('find-result')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('Orbit has read');
    expect($('find-quiet')!.textContent).toBe('');
    expect($('find-more')!.textContent).toBe('Show more');
  });

  it('nobody found and only the reading line to say: the empty state keeps its own words', async () => {
    await searchFor([], { notes: [READ] });
    expect($('find-empty')!.textContent).toContain('No one found yet');
    expect(document.body.textContent).not.toContain('Orbit has read');
  });

  it('the first search shows the comet beside its words; a search over rows keeps them, dimmed, under a comet', async () => {
    let finish: (r: PeopleSearchResult) => void = () => {};
    search.runPeopleSearch.mockReturnValue(new Promise<PeopleSearchResult>((res) => (finish = res)));
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <FindPeople userId="u1" />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    await type($('find-query') as HTMLInputElement, 'seed investors');
    await click($('find-search'));
    // nothing to show yet: the words, with the comet, where the table will be
    expect($('find-busy')!.tagName).toBe('P');
    expect($('find-busy')!.textContent).toBe('Searching your network and beyond…');
    expect($('find-comet', $('find-busy')!)!.tagName.toLowerCase()).toBe('svg');
    await act(async () => finish(result([own, fresh], { unread: 2 })));
    expect($('find-busy')).toBeNull();
    expect($('find-count')!.textContent).toBe('2 matches');

    // searching again over rows: they stay, the count's place says so, and nothing is put above the table
    search.runPeopleSearch.mockReturnValue(new Promise<PeopleSearchResult>((res) => (finish = res)));
    await click($('find-more'));
    expect($$('find-result')).toHaveLength(2);
    const busy = $('find-busy')!;
    expect(busy.textContent).toBe('Searching…');
    expect(busy.closest('[data-testid="find-tools"]')).not.toBeNull();
    expect($('find-comet', busy)).not.toBeNull();
    expect($('find-count')).toBeNull();
    expect($('find-results')!.parentElement!.className).toContain('opacity-70');
    expect($('find-more')).toBeNull();
    await act(async () => finish(result([own, fresh, other])));
    expect($('find-busy')).toBeNull();
    expect($('find-results')!.parentElement!.className).not.toContain('opacity-70');
    expect($('find-count')!.textContent).toBe('3 matches');
  });
});

describe('Find people: who the student has talked to (plan 48)', () => {
  const asked: SearchForm = { ...FORM, filters: { ...FORM.filters, contact: 'not_talked' } };
  const untouched: ResultRow = {
    ...own,
    key: 'p:p2',
    personId: 'p2',
    name: 'Omar Quiet',
    contact: 'No direct contact found',
  };
  const open = (over: Partial<PeopleSearchResult> = {}, rows = [own, fresh, untouched]) =>
    searchFor(rows, { form: asked, ...over });

  it('a chip says the filter, and what Orbit has with each of the student’s own people is under their name', async () => {
    await open();
    expect($('find-contact-chip')!.textContent).toBe('Haven’t talked to');
    const table = $('find-results')!;
    expect($$('find-name', table).map((n) => n.textContent)).toEqual(['Ana Own', 'Maya Chen', 'Omar Quiet']);
    expect($('find-contact', table)!.textContent).toBe('No direct contact found');
  });

  it('picking everyone picks every row', async () => {
    await open();
    await click($('find-pick-all'));
    expect($('find-act')!.textContent).toContain('3');
  });

  it('says how many were left out for a message either way, and one press lists everyone', async () => {
    await open({ leftOut: { group: 0, talked: 4 } });
    expect($('find-talked-note')!.textContent).toContain('Left out 4 people you’ve been in touch with.');
    search.runPeopleSearch.mockClear();
    search.widenContact.mockResolvedValue(result([own, fresh, untouched], { form: FORM }));
    await click($('find-show-talked'));
    expect(search.widenContact.mock.calls[0]![2].contact).toBeUndefined();
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
  });

  it('taking the chip off, or showing group threads, reads only the student’s own people again', async () => {
    await open({ leftOut: { group: 2, talked: 0 } });
    search.runPeopleSearch.mockClear();
    search.widenContact.mockResolvedValue(result([own, fresh, untouched], { form: asked }));
    await click($('find-show-group'));
    expect(search.widenContact.mock.calls[0]![2]).toMatchObject({
      contact: 'not_talked',
      contactGroup: true,
    });
    await click($('find-contact-remove'));
    expect(search.widenContact.mock.calls[1]![2].contact).toBeUndefined();
    expect(search.runPeopleSearch).not.toHaveBeenCalled();
  });

  it('nobody left because the student has been in touch with all of them: says so, and one press lists them', async () => {
    await open({ leftOut: { group: 0, talked: 7 } }, []);
    expect($('find-talked-note')!.textContent).toContain('The 7 people who fit: you’ve been in touch with.');
    search.runPeopleSearch.mockClear();
    search.widenContact.mockResolvedValue(result([own, fresh, untouched], { form: FORM }));
    await click($('find-show-talked'));
    expect(search.widenContact.mock.lastCall![2].contact).toBeUndefined();
  });

  it('Filters: "Talked to" keeps the search to people they know, and Any opens it again', async () => {
    await searchFor([own, fresh]);
    await click($('find-filters'));
    const dialog = $('filters-dialog')!;
    await click($('filters-section-advanced', dialog));
    await click($('filter-contact-talked', dialog));
    expect($('filter-reach-mine', dialog)!.getAttribute('aria-pressed')).toBe('true');
    expect(($('filter-reach-everyone', dialog) as HTMLButtonElement).disabled).toBe(true);
    await click($('filter-contact-any', dialog));
    expect($('filter-reach-everyone', dialog)!.getAttribute('aria-pressed')).toBe('true');
    await click($('filter-contact-not_talked', dialog));
    search.runPeopleSearch.mockClear();
    await click($('filters-save', dialog));
    expect((search.runPeopleSearch.mock.calls[0]![1] as SearchForm).filters).toMatchObject({
      contact: 'not_talked',
      reach: 'everyone',
    });
  });
});
