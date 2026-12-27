/**
 * The walkthrough over the real shell: it opens from the account menu or once by itself, in a frame of its own, writes
 * down that it was seen, and gives the student their page back. The "Get started" checklist ticks from the student's
 * own data.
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
// the app downloads this after the first page; here it is there from the start
import '../ShellHosts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

  const card = () => $('[data-testid="walk-host"]');
  const frame = () => $('[data-testid="walk-frame"]') as HTMLIFrameElement | null;
  const says = async (orbitWalk: string, source: unknown = frame()?.contentWindow, origin?: string) => {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { orbitWalk },
          origin: origin ?? window.location.origin,
          source: source as Window,
        }),
      );
    });
    await settle();
  };
  const seen = async () => ((await db.kv.get(`tour:${userId}`))?.value as { how: string } | undefined)?.how;
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

  it('opens from the account menu in a frame of its own, and closes when the frame says so', async () => {
    await mount();
    expect(card()).toBeNull();
    await click('[data-testid="account-row"]');
    await click('[data-testid="take-tour"]');
    expect(card()?.dataset.is).toBe('asked');
    expect(frame()?.name).toMatch(/^orbit-walk:\d+$/);
    await says('ready');
    expect(card()?.dataset.ready).toBe('true');
    expect(await seen()).toBeUndefined();
    await says('done');
    await wait(320);
    expect(card()).toBeNull();
    expect(await seen()).toBe('done');
  });

  it('listens to its own frame only', async () => {
    await mount();
    await act(async () => startTour());
    await settle();
    await says('done', window);
    await says('done', frame()?.contentWindow, 'https://elsewhere.example');
    expect(card()?.dataset.is).toBe('asked');
    expect(await seen()).toBeUndefined();
  });

  it('comes up by itself once, ready to use, and never again', async () => {
    await mount();
    await wait(2200);
    // built out of sight first
    expect(card()?.dataset.is).toBe('quiet');
    await says('ready');
    expect(card()?.dataset.is).toBe('open');
    await says('skipped');
    await wait(320);
    expect(await seen()).toBe('skipped');
    await wait(4300);
    expect(card()).toBeNull();
  }, 20_000);

  it('waits while something is being written, or a card is open', async () => {
    await mount();
    await wait(2200);
    const field = document.createElement('textarea');
    field.value = 'Hi Priya';
    document.body.append(field);
    field.focus();
    await says('ready');
    expect(card()?.dataset.is).toBe('quiet');
    field.remove();
    await wait(1100);
    expect(card()?.dataset.is).toBe('open');
  }, 20_000);

  it('gives the page back when it cannot be put together, and says so if it was asked for', async () => {
    await mount();
    await act(async () => startTour());
    await settle();
    await says('failed');
    await wait(320);
    expect(card()).toBeNull();
    expect(await seen()).toBeUndefined();
    expect(document.body.textContent).toContain("The walkthrough didn't open");
    // not tried again by itself on this page
    await wait(2200);
    expect(card()).toBeNull();
  }, 20_000);

  it('does not come up once it was seen in another tab', async () => {
    await mount();
    await wait(2200);
    expect(card()?.dataset.is).toBe('quiet');
    await db.kv.put({ key: `tour:${userId}`, value: { how: 'done' } });
    await says('ready');
    await wait(50);
    expect(card()).toBeNull();
  }, 20_000);

  it('stays out of the way in tests unless asked', async () => {
    delete (globalThis as { __ORBIT_TOUR__?: string }).__ORBIT_TOUR__;
    await mount();
    await wait(2200);
    expect(card()).toBeNull();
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
