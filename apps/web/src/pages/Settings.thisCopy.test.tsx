/**
 * Audit F-20: in a copy of Orbit with no Google sign-in, no Orbit server, no Claude and no research service, Settings
 * shows what can work and leaves out the rows that could only say "Not available". The three sending limits say in
 * plain words what the number is.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider, useSession } from '../state/session';
import { ToastProvider } from '../ui';
import { SettingsPage } from './Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

const settle = async (n = 30) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const has = (testId: string) => !!q(`[data-testid="${testId}"]`);

function Ready({ children }: { children: React.ReactNode }) {
  return useSession().user ? children : null;
}

async function mount(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <Ready>
              <Routes>
                <Route path="/settings/:section?" element={<SettingsPage />} />
              </Routes>
            </Ready>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const u = await createLocalUser({
    fullName: 'Sam Okafor',
    firstName: 'Sam',
    email: 'sam@cornell.edu',
    school: 'Cornell University',
    onboardingCompletedAt: new Date().toISOString(),
  });
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('Settings, Goals: the sending limits', () => {
  it('says in plain words what each number is and how far it goes', async () => {
    await mount('/settings/goals');
    const text = host.textContent ?? '';
    // the daily send limits are pacing's, hidden while it is off (docs/pacing.md)
    expect(text).not.toContain('Emails a day');
    expect(text).not.toContain('LinkedIn messages a day');
    expect(text).toContain('Follow-ups when nobody replies');
    expect(q('[data-testid="lim-gmail-range"]')).toBeNull();
    expect(q('[data-testid="lim-li-range"]')).toBeNull();
    expect(q('[data-testid="lim-bumps-range"]')!.textContent).toBe('How many nudges Orbit suggests, 0 to 2.');
    expect(text).not.toMatch(/per day|without a reply/i);
    expect(text).not.toMatch(/[—–!]/);
  });
});

describe('Settings, Integrations, in a copy that has no Google, Orbit server, Claude or research', () => {
  it('lists what can be turned on and leaves out the rows that could only say "Not available"', async () => {
    await mount('/settings/integrations');
    // what works here stays
    expect(has('settings-linkedin') || /LinkedIn/.test(host.textContent ?? '')).toBe(true);
    expect(has('settings-links')).toBe(true);
    expect(has('settings-claude')).toBe(true);
    // a row for something nothing here can turn on is not a row
    for (const id of [
      'settings-google',
      'settings-fathom',
      'settings-granola',
      'settings-wispr',
      'settings-zoom',
      'settings-meet',
      'settings-calcom',
      'settings-calendly',
      'settings-research',
    ])
      expect(has(id), id).toBe(false);
    const text = host.textContent ?? '';
    expect(text).not.toMatch(/Not available|Needs an Orbit account|Not set up yet|copy of Orbit/);
  });

  it('says in one plain line, in Claude’s panel, that drafts come from templates', async () => {
    await mount('/settings/integrations');
    expect(q('[data-testid="settings-claude-state"]')!.textContent).toBe('Not set up');
    await act(async () => q('[data-testid="settings-claude"]')!.querySelector('button')!.click());
    expect(document.querySelector('[data-testid="ai-chat-row"]')!.textContent).toMatch(/template/i);
  });

  it('a notetaker that is already connected is shown even where nothing could connect it now', async () => {
    const u = (await db.users.toArray())[0]!;
    await db.integrations.put({
      id: 'int_fathom',
      userId: u.id,
      provider: 'fathom',
      status: 'active',
      externalAccountId: 'demo',
      lastSyncedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as never);
    await mount('/settings/integrations');
    expect(has('settings-fathom')).toBe(true);
  });
});
