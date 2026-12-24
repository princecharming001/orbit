/**
 * The nav, in words a student knows. A call with a person is a Conversation ("chat" is the assistant), the assistant
 * tab is called Orbit, Friends is only there for an Orbit account (NU-15). On a phone, More is a sheet of 44 px rows,
 * each with a word (PL-30). "/" and the Search button open the palette (PL-21).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatEngineProvider } from '../chat/engineContext';
import { createFakeChatEngine, type FakeChatEngine } from '../chat/testing/fakeEngine';
import { resetThread } from '../chat/ui/threadStore';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { clearPrefs } from '../integrations/prefs';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { AppShell } from './AppShell';
// the app downloads these after the first page; here they are there from the start
import '../engine/sync';
import './ActivityLine';
import './CommandPalette';
import './ShellHosts';
import './ShellWatchers';
import './tour/GetStarted';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let engine: FakeChatEngine;

async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
}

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

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const click = async (el: Element | null | undefined) => {
  expect(el, 'the element to click').toBeTruthy();
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
};
const railLabels = () => $$('[data-testid="rail"] nav a').map((a) => a.getAttribute('aria-label'));
/** the palette's search box, wherever it is drawn */
const paletteInput = () => document.body.querySelector('input[aria-label="Search people and actions"]');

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
  await setCurrentUserId(u.id);
  engine = createFakeChatEngine({ delay: 0 });
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  resetThread();
});

describe('the nav in a browser-only Orbit', () => {
  it('says Conversations, not Chats, and has no Friends', async () => {
    await mount();
    const labels = railLabels();
    expect(labels).toContain('Conversations');
    expect(labels).not.toContain('Chats');
    expect(labels).not.toContain('Friends');
    expect(labels).toEqual(expect.arrayContaining(['People', 'Drafts', 'Map', 'Discover']));
    expect($$('[data-testid="rail"] nav a[href="/chats"]')).toHaveLength(1);
  });

  it('calls the phone tab for the assistant Orbit, and keeps Friends out of More', async () => {
    await mount();
    const tabs = $$('[data-testid="tab-bar"] a').map((a) => a.textContent?.trim());
    expect(tabs[0]).toBe('Orbit');
    expect(tabs).not.toContain('Chat');
    await click($('[data-testid="tab-more"]'));
    const rows = $$('[data-testid="more-row"]').map((r) => r.textContent?.trim());
    expect(rows).toContain('Conversations');
    expect(rows).not.toContain('Friends');
  });
});

describe('the phone More sheet', () => {
  it('is titled More, with 44 px rows that each have a word, and Close and Log out the same height', async () => {
    await mount();
    await click($('[data-testid="tab-more"]'));
    const sheet = $('[data-testid="more-sheet"]')!;
    expect(sheet.querySelector('h2')?.textContent).toBe('More');
    const rows = $$('[data-testid="more-row"]');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const r of rows) {
      expect(r.className, r.textContent ?? '').toContain('min-h-11');
      expect(r.textContent?.trim().length, 'a word on every row').toBeGreaterThan(2);
      expect(r.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
    expect($('[data-testid="drawer-log-out"]')?.className).toContain('h-11');
    expect(sheet.querySelector('[aria-label="Close"]')?.className).toContain('h-11');
  });

  it('closes when a row is tapped', async () => {
    await mount();
    await click($('[data-testid="tab-more"]'));
    await click($$('[data-testid="more-row"]')[0]);
    expect($('[data-testid="more-sheet"]')).toBeNull();
  });
});

describe('Search', () => {
  it('opens from the sidebar button and from the slash key, and Escape closes it', async () => {
    await mount();
    expect(paletteInput()).toBeNull();
    await click($('[data-testid="search-button"]'));
    expect(paletteInput()).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(paletteInput()).toBeNull();
    // a slash from nowhere in particular opens it
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    });
    await settle();
    expect(paletteInput()).not.toBeNull();
  });
});
