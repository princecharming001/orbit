/**
 * The guided tour: what each stop says (pure), and the flow in the real shell: it opens from the
 * account menu, walks the tabs, writes down that it was seen, and gives the student their page back. The "Get started"
 * checklist ticks from the student's own data.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatEngineProvider } from '../../chat/engineContext';
import { createFakeChatEngine, type FakeChatEngine } from '../../chat/testing/fakeEngine';
import { resetThread } from '../../chat/ui/threadStore';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { AppShell } from '../AppShell';
import { startedProgress } from './GetStarted';
import { startTour } from './startTour';
import { tourSteps } from './steps';
// the app downloads this after the first page; here it is there from the start
import '../ShellHosts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const opts = { account: false, roles: false, stays: false, shortcut: 'Ctrl K' };

describe('the stops', () => {
  it('start with a welcome and end with how it works, with every tab between', () => {
    const steps = tourSteps(opts);
    expect(steps[0]?.kind).toBe('welcome');
    expect(steps.at(-1)?.kind).toBe('process');
    expect(steps.map((s) => s.id)).toEqual([
      'welcome',
      'chat',
      'chat-box',
      'search',
      'people',
      'people-add',
      'people-filters',
      'drafts',
      'drafts-card',
      'conversations',
      'map',
      'map-stage',
      'map-try',
      'discover',
      'discover-search',
      'settings',
      'process',
    ]);
  });

  it('shows Friends only for an Orbit account and Roles only when it is switched on', () => {
    const ids = (o: Partial<typeof opts>) => tourSteps({ ...opts, ...o }).map((s) => s.id);
    expect(ids({})).not.toContain('friends');
    expect(ids({})).not.toContain('roles');
    expect(ids({ account: true })).toContain('friends');
    expect(ids({ roles: true })).toContain('roles');
  });

  it('points every tab stop at its tab, and opens the page it describes', () => {
    for (const s of tourSteps({ account: true, roles: true, stays: true, shortcut: 'Ctrl K' })) {
      if (s.kind) continue;
      expect(s.anchor, s.id).toBeTruthy();
      if (s.anchor?.startsWith('/')) expect(s.route, s.id).toBe(s.anchor);
      // a part of the page is named by a selector, and its page is opened for it
      if (s.anchor?.startsWith('[')) expect(s.route, s.id).toBeTruthy();
    }
  });

  it('uses plain words: no em dashes, no exclamation marks, one short thing at a time', () => {
    for (const s of tourSteps({
      account: true,
      roles: true,
      stays: true,
      shortcut: 'Ctrl K',
      name: 'Alex',
    })) {
      expect(`${s.title ?? ''} ${s.say}`, s.id).not.toMatch(/[—!]/);
      expect((s.title ?? '').length, s.id).toBeLessThan(40);
      expect(s.say.length, s.id).toBeLessThan(110);
    }
  });

  it('says hello by name, and names the key to press', () => {
    const says = (o: object, id: string) => tourSteps({ ...opts, ...o }).find((s) => s.id === id);
    expect(says({ name: 'Alex' }, 'welcome')?.title).toBe("Hi Alex, I'm Orbi");
    expect(says({}, 'welcome')?.title).toBe("Hi, I'm Orbi");
    expect(says({ shortcut: '⌘ K' }, 'search')?.say).toContain('⌘ K');
    // where Orbi stays afterwards, that stop is about Orbi itself
    expect(says({ stays: true }, 'search')?.say).toContain('nap');
  });
});

describe('the tour in the app', () => {
  let host: HTMLDivElement;
  let root: Root | undefined;
  let engine: FakeChatEngine;
  let userId = '';

  const settle = async (rounds = 20) => {
    for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const $ = (sel: string) => document.body.querySelector<HTMLElement>(sel);
  const click = async (sel: string) => {
    const el = $(sel);
    expect(el, sel).toBeTruthy();
    await act(async () => {
      el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await settle();
  };
  const key = async (k: string) => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    });
    await settle();
  };
  /** it says goodbye, then flies off: the words go at once, the rest a moment later */
  const gone = async () => {
    for (let i = 0; i < 40 && $('[data-testid="tour"]'); i++) await settle(10);
    expect($('[data-testid="tour"]')).toBeNull();
  };
  const stepId = () => $('[data-testid="tour-card"]')?.getAttribute('data-step');

  async function mount() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={['/']}>
          <SessionProvider>
            <ChatEngineProvider engine={engine}>
              <ToastProvider>
                <Routes>
                  <Route element={<AppShell />}>
                    <Route index element={<div data-testid="chat-page" />} />
                    <Route path="*" element={<div />} />
                  </Route>
                </Routes>
              </ToastProvider>
            </ChatEngineProvider>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await settle();
  }

  beforeEach(async () => {
    window.scrollTo = () => {};
    await Promise.all(db.tables.map((t) => t.clear()));
    await clearPrefs();
    resetThread();
    const u = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      onboardingCompletedAt: new Date().toISOString(),
    });
    userId = u.id;
    await setCurrentUserId(u.id);
    engine = createFakeChatEngine({ delay: 0 });
    (globalThis as { __ORBIT_TOUR__?: string }).__ORBIT_TOUR__ = 'on';
  });
  afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = undefined;
    resetThread();
    delete (globalThis as { __ORBIT_TOUR__?: string }).__ORBIT_TOUR__;
  });

  it('opens on a welcome, walks every stop with Next, and writes that it was finished', async () => {
    await mount();
    expect($('[data-testid="tour-card"]')).toBeNull();
    await act(async () => startTour());
    await settle();
    expect(stepId()).toBe('welcome');
    await click('[data-testid="tour-start"]');
    expect(stepId()).toBe('chat');
    expect($('[data-testid="tour-count"]')?.textContent).toContain('2 of');
    const seen = ['chat'];
    for (let i = 0; i < 20 && stepId() !== 'process'; i++) {
      await click('[data-testid="tour-next"]');
      seen.push(stepId() ?? '');
    }
    // every stop after the welcome, in order
    expect(seen).toEqual(
      tourSteps(opts)
        .map((x) => x.id)
        .slice(1),
    );
    await click('[data-testid="tour-next"]');
    expect($('[data-testid="tour-card"]')).toBeNull();
    await gone();
    const saved = await db.kv.get(`tour:${userId}`);
    expect((saved?.value as { how: string } | undefined)?.how).toBe('done');
  }, 20_000);

  it('Back goes a stop back, the arrow keys move, and Escape puts it away for good', async () => {
    await mount();
    await act(async () => startTour());
    await settle();
    await click('[data-testid="tour-start"]');
    await key('ArrowRight');
    expect(stepId()).toBe('chat-box');
    await click('[data-testid="tour-back"]');
    expect(stepId()).toBe('chat');
    await key('Escape');
    expect($('[data-testid="tour-card"]')).toBeNull();
    await gone();
    const saved = await db.kv.get(`tour:${userId}`);
    expect((saved?.value as { how: string } | undefined)?.how).toBe('skipped');
  });

  it('can be started from the account menu', async () => {
    await mount();
    await click('[data-testid="account-row"]');
    await click('[data-testid="take-tour"]');
    expect(stepId()).toBe('welcome');
  });

  it('stays out of the way in tests unless asked', async () => {
    delete (globalThis as { __ORBIT_TOUR__?: string }).__ORBIT_TOUR__;
    await mount();
    await act(async () => startTour());
    await settle();
    expect($('[data-testid="tour-card"]')).not.toBeNull(); // a replay always opens
    await key('Escape');
    await gone();
    expect($('[data-testid="get-started"]')).toBeNull();
  });
});

describe('the Get started checklist', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('starts empty and ticks people from the student’s own data', async () => {
    const u = await createLocalUser({ fullName: 'Sam Lee', firstName: 'Sam' });
    expect(await startedProgress(u.id)).toEqual({
      people: false,
      linkedin: false,
      warmup: false,
      sent: false,
    });
    await db.people.put({
      id: 'p1',
      userId: u.id,
      fullName: 'Priya Shah',
      createdAt: new Date().toISOString(),
    } as never);
    expect((await startedProgress(u.id)).people).toBe(true);
  });
});
