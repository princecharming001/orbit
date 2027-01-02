import type { CloseToEntry, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import type { MutualsResult } from '../../engine/linkedinLive';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** what the close-to ranking answers, and what it was asked to leave out */
let close: CloseToEntry[] = [];
let askedToLeaveOut: readonly string[] = [];
vi.mock('../../engine/closeTo', () => ({
  closeToTarget: async (_u: string, _t: string, opts: { exclude?: readonly string[] }) => {
    askedToLeaveOut = opts.exclude ?? [];
    return close.filter((c) => !askedToLeaveOut.includes(c.personId));
  },
}));

const { CloseTo } = await import('./CloseTo');

describe('Close to the target, under the routes', () => {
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
      exclude?: string[];
      pool?: ReadonlySet<string>;
      onAsk?: (id: string, score: number) => void;
      mutuals?: MutualsResult;
    } = {},
  ) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <CloseTo user={user} target={target} onAsk={more.onAsk ?? (() => undefined)} {...more} />
        </MemoryRouter>,
      ),
    );
    await settle();
  };
  const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  beforeEach(async () => {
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

  it('lists the people closest to Omar, known or not, with a reason each, past the people on the routes', async () => {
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
    expect(q('close-to-title')!.textContent).toBe('Close to Omar');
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

  it('is not there at all when no one is left to list', async () => {
    await show();
    expect(q('close-to')).toBeNull();
    expect(host.textContent).toBe('');
  });
});
