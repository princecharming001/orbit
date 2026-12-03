import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
let userId: string;

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
const q = (sel: string) => host.querySelector<HTMLElement>(sel);

/** The app shell only draws a page once the student is read; so does this. */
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

/** Type into a controlled input the way a student does. */
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle(3);
}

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

describe('Settings, Profile in a browser-only Orbit', () => {
  it('has no row about texts and email, which nothing could send from a browser', async () => {
    await mount('/settings/profile');
    expect(q('[data-testid="profile-name"]')).not.toBeNull();
    expect(q('[data-testid="settings-phone"]')).toBeNull();
    expect(host.textContent).not.toMatch(/Texts and email when Orbit is ready/);
    expect(host.textContent).not.toMatch(/Nothing is sent from this browser/);
  });

  it('keeps the name to 60 characters, with a counter once it gets long', async () => {
    await mount('/settings/profile');
    const name = q('[data-testid="profile-name"]') as HTMLInputElement;
    expect(name.maxLength).toBe(60);
    expect(q('[data-testid="profile-name-count"]')).toBeNull();
    const long = 'Alexandria Montgomery-Fitzgerald the Third of Michigan';
    await type(name, long);
    expect(q('[data-testid="profile-name-count"]')?.textContent).toBe(`${long.length} of 60`);
    expect(q('[data-testid="profile-name-error"]')).toBeNull();
  });

  it('refuses a link as a name, says so, and keeps the last good name', async () => {
    await mount('/settings/profile');
    const name = q('[data-testid="profile-name"]') as HTMLInputElement;
    await type(name, 'https://www.linkedin.com/in/alex-rivera');
    expect(q('[data-testid="profile-name-error"]')?.textContent).toBe(
      'That looks like a link. Type your name instead. Your last good one stays saved.',
    );
    expect(q('[data-testid="autosave"]')?.textContent).toBe('Fix your name to save.');
    // long enough for the autosave pause to have passed
    await settle(60);
    expect((await db.users.get(userId))?.fullName).toBe('Alex Rivera');
  });
});

describe('Settings, Goals: what you want is words', () => {
  it('says where a LinkedIn link goes and does not save it as the goal', async () => {
    // a goal written in setup, so the page has words to edit
    await saveOwnWords({ id: userId }, { aim: 'Product management' });
    await mount('/settings/goals');
    const aim = q('[data-testid="goals-aim"]') as HTMLTextAreaElement;
    expect(aim).not.toBeNull();
    await type(aim, 'https://www.linkedin.com/in/someone');
    expect(q('[data-testid="goals-aim-error"]')?.textContent).toBe(
      'That looks like a LinkedIn link. Add it in Settings, Profile instead. Your last good one stays saved.',
    );
    await settle(60);
    expect((await db.goals.get(userId))?.aim ?? '').not.toMatch(/linkedin/);
    await type(aim, 'A product management internship');
    expect(q('[data-testid="goals-aim-error"]')).toBeNull();
  });
});

describe('Settings, Integrations in a browser-only Orbit', () => {
  it('asks for the LinkedIn connections file by that name, with the three export steps', async () => {
    await mount('/settings/integrations');
    const manage =
      q('[data-testid="settings-linkedin-live-manage"]') ??
      q('[data-testid="settings-linkedin-live-connect"]');
    expect(manage).not.toBeNull();
    await act(async () => manage!.click());
    await settle(5);
    const steps = document.querySelector('[data-testid="settings-linkedin-steps"]');
    expect(steps).not.toBeNull();
    expect(steps!.querySelectorAll('li')).toHaveLength(3);
    expect(document.body.textContent).toMatch(/Upload your LinkedIn connections file/);
    expect(document.body.textContent).not.toMatch(/Upload Connections\.csv/);
  });
});
