/** Writing style with an account: the server drafts too, so it is given every change, and its style is taken here. */
import type { User } from '@orbit/core';
import { defaultStyleCard } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { catchUpStyle } from '../../engine/voice';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { OutreachCoach } from './OutreachCoach';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let api: FakeOrbitApi;
let user: User;
let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await leaveFakeApi();
});
const settle = async () => {
  for (let i = 0; i < 30; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const press = async (id: string) => {
  await act(async () => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click());
  await settle();
};
const given = () =>
  api.calls.map((c) => (c.body as { styleCard?: { avgMessageWords: number } })?.styleCard).filter((c) => !!c);

it('gives the server each change, and what Undo went back to', async () => {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <OutreachCoach user={user} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  await press('coach-suggest-shorter');
  const shorter = (await db.styles.get(user.id))!.card.avgMessageWords;
  expect(given().at(-1)!.avgMessageWords).toBe(shorter);
  await press('style-saved-undo');
  expect(given().at(-1)!.avgMessageWords).toBeGreaterThan(shorter);
}, 30_000);

it('takes the style the server learned, and never over one set here by hand', async () => {
  const learned = { ...defaultStyleCard('warm', user.firstName), builtFromCount: 50 };
  api.state.voice = { ...api.state.voice, card: learned };
  await db.styles.clear();
  await catchUpStyle(user);
  expect((await db.styles.get(user.id))!.card.builtFromCount).toBe(50);
  const mine = { ...learned, builtFromCount: 3, custom: true };
  await db.styles.put({ userId: user.id, card: mine, updatedAt: new Date().toISOString() });
  await catchUpStyle(user);
  expect((await db.styles.get(user.id))!.card.builtFromCount).toBe(3);
}, 30_000);
