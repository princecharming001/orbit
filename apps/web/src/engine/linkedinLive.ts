/**
 * Live LinkedIn: the student's own LinkedIn account connected through Unipile (integrations/unipile.ts), synced into
 * Orbit through the same path as the Connections.csv export. The account is one integration row (provider
 * `linkedin_live`) holding Unipile's account id in `externalAccountId`, a status and `syncState {rows, lastSyncedAt}`.
 * The sample student uses the mock connector (integrations/connectorsMock.ts): connect succeeds at once with no popup.
 *
 * Until the Unipile key is pasted the proxy answers "unconfigured", and every function here says so in a typed
 * result, so the UI can offer the export instead.
 */
import type { Person, User } from '@orbit/core';
import {
  differentLinkedInProfiles,
  linkedInSlug,
  newId,
  normalizeLinkedInUrl,
  peopleNamedSteps,
} from '@orbit/core';
import { allPeople } from '../db/rows';
import { db, type IntegrationAccount } from '../db/schema';
import { MOCK_ACCOUNT_ID, usesMockConnectors } from '../integrations/mockFlag';
import { callApi, isServerUser } from '../integrations/orbitApi';
import {
  disconnectLinkedInAccount,
  LINKEDIN_BUSY_STATUS,
  type LinkedInAccountHealth,
  type LiveConnection,
  linkedInAccountHealth,
  linkedInConnections,
  linkedInConnectStatus,
  linkedInMe,
  MUTUALS_LATER,
  type Mutual,
  mutualConnections,
  SEARCH_LIMIT_STATUS,
  sendLinkedInMessage,
  startLinkedInConnect,
  unipileConfigured,
} from '../integrations/unipile';
import { track } from '../lib/analytics';
import { endActivity, progressActivity, startActivity } from './activity';
import { sliced } from './breathe';
import { generateBrief, recommendationsRefresh } from './brief';
import { accountLinkedInReader, forgetAccountLinkedInReader, liveAccountFor } from './enrichment/sources';
import { importLiveConnections } from './linkedin';
// (a cycle: linkedinActivity reads the account row from here; neither uses the other while loading)
import { syncLinkedInActivity } from './linkedinActivity';
import { mirrorExtension } from './linkedinExtension';
import {
  ALREADY_INVITED_TEXT,
  blockForStatus,
  LINKEDIN_BLOCKS,
  type LinkedInBlock,
  type LinkedInFix,
  NOTE_LIMIT_TEXT,
} from './linkedinSendWords';

export type LiveConnectResult =
  | { ok: true; rows: number; added: number }
  | { ok: false; reason: 'unconfigured' | 'cancelled' | 'error'; message: string };

export type LiveSyncResult =
  | { ok: true; rows: number; added: number; updated: number; recommended: number }
  | { ok: false; reason: 'not_connected' | 'unconfigured' | 'error'; message: string };

/** LinkedIn linked through Orbit's server, while this browser is signed out of Orbit. */
export const SIGN_IN_AGAIN = 'Sign in to Orbit again to keep LinkedIn syncing. It is still connected.';

/** A LinkedIn row Orbit's server linked: it holds no browser token, only the account id. */
function serverLinked(row: { accessToken?: string; syncState?: unknown }): boolean {
  return !row.accessToken && !!(row.syncState as { server?: boolean } | undefined)?.server;
}

/** What the UI says while the Unipile key is not pasted yet. */
export const LIVE_SOON =
  "LinkedIn can't be connected right now. Try again in a little while, or later from Settings.";

/** A sync older than this is redone when the app opens. */
export const AUTO_SYNC_AFTER_MS = 24 * 60 * 60 * 1000;
/** Every connection is read again after this long (the daily syncs between read only the newest). */
export const FULL_SYNC_AFTER_MS = 7 * AUTO_SYNC_AFTER_MS;

/** Live connect is offered: the build has the proxy, or this is the sample student (mock connector). */
export function liveLinkedInAvailable(user: User): boolean {
  // account mode: orbit-api links LinkedIn (POST /linkedin/connect/start) and syncs it on the server
  return usesMockConnectors(user.id) || unipileConfigured() || isServerUser(user.id);
}

/** The live LinkedIn row for a user, if any (a disconnected one is kept as `revoked`). */
export async function liveLinkedInAccount(userId: string): Promise<IntegrationAccount | undefined> {
  return db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === 'linkedin_live')
    .first();
}

const isConnected = (row: IntegrationAccount | undefined): row is IntegrationAccount =>
  !!row && row.status !== 'revoked' && !!row.externalAccountId;

/** A link Orbit's server parked while the student was away (plan 35 E5). */
const isParked = (row: IntegrationAccount | undefined): boolean =>
  !!row &&
  (row.status === 'revoked' || !row.externalAccountId) &&
  (row.syncState as { parked?: unknown } | undefined)?.parked === true;

async function saveAccount(
  userId: string,
  patch: Partial<IntegrationAccount>,
  now = new Date(),
): Promise<IntegrationAccount> {
  const existing = await liveLinkedInAccount(userId);
  const row: IntegrationAccount = {
    scopes: [],
    syncState: {},
    ...existing,
    id: existing?.id ?? newId('int'),
    userId,
    provider: 'linkedin_live',
    status: 'active',
    // a reconnect after a disconnect is a new connection
    connectedAt: existing && existing.status !== 'revoked' ? existing.connectedAt : now.toISOString(),
    ...patch,
  };
  await db.integrations.put(row);
  return row;
}

/**
 * What Settings says when Orbit's server parked the student's LinkedIn link while they were away (plan 35 E5): the
 * account was unlinked at Unipile, everything already synced stayed, and reconnecting picks up from the last sync.
 */
export const LINKEDIN_PARKED =
  'LinkedIn is paused while you were away. Reconnect to pick up where you left off.';

/** What Settings says when the server's LinkedIn sync stopped on an error (it retries on Sync now). */
export const SERVER_SYNC_STOPPED = "LinkedIn's sync stopped on Orbit's server. Try Sync now.";

/**
 * Account mode: Orbit's server holds the LinkedIn account and syncs it, so the row in this browser mirrors what the
 * server says (how many connections, when it last synced, signed out or not). Without this the row kept whatever it
 * held at connect time: 0 connections, never synced, and any error an older browser-side read left on it.
 * Gives false when there is nothing to mirror (not an account, or the server did not answer).
 */
export async function refreshLinkedInFromServer(
  user: Pick<User, 'id'>,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!isServerUser(user.id) || usesMockConnectors(user.id)) return false;
  const st = await callApi('/linkedin/status', {}, { signal });
  if (!st.ok) return false;
  const v = st.value;
  await mirrorExtension(user.id, v.extension);
  const row = await liveLinkedInAccount(user.id);
  if (v.status === 'not_connected') {
    if (isConnected(row) || isParked(row))
      await db.integrations.update(row!.id, {
        status: 'revoked',
        externalAccountId: undefined,
        lastError: undefined,
        syncState: { ...(row!.syncState ?? {}), parked: false },
      });
    return true;
  }
  // parked while away: not linked, so nothing calls LinkedIn, and Settings offers Reconnect LinkedIn
  if (v.status === 'parked') {
    await saveAccount(user.id, {
      status: 'revoked',
      externalAccountId: undefined,
      accessToken: undefined,
      lastError: LINKEDIN_PARKED,
      lastSyncedAt: v.lastSyncedAt ?? row?.lastSyncedAt,
      syncState: { ...(row?.syncState ?? {}), rows: v.relations, server: true, parked: true },
    });
    return true;
  }
  // still signing in: the connect flow owns the row until the account turns active
  if (v.status === 'connecting' && !isConnected(row)) return true;
  await saveAccount(user.id, {
    externalAccountId: v.accountId ?? row?.externalAccountId ?? 'orbit-api',
    status: v.status === 'active' || v.status === 'connecting' ? 'active' : 'error',
    lastError:
      v.status === 'needs_reauth'
        ? LINKEDIN_SIGNED_OUT
        : v.status === 'error'
          ? SERVER_SYNC_STOPPED
          : undefined,
    lastSyncedAt: v.lastSyncedAt ?? row?.lastSyncedAt,
    accessToken: undefined,
    syncState: { ...(row?.syncState ?? {}), rows: v.relations, server: true, parked: false },
  });
  return true;
}

// how the hosted sign-in is waited on; tests shorten it. LinkedIn may ask the student to approve the sign-in in its
// app, and Unipile reports the new account a while after its window closes, so Orbit keeps waiting for 15 minutes.
let poll = { everyMs: 2000, tries: 450 };
/** how long the window may stay closed with nothing from LinkedIn before the student is offered to try again */
const CLOSED_WAIT_MS = 20_000;
export function setLivePollForTests(p: { everyMs: number; tries: number } | undefined): void {
  poll = p ?? { everyMs: 2000, tries: 450 };
}

/** Where connecting and reading LinkedIn stands, for the banner every page shows while it runs. */
export interface LinkedInProgress {
  phase: 'signin' | 'finishing' | 'reading' | 'analyzing' | 'done' | 'failed';
  /** connections read so far, or people added */
  count?: number;
  /** while analyzing: LinkedIn messages read so far (the 1:1 chat history, for closeness) */
  messages?: number;
  message?: string;
  at: number;
}
let progress: LinkedInProgress | undefined;
const progressListeners = new Set<() => void>();
export function linkedInProgress(): LinkedInProgress | undefined {
  return progress;
}
export function subscribeLinkedInProgress(fn: () => void): () => void {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}
/** While a quiet background refresh runs, the progress card stays away (a failure is still on the account row). */
let quietSync = false;

/** A failure the student closed is not raised again for a day (the account row in Settings still says it). */
const DISMISSED_KEY = 'orbit.linkedin.dismissedFailure';
const DISMISSED_MS = 24 * 3_600_000;
function dismissedRecently(message: string | undefined): boolean {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? 'null') as {
      message?: string;
      at?: number;
    } | null;
    return !!v?.at && v.message === (message ?? '') && Date.now() - v.at < DISMISSED_MS;
  } catch {
    return false;
  }
}

function setProgress(p: Omit<LinkedInProgress, 'at'> | undefined): void {
  if (quietSync && p) return;
  if (p?.phase === 'failed' && dismissedRecently(p.message)) return;
  progress = p && { ...p, at: Date.now() };
  for (const fn of progressListeners) fn();
}
export function clearLinkedInProgress(): void {
  setProgress(undefined);
}
/** The student closed the card: a failure stays closed for a day. */
export function dismissLinkedInProgress(): void {
  if (progress?.phase === 'failed')
    try {
      localStorage.setItem(
        DISMISSED_KEY,
        JSON.stringify({ message: progress.message ?? '', at: Date.now() }),
      );
    } catch {
      // storage may be off; it is then only closed for this visit
    }
  setProgress(undefined);
}

/** A sign-in that was started and not finished, kept so a reload picks the wait back up. */
const PENDING_KEY = 'orbit.linkedin.pending';
const PENDING_MAX_MS = 15 * 60_000;
function savePending(userId: string, ref: string | undefined): void {
  try {
    if (ref) localStorage.setItem(PENDING_KEY, JSON.stringify({ userId, ref, at: Date.now() }));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // storage may be off; the wait then only lasts this visit
  }
}
function readPending(userId: string): string | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as {
      userId?: string;
      ref?: string;
      at?: number;
    } | null;
    if (!v?.ref || v.userId !== userId || !v.at || Date.now() - v.at > PENDING_MAX_MS) return undefined;
    return v.ref;
  } catch {
    return undefined;
  }
}

/**
 * A sign-in started before a reload: wait for Unipile's report of the account in the background, then finish
 * connecting and read the connections. Does nothing when no sign-in is pending.
 */
export async function resumeLinkedInConnect(user: User): Promise<LiveConnectResult | undefined> {
  if (isServerUser(user.id) || usesMockConnectors(user.id) || !unipileConfigured()) return undefined;
  const ref = readPending(user.id);
  if (!ref) return undefined;
  if (isConnected(await liveLinkedInAccount(user.id))) {
    savePending(user.id, undefined);
    return undefined;
  }
  setProgress({ phase: 'finishing' });
  for (let i = 0; i < poll.tries; i++) {
    const st = await linkedInConnectStatus(ref);
    if (st.ok && st.value.status === 'connected' && st.value.accountId) {
      savePending(user.id, undefined);
      return finishConnect(user, st.value.accountId, st.value.token, {});
    }
    if (st.ok && st.value.status === 'error') break;
    if (!readPending(user.id)) break;
    await sleep(poll.everyMs);
  }
  savePending(user.id, undefined);
  setProgress({
    phase: 'failed',
    message: 'LinkedIn sign-in did not finish. Turn LinkedIn on again in Settings.',
  });
  return undefined;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Connect the student's LinkedIn live and bring their connections in. Opens Unipile's hosted sign-in in a popup and
 * waits for it to finish (the sample student skips the popup), records the account, then runs the first sync.
 */
export async function connectLinkedInLive(
  user: User,
  opts: { onProgress?: (count: number) => void; signal?: AbortSignal } = {},
): Promise<LiveConnectResult> {
  if (isServerUser(user.id)) return connectViaServer(user, opts);
  // signed out of Orbit, with LinkedIn linked through the server: signing in again brings it back (a second Unipile
  // account would be billed on its own and refused by the server's token check)
  const linked = await liveLinkedInAccount(user.id);
  if (linked && serverLinked(linked) && !usesMockConnectors(user.id))
    return { ok: false, reason: 'error', message: SIGN_IN_AGAIN };
  let accountId: string | undefined;
  let accessToken: string | undefined;
  if (usesMockConnectors(user.id)) accountId = MOCK_ACCOUNT_ID;
  else {
    if (!unipileConfigured()) return { ok: false, reason: 'unconfigured', message: LIVE_SOON };
    // an account LinkedIn signed out is signed in again, not replaced: Unipile bills per account
    const prior = await liveLinkedInAccount(user.id);
    const reconnect =
      prior && prior.status !== 'revoked' && prior.externalAccountId && prior.accessToken
        ? { reconnectAccountId: prior.externalAccountId, token: prior.accessToken }
        : {};
    const start = await startLinkedInConnect({ signal: opts.signal, ...reconnect });
    if (!start.ok)
      return start.reason === 'unconfigured'
        ? { ok: false, reason: 'unconfigured', message: LIVE_SOON }
        : { ok: false, reason: 'error', message: start.message };
    const win =
      typeof window !== 'undefined'
        ? window.open(start.value.url, 'orbit-linkedin', 'width=520,height=680')
        : null;
    if (!win)
      return {
        ok: false,
        reason: 'error',
        message: 'Your browser blocked the LinkedIn window. Allow pop-ups for Orbit and try again.',
      };
    savePending(user.id, start.value.ref);
    setProgress({ phase: 'signin' });
    let closedAt: number | undefined;
    for (let i = 0; i < poll.tries && !accountId; i++) {
      // closed for a while with nothing from LinkedIn: the student gets a way to try again, not an endless wait
      if (closedAt !== undefined && Date.now() - closedAt > CLOSED_WAIT_MS) break;
      // every two seconds for the first half minute, then every ten: the sign-in takes a while once the window closes
      await sleep(i < 15 ? poll.everyMs : poll.everyMs * 5, opts.signal);
      if (opts.signal?.aborted) break;
      // the window closed: LinkedIn may still be waiting on the student's approval in its app, and Unipile reports
      // the new account a little after its success page closes, so Orbit keeps waiting
      if (win.closed && progress?.phase === 'signin') setProgress({ phase: 'finishing' });
      if (win.closed) closedAt ??= Date.now();
      const st = await linkedInConnectStatus(start.value.ref, { signal: opts.signal, ...reconnect });
      if (st.ok && st.value.status === 'connected' && st.value.accountId) {
        accountId = st.value.accountId;
        accessToken =
          st.value.token ?? (accountId === prior?.externalAccountId ? prior?.accessToken : undefined);
        // a new account after all (the reconnect could not be used): the old one is not left behind, billed
        if (prior?.externalAccountId && prior.externalAccountId !== accountId && prior.accessToken)
          void disconnectLinkedInAccount(prior.externalAccountId, { token: prior.accessToken }).catch(
            () => false,
          );
      } else if (st.ok && st.value.status === 'error') {
        closeQuietly(win);
        return failed(user.id, st.value.message ?? 'LinkedIn sign-in did not finish.');
      } else if (!st.ok && st.reason === 'unconfigured') {
        closeQuietly(win);
        savePending(user.id, undefined);
        setProgress(undefined);
        return { ok: false, reason: 'unconfigured', message: LIVE_SOON };
      }
    }
    closeQuietly(win);
    if (opts.signal?.aborted) {
      savePending(user.id, undefined);
      setProgress(undefined);
      return { ok: false, reason: 'cancelled', message: 'Stopped connecting LinkedIn.' };
    }
    if (!accountId)
      return failed(
        user.id,
        win.closed
          ? 'LinkedIn sign-in did not finish. If LinkedIn asked you to approve the sign-in in its app, do that, then turn LinkedIn on again.'
          : 'LinkedIn sign-in timed out. Try again.',
      );
    savePending(user.id, undefined);
  }
  if (!accountId) return failed(user.id, 'LinkedIn sign-in did not finish. Try again.');
  return finishConnect(user, accountId, accessToken, opts);
}

function failed(userId: string, message: string): LiveConnectResult {
  savePending(userId, undefined);
  setProgress({ phase: 'failed', message });
  return { ok: false, reason: 'error', message };
}

/** The account is linked: save it, take the student's photo, read their connections, then look for who to meet. */
async function finishConnect(
  user: User,
  accountId: string,
  accessToken: string | undefined,
  opts: { onProgress?: (count: number) => void; signal?: AbortSignal },
): Promise<LiveConnectResult> {
  await saveAccount(user.id, {
    externalAccountId: accountId,
    accessToken,
    status: 'active',
    lastError: undefined,
  });
  // the student's LinkedIn photo becomes their picture in Orbit straight away, before the connections import
  if (!usesMockConnectors(user.id))
    await adoptLinkedInPhoto(user.id, accountId, accessToken, { replace: true });
  // (a finished sync starts the enrichment waterfall in the background: see syncLinkedInLive)
  const r = await syncLinkedInLive(user, opts);
  if (r.ok) return { ok: true, rows: r.rows, added: r.added };
  setProgress({ phase: 'failed', message: r.message });
  return {
    ok: false,
    reason: r.reason === 'unconfigured' ? 'unconfigured' : 'error',
    message: r.reason === 'unconfigured' ? LIVE_SOON : r.message,
  };
}

/**
 * Account mode: orbit-api opens Unipile's hosted sign-in (the webhook finishes the link on the server), Orbit waits
 * for /linkedin/status to say it is active, and the connections arrive with the next pull.
 */
async function connectViaServer(
  user: User,
  opts: { onProgress?: (count: number) => void; signal?: AbortSignal },
): Promise<LiveConnectResult> {
  const start = await callApi('/linkedin/connect/start', {}, { signal: opts.signal });
  if (!start.ok)
    return start.reason === 'unconfigured'
      ? {
          ok: false,
          reason: 'unconfigured',
          message: LIVE_SOON,
        }
      : { ok: false, reason: 'error', message: start.message };
  const win =
    typeof window !== 'undefined'
      ? window.open(start.value.url, 'orbit-linkedin', 'width=520,height=680')
      : null;
  if (!win)
    return {
      ok: false,
      reason: 'error',
      message: 'Your browser blocked the LinkedIn window. Allow pop-ups for Orbit and try again.',
    };
  let closedAt: number | undefined;
  for (let i = 0; i < poll.tries; i++) {
    await sleep(poll.everyMs, opts.signal);
    if (opts.signal?.aborted)
      return { ok: false, reason: 'cancelled', message: 'Stopped connecting LinkedIn.' };
    const st = await callApi('/linkedin/status', {}, { signal: opts.signal, live: true });
    if (st.ok && st.value.status === 'active') {
      closeQuietly(win);
      track('linkedin_connected');
      // a "not connected" answer kept from before the sign-in no longer stands: mutuals and photos read at once
      forgetAccountLinkedInReader();
      await saveAccount(user.id, {
        externalAccountId: st.value.accountId ?? 'orbit-api',
        status: 'active',
        lastError: undefined,
        lastSyncedAt: st.value.lastSyncedAt ?? undefined,
        syncState: { rows: st.value.relations, server: true },
      });
      // the server imports after sign-in turns active, so wait for its count to show up and settle before reporting
      // (returning at once always said 0 connections imported)
      let rows = st.value.relations;
      let still = 0;
      for (let j = 0; j < 45 && still < 3; j++) {
        opts.onProgress?.(rows);
        await sleep(2000, opts.signal);
        if (opts.signal?.aborted) break;
        const next = await callApi('/linkedin/status', {}, { signal: opts.signal, live: true });
        const n = next.ok ? next.value.relations : rows;
        still = n > 0 && n === rows ? still + 1 : 0;
        rows = n;
      }
      opts.onProgress?.(rows);
      return { ok: true, rows, added: rows };
    }
    if (st.ok && (st.value.status === 'error' || st.value.status === 'needs_reauth')) {
      closeQuietly(win);
      return { ok: false, reason: 'error', message: 'LinkedIn sign-in did not finish. Try again.' };
    }
    // closed: LinkedIn may still be waiting on an approval in its app, so a little longer, then a way to try again
    if (win.closed) closedAt ??= Date.now();
    if (closedAt !== undefined && Date.now() - closedAt > CLOSED_WAIT_MS)
      return {
        ok: false,
        reason: 'cancelled',
        message: 'The LinkedIn window was closed before sign-in finished.',
      };
  }
  closeQuietly(win);
  return { ok: false, reason: 'error', message: 'LinkedIn sign-in timed out. Try again.' };
}

function closeQuietly(win: Window | null) {
  try {
    win?.close();
  } catch {
    // the popup may already be closed
  }
}

/**
 * Pull the student's connections again and upsert them (nobody is doubled; job changes are noticed). Writes the
 * row's status and syncState, and refreshes recommendations and the brief, like an export upload does.
 */
type SyncOptions = {
  onProgress?: (count: number) => void;
  signal?: AbortSignal;
  now?: Date;
  /** only the newest connections, up to the first one already stored (the daily sync between full pulls) */
  newest?: boolean;
  /** a background refresh after the first full sync: no progress card (the status line still says it) */
  quiet?: boolean;
};

/** The sync running for each student: a second ask while one runs (the app opening twice over) joins it. */
const syncing = new Map<string, Promise<LiveSyncResult>>();

export function syncLinkedInLive(user: User, opts: SyncOptions = {}): Promise<LiveSyncResult> {
  const running = syncing.get(user.id);
  if (running) return running;
  const job = syncLinkedInLiveRun(user, opts).finally(() => syncing.delete(user.id));
  syncing.set(user.id, job);
  return job;
}

async function syncLinkedInLiveRun(user: User, opts: SyncOptions): Promise<LiveSyncResult> {
  quietSync = !!opts.quiet;
  startActivity('linkedin-sync', 'Reading your LinkedIn');
  try {
    const r = await syncLinkedInLiveOnce(user, {
      ...opts,
      onProgress: (count) => {
        progressActivity('linkedin-sync', count, { text: 'Reading your LinkedIn connections' });
        opts.onProgress?.(count);
      },
    });
    // then, in the background: profiles, logos and schools for the people the student knows, and LinkedIn for the
    // ones known only from mail and texts (engine/enrichment)
    if (r.ok) void import('./enrichment').then((m) => m.scheduleEnrichment(user)).catch(() => undefined);
    // the student's own profile, read in full once LinkedIn is connected (again every two weeks)
    if (r.ok) void import('./selfProfile').then((m) => m.readOwnProfile(user)).catch(() => undefined);
    return r;
  } catch (e) {
    // something LinkedIn sent that Orbit could not read: say so on the row instead of failing silently
    const message = `The sync stopped partway (${e instanceof Error ? e.message : 'unexpected answer'}). Try Sync now.`;
    setProgress({ phase: 'failed', message });
    const row = await liveLinkedInAccount(user.id);
    if (row) await db.integrations.update(row.id, { lastError: message });
    return { ok: false, reason: 'error', message };
  } finally {
    quietSync = false;
    endActivity('linkedin-sync');
  }
}

async function syncLinkedInLiveOnce(
  user: User,
  opts: { onProgress?: (count: number) => void; signal?: AbortSignal; now?: Date; newest?: boolean } = {},
): Promise<LiveSyncResult> {
  const row = await liveLinkedInAccount(user.id);
  if (!isConnected(row))
    return { ok: false, reason: 'not_connected', message: 'LinkedIn is not connected live yet.' };
  if (isServerUser(user.id)) {
    // account mode: the server syncs; new people arrive with the next pull
    const r = await callApi('/linkedin/sync', {}, { signal: opts.signal });
    if (!r.ok)
      return {
        ok: false,
        reason: r.reason === 'unconfigured' ? 'unconfigured' : 'error',
        message: r.message,
      };
    await refreshLinkedInFromServer(user, opts.signal);
    const now = await liveLinkedInAccount(user.id);
    const rows = Number((now?.syncState as { rows?: number } | undefined)?.rows ?? 0);
    return { ok: true, rows, added: 0, updated: 0, recommended: 0 };
  }
  // linked through Orbit's server (no browser token): only the signed-in session can sync it; reading LinkedIn from
  // the browser would be refused (a 403), so ask for a sign-in and leave the row as it is
  if (serverLinked(row) && !usesMockConnectors(user.id))
    return { ok: false, reason: 'not_connected', message: SIGN_IN_AGAIN };
  let conns: LiveConnection[];
  // the daily sync between full pulls reads the newest connections only, until one Orbit already has
  const prevRows = Number((row.syncState as { rows?: number }).rows ?? 0);
  const newest = !!opts.newest && prevRows > 0 && !usesMockConnectors(user.id);
  let known: ((c: LiveConnection) => boolean) | undefined;
  if (newest) {
    const ids = new Set<string>();
    for (const p of await allPeople(user.id)) if (p.linkedinMemberId) ids.add(p.linkedinMemberId);
    known = (c) => !!c.memberId && ids.has(c.memberId);
  }
  setProgress({ phase: 'reading', count: 0 });
  const reading = (n: number) => {
    setProgress({ phase: 'reading', count: n });
    opts.onProgress?.(n);
  };
  if (usesMockConnectors(user.id)) {
    const { mockLinkedInConnections } = await import('../integrations/connectorsMock');
    conns = await mockLinkedInConnections(user.id, opts.now);
    reading(conns.length);
  } else {
    const pulled = await linkedInConnections(row.externalAccountId!, {
      token: row.accessToken,
      signal: opts.signal,
      onProgress: reading,
      known,
    });
    // a student who connected before photos were kept gets theirs now
    // (in the background: the sync does not wait on it)
    if (pulled.ok)
      void adoptLinkedInPhoto(user.id, row.externalAccountId!, row.accessToken).catch(() => false);
    if (!pulled.ok) {
      if (pulled.reason === 'unconfigured') return { ok: false, reason: 'unconfigured', message: LIVE_SOON };
      // refused for an account Orbit's server linked (this browser kept a token from before it signed out of
      // Orbit): only the signed-in session can sync it, and connecting again here would make a second account
      const message =
        pulled.status === 403 && (row.syncState as { server?: boolean } | undefined)?.server
          ? SIGN_IN_AGAIN
          : pulled.message;
      await db.integrations.update(row.id, { status: 'error', lastError: message });
      setProgress({ phase: 'failed', message });
      return { ok: false, reason: 'error', message };
    }
    conns = pulled.value;
  }
  setProgress({ phase: 'analyzing', count: conns.length });
  const r = await importLiveConnections(user, conns, (done) => opts.onProgress?.(done));
  const at = (opts.now ?? new Date()).toISOString();
  const total = newest ? prevRows + r.imported : conns.length;
  await db.integrations.update(row.id, {
    status: 'active',
    lastError: undefined,
    lastSyncedAt: at,
    // the reply reader keeps its checkpoint on this row too; `fullAt` is the last pull of every connection
    syncState: { ...row.syncState, rows: total, lastSyncedAt: at, ...(newest ? {} : { fullAt: at }) },
  });
  let recommended = 0;
  if (r.imported + r.updated > 0) {
    const fresh = (await db.users.get(user.id)) ?? user;
    await recommendationsRefresh(fresh);
    recommended = await db.recommendations
      .where('userId')
      .equals(user.id)
      .filter((x) => x.status === 'new' || x.status === 'saved')
      .count();
    if (fresh.onboardingCompletedAt) await generateBrief(fresh, 'daily');
  }
  // then the student's LinkedIn messages and post engagement, for closeness (a failure there never fails the sync)
  let messages = 0;
  if (!usesMockConnectors(user.id)) {
    const a = await syncLinkedInActivity(user, {
      now: opts.now,
      onProgress: (n) => setProgress({ phase: 'analyzing', count: total, messages: n }),
    }).catch(() => undefined);
    if (a?.ok) messages = a.messages;
  }
  setProgress({
    phase: 'done',
    count: total,
    message: `${total} connections read${r.imported ? `, ${r.imported} new` : ''}${messages ? `, ${messages.toLocaleString('en-US')} messages` : ''}${recommended ? `, ${recommended} people worth meeting` : ''}.`,
  });
  return { ok: true, rows: total, added: r.imported, updated: r.updated, recommended };
}

/** Unlink LinkedIn: Unipile drops the account and Orbit stops syncing. Everyone already imported stays. */
export async function disconnectLinkedInLive(
  user: User,
): Promise<
  { ok: true; unlinkedAtUnipile: boolean } | { ok: false; reason: 'not_connected'; message: string }
> {
  const row = await liveLinkedInAccount(user.id);
  if (!isConnected(row))
    return { ok: false, reason: 'not_connected', message: 'LinkedIn is not connected live.' };
  let unlinked = true;
  if (!usesMockConnectors(user.id)) {
    const r = await disconnectLinkedInAccount(row.externalAccountId!, { token: row.accessToken });
    unlinked = r.ok;
  }
  await db.integrations.update(row.id, {
    status: 'revoked',
    externalAccountId: undefined,
    lastError: undefined,
  });
  // plan 21 §7: other people's LinkedIn activity read to weigh routes goes with the connection
  await db.engagement.where('userId').equals(user.id).delete();
  return { ok: true, unlinkedAtUnipile: unlinked };
}

/** What Settings says when LinkedIn signed the account out and Orbit can no longer read or send with it. */
export const LINKEDIN_SIGNED_OUT = 'LinkedIn signed Orbit out. Sign in again to keep it current.';

/**
 * Ask Unipile whether the connected account still works, so the switch in Settings tells the truth: signed out by
 * LinkedIn marks the row with LINKEDIN_SIGNED_OUT (the switch stays on, with Sign in again), an account Unipile no
 * longer has turns the switch off, and a working one clears an earlier signed-out mark. A failed check changes
 * nothing. The demo and an Orbit account (whose server holds the account) are not checked from here.
 */
export async function checkLinkedInAccount(user: User): Promise<LinkedInAccountHealth | undefined> {
  if (isServerUser(user.id) || usesMockConnectors(user.id) || !unipileConfigured()) return undefined;
  const row = await liveLinkedInAccount(user.id);
  if (!isConnected(row) || !row.accessToken) return undefined;
  const r = await linkedInAccountHealth(row.externalAccountId!, { token: row.accessToken });
  if (!r.ok) return undefined;
  if (r.value === 'signin')
    await db.integrations.update(row.id, { status: 'error', lastError: LINKEDIN_SIGNED_OUT });
  else if (r.value === 'gone') {
    await db.integrations.update(row.id, {
      status: 'revoked',
      externalAccountId: undefined,
      lastError: undefined,
    });
    await db.engagement.where('userId').equals(user.id).delete();
  } else if (r.value === 'connected' && row.lastError === LINKEDIN_SIGNED_OUT)
    await db.integrations.update(row.id, { status: 'active', lastError: undefined });
  return r.value;
}

export interface LinkedInLiveStatus {
  /** live connect can be offered here */
  available: boolean;
  connected: boolean;
  status?: IntegrationAccount['status'];
  lastSyncedAt?: string;
  rows?: number;
  error?: string;
  /** LinkedIn signed the account out (checkLinkedInAccount): Settings offers Sign in again */
  signedOut?: boolean;
  /** Orbit parked the link while the student was away (plan 35 E5): Settings offers Reconnect LinkedIn */
  parked?: boolean;
  /** the sample student's mock connector */
  demo: boolean;
  /** connected and the last sync is more than a day old */
  stale: boolean;
}

export async function linkedInLiveStatus(user: User, now = new Date()): Promise<LinkedInLiveStatus> {
  const row = await liveLinkedInAccount(user.id);
  const connected = isConnected(row);
  const rows = (row?.syncState as { rows?: unknown } | undefined)?.rows;
  const last = connected ? row.lastSyncedAt : undefined;
  return {
    available: liveLinkedInAvailable(user),
    connected,
    status: connected ? row.status : undefined,
    lastSyncedAt: last,
    rows: connected && typeof rows === 'number' ? rows : undefined,
    error: connected ? row.lastError : undefined,
    signedOut: connected && row.lastError === LINKEDIN_SIGNED_OUT,
    parked: isParked(row),
    demo: usesMockConnectors(user.id),
    stale: connected && (!last || now.getTime() - Date.parse(last) > AUTO_SYNC_AFTER_MS),
  };
}

/**
 * On app open: sync again when the last live sync is more than a day old. Does nothing otherwise. Between full pulls
 * (the first, a weekly one, and every Sync now) it reads only the newest connections.
 */
export async function autoSyncLinkedInLive(
  user: User,
  now = new Date(),
): Promise<LiveSyncResult | undefined> {
  // an account's server syncs on its own: read where it stands first, so a fresh server sync is not queued again
  await refreshLinkedInFromServer(user).catch(() => false);
  const st = await linkedInLiveStatus(user, now);
  if (!st.connected || !st.stale) return undefined;
  const row = await liveLinkedInAccount(user.id);
  const fullAt = (row?.syncState as { fullAt?: string } | undefined)?.fullAt;
  const newest = !!fullAt && now.getTime() - Date.parse(fullAt) < FULL_SYNC_AFTER_MS;
  // after the first full sync, the daily and weekly refreshes run in the background without the progress card
  return syncLinkedInLive(user, { now, newest, quiet: !!fullAt });
}

/** A mutual connection, with the Orbit person it is when Orbit knows them. */
export interface MutualView extends Mutual {
  personId?: string;
}

export type MutualsResult =
  | { ok: true; source: 'linkedin' | 'demo'; mutuals: MutualView[] }
  | {
      ok: false;
      /** `busy`: not checked yet (other students' accounts looked this person up lately); never kept, asked again later */
      reason: 'not_connected' | 'no_member_id' | 'unconfigured' | 'limit' | 'busy' | 'error';
      message: string;
      mutuals: [];
    };

/**
 * How long LinkedIn's answer for a target is kept (plan 41): who two people both know changes slowly, and every
 * fresh answer costs a profile read and up to five searches of the day's allowance.
 */
export const MUTUALS_KEEP_MS = 14 * 86_400_000;

/** LinkedIn's answer for a target, kept two weeks in db.kv under this prefix (plus user and LinkedIn member ids). */
// v3: answers saved before 2026-10-25 were never checked against LinkedIn's shared-connections count
export const MUTUALS_KV = 'mutuals3:';

/**
 * Today's LinkedIn reads are used up: when they come back, in the student's own time. The ledgers turn over at
 * midnight UTC ("5:00 PM" on the US west coast, "tomorrow at 1:00 AM" in London in summer).
 */
export function readsBackAt(now: Date): string {
  const back = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const time = back.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const sameDay = back.toDateString() === now.toDateString();
  return `Orbit has used today's LinkedIn reads, to keep your account safe. It carries on ${sameDay ? 'at' : 'tomorrow at'} ${time}.`;
}

/**
 * How long Orbit waits for LinkedIn's mutuals answer. It is several reads in a row on the server (their profile for
 * the shared count, then a page or more of "connections of" search), so it can take well over the 20 seconds a single
 * read is given; the server finishes either way, and a browser that gave up early only threw the answer away.
 */
export const MUTUALS_TIMEOUT_MS = 90_000;
let mutualsTimeoutMs = MUTUALS_TIMEOUT_MS;
export function setMutualsTimeoutForTests(ms: number | undefined): void {
  mutualsTimeoutMs = ms ?? MUTUALS_TIMEOUT_MS;
}

/** The same target asked for twice at once (the Map and the Person page): one LinkedIn read, shared. */
const mutualsInFlight = new Map<string, ReturnType<typeof mutualConnections>>();

/** LinkedIn's mutuals for a target: one read in flight per target, waited for long enough, retried once on a timeout. */
async function askMutualsOnce(
  accountId: string,
  memberId: string,
  token: string | undefined,
): ReturnType<typeof mutualConnections> {
  const key = `${accountId}|${memberId}`;
  const running = mutualsInFlight.get(key);
  if (running) return running;
  const job = (async () => {
    const ask = () => mutualConnections(accountId, memberId, { token, timeoutMs: mutualsTimeoutMs });
    const first = await ask();
    // a slow LinkedIn is usually quick the second time (its own cache is warm): one quiet retry before saying so
    return !first.ok && first.reason === 'timeout' ? ask() : first;
  })();
  mutualsInFlight.set(key, job);
  try {
    return await job;
  } finally {
    mutualsInFlight.delete(key);
  }
}

/**
 * Who the student knows who also knows this person, from LinkedIn (live, through Unipile) or, for the sample
 * student, from the demo's own people. LinkedIn's answer is kept for the day per target (and member id), so the Map,
 * the Person page and the chat ask once; who each mutual is in Orbit is matched again on every read.
 */
export async function mutualsFor(
  user: User,
  person: Person,
  opts: { signal?: AbortSignal; now?: Date } = {},
): Promise<MutualsResult> {
  const people = await allPeople(user.id);
  const resolve = async (m: Mutual): Promise<MutualView> => {
    const slug = linkedInSlug(normalizeLinkedInUrl(m.url));
    let match =
      (m.memberId ? people.find((p) => p.linkedinMemberId === m.memberId) : undefined) ??
      (slug ? people.find((p) => p.linkedinSlug === slug) : undefined);
    if (!match) {
      // the shared name matcher, over everyone, in short stretches: a big network froze the person's page while it
      // opened. Someone with another LinkedIn profile is someone else
      const byName = (await sliced(peopleNamedSteps(people, m.name))).filter(
        (p) => !differentLinkedInProfiles({ linkedinSlug: slug, linkedinMemberId: m.memberId }, p),
      );
      if (byName.length === 1) match = byName[0];
    }
    return { ...m, personId: match && match.id !== person.id ? match.id : undefined };
  };
  const resolved = async (mutuals: Mutual[]): Promise<MutualView[]> => {
    const out: MutualView[] = [];
    for (const m of mutuals) out.push(await resolve(m));
    return out;
  };
  if (usesMockConnectors(user.id))
    return {
      ok: true,
      source: 'demo',
      mutuals: await resolved(
        await (await import('../integrations/connectorsMock')).mockMutuals(user.id, person),
      ),
    };
  // an Orbit account's LinkedIn is linked on the server, which hands this browser its account and token: the row kept
  // here for it carries no token, and asking with that row was refused (403) for every account
  const live = await liveAccountFor(user, { anyToken: true });
  if (!live || live === 'mock') {
    // an Orbit account whose server could not be asked just now is not "not connected": say so, with a retry
    if (
      isServerUser(user.id) &&
      unipileConfigured() &&
      (await accountLinkedInReader(user.id)) === 'unavailable'
    )
      return {
        ok: false,
        reason: 'error',
        message: 'Orbit could not reach your LinkedIn just now.',
        mutuals: [],
      };
    return {
      ok: false,
      reason: 'not_connected',
      message: 'Connect LinkedIn live to see mutual connections.',
      mutuals: [],
    };
  }
  if (!person.linkedinMemberId)
    return {
      ok: false,
      reason: 'no_member_id',
      message: `${person.firstName} did not come from your live LinkedIn sync, so LinkedIn cannot look up mutual connections.`,
      mutuals: [],
    };
  const at = opts.now ?? new Date();
  // keyed by the LinkedIn member id (plan 34 B4): two Orbit rows for one person, before they are merged, share one read
  const key = `${MUTUALS_KV}${user.id}:${person.linkedinMemberId}`;
  const kept = (await db.kv.get(key))?.value as
    | { day?: string; at?: string; memberId?: string; mutuals?: Mutual[] }
    | undefined;
  // `day`: an answer kept before plan 41, which said only which day it was read
  const keptAt = Date.parse(kept?.at ?? (kept?.day ? `${kept.day}T00:00:00Z` : ''));
  const stillGood = Number.isFinite(keptAt) && at.getTime() - keptAt < MUTUALS_KEEP_MS;
  if (stillGood && kept?.memberId === person.linkedinMemberId && kept.mutuals)
    return { ok: true, source: 'linkedin', mutuals: await resolved(kept.mutuals) };
  // not tied to this caller's signal: another panel may be waiting on the same read, and the answer is kept a day
  const r = await askMutualsOnce(live.accountId, person.linkedinMemberId, live.token);
  if (!r.ok && r.status === SEARCH_LIMIT_STATUS)
    return { ok: false, reason: 'limit', message: readsBackAt(opts.now ?? new Date()), mutuals: [] };
  // not checked yet: nothing is kept, so the next look asks again (a busy answer is never "no mutuals")
  if (!r.ok && r.status === LINKEDIN_BUSY_STATUS)
    return { ok: false, reason: 'busy', message: MUTUALS_LATER, mutuals: [] };
  if (!r.ok)
    return {
      ok: false,
      reason: r.reason === 'unconfigured' ? 'unconfigured' : 'error',
      message: r.reason === 'unconfigured' ? LIVE_SOON : r.message,
      mutuals: [],
    };
  await db.kv.put({
    key,
    value: { at: at.toISOString(), memberId: person.linkedinMemberId, mutuals: r.value },
  });
  return { ok: true, source: 'linkedin', mutuals: await resolved(r.value) };
}

/** Whether Orbit sends a LinkedIn message itself, and when it cannot, why, in words, with the fix. */
export type LinkedInSendWay =
  | {
      inApp: true;
      /** an account's message goes from the server under this id (the draft's own uuid) */
      serverId?: string;
    }
  | { inApp: false; reason?: LinkedInBlock; text?: string; fix?: LinkedInFix };

const blocked = (reason: LinkedInBlock): LinkedInSendWay => ({
  inApp: false,
  reason,
  ...LINKEDIN_BLOCKS[reason],
});

/**
 * The one rule for how a LinkedIn message leaves Orbit, read by the editor's button and by the send itself.
 *
 * An Orbit account: the server sends it, from the LinkedIn the student linked there, on their tap of Send. That needs
 * the link to be active (a kept "not active" is asked about once more first: a link made a minute ago counts) and a
 * draft and a person the server can be told about. A message the student wrote in this browser counts: the server
 * learns of it with the tap. When it cannot go, the answer says why and where to fix it; LinkedIn is opened for a
 * paste only when the student picks that way.
 *
 * Without an account: LinkedIn connected live in this browser (or the sample student), and Orbit knows who on
 * LinkedIn the person is. Otherwise the student sends it on LinkedIn.
 */
export async function linkedInSendWay(
  user: Pick<User, 'id'>,
  person?: Pick<Person, 'linkedinMemberId' | 'linkedinSlug'> & { id?: string },
  draftId?: string,
  /** `now`: the tap on Send, which always asks the server afresh when the kept status says not active */
  opts: { now?: boolean } = {},
): Promise<LinkedInSendWay> {
  if (isServerUser(user.id)) {
    const sync = await import('./serverSync');
    const { status, asked } = await sync.freshLinkedinStatus(opts);
    if (!asked) return blocked('unavailable');
    const block = blockForStatus(status);
    if (block) return blocked(block);
    const serverId = sync.serverIdOf(draftId);
    if (!serverId) return blocked('not_saved');
    // a draft made in this browser is told to the server with the tap, so who it is for has to be someone the
    // server can hold (their id, or the uuid inside one made in this browser)
    const madeHere = serverId !== draftId;
    if (madeHere && person?.id !== undefined && !sync.serverIdOf(person.id)) return blocked('not_saved');
    return { inApp: true, serverId };
  }
  if (person && !person.linkedinMemberId && !person.linkedinSlug) return { inApp: false };
  const row = await liveLinkedInAccount(user.id);
  if (!isConnected(row)) return { inApp: false };
  return { inApp: usesMockConnectors(user.id) || (unipileConfigured() && !!row.accessToken) };
}

/**
 * Approved LinkedIn messages go out from Orbit itself (`linkedInSendWay`): an account's from the server, which needs
 * the draft's id; otherwise from LinkedIn connected live in this browser.
 */
export async function linkedInSendActive(
  user: Pick<User, 'id'>,
  person?: Pick<Person, 'linkedinMemberId' | 'linkedinSlug'> & { id?: string },
  /** an account's draft: Orbit sends it from the server */
  draftId?: string,
): Promise<boolean> {
  return (await linkedInSendWay(user, person, draftId)).inApp;
}

export type LinkedInSendResult =
  | { ok: true; invited: boolean; messageId?: string; chatId?: string }
  /** `code`: why LinkedIn refused a request, when the connector could tell (`note_limit`, `invite_limit`, `already_invited`) */
  | { ok: false; error: string; code?: string };

/**
 * Send one approved LinkedIn message from the student's own account: a message when they are connected, a
 * connection request with the text as its note otherwise (with no text: a request with no note). The sample student's
 * sends go nowhere: they are recorded as sent, like everything else in the demo.
 */
export async function sendLinkedInLive(
  user: User,
  person: Person,
  text: string,
  invite: boolean,
  /** the conversation already open with them (core linkedin/reach.ts): the message goes into it */
  chatId?: string,
): Promise<LinkedInSendResult> {
  if (usesMockConnectors(user.id))
    return { ok: true, invited: invite, messageId: `demo-li-${Date.now().toString(36)}` };
  const row = await liveLinkedInAccount(user.id);
  if (!isConnected(row)) return { ok: false, error: 'LinkedIn is not connected. Connect it in Settings.' };
  const r = await sendLinkedInMessage(
    row.externalAccountId!,
    { memberId: person.linkedinMemberId, slug: person.linkedinSlug },
    text,
    invite,
    { token: row.accessToken, ...(chatId && !invite ? { chatId } : {}) },
  );
  if (!r.ok) {
    const code = 'code' in r ? r.code : undefined;
    return {
      ok: false,
      error:
        r.reason === 'unconfigured'
          ? LIVE_SOON
          : code === 'note_limit'
            ? NOTE_LIMIT_TEXT
            : code === 'already_invited'
              ? ALREADY_INVITED_TEXT
              : r.message,
      ...(code ? { code } : {}),
    };
  }
  // keep the member id LinkedIn resolved, so the next message and mutual connections need no lookup
  if (r.value.memberId && !person.linkedinMemberId)
    await db.people.update(person.id, { linkedinMemberId: r.value.memberId });
  return { ok: true, invited: r.value.invited, messageId: r.value.messageId, chatId: r.value.chatId };
}

/**
 * Make the student's LinkedIn photo their picture in Orbit. On connecting it always does; on a later sync it only
 * fills a missing picture or refreshes one that came from LinkedIn (a kept image, `data:`), never a picture the
 * student got elsewhere. Quiet when LinkedIn has no photo or does not answer: the initials stay.
 */
export async function adoptLinkedInPhoto(
  userId: string,
  accountId: string,
  token: string | undefined,
  opts: { replace?: boolean; signal?: AbortSignal } = {},
): Promise<boolean> {
  const current = (await db.users.get(userId))?.avatarUrl;
  if (!opts.replace && current && !current.startsWith('data:')) return false;
  const me = await linkedInMe(accountId, { token, signal: opts.signal }).catch(() => undefined);
  if (me?.ok) await adoptLinkedInProfile(userId, me.value);
  const picture = me?.ok ? me.value.picture : undefined;
  if (!picture?.startsWith('data:image/') || picture === current) return false;
  await db.users.update(userId, { avatarUrl: picture });
  return true;
}

/** The student's own profile link, filled in from LinkedIn where they have not typed one. */
export async function adoptLinkedInProfile(userId: string, me: { publicIdentifier?: string }): Promise<void> {
  const u = await db.users.get(userId);
  if (!u || u.linkedinUrl || !me.publicIdentifier) return;
  await db.users.update(userId, { linkedinUrl: `https://www.linkedin.com/in/${me.publicIdentifier}` });
}
