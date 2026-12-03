import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { LogInPage } from './LogIn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

beforeEach(async () => {
  // clearing the tables also clears who is signed in
  await Promise.all(db.tables.map((t) => t.clear()));
  await createLocalUser({
    fullName: 'Quinn Park',
    firstName: 'Quinn',
    school: 'Cornell University',
    onboardingCompletedAt: new Date().toISOString(),
  });
  // a profile saved before names were capped: far too long for the card
  await createLocalUser({
    fullName: 'Alexandria Montgomery-Fitzgerald '.repeat(4).trim(),
    firstName: 'Alexandria',
    school: 'University of Michigan',
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={['/login']}>
        <SessionProvider>
          <LogInPage />
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host.remove();
  root = undefined;
});

describe('the saved profiles on the log in page', () => {
  const cards = () => [...host.querySelectorAll<HTMLElement>('[data-testid="login-profile"]')];

  it('lists each profile as one card', () => {
    expect(cards()).toHaveLength(2);
  });

  it('hides the avatar from a screen reader, so a card reads as the name and school, not "QP Quinn Park"', () => {
    for (const card of cards()) {
      const avatar = card.querySelector('[aria-hidden="true"]');
      expect(avatar, 'the avatar is aria-hidden').not.toBeNull();
    }
    const quinn = cards().find((c) => /Quinn/.test(c.textContent ?? ''))!;
    // the initials are inside the hidden part only
    const hidden = quinn.querySelector('[aria-hidden="true"]')!;
    expect(hidden.textContent).toBe('QP');
    expect((quinn.textContent ?? '').replace(hidden.textContent ?? '', '')).toMatch(/Quinn Park/);
  });

  it('cuts a long name with an ellipsis and keeps it whole on hover', () => {
    const long = cards().find((c) => /Alexandria/.test(c.textContent ?? ''))!;
    const name = long.querySelector<HTMLElement>('.truncate')!;
    expect(name.className).toMatch(/\btruncate\b/);
    expect(name.title).toBe(name.textContent);
    expect(name.title.length).toBeGreaterThan(60);
  });
});
