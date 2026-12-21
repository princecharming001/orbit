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
// the Edit profile sheet is drawn at the top of the page, outside the host
const q = (sel: string) => document.querySelector<HTMLElement>(sel);

/** The profile page, then its Edit profile sheet. */
async function openEdit() {
  await settle(10);
  const edit = q('[data-testid="profile-edit"]');
  expect(edit).not.toBeNull();
  await act(async () => edit!.click());
  await settle(5);
}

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
    await openEdit();
    expect(q('[data-testid="profile-name"]')).not.toBeNull();
    expect(q('[data-testid="settings-phone"]')).toBeNull();
    expect(host.textContent).not.toMatch(/Texts and email when Orbit is ready/);
    expect(host.textContent).not.toMatch(/Nothing is sent from this browser/);
  });

  it('keeps the name to 60 characters, with a counter once it gets long', async () => {
    await mount('/settings/profile');
    await openEdit();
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
    await openEdit();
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

describe('Settings, Profile page', () => {
  it('shows who the student is and their numbers, with the form one click away', async () => {
    await mount('/settings/profile');
    await settle(20);
    expect(q('[data-testid="profile-page"]')).not.toBeNull();
    expect(q('[data-testid="profile-name-heading"]')?.textContent).toBe('Alex Rivera');
    expect(q('[data-testid="profile-level"]')?.textContent).toMatch(/^Level 1 · Comet/);
    expect(q('[data-testid="stat-people"]')?.textContent).toBe('0People');
    expect(q('[data-testid="stat-reply"]')?.textContent).toBe('–Reply rate');
    // nothing earned yet: every medal is a locked outline, and the hidden ones say so
    expect(q('[data-testid="medal-count"]')?.textContent).toMatch(/^0 \/ \d+$/);
    expect(q('[data-testid="medal-grid"]')).toBeNull();
    await act(async () => q('[data-testid="all-medals"]')!.click());
    expect(q('[data-testid="medal-same_day"]')?.textContent).toMatch(/\?Hidden/);
    expect(q('[data-testid="profile-name"]')).toBeNull();
  });

  it('saves a change made in the Edit profile sheet, and the page shows it', async () => {
    await mount('/settings/profile');
    await openEdit();
    expect(q('[data-testid="profile-sheet-title"]')?.textContent).toBe('Edit profile');
    await type(q('[data-testid="profile-name"]') as HTMLInputElement, 'Alex Rivera-Kim');
    await settle(80);
    expect((await db.users.get(userId))?.fullName).toBe('Alex Rivera-Kim');
    await act(async () => q('[data-testid="profile-sheet-close"]')!.click());
    await settle(5);
    expect(q('[data-testid="profile-sheet"]')).toBeNull();
    expect(q('[data-testid="profile-name-heading"]')?.textContent).toBe('Alex Rivera-Kim');
  });

  it('opens the sheet on the field a chat link names', async () => {
    // the page scrolls the field into view; this test browser has no scrolling
    Element.prototype.scrollIntoView ??= () => undefined;
    await mount('/settings/profile#school');
    await settle(20);
    expect(q('[data-testid="profile-sheet"]')).not.toBeNull();
    expect(q('#profile-school')).not.toBeNull();
  });

  it('marks a big moment as self-reported, then pins it to the trophy case', async () => {
    await mount('/settings/profile');
    await settle(20);
    await act(async () => q('[data-testid="all-medals"]')!.click());
    await act(async () => q('[data-testid="medal-got_referral"]')!.click());
    await settle(3);
    expect(q('[data-testid="self-reported"]')?.textContent).toBe('Self-reported');
    await act(async () => q('[data-testid="moment-save"]')!.click());
    await settle(10);
    expect(q('[data-testid="medal-got_referral"] [data-earned]')?.getAttribute('data-earned')).toBe('true');
    await act(async () => q('[data-testid="medal-pin"]')!.click());
    await settle(10);
    expect(q('[data-testid="pinned-got_referral"]')).not.toBeNull();
    const marks = await db.profileMarks.where('userId').equals(userId).toArray();
    expect(
      marks
        .filter((m) => !m.deletedAt)
        .map((m) => m.kind)
        .sort(),
    ).toEqual(expect.arrayContaining(['moment', 'pinned']));
    // taken back: the medal is locked again
    await act(async () => q('[data-testid="moment-clear"]')!.click());
    await settle(10);
    expect(q('[data-testid="medal-got_referral"] [data-earned]')?.getAttribute('data-earned')).toBe('false');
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
