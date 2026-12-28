import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFakeExtension } from '../test/fakeExtension';
import {
  connectExtension,
  EXTENSION_STORE_URL,
  extensionSignedOut,
  importWithExtension,
  lookForExtension,
  resetExtensionForTests,
} from './extension';

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
  resetExtensionForTests();
  vi.useRealTimers();
});

describe('the Chrome extension, from the page', () => {
  it('is not here where Chrome gives the page nothing to call: Safari, Firefox, a phone', async () => {
    expect(await lookForExtension()).toEqual({ state: 'absent' });
    expect(await connectExtension('c')).toBeUndefined();
    expect(await importWithExtension()).toBe(false);
    // another extension's runtime without sendMessage is nothing to call either
    (globalThis as { chrome?: unknown }).chrome = { runtime: {} };
    expect(await lookForExtension()).toEqual({ state: 'absent' });
  });

  it('says whose it is, asked once when asked together', async () => {
    const ext = installFakeExtension({ signedIn: true, userId: 'u-1' });
    const [a, b] = await Promise.all([lookForExtension(), lookForExtension()]);
    expect(a).toMatchObject({ state: 'here', signedIn: true, userId: 'u-1', importing: false });
    expect(b).toEqual(a);
    expect(ext.heard).toEqual([{ type: 'orbit:hello' }]);
  });

  it('never throws, and gives up on one that does not answer', async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage: () => {
          throw new Error('Invalid extension id');
        },
      },
    };
    expect(await lookForExtension()).toEqual({ state: 'absent' });
    vi.useFakeTimers();
    installFakeExtension({ silent: true });
    const asked = lookForExtension();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await asked).toEqual({ state: 'absent' });
  });

  it('hands over the code, and passes on why it was refused', async () => {
    const ext = installFakeExtension({ connects: { error: 'bad_code' } });
    expect(await connectExtension('old')).toEqual({ ok: false, error: 'bad_code' });
    ext.state.connects = { userId: 'u-1' };
    expect(await connectExtension('new')).toMatchObject({ ok: true, userId: 'u-1' });
    expect(ext.heard.filter((m) => m.type === 'orbit:connect')).toEqual([
      { type: 'orbit:connect', code: 'old' },
      { type: 'orbit:connect', code: 'new' },
    ]);
  });

  it('starts an import, and an answer that is no answer counts as none', async () => {
    installFakeExtension({ signedIn: true, userId: 'u-1' });
    expect(await importWithExtension()).toBe(true);
    expect(await lookForExtension()).toMatchObject({ importing: true });
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: (_: string, __: unknown, answer: (r: unknown) => void) => answer('hi') },
    };
    expect(await lookForExtension()).toEqual({ state: 'absent' });
  });

  it('an extension that will not start says so, and Remove signs it out', async () => {
    const ext = installFakeExtension({ signedIn: false });
    expect(await importWithExtension()).toBe(false);
    ext.state.signedIn = true;
    await lookForExtension();
    extensionSignedOut();
    expect(ext.heard.at(-1)).toEqual({ type: 'orbit:signout' });
    expect(ext.state.signedIn).toBe(false);
  });

  it('names a page of the store, or nothing until there is a listing', () => {
    expect(EXTENSION_STORE_URL).toMatch(/^$|^https:\/\/chromewebstore\.google\.com\//);
  });
});
