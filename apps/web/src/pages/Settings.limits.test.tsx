/**
 * Goals as rings: the numbers to hit, the days and the pills, every old address for the pace and the limits landing
 * on the numbers.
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
  it('shows the numbers Orbi would suggest, in rings, before any goal is saved', async () => {
    await mount('/settings/goals');
    expect(q('[data-testid="limits-advanced"]')).not.toBeNull();
    expect(q('[data-testid="goal-rings"]')).not.toBeNull();
    const rows = [...host.querySelectorAll('[data-testid="goal-number"]')].map((r) => r.textContent);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^Connection requestsa day5/);
    // the old sliders and fields are gone
    expect(q('#lim-bumps')).toBeNull();
    expect(q('[data-testid="settings-weekly"]')).toBeNull();
    expect(host.textContent).not.toMatch(/[—–!]/);
  });

  it('saves a number, a day and a reason the moment they are pressed', async () => {
    await mount('/settings/goals');
    await act(async () => q('[data-testid="goal-number-more"]')!.click());
    await settle();
    expect(q('[data-testid="goal-number-value"]')!.textContent).toBe('6');
    await act(async () => q('[data-testid="goal-day-6"]')!.click());
    await act(async () => q('[data-testid="goal-reason-explore"]')!.click());
    await settle();
    const kept = JSON.parse(localStorage.getItem(`orbit:goal:${userId}`) ?? '{}');
    expect(kept.acts[0]).toMatchObject({ k: 'connect', n: 6 });
    expect(kept.days).toEqual([0, 1, 2, 3, 4, 6]);
    expect(kept.reasons).toEqual(['work', 'explore']);
    // the rest of Orbit plans by first messages a week, worked out from the numbers
    expect((await db.settings.get(userId))?.weeklyOutreachTarget).toBe(18);
  });

  it('keeps at least one day', async () => {
    await mount('/settings/goals');
    for (const d of [0, 1, 2, 3, 4]) await act(async () => q(`[data-testid="goal-day-${d}"]`)!.click());
    await settle();
    expect(q('[data-testid="goal-day-4"]')!.getAttribute('aria-pressed')).toBe('true');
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

describe('Settings, Goals: the pills', () => {
  it('shows what they are here for, and the work and by when for a job', async () => {
    await saveOwnWords({ id: userId }, { aim: 'Product management' });
    await mount('/settings/goals');
    const reasons = [...host.querySelectorAll('[data-testid^="goal-reason-"]')].map((b) => b.textContent);
    expect(reasons).toEqual([
      'Internship or job',
      'Exploring',
      'Building something',
      'Research',
      'Keeping up',
    ]);
    expect(q('[data-testid="goal-work"]')).not.toBeNull();
    expect(q('[data-testid="goal-by"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="limits-advanced"]')).toHaveLength(1);
  });
});
