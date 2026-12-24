/**
 * CH-10: a phone has no sidebar, so its header carries the two things the sidebar gives a laptop: the chat history and
 * a New chat that starts on purpose. The Chat tab goes back to the chat as it stands and never ends it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatEngineProvider } from '../chat/engineContext';
import { createFakeChatEngine, type FakeChatEngine } from '../chat/testing/fakeEngine';
import { getThread, resetThread, threadActions } from '../chat/ui/threadStore';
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
                  <Route path="people" element={<div data-testid="people-page" />} />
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
const click = async (el: Element | null | undefined) => {
  expect(el, 'the element to click').toBeTruthy();
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
};
const tab = (label: string) =>
  [...host.querySelectorAll<HTMLElement>('[data-testid="tab-bar"] a')].find((a) =>
    (a.textContent ?? '').includes(label),
  );

describe('the phone header: history and a New chat on purpose (CH-10)', () => {
  beforeEach(async () => {
    // jsdom has no scrolling: the shell scrolls a new page to its top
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

  it('the header has a History and a New chat button, and the Orbit tab keeps the conversation', async () => {
    await mount();
    expect($('[data-testid="mobile-history"]')?.getAttribute('aria-label')).toBe('History');
    expect($('[data-testid="mobile-new-chat"]')?.getAttribute('aria-label')).toBe('New chat');
    // every icon-only header button has a name, and the New chat one says it in words too
    expect($('[data-testid="mobile-settings"]')?.getAttribute('aria-label')).toBe('Settings');
    expect($('[data-testid="mobile-search"]')?.getAttribute('aria-label')).toBe('Search');
    expect($('[data-testid="mobile-new-chat"]')?.textContent?.trim()).toBe('New chat');
    for (const id of ['mobile-search', 'mobile-history', 'mobile-new-chat', 'mobile-settings'])
      expect($(`[data-testid="${id}"] svg`)?.getAttribute('aria-hidden')).toBe('true');
    const chat = threadActions(engine);
    await act(async () => {
      await chat.send('Who went quiet?');
    });
    await settle();
    expect(getThread().turns.length).toBeGreaterThan(0);
    // go to another page and come back through the Chat tab: the conversation is still there
    await click(tab('People'));
    expect($('[data-testid="people-page"]')).toBeTruthy();
    await click(tab('Orbit'));
    expect($('[data-testid="chat-page"]')).toBeTruthy();
    expect(getThread().turns.length).toBeGreaterThan(0);
  });

  it('History lists earlier chats, opens one, and says what it is for a screen reader', async () => {
    await mount();
    const chat = threadActions(engine);
    await act(async () => {
      await chat.send('Who has gone quiet on me?');
    });
    chat.newChat();
    await act(async () => {
      await chat.send('Show my pipeline');
    });
    await settle();
    expect(getThread().conversation?.title).toMatch(/pipeline/i);
    await click($('[data-testid="mobile-history"]'));
    const sheet = $('[data-testid="history-sheet"]');
    expect(sheet).toBeTruthy();
    const dialog = sheet!.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-label')).toBe('History');
    const rows = [...sheet!.querySelectorAll<HTMLElement>('[data-testid="recent-item"]')];
    expect(rows.map((r) => r.textContent)).toEqual(
      expect.arrayContaining([expect.stringMatching(/quiet/i), expect.stringMatching(/pipeline/i)]),
    );
    // pin, rename and archive are there without a hover: a phone has none
    expect(sheet!.querySelectorAll('[data-testid="recent-pin"]').length).toBeGreaterThan(0);
    await click(rows.find((r) => /quiet/i.test(r.textContent ?? '')));
    // the sheet closes and that chat is on screen
    expect($('[data-testid="history-sheet"]')).toBeNull();
    expect(getThread().conversation?.title).toMatch(/quiet/i);
  });

  it('New chat starts an empty chat and closes the sheet; Escape closes it too', async () => {
    await mount();
    const chat = threadActions(engine);
    await act(async () => {
      await chat.send('Who went quiet?');
    });
    await settle();
    await click($('[data-testid="mobile-history"]'));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect($('[data-testid="history-sheet"]')).toBeNull();
    expect(getThread().turns.length).toBeGreaterThan(0);
    await click($('[data-testid="mobile-history"]'));
    await click($('[data-testid="history-new-chat"]'));
    expect($('[data-testid="history-sheet"]')).toBeNull();
    expect(getThread().turns).toEqual([]);
    // and the header's own New chat button does the same
    await act(async () => {
      await chat.send('Show my pipeline');
    });
    await settle();
    await click($('[data-testid="mobile-new-chat"]'));
    expect(getThread().turns).toEqual([]);
  });
});
