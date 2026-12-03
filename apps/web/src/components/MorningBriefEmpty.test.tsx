import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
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

describe('the morning brief opens once a day, on Home, never over a link (PL-42)', () => {
  let go: (to: string) => void = () => undefined;
  function Go() {
    const nav = useNavigate();
    go = (to) => nav(to);
    return <span data-testid="at">{useLocation().pathname}</span>;
  }
  async function mountAt(path: string) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <MemoryRouter initialEntries={[path]}>
          <SessionProvider>
            <ToastProvider>
              <MorningBrief />
              <Go />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await settle();
  }
  const esc = async () => {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await settle();
  };
  const unmountApp = () => {
    act(() => root?.unmount());
    root = undefined;
    host?.remove();
  };

  it('opens by itself on Home, and the day is used up as it opens, so a reload never opens it again', async () => {
    await db.people.put(fixturePerson(1, { userId }));
    await mountAt('/');
    expect(q('morning-brief')).not.toBeNull();
    // nobody has closed it: the day is already kept
    expect((await db.settings.get(userId))?.morningSeenOn).toBe('2026-06-10');
    unmountApp();
    await mountAt('/');
    expect(q('morning-brief')).toBeNull();
    expect(q('morning-pill')).toBeNull();
  });

  it('does not open over a page Orbit was opened on by a link, and says so on Home with one quiet link', async () => {
    await db.people.put(fixturePerson(1, { userId }));
    await mountAt('/people');
    expect(q('morning-brief')).toBeNull();
    // not on the page they came to: no pill, no link
    expect(q('morning-pill')).toBeNull();
    // and not by itself on Home later either: they chose where to start
    await act(async () => go('/'));
    await settle();
    expect(q('morning-brief')).toBeNull();
    const link = q('morning-pill')!;
    expect(link.getAttribute('data-kind')).toBe('link');
    expect(link.textContent?.trim()).toBe('Morning brief');
    expect(link.querySelector('[data-testid="morning-pill-close"]')).toBeNull();
    // the link opens it, the first step first
    await act(async () => q('morning-resume')!.click());
    await settle();
    expect(q('morning-brief')).not.toBeNull();
    expect(q('morning-pill')).toBeNull();
  });

  it('put away with Escape, it is a link on Home with what is left, and nothing at all on another page', async () => {
    await db.people.put(fixturePerson(1, { userId }));
    await mountAt('/');
    await esc();
    expect(q('morning-brief')).toBeNull();
    const link = q('morning-pill')!;
    expect(link.getAttribute('data-kind')).toBe('link');
    expect(link.textContent).toMatch(/Morning brief/);
    expect(link.className).not.toMatch(/max-md:hidden/);
    await act(async () => go('/people'));
    await settle();
    expect(q('morning-pill')).toBeNull();
    await act(async () => go('/'));
    await settle();
    expect(q('morning-pill')?.getAttribute('data-kind')).toBe('link');
  });

  it('a button in the deck that opens a page leaves one way back, on that page only', async () => {
    await mountAt('/');
    await act(async () => openMorningBrief());
    await settle();
    await act(async () => q('morning-add-people')!.click());
    await settle();
    expect(q('morning-brief')).toBeNull();
    expect(q('at')!.textContent).toBe('/people');
    const pill = q('morning-pill')!;
    expect(pill.getAttribute('data-kind')).toBe('back');
    expect(pill.textContent).toMatch(/Back to your morning brief/);
    await act(async () => go('/map'));
    await settle();
    expect(q('morning-pill')).toBeNull();
    await act(async () => go('/people'));
    await settle();
    expect(q('morning-pill')).toBeNull();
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
