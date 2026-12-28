import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readHomeStatus, resetHomeStatusCache } from '../chat/ui/homeStatus';
import { startedProgress } from '../components/tour/GetStarted';
import { db } from '../db/schema';
import type { SyncIntegration } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { importLinkedInExport } from './linkedin';
import {
  broughtByExtension,
  extensionAccount,
  reconcileExtensionRow,
  removeExtension,
} from './linkedinExtension';
import { linkedInLiveStatus, refreshLinkedInFromServer } from './linkedinLive';

let api: FakeOrbitApi;
let user: Awaited<ReturnType<typeof signInToFakeApi>>['user'];
const AT = '2026-12-27T10:00:00.000Z';

beforeEach(async () => {
  await db.integrations.clear();
  resetHomeStatusCache();
  ({ api, user } = await signInToFakeApi());
});
afterEach(leaveFakeApi);

const fromStatus = (over: Partial<SyncIntegration> = {}) =>
  ({ provider: 'linkedin_extension', status: 'active', lastSyncedAt: AT, ...over }) as SyncIntegration;

describe('a network the extension brought in', () => {
  it('counts as their LinkedIn network, and never as a LinkedIn that can send', async () => {
    api.state.extension = { connections: 1204, lastImportAt: AT };
    await refreshLinkedInFromServer(user);
    const row = (await extensionAccount(user.id))!;
    expect(row).toMatchObject({ lastSyncedAt: AT, syncState: { rows: 1204 } });
    expect((await startedProgress(user.id)).linkedin).toBe(true);
    expect((await readHomeStatus(user.id)).linkedin).toBe(true);
    expect(await linkedInLiveStatus(user)).toMatchObject({ connected: false });
  });

  it('does not count while it is connected and has brought nobody', async () => {
    api.state.extension = { connections: 0, lastImportAt: null };
    await refreshLinkedInFromServer(user);
    expect(broughtByExtension((await extensionAccount(user.id))!)).toBe(false);
    expect((await startedProgress(user.id)).linkedin).toBe(false);
    expect((await readHomeStatus(user.id)).linkedin).toBe(false);
  });

  it('follows the sync status too, keeping the count it does not say', async () => {
    api.state.extension = { connections: 12, lastImportAt: AT };
    await refreshLinkedInFromServer(user);
    const later = '2026-12-28T10:00:00.000Z';
    await reconcileExtensionRow(user.id, [fromStatus({ lastSyncedAt: later })]);
    expect(await extensionAccount(user.id)).toMatchObject({ lastSyncedAt: later, syncState: { rows: 12 } });
    await reconcileExtensionRow(user.id, []);
    expect(await extensionAccount(user.id)).toBeUndefined();
  });

  it('people LinkedIn’s own file holds too are named to the server, after the import and before a remove', async () => {
    api.state.extension = { connections: 2, lastImportAt: AT };
    await refreshLinkedInFromServer(user);
    await importLinkedInExport(
      user,
      'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nAna,Li,https://www.linkedin.com/in/ana-li,,Beacon,Analyst,01 Oct 2026\n',
    );
    const kept = () => api.calls.filter((c) => c.route === '/extension/keep');
    await expect.poll(() => kept().length).toBe(1);
    expect((kept()[0]!.body as { personIds: string[] }).personIds).toHaveLength(1);
    expect(await removeExtension(user)).toMatchObject({ ok: true });
    expect(kept()).toHaveLength(2);
    expect(api.calls.at(-1)!.route).toBe('/extension/remove');
  });

  it('a server that says nothing about it changes nothing', async () => {
    await reconcileExtensionRow(user.id, [fromStatus()]);
    await refreshLinkedInFromServer(user);
    expect(await extensionAccount(user.id)).toBeDefined();
  });

  it('is gone from here once removed, with how many went', async () => {
    api.state.extension = { connections: 40, lastImportAt: AT };
    await refreshLinkedInFromServer(user);
    expect(await removeExtension(user)).toEqual({ ok: true, removed: 40 });
    expect(await extensionAccount(user.id)).toBeUndefined();
    await refreshLinkedInFromServer(user);
    expect(await extensionAccount(user.id)).toBeUndefined();
  });
});
