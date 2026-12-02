import type { CloseToEntry, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import type { MutualsResult } from '../../engine/linkedinLive';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let answer: MutualsResult;
/** set to hold the next lookup open until the test lets it go */
let hold: Promise<void> | undefined;
vi.mock('../../engine/externalRoutes', () => ({
  targetMutuals: async () => {
    const mine = answer;
    await hold;
    return hold ? answer : mine;
  },
}));

/** what the close-to ranking answers, and what it was asked to leave out */
let close: CloseToEntry[] = [];
let askedToLeaveOut: readonly string[] = [];
vi.mock('../../engine/closeTo', () => ({
  closeToTarget: async (_u: string, _t: string, opts: { exclude?: readonly string[] }) => {
    askedToLeaveOut = opts.exclude ?? [];
    return close.filter((c) => !askedToLeaveOut.includes(c.personId));
  },
}));

const { ReachMutuals } = await import('./ReachMutuals');

/**
 * The Map's "Close to {target}" list: the people closest to the target, past who the routes show; and, with no one to
 * list, LinkedIn's answer in one state (when other students' accounts looked the target up lately, the server's swarm
 * limit, it says Orbit checks a little later, never that no one knows them).
 */
describe('Close to the target, and its states', () => {
  let host: HTMLDivElement;
  let root: Root;
  const user = { id: 'u_reach', createdAt: '2026-11-01T00:00:00.000Z' } as unknown as User;
  const target = {
    id: 'p_target',
    userId: user.id,
    displayName: 'Omar Haddad',
    firstName: 'Omar',
    lastName: 'Haddad',
    linkedinMemberId: 'm_omar',
  } as unknown as Person;

  const settle = async () => {
    for (let i = 0; i < 12; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const show = async (
    more: {
      noRoute?: boolean;
      onDirect?: () => void;
      exclude?: string[];
      pool?: ReadonlySet<string>;
      onAsk?: (id: string, score: number) => void;
    } = {},
  ) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReachMutuals user={user} target={target} onAsk={more.onAsk ?? (() => undefined)} {...more} />
        </MemoryRouter>,
      ),
    );
    await settle();
  };
  const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const failed: MutualsResult = {
    ok: false,
    reason: 'error',
    message: "LinkedIn didn't confirm who you both know, so Orbit isn't guessing. Try again later.",
    mutuals: [],
  };

  beforeEach(async () => {
    hold = undefined;
    close = [];
    await wipeDatabase();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('shows the later message, not "no one"', async () => {
    answer = {
      ok: false,
      reason: 'busy',
      message: 'Orbit will check who you both know a little later.',
      mutuals: [],
    };
    await show();
    const later = host.querySelector('[data-testid="reach-mutuals-later"]');
    expect(later?.textContent).toContain('Orbit will check who you both know a little later.');
    expect(later?.getAttribute('role')).toBe('status');
    expect(host.querySelector('[data-testid="reach-mutuals-none"]')).toBeNull();
    expect(host.querySelector('[data-testid="reach-mutuals-retry"]')).toBeNull();
    expect(host.textContent).not.toMatch(/None of your LinkedIn connections/);
  });

  it('says LinkedIn is not connected, with the way to connect it, instead of showing nothing', async () => {
    answer = { ok: false, reason: 'not_connected', message: 'Connect LinkedIn live.', mutuals: [] };
    await show();
    const note = host.querySelector('[data-testid="reach-mutuals-connect"]');
    expect(note?.textContent).toContain('Connect LinkedIn to see which of your connections know Omar.');
    expect(note?.querySelector('a')?.getAttribute('href')).toBe('/settings/integrations');
  });

  it('still says no one when LinkedIn did answer with no one', async () => {
    answer = { ok: true, source: 'linkedin', mutuals: [] };
    await show();
    expect(host.querySelector('[data-testid="reach-mutuals-none"]')?.textContent).toContain(
      'None of your LinkedIn connections is connected to Omar.',
    );
  });

  it('with no route either, a failed lookup is one composed state: title, one line, Try again, write directly', async () => {
    answer = failed;
    const direct = vi.fn();
    await show({ noRoute: true, onDirect: direct });
    const state = q('reach-mutuals-error')!;
    expect(state.getAttribute('role')).toBe('alert');
    expect(state.dataset.stateTone).toBe('problem');
    // one title and one line, and the sentence no longer ends in a "Try again" the button already says
    expect([...state.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'No route to Omar yet',
      "LinkedIn didn't confirm who you both know, so Orbit isn't guessing.",
    ]);
    expect([...state.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Try again',
      'Write to Omar directly',
    ]);
    // the loose heading over it is gone: the state is the panel's whole answer
    expect(q('reach-mutuals')!.textContent).not.toMatch(/People who know/i);
    await act(async () => q('reach-mutuals-direct')!.click());
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it('Try again keeps the state in place with a spinner in the button, then shows the new answer', async () => {
    answer = failed;
    await show({ noRoute: true });
    let release: () => void = () => undefined;
    hold = new Promise<void>((r) => {
      release = r;
    });
    await act(async () => q('reach-mutuals-retry')!.click());
    await settle();
    const retry = q('reach-mutuals-retry') as HTMLButtonElement;
    expect(q('reach-mutuals-error')).not.toBeNull();
    expect(q('reach-mutuals-loading')).toBeNull();
    expect(retry.disabled).toBe(true);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    expect(retry.querySelector('.animate-spin')).not.toBeNull();
    answer = { ok: true, source: 'linkedin', mutuals: [] };
    await act(async () => release());
    await settle();
    expect(q('reach-mutuals-error')).toBeNull();
    const none = q('reach-mutuals-none')!;
    expect(none.textContent).toContain('No route to Omar yet');
    expect(none.textContent).toContain('None of your LinkedIn connections is connected to Omar.');
  });

  it('under routes it speaks for the list only, and offers no second way to write directly', async () => {
    answer = failed;
    await show({ onDirect: () => undefined });
    const state = q('reach-mutuals-error')!;
    expect(state.querySelector('p')!.textContent).toBe('Could not check who knows Omar');
    expect(q('reach-mutuals-direct')).toBeNull();
    expect(q('reach-mutuals-retry')).not.toBeNull();
  });

  it('a daily limit says when it comes back and offers no retry that cannot work', async () => {
    answer = {
      ok: false,
      reason: 'limit',
      message:
        "Orbit has used today's LinkedIn reads, to keep your account safe. It carries on tomorrow at 1:00 AM.",
      mutuals: [],
    };
    await show({ noRoute: true, onDirect: () => undefined });
    const state = q('reach-mutuals-limit')!;
    expect(state.dataset.stateTone).toBe('limit');
    expect(state.textContent).toContain('It carries on tomorrow at 1:00 AM.');
    expect(q('reach-mutuals-retry')).toBeNull();
    expect([...state.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Write to Omar directly',
    ]);
  });

  it('lists the people closest to Omar, known or not, with a reason each, past the people on the routes', async () => {
    answer = { ok: true, source: 'linkedin', mutuals: [] };
    const row = (personId: string, reason: string, yourTie: number): CloseToEntry => ({
      personId,
      know: 0.6,
      band: 'know',
      kind: 'co_tenure',
      reason,
      yourTie,
      youKnow: yourTie >= 12,
    });
    await db.people.bulkPut(
      [
        ['p_priya', 'Priya Shah'],
        ['p_dan', 'Daniel Cho'],
        ['p_lena', 'Lena Park'],
        ['p_harris', 'Harris Stolzenberg'],
      ].map(
        ([id, name]) =>
          ({
            id,
            userId: user.id,
            displayName: name,
            firstName: name!.split(' ')[0],
            isHuman: true,
            strength: 0,
          }) as unknown as Person,
      ),
    );
    close = [
      row('p_harris', 'Emails with Omar', 73),
      row('p_priya', 'Worked with Omar at Ramp, 2021 to 2023', 0),
      row('p_dan', 'Emails with Omar', 55),
      row('p_lena', 'Connected to Omar on LinkedIn', 12),
    ];
    const ask = vi.fn();
    await show({ exclude: ['p_harris'], pool: new Set(['p_dan']), onAsk: ask });
    expect(askedToLeaveOut).toEqual(['p_harris']);
    expect(q('reach-mutuals-title')!.textContent).toBe('Close to Omar');
    expect(host.textContent).not.toMatch(/People who know/);
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="reach-mutual"]')];
    // the connector is on a route card already: never listed twice
    expect(rows.map((r) => r.querySelector('a')!.textContent)).toEqual([
      'Priya Shah',
      'Daniel Cho',
      'Lena Park',
    ]);
    expect(rows.map((r) => r.querySelector('[data-testid="reach-mutual-closeness"]')!.textContent)).toEqual([
      'Worked with Omar at Ramp, 2021 to 2023',
      'Emails with Omar',
      'Connected to Omar on LinkedIn',
    ]);
    // names link to profiles
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('/people/p_priya');
    // a stranger: no ask and no mark; a close tie: Ask; a connection outside the close ties: marked, not offered
    expect(rows[0]!.querySelector('[data-testid="reach-mutual-ask"]')).toBeNull();
    expect(rows[0]!.querySelector('[data-testid="reach-mutual-known"]')).toBeNull();
    expect(rows[1]!.querySelector('[data-testid="reach-mutual-ask"]')!.textContent).toBe('Ask');
    expect(rows[2]!.querySelector('[data-testid="reach-mutual-ask"]')).toBeNull();
    expect(rows[2]!.querySelector('[data-testid="reach-mutual-known"]')!.textContent).toBe('Faint tie');
    await act(async () => rows[1]!.querySelector<HTMLElement>('[data-testid="reach-mutual-ask"]')!.click());
    expect(ask).toHaveBeenCalledWith('p_dan', 0.55);
  });

  it('says nothing more when everyone LinkedIn names is on a route already', async () => {
    answer = {
      ok: true,
      source: 'linkedin',
      mutuals: [{ name: 'Harris Stolzenberg', personId: 'p_harris' }] as never,
    };
    await show({ exclude: ['p_harris'] });
    expect(q('reach-mutuals')).toBeNull();
  });
});
