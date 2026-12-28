/**
 * Where a friend's network stands, for the one line under their name on the Friends tab ("Ready to search", "Still
 * syncing", "Not sharing their network"). Only what the server holds is said: what their side shares with the viewer
 * (friend_share_settings), whether an import of theirs is still running (integration_accounts.sync_state, read the
 * way /sync/status reads it for the student's own setup), and how many of their people the viewer can see.
 */
import type { FriendNetworkState, FriendShareMode } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import { EXTENSION_PROVIDER, extensionImporting } from '../extension.ts';

export type AccountSync = {
  provider: string;
  status: string;
  sync_state: Record<string, Record<string, unknown> | undefined> | null;
};

/**
 * How far a friend's import is. 'running': LinkedIn's first full pass (a stage that is not done and no finished pass
 * yet) or Gmail's first, recent phase, which bring in most of the people. 'tail': only Gmail's deep phase, the slow
 * walk through years of old mail, which can take days and adds few people; a friend whose people can already be
 * searched is ready meanwhile. An account that is revoked, parked or waiting on a new sign-in is not running anything,
 * whatever its last saved stage says. A network the Chrome extension brings in runs until its last post is filed, or
 * until it has sent nothing for an hour.
 */
export function importStage(accounts: AccountSync[]): 'running' | 'tail' | 'none' {
  let tail = false;
  for (const a of accounts) {
    if (a.provider === 'linkedin') {
      if (a.status !== 'active' && a.status !== 'connecting') continue;
      const li = a.sync_state?.linkedin;
      if (li && !li.syncedAt && typeof li.stage === 'string' && li.stage !== 'done') return 'running';
    }
    if (
      a.provider === EXTENSION_PROVIDER &&
      a.status === 'active' &&
      extensionImporting(a.sync_state?.linkedin)
    )
      return 'running';
    if (a.provider === 'google') {
      if (a.status !== 'active') continue;
      const phase = (a.sync_state?.gmail?.backfill as { phase?: unknown } | undefined)?.phase;
      if (phase === 'recent') return 'running';
      if (phase === 'deep') tail = true;
    }
  }
  return tail ? 'tail' : 'none';
}

/** An import still bringing people in, first pass or the long tail. */
export function importRunning(accounts: AccountSync[]): boolean {
  return importStage(accounts) !== 'none';
}

/** Whether an import is still running for one user. */
export async function stillImporting(db: Db, userId: string): Promise<boolean> {
  const accounts = await db.sql<AccountSync>`
    select provider, status, sync_state from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider in ('google', 'linkedin', 'linkedin_extension')`;
  return importRunning(accounts);
}

/**
 * The friend's state as the viewer may know it. Not sharing comes first (nothing else matters then), a running import
 * next (more people are still on their way), then whether anyone is visible at all.
 */
export function networkState(
  mode: FriendShareMode,
  visible: number,
  importing: boolean | 'running' | 'tail' | 'none',
): FriendNetworkState {
  if (mode === 'none') return 'not_sharing';
  if (importing === true || importing === 'running') return 'syncing';
  // only the long tail of old mail is left: people to search now are ready, an empty list is still on its way
  if (importing === 'tail') return visible > 0 ? 'ready' : 'syncing';
  return visible > 0 ? 'ready' : 'empty';
}
