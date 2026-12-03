import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixturePerson } from '../../chat/testing/fixtures';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { DEMO_USER_ID } from '../../engine/demo';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { DataActions, lossLine } from './DataActions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let userId: string;

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <DataActions policy={<p data-testid="policy">policy</p>} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 15; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
}

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const press = (el: Element | null) => act(async () => (el as HTMLElement).click());
const buttonNamed = (name: RegExp) =>
  [...document.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''));

async function profile(id?: string) {
  const u = await createLocalUser({
    ...(id ? { id } : {}),
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
}

describe('Settings, Data & privacy (this browser)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('says in one line what each action does, and offers no Reset to demo to a real student', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await profile();
    await mount();
    expect($('settings-export')?.textContent).toBe('Download my data');
    expect(host.textContent).toMatch(/One file with your people, chats, notes and drafts/);
    expect($('settings-delete-data')?.textContent).toBe('Delete all data');
    expect(host.textContent).toMatch(/Clears everything Orbit keeps in this browser/);
    expect($('settings-reset-demo')).toBeNull();
    expect(host.textContent).not.toMatch(/Reset to demo/);
    expect($('policy')).not.toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('asks in its own dialog, names what is lost, and deletes only after the button', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await profile();
    await db.people.bulkPut([0, 1, 2].map((i) => fixturePerson(i, { userId })));
    await mount();
    await press($('settings-delete-data'));
    const d = dialog()!;
    expect(d.getAttribute('aria-label')).toBe('Delete everything in this browser?');
    expect(d.textContent).toContain('3 people, and every chat, note, draft and setting');
    expect(d.textContent).toContain('cannot be undone');
    expect(d.textContent).toContain('Download your data first');
    expect(confirmSpy).not.toHaveBeenCalled();
    // Cancel changes nothing
    await press(buttonNamed(/^Cancel$/)!);
    expect(dialog()).toBeNull();
    expect(await db.people.count()).toBe(3);
    // the red button does it
    await press($('settings-delete-data'));
    await press($('settings-delete-data-confirm'));
    await vi.waitFor(async () => expect(await db.people.count()).toBe(0));
  });

  it('offers Reset to demo only inside the demo, and asks in its own dialog there too', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await profile(DEMO_USER_ID);
    await mount();
    expect($('settings-reset-demo')?.textContent).toBe('Reset to demo');
    await press($('settings-reset-demo'));
    expect(dialog()?.getAttribute('aria-label')).toBe('Start the demo over?');
    expect(dialog()?.textContent).toContain('Anything you changed in it is lost');
    await press(buttonNamed(/^Cancel$/)!);
    expect(dialog()).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('counts what is lost in words', () => {
    expect(lossLine(0)).toBe('every chat, note, draft and setting.');
    expect(lossLine(1)).toBe('1 person, and every chat, note, draft and setting.');
    expect(lossLine(214)).toBe('214 people, and every chat, note, draft and setting.');
  });
});
