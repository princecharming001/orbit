/**
 * The pace and the follow-ups are a card in Goals, "Sending limits", with every old address for them landing on it;
 * the goals show a short row of chips with the rarer kinds behind "More goals".
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { saveOwnWords } from '../engine/ownWords';
import { SessionProvider, useSession } from '../state/session';
import { ToastProvider } from '../ui';
import { SettingsPage } from './Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let where = '';
let userId = '';

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
const q = (sel: string) => host.querySelector<HTMLElement>(sel);

function Ready({ children }: { children: React.ReactNode }) {
  return useSession().user ? children : null;
}
function Where() {
  const l = useLocation();
  where = `${l.pathname}${l.search}${l.hash}`;
  return null;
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
              <Where />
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
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    email: 'alex@umich.edu',
    school: 'University of Michigan',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('Settings, Goals: the sending limits', () => {
  it('has the weekly number and the follow-ups, before any goal is saved; the daily send limits are hidden with pacing off', async () => {
    await mount('/settings/goals');
    expect(q('[data-testid="limits-advanced"]')).not.toBeNull();
    // Emails a day and LinkedIn messages a day only fed pacing (PACING_ENABLED, docs/pacing.md)
    expect(q('#lim-gmail')).toBeNull();
    expect(q('#lim-li')).toBeNull();
    expect(q('#lim-bumps')).not.toBeNull();
    expect(q('[data-testid="settings-weekly"]')).not.toBeNull();
    expect(host.textContent).toContain('Sending limits');
    expect(host.textContent).not.toMatch(/[—–!]/);
  });

  it('is one entry in the list of sections, Goals', async () => {
    await mount('/settings/goals');
    const options = [...host.querySelectorAll('[data-testid="settings-section-select"] option')].map(
      (o) => o.textContent,
    );
    expect(options).toContain('Goals');
    expect(options).not.toContain('Sending limits');
  });

  it('is where every old address for the pace and the limits lands, at the limits', async () => {
    for (const old of ['limits', 'autopilot', 'outreach', 'autonomy', 'sending', 'schedule', 'pace']) {
      await mount(`/settings/${old}`);
      expect(where, old).toBe('/settings/goals#weekly-target');
      expect(q('[data-testid="limits-advanced"]'), old).not.toBeNull();
      act(() => root!.unmount());
      host.remove();
      root = undefined;
    }
  });
});

describe('Settings, Goals: the chips', () => {
  it('shows the four first goals, with the rarer ones behind More goals', async () => {
    // a goal written in setup, so the page has words to edit
    await saveOwnWords({ id: userId }, { aim: 'Product management' });
    await mount('/settings/goals');
    const shown = () =>
      [...host.querySelectorAll('[data-testid^="settings-goal-"]')].map((b) =>
        b.getAttribute('data-testid')!.replace('settings-goal-', ''),
      );
    expect(shown()).toEqual(['recruiting', 'advice', 'community', 'collaboration']);
    // the limits sit right under what they are going for, once
    expect(host.querySelectorAll('[data-testid="limits-advanced"]')).toHaveLength(1);
    expect(q('#lim-gmail')).toBeNull();
    const more = q('[data-testid="goals-more"]')!;
    expect(more.textContent).toBe('More goals');
    await act(async () => more.click());
    expect(shown()).toHaveLength(8);
    expect(q('[data-testid="goals-more"]')?.textContent).toBe('Fewer goals');
    await act(async () => q('[data-testid="goals-more"]')!.click());
    expect(shown()).toHaveLength(4);
  });
});
