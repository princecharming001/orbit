/**
 * The first seconds of People for someone with no one in it: "Add a person" is in the header while the page reads, and
 * moves into the empty page once it knows there is no one. A window opened just before that stays open.
 */
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider, useSession } from '../state/session';
import { ToastProvider } from '../ui';
import { People } from './People';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
/** As in the app: no page before it is known who is here. */
const SignedIn = () => (useSession().user ? <People /> : null);
const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

beforeEach(async () => {
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Okafor', email: 'sam@umich.edu' });
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it('"Add a person" pressed while the page reads stays open when the page turns out to be empty', async () => {
  let read = () => {};
  const reading = new Promise<void>((resolve) => {
    read = resolve;
  });
  // something else is writing to the chats: the page is up and still waiting to read them
  const writing = db.transaction('rw', db.chats, async () => {
    await db.chats.count();
    await Dexie.waitFor(reading);
  });
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/people']}>
        <SessionProvider>
          <ToastProvider>
            <SignedIn />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  expect(host.querySelector('[data-testid="people-empty-network"]')).toBeNull();
  await act(async () => host.querySelector<HTMLElement>('[data-testid="add-person"]')!.click());
  expect(document.querySelector('[data-testid="add-person-by-hand"]')).toBeTruthy();
  read();
  await writing;
  await settle();
  expect(host.querySelector('[data-testid="people-empty-network"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="add-person-by-hand"]')).toBeTruthy();
});
