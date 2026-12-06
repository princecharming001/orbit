/**
 * "Merged for you" on People: the merges of the last 30 days that can still be taken back, and taking one back.
 *
 * Two records feed it. Every merge made in this browser keeps its own (engine/mergeUndo.ts), Orbit's and the
 * student's alike. With an Orbit account the server keeps one for each merge it made on its own
 * (supabase/functions/_shared/ingest/unmerge.ts), read with POST /people/merged and undone with POST /people/unmerge.
 * One pair merged in both places is one row, and undoing it undoes both.
 *
 * The rule is the same in both: what came to the merged person after the merge stays with the person kept, and the
 * two are marked "different people", so Orbit never joins them again.
 */
import { db } from '../db/schema';
import { callApi, isServerUser, type ServerMerged } from '../integrations/orbitApi';
import { listMerged, MERGED_LIST_DAYS, MERGED_LIST_MAX, undoMerge } from './mergeUndo';
import { pullNow } from './serverSync';

export interface MergedItem {
  /** one per pair */
  key: string;
  /** the person kept */
  personId: string;
  name: string;
  at: string;
  /** Orbit merged them on its own, or the student did */
  by: 'orbit' | 'student';
  /** the record kept in this browser */
  localId?: string;
  /** the record kept on Orbit's server */
  serverId?: string;
}

/** The server's list; empty when signed out, offline, or the server does not have the route yet. */
async function serverMerged(userId: string): Promise<ServerMerged[]> {
  if (!isServerUser(userId)) return [];
  const r = await callApi('/people/merged', {}).catch(() => undefined);
  return r?.ok && Array.isArray(r.value.merged) ? r.value.merged : [];
}

/** Newest first, the last 30 days, at most 20. `server: false` reads only this browser's own (no request). */
export async function mergedForYou(
  userId: string,
  o: { now?: Date; server?: boolean } = {},
): Promise<MergedItem[]> {
  const now = o.now ?? new Date();
  const [local, server] = await Promise.all([
    listMerged(userId, now),
    o.server === false ? [] : serverMerged(userId),
  ]);
  const since = now.getTime() - MERGED_LIST_DAYS * 86_400_000;
  const byPair = new Map<string, MergedItem>();
  for (const s of server) {
    if (!(Date.parse(s.at) > since)) continue;
    // the name as this browser has it (the student may have corrected it here)
    const here = await db.people.get(s.personId);
    const key = `${s.personId}|${s.mergedId}`;
    byPair.set(key, {
      key,
      personId: s.personId,
      name: here?.displayName ?? s.name,
      at: s.at,
      by: 'orbit',
      serverId: s.id,
    });
  }
  for (const l of local) {
    const key = `${l.personId}|${l.mergedId}`;
    const both = byPair.get(key);
    if (both) both.localId = l.id;
    else byPair.set(key, { key, personId: l.personId, name: l.name, at: l.at, by: l.by, localId: l.id });
  }
  return [...byPair.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MERGED_LIST_MAX);
}

/** How long the server holds a change back from a pull (its `pullLagMs`), and a little more. */
const PULL_AFTER_MS = 2500;

export type UndoMergedResult =
  | { status: 'undone' }
  /** the person kept is no longer there, or it was undone already */
  | { status: 'gone' }
  /** the server could not be reached; `message` is plain words */
  | { status: 'failed'; message: string };

/**
 * Take a merge back, wherever its record is kept. The server's goes first: when it cannot be reached nothing has
 * changed here either, so the row stays and the student can try again.
 */
export async function undoMerged(
  userId: string,
  item: Pick<MergedItem, 'localId' | 'serverId'>,
  o: { now?: Date; pullAfterMs?: number } = {},
): Promise<UndoMergedResult> {
  let undone = false;
  if (item.serverId) {
    const r = await callApi('/people/unmerge', { mergeId: item.serverId });
    if (r.ok) undone = true;
    else if (r.status !== 404 && r.status !== 409) return { status: 'failed', message: r.message };
  }
  if (item.localId) undone = (await undoMerge(userId, item.localId, o.now)) === 'undone' || undone;
  if (!undone) return { status: 'gone' };
  // the person the server split off comes down with the next pull
  if (item.serverId)
    setTimeout(() => void pullNow(userId).catch(() => undefined), o.pullAfterMs ?? PULL_AFTER_MS);
  return { status: 'undone' };
}

/** "today", "yesterday", "3 days ago", "last week", "2 weeks ago": when a merge on the list happened. */
export function mergedAgo(at: string, now = new Date()): string {
  const days = Math.floor(Math.max(0, now.getTime() - Date.parse(at)) / 86_400_000);
  if (!(days >= 1)) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return days < 14 ? 'last week' : `${Math.floor(days / 7)} weeks ago`;
}
