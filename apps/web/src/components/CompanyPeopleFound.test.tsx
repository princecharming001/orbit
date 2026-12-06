/**
 * The list of people Orbit found at a company with no warm path, in each of its states: never an empty box, calm
 * single lines with at most one quiet action, and rows that add nobody until the student acts on one.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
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

import { CompanyPeopleFound } from './CompanyPeopleFound';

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

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  h.opts = [];
  h.add.mockResolvedValue({ ok: true, personId: 'p_new' });
  h.start.mockResolvedValue({ ok: true, personId: 'p_new', warming: true });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const $$ = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)] as HTMLElement[];
async function show(state: CompanyPeople, el = <CompanyPeopleFound company="Bask Health" />) {
  h.state = state;
  await act(async () => root.render(<MemoryRouter>{el}</MemoryRouter>));
}
const calm = (t: string) => expect(t).not.toMatch(/[—–!]/);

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
    expect($$('company-people-save').every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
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
  });

  it('Save adds them to People without a pipeline card', async () => {
    await show(base({ people: [find({})] }));
    await act(async () => $('company-people-save')!.click());
    expect(h.add).toHaveBeenCalledWith({ id: 'u1' }, expect.objectContaining({ memberId: 'm1' }), {
      pipeline: false,
    });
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

  it('someone already in People opens their page instead of offering to add them', async () => {
    await show(base({ people: [find({ personId: 'p_lena' })] }));
    expect($('company-people-open')?.getAttribute('href')).toBe('/people/p_lena');
    expect($('company-people-save')).toBeNull();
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
