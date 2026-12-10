/**
 * The list of people Orbit found at a company with no warm path, in each of its states: never an empty box, calm
 * single lines with at most one quiet action, and rows that add nobody until the student acts on one. Each row has
 * one button (the best next move) and a circle to pick it; the picked are acted on from the menu Find people has.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import type { CompanyFind } from '../engine/companyFinds';
import type { CompanyPeople } from '../state/companyPeople';

const h = vi.hoisted(() => ({
  state: undefined as unknown as CompanyPeople,
  add: vi.fn(),
  start: vi.fn(),
  ask: vi.fn(),
  opts: [] as unknown[],
  server: false,
  createBatch: vi.fn(),
  linkedInBatchReady: vi.fn(),
  autoWarmUpMode: vi.fn(),
  oneClick: vi.fn(),
  addToPipeline: vi.fn(),
  findEmail: vi.fn(),
  emailDraftFor: vi.fn(),
}));
// what the pick menu calls: Send to many's batch, whether LinkedIn can send, whether Orbit runs warm-ups
vi.mock('../engine/batch', () => ({ createBatch: h.createBatch, linkedInBatchReady: h.linkedInBatchReady }));
vi.mock('../engine/warmupAuto', async (orig) => ({
  ...(await orig<typeof import('../engine/warmupAuto')>()),
  autoWarmUpMode: h.autoWarmUpMode,
}));
vi.mock('../engine/warmupOneClick', async (orig) => ({
  ...(await orig<typeof import('../engine/warmupOneClick')>()),
  startWarmUpOneClick: h.oneClick,
}));
vi.mock('../engine/pipelineAdd', async (orig) => ({
  ...(await orig<typeof import('../engine/pipelineAdd')>()),
  addToPipeline: h.addToPipeline,
}));
vi.mock('../engine/sourcing', async (orig) => ({
  ...(await orig<typeof import('../engine/sourcing')>()),
  findEmail: h.findEmail,
}));
vi.mock('../engine/emailDraft', () => ({ emailDraftFor: h.emailDraftFor }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => h.server,
}));
// the draft panel is tested on its own (DraftDrawer.panel.test.tsx): here it only says which draft is open
vi.mock('./DraftDrawer', async (orig) => ({
  ...(await orig<typeof import('./DraftDrawer')>()),
  DraftPanel: ({ id }: { id?: string }) => (id ? <div data-testid="draft-panel" data-draft={id} /> : null),
}));
vi.mock('../state/companyPeople', () => ({
  useCompanyPeople: (_c: string, o: unknown) => {
    h.opts.push(o);
    return h.state;
  },
}));
vi.mock('../engine/companyFinds', () => ({
  addCompanyFind: h.add,
  startFromCompanyFind: h.start,
}));
vi.mock('./askIntro', () => ({ useAskIntro: () => ({ ask: h.ask, isAsking: () => false }) }));
vi.mock('../state/session', () => ({ useSession: () => ({ user: { id: 'u1' }, userId: 'u1' }) }));

import { ToastProvider } from '../ui';
import { bestNextMove, CompanyPeopleFound } from './CompanyPeopleFound';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const searchAgain = vi.fn(async () => {});
const base = (over: Partial<CompanyPeople>): CompanyPeople => ({
  status: 'found',
  company: 'Bask Health',
  people: [],
  canSearchAgain: false,
  warmUp: false,
  searchAgain,
  ...over,
});
const find = (over: Partial<CompanyFind>): CompanyFind => ({
  id: 'li:m1',
  memberId: 'm1',
  name: 'Lena Park',
  title: 'Software Engineer',
  profileUrl: 'https://www.linkedin.com/in/lena-park',
  distance: 2,
  alum: false,
  ...over,
});

/** Where the page went: Send to many opens on a navigation, never a send. */
function Where() {
  const at = useLocation();
  return <span data-testid="where">{`${at.pathname}${at.search}`}</span>;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  h.opts = [];
  h.server = false;
  h.add.mockResolvedValue({ ok: true, personId: 'p_new' });
  h.start.mockResolvedValue({ ok: true, personId: 'p_new', warming: true });
  h.linkedInBatchReady.mockResolvedValue(false);
  h.autoWarmUpMode.mockResolvedValue(undefined);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  await Promise.all([db.people.clear(), db.batches.clear(), db.chats.clear()]);
});
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const $$ = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)] as HTMLElement[];
async function show(state: CompanyPeople, el = <CompanyPeopleFound company="Bask Health" />) {
  h.state = state;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          {el}
          <Where />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
}
const calm = (t: string) => expect(t).not.toMatch(/[—–!]/);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
/** Let what the last press started (a live query, a lookup) land. */
const settle = (ms = 30) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
async function until(done: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await done()) return;
    await settle(10);
  }
  throw new Error(`never happened: ${what}`);
}
const three = () => [
  find({}),
  find({ id: 'li:m2', memberId: 'm2', name: 'Omar Diaz' }),
  find({ id: 'li:m3', memberId: 'm3', name: 'Ines Roy' }),
];
/** The open menu, one string per item: its words, then its quiet note ("Email|No addresses"). */
const menuItems = () =>
  [...host.querySelectorAll('[role="menuitem"]')].map((b) =>
    [...b.querySelectorAll('span')].map((x) => x.textContent).join('|'),
  );
const toasts = () => $('toasts')?.textContent ?? '';

describe('the people Orbit found at a company', () => {
  it('searching: a quiet line with skeleton rows, never an empty box', async () => {
    await show(base({ status: 'searching' }));
    expect($('company-people-searching')?.textContent).toContain('Finding people at Bask Health…');
    expect(host.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
  });

  it('found with no rows read yet still shows the skeleton', async () => {
    await show(base({ status: 'found', people: [] }));
    expect($('company-people-searching')).not.toBeNull();
  });

  it('not connected: one line and Connect', async () => {
    await show(base({ status: 'not_connected' }));
    expect($('company-people-connect')?.textContent).toContain(
      'Connect LinkedIn and Orbit finds people at Bask Health.',
    );
    expect($('company-people-connect-action')?.getAttribute('href')).toBe('/settings/integrations');
    calm(host.textContent ?? '');
  });

  it('not connected, but the LinkedIn file is in: says what is shown and what Connect adds (F-2)', async () => {
    await db.integrations.put({
      id: 'int_file',
      userId: 'u1',
      provider: 'linkedin_csv',
      status: 'active',
      syncState: { rows: 41 },
    } as never);
    try {
      await show(base({ status: 'not_connected' }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 120));
      });
      const line = $('company-people-connect')?.textContent ?? '';
      expect(line).toContain(
        'Showing people from your LinkedIn file. Connect LinkedIn to also search people you are not connected to.',
      );
      expect(line).not.toContain('Orbit finds people at');
      // the one action is still Connect LinkedIn
      expect($('company-people-connect-action')?.getAttribute('href')).toBe('/settings/integrations');
      calm(line);
    } finally {
      await db.integrations.clear();
    }
  });

  it('an empty LinkedIn file does not count as one', async () => {
    await db.integrations.put({
      id: 'int_empty',
      userId: 'u1',
      provider: 'linkedin_csv',
      status: 'active',
      syncState: { rows: 0 },
    } as never);
    try {
      await show(base({ status: 'not_connected' }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 120));
      });
      expect($('company-people-connect')?.textContent).toContain(
        'Connect LinkedIn and Orbit finds people at Bask Health.',
      );
    } finally {
      await db.integrations.clear();
    }
  });

  it('nobody found: says when it looks again, and Search again only when the budget allows', async () => {
    await show(base({ status: 'none' }));
    expect($('company-people-none')?.textContent).toContain(
      'Orbit found nobody at Bask Health on LinkedIn yet. It looks again next week.',
    );
    expect($('company-people-again')).toBeNull();
    await show(base({ status: 'none', canSearchAgain: true }));
    await act(async () => $('company-people-again')!.click());
    expect(searchAgain).toHaveBeenCalledTimes(1);
    calm(host.textContent ?? '');
  });

  it('the plan card keeps its own test id for Search again', async () => {
    await show(
      base({ status: 'none', canSearchAgain: true }),
      <CompanyPeopleFound company="Bask Health" againTestId="target-plan-find" search={false} />,
    );
    expect($('target-plan-find')?.textContent).toBe('Search again');
    expect(h.opts.at(-1)).toEqual({ enabled: true, search: false });
  });

  it('a row says who they are in their own headline, not only the role read from it', async () => {
    await show(
      base({
        people: [
          find({ headline: 'Software Engineer at Bask Health | ex-Epic | Cornell 22' }),
          find({ memberId: 'm2', name: 'Kai Chen' }),
        ],
      }),
    );
    expect($$('company-people-line').map((l) => l.textContent)).toEqual([
      'Software Engineer at Bask Health | ex-Epic | Cornell 22',
      'Software Engineer',
    ]);
  });

  it('budget used: says tomorrow', async () => {
    await show(base({ status: 'budget' }));
    expect($('company-people-budget')?.textContent).toContain("Orbit has used today's LinkedIn searches.");
  });

  it('rows: name to LinkedIn, role, degree, Alum, and one action; Write first message without warm-ups', async () => {
    await show(
      base({ people: [find({ alum: true }), find({ memberId: 'm2', name: 'Kai Chen', distance: 3 })] }),
    );
    const rows = $$('company-people-row');
    expect(rows).toHaveLength(2);
    const name = rows[0]!.querySelector('[data-testid="company-people-name"]') as HTMLAnchorElement;
    expect(name.href).toBe('https://www.linkedin.com/in/lena-park');
    expect(name.target).toBe('_blank');
    // LinkedIn's small logo sits right after the name, inside the same link
    expect(name.querySelector('[data-testid="linkedin-logo"]')).toBeTruthy();
    expect(rows[0]!.textContent).toContain('Software Engineer');
    expect(rows[0]!.querySelector('[data-testid="company-people-degree"]')?.textContent).toBe('2nd');
    expect(rows[0]!.querySelector('[data-testid="company-people-alum"]')?.textContent).toBe('Alum');
    expect(rows[1]!.querySelector('[data-testid="company-people-degree"]')?.textContent).toBe('3rd');
    expect(rows[1]!.querySelector('[data-testid="company-people-alum"]')).toBeNull();
    expect($$('company-people-action').map((b) => b.textContent)).toEqual([
      'Write first message',
      'Write first message',
    ]);
    // showing them adds nobody
    expect(h.add).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });

  it('Warm up when automated warm-ups are available; the action adds them at that point', async () => {
    await show(base({ warmUp: true, people: [find({})] }));
    const action = $('company-people-action')!;
    expect(action.textContent).toBe('Warm up');
    await act(async () => action.click());
    expect(h.start).toHaveBeenCalledWith(
      { id: 'u1' },
      expect.objectContaining({ memberId: 'm1' }),
      'warm_up',
    );
  });

  it('Warm up answers in its own row at once, and the other rows can be pressed right after', async () => {
    const waits: (() => void)[] = [];
    h.start.mockImplementation(
      () => new Promise((r) => waits.push(() => r({ ok: true, personId: 'p_new', warming: true }))),
    );
    await show(
      base({
        warmUp: true,
        people: [
          find({}),
          find({ id: 'li:m2', memberId: 'm2', name: 'Omar Diaz' }),
          find({ id: 'li:m3', memberId: 'm3', name: 'Ines Roy' }),
        ],
      }),
    );
    await act(async () => $$('company-people-action')[0]!.click());
    // the first row says it is starting; the others keep their buttons, none greyed out
    expect($$('company-people-starting')).toHaveLength(1);
    expect($$('company-people-action')).toHaveLength(2);
    expect($$('company-people-action').every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    // every row can still be picked meanwhile, the one that is starting too
    expect($$('company-people-pick')).toHaveLength(3);
    expect($$('company-people-pick').every((b) => !(b as HTMLInputElement).disabled)).toBe(true);
    await act(async () => $$('company-people-action')[0]!.click());
    await act(async () => $$('company-people-action')[0]!.click());
    expect(h.start).toHaveBeenCalledTimes(3);
    expect(h.start.mock.calls.map((c) => (c[1] as CompanyFind).memberId)).toEqual(['m1', 'm2', 'm3']);
    expect($$('company-people-starting')).toHaveLength(3);
    // no page-wide working toast holds the screen while they run
    expect(document.body.textContent).not.toContain('Starting a warm-up with');
    await act(async () => {
      for (const w of waits) w();
    });
    expect($$('company-people-starting')).toHaveLength(0);
  });

  it('a failed Warm up says so and gives that row its buttons back', async () => {
    h.start.mockRejectedValueOnce(new Error('LinkedIn did not answer.'));
    await show(base({ warmUp: true, people: [find({})] }));
    await act(async () => $('company-people-action')!.click());
    expect($('company-people-starting')).toBeNull();
    expect($('company-people-action')?.textContent).toBe('Warm up');
    expect(toasts()).toContain('LinkedIn did not answer.');
  });

  it('Save to People (pick, then the menu) adds them to People without a pipeline card', async () => {
    await show(base({ people: [find({})] }));
    // a row has one button; saving is in the pick menu, as on Find people
    expect($('company-people-save')).toBeNull();
    await click($('company-people-pick'));
    await click($('company-people-act'));
    await click($('company-people-add-picked'));
    await until(() => h.add.mock.calls.length > 0, 'the save');
    expect(h.add).toHaveBeenCalledWith({ id: 'u1' }, expect.objectContaining({ memberId: 'm1' }), {
      pipeline: false,
    });
    expect(toasts()).toContain('Saved Lena Park to People.');
  });

  it('a mutual LinkedIn names: Through Maya, and Ask Maya opens the intro ask', async () => {
    await show(
      base({ people: [find({ through: { name: 'Maya Chen', firstName: 'Maya', personId: 'p_maya' } })] }),
    );
    expect($('company-people-through')?.textContent).toBe('Through Maya');
    const ask = $('company-people-ask')!;
    expect(ask.textContent).toBe('Ask Maya');
    expect($('company-people-action')).toBeNull();
    await act(async () => ask.click());
    expect(h.add).toHaveBeenCalledWith({ id: 'u1' }, expect.anything(), { pipeline: false });
    expect(h.ask).toHaveBeenCalledWith('p_maya', 'p_new', 0.5);
  });

  it('someone already in People: a quiet mark opens their page, and the row keeps its button', async () => {
    await show(base({ people: [find({ personId: 'p_lena' })] }));
    const mark = $('company-people-open')!;
    expect(mark.textContent).toBe('In People');
    expect(mark.getAttribute('href')).toBe('/people/p_lena');
    // not a dead end: they can be written to from here (it may not be a first message, so only "Write")
    const action = $('company-people-action')!;
    expect(action.textContent).toBe('Write');
    await click(action);
    expect(h.start).toHaveBeenCalledWith(
      { id: 'u1' },
      expect.objectContaining({ personId: 'p_lena' }),
      'write',
    );
    // and picked: there is nothing to save, so the menu does not offer it
    await click($('company-people-pick'));
    await click($('company-people-act'));
    expect($('company-people-add-picked')).toBeNull();
    expect($('company-people-act-pipeline')).not.toBeNull();
  });

  it('someone already in People can be warmed up when Orbit runs warm-ups', async () => {
    await show(base({ warmUp: true, people: [find({ personId: 'p_lena' })] }));
    const action = $('company-people-action')!;
    expect(action.textContent).toBe('Warm up');
    await click(action);
    expect(h.start).toHaveBeenCalledWith(
      { id: 'u1' },
      expect.objectContaining({ personId: 'p_lena' }),
      'warm_up',
    );
  });

  it('weak ways in: says why the list leads, and keeps the faint way under it', async () => {
    await show(
      base({ people: [find({})] }),
      <CompanyPeopleFound company="Bask Health" longShots={['A long shot: Anika knows Blaise a little']} />,
    );
    expect($('company-people-why')?.textContent).toBe(
      'No strong way in, so these are the best people to write to directly',
    );
    expect($('company-people-longshot')?.textContent).toBe('A long shot: Anika knows Blaise a little.');
  });

  it('idle (a warm path, or nothing asked): nothing at all', async () => {
    await show(base({ status: 'idle' }));
    expect($('company-people-found')).toBeNull();
  });
});

describe('the best next move for a row (bestNextMove)', () => {
  it('asks the shared connection Orbit knows, before anything else', () => {
    const f = find({ through: { name: 'Maya Chen', firstName: 'Maya', personId: 'p_maya' } });
    expect(bestNextMove(f, { warmUp: true })).toEqual({ move: 'ask', label: 'Ask Maya' });
    // a mutual LinkedIn names whom Orbit cannot place is not someone to ask
    const unknown = find({ through: { name: 'Maya Chen', firstName: 'Maya' } });
    expect(bestNextMove(unknown, { warmUp: false }).move).toBe('write');
  });

  it('warms up someone the student is not connected to, when Orbit runs warm-ups', () => {
    expect(bestNextMove(find({ distance: 2 }), { warmUp: true })).toEqual({
      move: 'warm_up',
      label: 'Warm up',
    });
    expect(bestNextMove(find({ distance: 3, personId: 'p1' }), { warmUp: true }).move).toBe('warm_up');
  });

  it('writes to a connection, and to everyone when Orbit does not run warm-ups', () => {
    // a connection can be messaged now: nothing to warm up
    expect(bestNextMove(find({ distance: 1 }), { warmUp: true })).toEqual({ move: 'write', label: 'Write' });
    expect(bestNextMove(find({ distance: 2 }), { warmUp: false })).toEqual({
      move: 'write',
      label: 'Write first message',
      // on a narrow list the row shows the first word only, and stays one line
      short: 'Write',
    });
    expect(bestNextMove(find({ distance: 2, personId: 'p1' }), { warmUp: false }).label).toBe('Write');
  });
});

describe('picking several and acting on them, as on Find people', () => {
  const batchOf = (id: string) =>
    h.createBatch.mockImplementation(async (_u: unknown, personIds: string[]) => {
      const b = { id, userId: 'u1', name: 'x', createdAt: '', personIds, draftIds: [], pace: 'steady' };
      await db.batches.put(b as never);
      return b;
    });
  /** Each save makes its own person: "p_" and the member id. */
  const savesEach = () =>
    h.add.mockImplementation(async (_u: unknown, f: CompanyFind) => ({
      ok: true,
      personId: f.personId ?? `p_${f.memberId}`,
      chatId: `c_${f.memberId}`,
    }));

  it('at rest: a circle named for each person, one button on each row, and no menu until someone is picked', async () => {
    await show(base({ people: three() }));
    expect($$('company-people-pick').map((c) => c.getAttribute('aria-label'))).toEqual([
      'Pick Lena Park',
      'Pick Omar Diaz',
      'Pick Ines Roy',
    ]);
    expect($('company-people-pick-all')?.getAttribute('aria-label')).toBe('Pick everyone on this list');
    for (const row of $$('company-people-row')) expect(row.querySelectorAll('button')).toHaveLength(1);
    expect($('company-people-act')).toBeNull();
    // how many are picked is said politely, and nothing is said while nobody is
    const count = $('company-people-act-count')!;
    expect(count.getAttribute('aria-live')).toBe('polite');
    expect(count.textContent).toBe('');
    await click($$('company-people-pick')[1]);
    expect(count.textContent).toBe('1 picked');
    expect($('company-people-act')?.textContent).toBe('Act on 1');
    expect($$('company-people-row')[1]!.getAttribute('data-picked')).toBe('true');
    // picking adds nobody
    expect(h.add).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });

  it('the top circle picks everyone shown and unpicks them; Shift picks a range; Escape clears', async () => {
    const people = [
      ...three(),
      ...[4, 5, 6, 7, 8].map((n) => find({ memberId: `m${n}`, name: `Person ${n}` })),
    ];
    await show(base({ people }));
    // six are shown until Show all
    await click($('company-people-pick-all'));
    expect($('company-people-act')?.textContent).toBe('Act on 6');
    expect(($('company-people-pick-all') as HTMLInputElement).checked).toBe(true);
    await click($('company-people-pick-all'));
    expect($('company-people-act')).toBeNull();
    // Shift: from the row clicked last to this one
    await click($$('company-people-pick')[1]);
    await act(async () =>
      $$('company-people-pick')[4]!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
    );
    expect($('company-people-act')?.textContent).toBe('Act on 4');
    expect($$('company-people-row').map((r) => r.getAttribute('data-picked'))).toEqual([
      null,
      'true',
      'true',
      'true',
      'true',
      null,
    ]);
    // some, not all: the top circle shows it
    expect(($('company-people-pick-all') as HTMLInputElement).indeterminate).toBe(true);
    // Escape from the circle just ticked (it keeps the focus after a click), not only from the page
    await act(async () => {
      $$('company-people-pick')[4]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect($('company-people-act')).toBeNull();
    expect($('company-people-act-count')?.textContent).toBe('');
  });

  it('the menu is a real menu with what applies to who is picked, in the order Find people has', async () => {
    h.linkedInBatchReady.mockResolvedValue(true);
    await db.people.put({ id: 'p_ines', userId: 'u1', primaryEmail: 'ines@bask.com' } as never);
    const people = three();
    people[2] = { ...people[2]!, personId: 'p_ines' };
    await show(base({ people }));
    await settle();
    // someone new only: nothing to email, and they can be saved
    await click($$('company-people-pick')[0]);
    await settle();
    await click($('company-people-act'));
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    expect($('company-people-act')?.getAttribute('aria-haspopup')).toBe('menu');
    expect(menuItems()).toEqual([
      'Add to pipeline',
      'Message on LinkedIn',
      'Email|No addresses',
      'Save to People',
    ]);
    expect(($('company-people-email-picked') as HTMLButtonElement).disabled).toBe(true);
    // the arrow keys move between the items that can be picked, and Escape closes the menu and keeps the picks
    expect(document.activeElement).toBe($('company-people-act-pipeline'));
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe($('company-people-write-picked'));
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect($('company-people-act')?.textContent).toBe('Act on 1');
    // with someone in People who has an address: Email takes her, Save takes the one who is new
    await click($$('company-people-pick')[2]);
    await settle();
    await click($('company-people-act'));
    expect(menuItems()).toEqual([
      'Add to pipeline',
      'Message on LinkedIn',
      'Email|1 of 2',
      'Save to People|1 of 2',
    ]);
    // no word of it has a dash or an exclamation mark
    calm(menuItems().join(' '));
  });

  it('Warm up is in the menu only while Orbit runs warm-ups, as on Find people', async () => {
    await show(base({ people: three() }));
    await click($$('company-people-pick')[0]);
    await settle();
    await click($('company-people-act'));
    expect($('company-people-act-warmup')).toBeNull();
  });

  it('Warm up is in the menu while Orbit runs warm-ups', async () => {
    h.autoWarmUpMode.mockResolvedValue('server');
    await show(base({ warmUp: true, people: three() }));
    await click($$('company-people-pick')[1]);
    await settle();
    await click($('company-people-act'));
    expect($('company-people-act-warmup')?.textContent).toBe('Warm up');
  });

  it('Message on LinkedIn: the picked go to Send to many, the new ones saved on the way; nothing is sent', async () => {
    h.linkedInBatchReady.mockResolvedValue(true);
    savesEach();
    batchOf('b1');
    const people = three();
    people[1] = { ...people[1]!, personId: 'p_omar' };
    await show(base({ people }));
    await click($('company-people-pick-all'));
    await settle();
    await click($('company-people-act'));
    expect(($('company-people-write-picked') as HTMLButtonElement).disabled).toBe(false);
    await click($('company-people-write-picked'));
    // Send to many opens at once with who is in People; the two new ones join it once saved, each with a card
    await until(() => $('where')!.textContent !== '/', 'Send to many opens');
    expect($('where')!.textContent).toBe('/send?batch=b1&via=linkedin');
    expect(h.createBatch).toHaveBeenCalledWith({ id: 'u1' }, ['p_omar']);
    await until(async () => ((await db.batches.get('b1'))?.personIds.length ?? 0) === 3, 'the new ones join');
    expect((await db.batches.get('b1'))!.personIds).toEqual(['p_omar', 'p_m1', 'p_m3']);
    expect(h.add.mock.calls.map((c) => [(c[1] as CompanyFind).memberId, c[2]])).toEqual([
      ['m1', { pipeline: true }],
      ['m3', { pipeline: true }],
    ]);
    // nothing was written or started from here: each message is written and read in Send to many
    expect(h.start).not.toHaveBeenCalled();
    expect(h.oneClick).not.toHaveBeenCalled();
  });

  it('Message on LinkedIn is greyed with the reason while LinkedIn cannot send', async () => {
    await show(base({ people: three() }));
    await click($$('company-people-pick')[0]);
    await settle();
    await click($('company-people-act'));
    const item = $('company-people-write-picked') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.textContent).toBe('Message on LinkedInNot connected');
    expect(item.title).toBe('Connect LinkedIn in Settings to send from Orbit');
  });

  it('Save to People for several: each row waits on its own save, one line says it, and a miss is said', async () => {
    const waits = new Map<string, (ok: boolean) => void>();
    h.add.mockImplementation(
      (_u: unknown, f: CompanyFind) =>
        new Promise((r) =>
          waits.set(f.memberId, (ok) =>
            r(ok ? { ok: true, personId: `p_${f.memberId}` } : { ok: false, message: 'No room.' }),
          ),
        ),
    );
    await show(base({ people: three() }));
    await click($('company-people-pick-all'));
    await click($('company-people-act'));
    await click($('company-people-add-picked'));
    // it answers at once: one line, every picked row saving in place, and the picks are done with
    expect(toasts()).toContain('Saved 3 people to People.');
    expect($$('company-people-starting').map((x) => x.textContent)).toEqual([
      'Saving…',
      'Saving…',
      'Saving…',
    ]);
    expect($('company-people-act')).toBeNull();
    expect(h.add.mock.calls.map((c) => c[2])).toEqual([
      { pipeline: false },
      { pipeline: false },
      { pipeline: false },
    ]);
    // each row comes back as its own save lands
    await act(async () => waits.get('m2')!(true));
    expect($$('company-people-starting')).toHaveLength(2);
    await act(async () => {
      waits.get('m1')!(true);
      waits.get('m3')!(false);
    });
    await until(() => /Could not save/.test(toasts()), 'the miss');
    expect(toasts()).toContain('Could not save Ines Roy. Try again.');
    expect($$('company-people-starting')).toHaveLength(0);
    calm(toasts());
  });

  it('Add to pipeline: someone new is saved with a card, someone in People gets one; nothing is sent', async () => {
    savesEach();
    h.addToPipeline.mockResolvedValue({ added: true, chat: { id: 'c_omar' } });
    const people = three();
    people[1] = { ...people[1]!, personId: 'p_omar' };
    await show(base({ people }));
    await click($('company-people-pick-all'));
    await settle();
    await click($('company-people-act'));
    await click($('company-people-act-pipeline'));
    expect(toasts()).toContain('Added 3 people to your pipeline, under To contact.');
    await until(() => h.add.mock.calls.length === 2, 'the saves');
    expect(h.add.mock.calls.map((c) => [(c[1] as CompanyFind).memberId, c[2]])).toEqual([
      ['m1', { pipeline: true }],
      ['m3', { pipeline: true }],
    ]);
    expect(h.addToPipeline).toHaveBeenCalledWith({ id: 'u1' }, 'p_omar');
    expect(h.start).not.toHaveBeenCalled();
  });

  it('Warm up for several: every row says so at once, each starts on its own, and one line says how it went', async () => {
    h.autoWarmUpMode.mockResolvedValue('server');
    const waits = new Map<string, () => void>();
    h.start.mockImplementation(
      (_u: unknown, f: CompanyFind) =>
        new Promise((r) =>
          waits.set(f.memberId, () => r({ ok: true, personId: `p_${f.memberId}`, oneClick: true })),
        ),
    );
    // Orbit starts two; the third is refused
    h.oneClick.mockImplementation(async (_u: unknown, personId: string) =>
      personId === 'p_m3' ? { kind: 'refused', notice: {} } : { kind: 'started', notice: {} },
    );
    await show(base({ warmUp: true, people: three() }));
    await click($('company-people-pick-all'));
    await settle();
    await click($('company-people-act'));
    await click($('company-people-act-warmup'));
    expect($$('company-people-starting').map((x) => x.textContent)).toEqual([
      'Starting warm-up…',
      'Starting warm-up…',
      'Starting warm-up…',
    ]);
    expect(h.start.mock.calls.map((c) => [(c[1] as CompanyFind).memberId, c[2]])).toEqual([
      ['m1', 'warm_up'],
      ['m2', 'warm_up'],
      ['m3', 'warm_up'],
    ]);
    // no line yet, and no page-wide working toast: the rows say it
    expect(toasts()).toBe('');
    await act(async () => waits.get('m2')!());
    await until(() => $$('company-people-starting').length === 2, 'the second row is back');
    await act(async () => {
      waits.get('m1')!();
      waits.get('m3')!();
    });
    await until(() => /Warm-up started/.test(toasts()), 'the line');
    expect(toasts()).toContain('Warm-up started for 2 people. 1 could not start.');
    // one line for all of them, not one each
    expect($('toasts')!.children).toHaveLength(1);
    expect(h.oneClick.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['p_m2', 'reach'],
      ['p_m1', 'reach'],
      ['p_m3', 'reach'],
    ]);
    expect($$('company-people-starting')).toHaveLength(0);
    calm(toasts());
  });

  it('Warm up for several: someone Orbit writes to instead is said, and nothing opens or is sent', async () => {
    h.autoWarmUpMode.mockResolvedValue('server');
    // a hand-run warm-up for the first, a message written for the second (a connection, say), nothing for the third
    h.start.mockImplementation(async (_u: unknown, f: CompanyFind) =>
      f.memberId === 'm1'
        ? { ok: true, personId: 'p_m1', warming: true }
        : f.memberId === 'm2'
          ? { ok: true, personId: 'p_m2', draftId: 'd2', warming: false }
          : { ok: false, message: 'LinkedIn did not answer.' },
    );
    await show(base({ warmUp: true, people: three() }));
    await click($('company-people-pick-all'));
    await settle();
    await click($('company-people-act'));
    await click($('company-people-act-warmup'));
    await until(() => /Warm-up started/.test(toasts()), 'the line');
    expect(toasts()).toContain(
      'Warm-up started for 1 person. Orbit wrote to 1 person instead. It is in Drafts, not sent. 1 could not start.',
    );
    // a row's own button opens the draft it wrote; several at once never take the student off the list
    expect($('where')!.textContent).toBe('/');
    expect(h.oneClick).not.toHaveBeenCalled();
    calm(toasts());
  });

  it('a row already starting from its own button is not started again by the menu', async () => {
    h.autoWarmUpMode.mockResolvedValue('server');
    const waits: (() => void)[] = [];
    h.start.mockImplementation(
      () => new Promise((r) => waits.push(() => r({ ok: true, personId: 'p_new', warming: true }))),
    );
    await show(base({ warmUp: true, people: three().slice(0, 2) }));
    await click($$('company-people-action')[0]);
    await click($('company-people-pick-all'));
    await settle();
    await click($('company-people-act'));
    await click($('company-people-act-warmup'));
    // one start each: the first row's own, and the menu's for the second
    expect(h.start.mock.calls.map((c) => (c[1] as CompanyFind).memberId)).toEqual(['m1', 'm2']);
    await act(async () => {
      for (const w of waits) w();
    });
    await until(() => /Warm-up started/.test(toasts()), 'the line');
    expect(toasts()).toContain('Warm-up started for Omar.');
  });

  it('the mail mark is only on someone in People: it opens the email to them over the list', async () => {
    await db.people.put({ id: 'p_ines', userId: 'u1', primaryEmail: 'ines@bask.com' } as never);
    h.emailDraftFor.mockResolvedValue({ kind: 'draft', draft: { id: 'd1' } });
    const people = three();
    people[2] = { ...people[2]!, personId: 'p_ines' };
    await show(base({ people }));
    await until(() => !!$('company-people-email'), 'her address is read');
    // one mark, on her row: the others are not in Orbit, so there is nobody to look an address up for
    expect($$('company-people-email')).toHaveLength(1);
    expect($$('company-people-row')[2]!.contains($('company-people-email'))).toBe(true);
    expect($('company-people-email')!.getAttribute('aria-label')).toBe(
      'Write an email to Ines Roy at ines@bask.com',
    );
    await click($('company-people-email'));
    await until(() => !!$('draft-panel'), 'the draft opens');
    expect($('draft-panel')!.getAttribute('data-draft')).toBe('d1');
    expect(h.emailDraftFor).toHaveBeenCalledWith({ id: 'u1' }, 'p_ines');
    expect($('where')!.textContent).toBe('/');
  });

  it('an account can look up the address of someone in People from the mark, and says when there is none', async () => {
    h.server = true;
    h.findEmail.mockResolvedValue({ ok: true, value: { emailStatus: 'not found' } });
    await show(base({ people: [find({ personId: 'p_lena' }), find({ memberId: 'm2', name: 'Omar Diaz' })] }));
    await settle();
    // grey: no address yet; nothing for Omar, who is not in Orbit
    expect($$('company-people-email-lookup')).toHaveLength(1);
    await click($('company-people-email-lookup'));
    await until(() => /No email found/.test(toasts()), 'the answer');
    expect(h.findEmail).toHaveBeenCalledWith({ id: 'u1' }, { personId: 'p_lena' });
    expect(toasts()).toContain('No email found for Lena Park yet.');
    expect($('company-people-email-none')).not.toBeNull();
    expect(h.emailDraftFor).not.toHaveBeenCalled();
  });
});
