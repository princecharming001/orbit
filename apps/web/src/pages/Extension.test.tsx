import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { adultConfirmation } from '../engine/ageTerms';
import { resetExtensionForTests } from '../lib/extension';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { installFakeExtension } from '../test/fakeExtension';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ExtensionPage } from './Extension';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let ext: ReturnType<typeof installFakeExtension> | undefined;

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  ext?.remove();
  ext = undefined;
  resetExtensionForTests();
  await leaveFakeApi();
  vi.restoreAllMocks();
});

const open = () =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/extension']}>
        <ExtensionPage />
      </MemoryRouter>,
    );
  });
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const press = async (name: string) => {
  await until(() => expect(button(name)?.disabled).toBe(false));
  await act(async () => button(name)!.click());
};
/** Lets React and the reads settle between looks, until `check` holds. */
const until = async (check: () => void) => {
  for (let i = 0; ; i++) {
    try {
      return check();
    } catch (e) {
      if (i > 150) throw e;
      await act(() => new Promise((r) => setTimeout(r, 20)));
    }
  }
};
const says = (text: string) => until(() => expect(host.textContent).toContain(text));
const pairs = (api: FakeOrbitApi) => api.calls.filter((c) => c.route === '/extension/pair').length;

describe('connecting the Chrome extension', () => {
  it('waits for a press, then hands over the code and is done', async () => {
    const { api, user } = await signInToFakeApi();
    await db.users.update(user.id, { onboardingCompletedAt: '2026-10-05T12:00:00.000Z' });
    ext = installFakeExtension({ connects: { userId: user.id } });
    await open();
    await says('Connect Orbit to LinkedIn');
    expect(host.textContent).toContain(user.fullName);
    // nothing by itself, and not under a click that was meant for the page before
    expect(button('Connect')!.disabled).toBe(true);
    expect(pairs(api)).toBe(0);
    await press('Connect');
    await says('Orbit is connected to LinkedIn');
    expect(ext.heard.filter((m) => m.type === 'orbit:connect')).toEqual([
      { type: 'orbit:connect', code: 'pair-code-1' },
    ]);
  });

  it('someone who has not set Orbit up agrees to the terms first', async () => {
    const { user } = await signInToFakeApi();
    await db.users.update(user.id, { onboardingCompletedAt: undefined });
    ext = installFakeExtension({ connects: { userId: user.id } });
    await open();
    await says('I am 18 or older');
    await act(() => new Promise((r) => setTimeout(r, 1100)));
    expect(button('Connect')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('[data-testid="ob-age-terms"]')!.click());
    await press('Connect');
    await says('Orbit is connected to LinkedIn');
    expect(await adultConfirmation(user.id)).toBeTruthy();
  });

  it('an old code says so, and Try again asks for a new one', async () => {
    const { api, user } = await signInToFakeApi();
    ext = installFakeExtension({ connects: { error: 'bad_code' } });
    await open();
    await says('Connect Orbit to LinkedIn');
    await press('Connect');
    await says('That took too long.');
    ext.state.connects = { userId: user.id };
    await press('Try again');
    await says('Orbit is connected to LinkedIn');
    expect(pairs(api)).toBe(2);
  });

  it('says when it is signed in as someone else', async () => {
    await signInToFakeApi();
    ext = installFakeExtension({ signedIn: true, userId: 'u-other' });
    await open();
    await says('signed in as someone else');
    expect(button('Connect')).toBeDefined();
  });

  it('without the extension offers no dead link', async () => {
    await signInToFakeApi();
    await open();
    await says('The Orbit extension is not in this browser');
    expect(host.textContent).toContain('not in the Chrome Web Store yet');
    expect(button('Get the extension')).toBeUndefined();
    expect(button('Connect')).toBeUndefined();
  });

  it('signed out asks for the sign-in first', async () => {
    await signInToFakeApi();
    const { clearSession } = await import('../integrations/orbitApi');
    await clearSession();
    ext = installFakeExtension();
    await open();
    await says('Sign in to connect Orbit');
    expect(ext.heard).toEqual([]);
  });
});
