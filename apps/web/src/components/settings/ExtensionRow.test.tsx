import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { refreshLinkedInFromServer } from '../../engine/linkedinLive';
import { resetExtensionForTests } from '../../lib/extension';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { installFakeExtension } from '../../test/fakeExtension';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { LinkedInImportButton } from '../LinkedInImport';
import { ExtensionRow } from './ExtensionRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await db.integrations.clear();
  ({ api, user } = await signInToFakeApi());
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(globalThis, 'chrome');
  resetExtensionForTests();
  await leaveFakeApi();
});

const show = async () => {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ExtensionRow user={user} />
            <LinkedInImportButton label="Import from LinkedIn" />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await until(() => expect(id('linkedin-import')).toBeTruthy());
};
const id = (x: string) => document.querySelector<HTMLElement>(`[data-testid="${x}"]`);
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

describe('the extension in Settings and beside the file import', () => {
  it('with no extension and no listing, nothing new is shown', async () => {
    await show();
    // the extension was asked, and answered
    await act(() => new Promise((r) => setTimeout(r, 60)));
    expect(id('settings-extension')).toBeNull();
    expect(id('linkedin-import-extension')).toBeNull();
    expect(host.textContent).toContain('Import from LinkedIn');
  });

  it('signed in as someone else, it is not offered here', async () => {
    installFakeExtension({ signedIn: true, userId: 'u-other' });
    await show();
    // the extension was asked, and answered
    await act(() => new Promise((r) => setTimeout(r, 60)));
    expect(id('settings-extension')).toBeNull();
    expect(id('linkedin-import-extension')).toBeNull();
  });

  it('here and theirs: Import asks the extension', async () => {
    const ext = installFakeExtension({ signedIn: true, userId: user.id });
    await show();
    await until(() => expect(id('linkedin-import-extension')).toBeTruthy());
    expect(id('settings-extension-state')!.textContent).toBe('Connected');
    await act(async () => id('linkedin-import-extension')!.click());
    // the first time, what it does comes first
    await until(() => expect(id('extension-import-notice')).toBeTruthy());
    expect(ext.heard.some((m) => m.type === 'orbit:import')).toBe(false);
    await act(async () => id('extension-import-start')!.click());
    expect(ext.heard.at(-1)).toEqual({ type: 'orbit:import' });
    await until(() => expect(id('linkedin-import-extension')!.textContent).toContain('Importing'));
  });

  it('says what it brought, and Remove takes a second press', async () => {
    // still says it is signed in after its sign-in ended on the server
    installFakeExtension({ signedIn: true, userId: user.id });
    api.state.extension = { connections: 1204, lastImportAt: new Date().toISOString() };
    await refreshLinkedInFromServer(user);
    await show();
    await until(() => expect(id('settings-extension-manage')).toBeTruthy());
    await act(async () => id('settings-extension-manage')!.click());
    await until(() =>
      expect(id('settings-extension-panel')!.textContent).toContain('1,204 connections, updated'),
    );
    await act(async () => id('settings-extension-remove')!.click());
    const removes = () => api.calls.filter((c) => c.route === '/extension/remove').length;
    expect(removes()).toBe(0);
    expect(id('settings-extension-confirm')!.textContent).toContain('only it brought in');
    await act(async () => id('settings-extension-confirm-remove')!.click());
    await until(() => expect(id('settings-extension')).toBeNull());
    expect(removes()).toBe(1);
  });
});
