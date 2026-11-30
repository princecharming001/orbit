import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wipeDatabase } from '../../db/schema';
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

const { ReachMutuals } = await import('./ReachMutuals');

/**
 * The Map's "People who know" list when LinkedIn's answer is not in yet because other students' accounts looked the
 * target up lately (the server's swarm limit): it says Orbit checks a little later, never that no one knows them.
 */
describe('People who know, when Orbit checks later', () => {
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
  const show = async (more: { noRoute?: boolean; onDirect?: () => void } = {}) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReachMutuals user={user} target={target} onAsk={() => undefined} {...more} />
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
});
