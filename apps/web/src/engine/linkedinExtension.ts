/**
 * The student's network as the Chrome extension brought it in. The server keeps where it stands (an integration row
 * with provider `linkedin_extension`); this browser keeps a copy, as it does for live LinkedIn, so every page that
 * asks "do we have their network?" reads it in one place. It is never a LinkedIn that can send or read messages.
 */
import type { User } from '@orbit/core';
import { newId } from '@orbit/core';
import { EXTENSION_KEEP_MAX, type ExtensionPairResponse } from '@orbit/core/extension';
import { db, type IntegrationAccount } from '../db/schema';
import { type ApiResult, callApi, type SyncIntegration } from '../integrations/orbitApi';
import { serverIdOf } from './syncIds';

const PROVIDER = 'linkedin_extension';

/** The extension has brought connections in: the student's network is here. */
export function broughtByExtension(
  i: Pick<IntegrationAccount, 'provider' | 'status' | 'syncState' | 'lastSyncedAt'>,
): boolean {
  if (i.provider !== PROVIDER || i.status === 'revoked') return false;
  return !!i.lastSyncedAt || extensionRows(i) > 0;
}

/** How many connections it brought, 0 when it is not known. */
export function extensionRows(i: Pick<IntegrationAccount, 'syncState'>): number {
  const n = (i.syncState as { rows?: unknown } | undefined)?.rows;
  return typeof n === 'number' ? n : 0;
}

export async function extensionAccount(userId: string): Promise<IntegrationAccount | undefined> {
  return db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === PROVIDER && i.status !== 'revoked')
    .first();
}

const forget = (userId: string) =>
  db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === PROVIDER)
    .delete();

/** Keep this browser's copy to what the server says. A part it does not say stays as it was. */
async function keep(userId: string, said: { connections?: number; lastImportAt?: string | null }) {
  await db.transaction('rw', db.integrations, async () => {
    const row = await extensionAccount(userId);
    const next: IntegrationAccount = {
      scopes: [],
      ...row,
      id: row?.id ?? newId('int'),
      userId,
      provider: PROVIDER,
      status: 'active',
      connectedAt: row?.connectedAt ?? new Date().toISOString(),
      lastSyncedAt: said.lastImportAt ?? row?.lastSyncedAt,
      syncState: { ...row?.syncState, ...(said.connections === undefined ? {} : { rows: said.connections }) },
    };
    if (JSON.stringify(next) !== JSON.stringify(row)) await db.integrations.put(next);
  });
}

/** `extension` on /linkedin/status: how many it brought and when. Missing from a server that does not say. */
export async function mirrorExtension(
  userId: string,
  said: { connections?: number; lastImportAt?: string | null } | null | undefined,
): Promise<void> {
  if (said === undefined) return;
  if (said === null) await forget(userId);
  else await keep(userId, said);
}

/** The row on /sync/status, which every open page reads: whether it is there, and when it last brought anyone. */
export async function reconcileExtensionRow(
  userId: string,
  integrations: readonly SyncIntegration[] | undefined,
): Promise<void> {
  if (!integrations) return;
  const row = integrations.find((i) => i.provider === PROVIDER);
  if (!row || row.status === 'revoked') await forget(userId);
  else await keep(userId, { lastImportAt: row.lastSyncedAt });
}

/** A one-time code the extension signs in with. */
export const pairExtension = (): Promise<ApiResult<ExtensionPairResponse>> => callApi('/extension/pair', {});

/**
 * Tell the server who LinkedIn's own file holds too. The file is read in this browser, so the server cannot know, and
 * "remove what the extension brought" would take them out. Said after a file import, and again before a remove (the
 * first may have been offline). False when the server did not hear it.
 */
export async function keepFilePeople(userId: string): Promise<boolean> {
  if (!(await extensionAccount(userId))) return true;
  const ids = new Set<string>();
  const add = (r: { personId: string }) => {
    const id = serverIdOf(r.personId);
    if (id) ids.add(id);
  };
  const mine = <T extends { userId: string }>(r: T) => r.userId === userId;
  await db.affiliations.filter((a) => a.source === 'linkedin_csv' && mine(a)).each(add);
  await db.touchpoints.filter((t) => t.refTable === 'linkedin_csv' && mine(t)).each(add);
  const all = [...ids];
  for (let i = 0; i < all.length; i += EXTENSION_KEEP_MAX)
    if (!(await callApi('/extension/keep', { personIds: all.slice(i, i + EXTENSION_KEEP_MAX) })).ok)
      return false;
  return true;
}

/** Take out what only the extension brought, on the server; the people leave this browser with the next pull. */
export async function removeExtension(
  user: Pick<User, 'id'>,
): Promise<{ ok: true; removed: number } | { ok: false; message: string }> {
  if (!(await keepFilePeople(user.id)))
    return { ok: false, message: 'Orbit did not answer, so nothing was removed. Try again.' };
  const r = await callApi('/extension/remove', {});
  if (!r.ok) return { ok: false, message: r.message };
  await forget(user.id);
  return { ok: true, removed: r.value.removed };
}
