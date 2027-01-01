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

const { MutualsNote, useTargetMutuals } = await import('./ReachMutuals');

/** What the Map says when LinkedIn could not say who knows someone: one line, and nothing when it did answer. */
describe('what LinkedIn could not say about who knows them', () => {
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
  function Note() {
    return <MutualsNote target={target} {...useTargetMutuals(user, target)} />;
  }
  const show = async () => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <Note />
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

  it('not checked yet: says later, never "no one", with nothing to press', async () => {
    answer = {
      ok: false,
      reason: 'busy',
      message: 'Orbit will check who you both know a little later.',
      mutuals: [],
    };
    await show();
    expect(q('reach-mutuals')!.textContent).toBe('Orbit will check who you both know a little later.');
    expect(q('reach-mutuals-retry')).toBeNull();
  });

  it('LinkedIn is not connected: says so, with the way to connect it', async () => {
    answer = { ok: false, reason: 'not_connected', message: 'Connect LinkedIn live.', mutuals: [] };
    await show();
    expect(q('reach-mutuals')!.textContent).toContain(
      'Connect LinkedIn to see which of your connections know Omar.',
    );
    expect(q('reach-mutuals-connect')!.getAttribute('href')).toBe('/settings/integrations');
  });

  it('LinkedIn answered, or has no profile to ask about: no line, the heading says there is no way yet', async () => {
    answer = { ok: true, source: 'linkedin', mutuals: [] };
    await show();
    expect(q('reach-mutuals')).toBeNull();
  });

  it('a failed lookup says so once, and Try again keeps the line in place until the new answer', async () => {
    answer = failed;
    await show();
    // the sentence does not end in a "Try again" the button already says
    expect(q('reach-mutuals')!.querySelector('p')!.textContent).toBe(
      "LinkedIn didn't confirm who you both know, so Orbit isn't guessing.",
    );
    let release: () => void = () => undefined;
    hold = new Promise<void>((r) => {
      release = r;
    });
    await act(async () => q('reach-mutuals-retry')!.click());
    await settle();
    const retry = q('reach-mutuals-retry') as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    answer = { ok: true, source: 'linkedin', mutuals: [] };
    await act(async () => release());
    await settle();
    expect(q('reach-mutuals')).toBeNull();
  });

  it('a daily limit says when it comes back and offers no retry that cannot work', async () => {
    answer = {
      ok: false,
      reason: 'limit',
      message:
        "Orbit has used today's LinkedIn reads, to keep your account safe. It carries on tomorrow at 1:00 AM.",
      mutuals: [],
    };
    await show();
    expect(q('reach-mutuals')!.textContent).toContain('It carries on tomorrow at 1:00 AM.');
    expect(q('reach-mutuals-retry')).toBeNull();
  });
});
