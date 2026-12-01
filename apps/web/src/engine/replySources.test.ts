/**
 * One answer to "is Google connected". An Orbit account's Google lives on the server, so People's reply line reads it
 * the way Settings' Google row does: connected from sign-in, until the server says Google signed it out. It never
 * reads a Google row in this browser, which an account does not keep (the line said "Orbit cannot see your inbox"
 * while Settings showed Google connected). Without an account, that browser row is still the answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ server: true }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => api.server,
}));

import { db, wipeDatabase } from '../db/schema';
import type { SyncStatus } from '../integrations/orbitApi';
import { replySources } from './checkReplies';
import { googleSignedOut } from './serverSync';

const USER = 'u_reply_sources';
const status = (google?: string): SyncStatus =>
  ({
    counts: {},
    jobs: { pending: 0 },
    integrations: google ? [{ provider: 'google', status: google, lastSyncedAt: null }] : [],
  }) as unknown as SyncStatus;

beforeEach(async () => {
  await wipeDatabase();
  api.server = true;
});

describe('Google, as People and Settings both see it', () => {
  it('an account with no Google row in this browser: connected, as Settings says, until Google signs it out', async () => {
    expect(await db.integrations.where('userId').equals(USER).count()).toBe(0);
    for (const s of [undefined, status(), status('active')]) {
      expect(googleSignedOut(s)).toBe(false);
      expect((await replySources(USER, s)).gmail).toBe(true);
    }
    for (const out of ['needs_reauth', 'revoked', 'error']) {
      expect(googleSignedOut(status(out))).toBe(true);
      expect((await replySources(USER, status(out))).gmail).toBe(false);
    }
  });

  it('an account ignores a stale Google row this browser kept; local mode reads only that row', async () => {
    await db.integrations.put({
      id: 'int_g',
      userId: USER,
      provider: 'google',
      status: 'needs_reauth',
      scopes: [],
      syncState: {},
      connectedAt: '2026-10-01T00:00:00.000Z',
    } as never);
    expect((await replySources(USER, status('active'))).gmail).toBe(true);
    api.server = false;
    expect((await replySources(USER, status('active'))).gmail).toBe(false);
    await db.integrations.update('int_g', { status: 'active' });
    expect((await replySources(USER, status('needs_reauth'))).gmail).toBe(true);
  });
});
