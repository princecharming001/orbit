import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixturePerson } from '../chat/testing/fixtures';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { hasPeopleToBrief } from '../engine/morning';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { MorningBrief, openMorningBrief } from './MorningBrief';
import { shortWeek } from './WeekPaceCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let userId: string;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function mount(path = '/') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <MorningBrief />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  // ten in the morning, after the brief time, on a Wednesday
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 5, 10, 10, 0, 0));
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date(2026, 5, 1, 9, 0, 0).toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  vi.useRealTimers();
  document.body.innerHTML = '';
  try {
    sessionStorage.clear();
  } catch {}
});

describe('the morning brief on an account with nobody in it', () => {
  it('knows whether there is anyone to brief on: hidden people and non-people do not count', async () => {
    expect(await hasPeopleToBrief(userId)).toBe(false);
    await db.people.put(fixturePerson(1, { userId, hiddenAt: new Date().toISOString() }));
    expect(await hasPeopleToBrief(userId)).toBe(false);
    await db.people.put(fixturePerson(2, { userId }));
    expect(await hasPeopleToBrief(userId)).toBe(true);
  });

  it('does not open by itself: no modal of zeros on the first morning', async () => {
    await mount();
    expect(q('morning-brief')).toBeNull();
    expect(q('morning-pill')).toBeNull();
  });

  it('opens by itself once there is someone, as it always has', async () => {
    await db.people.put(fixturePerson(1, { userId }));
    await mount();
    expect(q('morning-brief')).not.toBeNull();
  });

  it('when asked for from Settings, says what to do first and shows no zeros', async () => {
    await mount();
    await act(async () => openMorningBrief());
    await settle();
    const overview = q('morning-overview')!;
    expect(overview).not.toBeNull();
    expect(overview.getAttribute('data-empty')).toBe('true');
    expect(q('morning-add-people')?.textContent?.trim()).toBe('Add your first person');
    expect(q('morning-import')?.textContent?.trim()).toBe('Import your LinkedIn connections');
    // no pace card, no stats, one step only
    expect(q('morning-pace')).toBeNull();
    expect(overview.textContent).not.toMatch(/Replies, last day|Reply rate/);
    expect(q('morning-progress')?.getAttribute('aria-valuemax')).toBe('1');
    expect(q('morning-next')?.closest('footer')?.className).toMatch(/\bhidden\b/);
    expect(overview.textContent).not.toMatch(/[—!]/);
  });

  it('the first button takes the student to People and leaves the pill as the way back', async () => {
    await mount();
    await act(async () => openMorningBrief());
    await settle();
    await act(async () => q('morning-add-people')!.click());
    await settle();
    expect(q('morning-brief')).toBeNull();
    expect(q('morning-pill')).not.toBeNull();
  });
});

describe('the morning brief pill on a phone', () => {
  async function pillOn(path: string) {
    await db.people.put(fixturePerson(1, { userId }));
    await mount(path);
    // minimized with Escape: a pill that waits
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await settle();
    return q('morning-pill')!;
  }

  it('shows on Home on every screen size', async () => {
    const pill = await pillOn('/');
    expect(pill).not.toBeNull();
    expect(pill.className).not.toMatch(/max-md:hidden/);
  });

  it('is hidden on a phone away from Home, so it never covers a Save button or the end of a page', async () => {
    const pill = await pillOn('/people');
    expect(pill).not.toBeNull();
    expect(pill.className).toMatch(/max-md:hidden/);
  });
});

describe('the first week says why its count is smaller than the goal', () => {
  it('"0 of 1" comes with the goal of 4, and nothing is said when the week is whole', () => {
    expect(shortWeek({ target: 1 }, 4)).toBe('Your goal is 4 a week. This first week is shorter.');
    expect(shortWeek({ target: 4 }, 4)).toBeUndefined();
    expect(shortWeek({ target: 0 }, 4)).toBeUndefined();
    expect(shortWeek({ target: 1 }, undefined)).toBeUndefined();
    expect(shortWeek({ target: 1 }, 4)).not.toMatch(/[—!]/);
  });
});
