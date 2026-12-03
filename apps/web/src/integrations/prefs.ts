// Browser-local preferences that never leave the device and are never part of the data export:
// the Anthropic API key, the Google OAuth client id, which features may call Claude, the daily
// Claude budget and today's usage.
//
// They live in their own IndexedDB database (`orbit-local`), separate from the `orbit` data
// database, so "Export everything" cannot include them. Reads are synchronous from an in-memory
// copy that `loadPrefs()` fills at startup. Every write is a change (a patch or a function of the
// current prefs) applied to that copy at once and, in the background, to the row freshly read inside
// an IndexedDB transaction, so a tab with an older copy never writes back fields it did not change
// (a key removed or a feature turned off in another tab stays removed) and usage counters add up
// across tabs. After each write the tab tells the others on a BroadcastChannel, and they re-read the
// row; Claude calls also re-read it first (`refreshPrefs()`). `flushPrefs()` waits for pending writes.
// Older builds kept these values in localStorage under `orbit.prefs.v1`; `loadPrefs()` moves them
// into IndexedDB and deletes the localStorage key.
import Dexie, { type EntityTable } from 'dexie';

export const LEGACY_LOCALSTORAGE_KEY = 'orbit.prefs.v1';
const ROW_KEY = 'prefs';

/**
 * Features that can call Claude. Each is opt-in, except drafting and the chat on the home page, which are on by
 * default once a key is saved.
 */
export type LlmFeature = 'drafts' | 'emailTriage' | 'notes' | 'resume' | 'summaries' | 'chat';

export const DEFAULT_LLM_FEATURES: Record<LlmFeature, boolean> = {
  drafts: true,
  emailTriage: false,
  notes: false,
  resume: false,
  summaries: false,
  chat: true,
};
export const DEFAULT_DAILY_REQUEST_CAP = 50;
export const DEFAULT_DAILY_TOKEN_CAP = 300_000;
/**
 * The built-in Claude's limits in this browser: high enough never to stop a day's use, since Orbit's server holds the
 * real one ($3 a day per student). The defaults above guard a student's own Anthropic key, which bills them.
 */
export const SHARED_DAILY_REQUEST_CAP = 5_000;
export const SHARED_DAILY_TOKEN_CAP = 60_000_000;

/** A short stand-in for a key, so Orbit can remember which key Anthropic turned down without keeping a second copy of it. */
export function keyFingerprint(key: string): string {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  return `${key.length}:${h.toString(36)}`;
}

/** The saved key Anthropic turned down (and has not been replaced since). */
export function keyRejected(p: LocalPrefs = cache): boolean {
  return !!p.anthropicApiKey && p.rejectedKey === keyFingerprint(p.anthropicApiKey);
}

/**
 * The student's own key when it can be used: saved, and not one Anthropic turned down. A turned-down key stays saved
 * (the student removes or replaces it) but everything works as if there were none, so one bad key never stops the chat.
 */
export function ownKey(p: LocalPrefs = cache): string | undefined {
  return p.anthropicApiKey && !keyRejected(p) ? p.anthropicApiKey : undefined;
}

/** Today's Claude limits: the student's own, else the built-in Claude's, else the own-key defaults. */
export function dailyLlmCaps(p: LocalPrefs = cache): { requests: number; tokens: number } {
  const own = !!ownKey(p);
  return {
    requests: p.llmDailyRequestCap ?? (own ? DEFAULT_DAILY_REQUEST_CAP : SHARED_DAILY_REQUEST_CAP),
    tokens: p.llmDailyTokenCap ?? (own ? DEFAULT_DAILY_TOKEN_CAP : SHARED_DAILY_TOKEN_CAP),
  };
}

export interface LlmUsage {
  /** local calendar day, YYYY-MM-DD */
  date: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmErrorRecord {
  reason: string;
  message: string;
  /** the technical cause (an API status and message), for Settings and the bench; never shown in the chat */
  detail?: string;
  at: string;
}

export interface LocalPrefs {
  anthropicApiKey?: string;
  /** `keyFingerprint` of the saved key when Anthropic turned it down: the chat and drafts go on without it */
  rejectedKey?: string;
  googleClientId?: string;
  theme?: 'light' | 'dark' | 'system';
  llmFeatures?: Partial<Record<LlmFeature, boolean>>;
  llmDailyRequestCap?: number;
  llmDailyTokenCap?: number;
  llmUsage?: LlmUsage;
  lastLlmError?: LlmErrorRecord;
  /** the student turned on warm intro paths from Village (route lookups send a target's name and company there) */
  warmIntros?: boolean;
  /** show the chat model's own notes to itself (the grey lines before each step); off unless the student asks */
  showReasoning?: boolean;
  /**
   * The Map's warm paths, per student (by user id): 'close' (the default) routes through the warm-connector pool only,
   * 'all' through any first-degree connection. Everywhere else in the app routes use the pool.
   */
  mapWarmPool?: Record<string, 'close' | 'all'>;
  /** Orbit's shared Claude access said stop (daily limit, or not set up): the chat uses commands until `until`. */
  sharedClaudePause?: {
    until: string;
    reason: 'day' | 'global' | 'unconfigured' | 'budget';
    /** the student's monthly allowance ran out (the server named when it comes back), not the day's */
    scope?: 'month';
  };
}

interface PrefsRow {
  key: string;
  value: LocalPrefs;
}

class LocalDB extends Dexie {
  prefs!: EntityTable<PrefsRow, 'key'>;
  constructor() {
    super('orbit-local');
    this.version(1).stores({ prefs: 'key' });
  }
}

let localDb: LocalDB | undefined;
function store(): LocalDB {
  localDb ??= new LocalDB();
  return localDb;
}

type Mutation = (p: LocalPrefs) => LocalPrefs;

let cache: LocalPrefs = {};
let loaded: Promise<LocalPrefs> | undefined;
let pending: Promise<void> = Promise.resolve();
/** Changes applied to `cache` that have not reached IndexedDB yet, oldest first. */
let unsaved: Mutation[] = [];
const listeners = new Set<(p: LocalPrefs) => void>();

const CHANNEL_NAME = 'orbit-prefs';
let channel: BroadcastChannel | undefined;

function clean(p: LocalPrefs): LocalPrefs {
  const next = { ...p };
  for (const k of Object.keys(next) as (keyof LocalPrefs)[]) if (next[k] === undefined) delete next[k];
  return next;
}

function notify(): void {
  const snapshot = { ...cache };
  for (const l of listeners) l(snapshot);
}

/** The stored row with every not-yet-saved local change applied on top. */
function rebase(stored: LocalPrefs): void {
  cache = unsaved.reduce((acc, f) => clean(f(acc)), clean(stored));
}

function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = () => {
      void refreshPrefs();
    };
    // Node (tests) keeps the process alive while a channel is open.
    (channel as unknown as { unref?: () => void }).unref?.();
  } catch {
    channel = undefined;
  }
}

function announce(): void {
  try {
    channel?.postMessage('changed');
  } catch {}
}

function readLegacy(): LocalPrefs | undefined {
  try {
    const raw = localStorage.getItem(LEGACY_LOCALSTORAGE_KEY);
    return raw ? (JSON.parse(raw) as LocalPrefs) : undefined;
  } catch {
    return undefined;
  }
}

function clearLegacy(): void {
  try {
    localStorage.removeItem(LEGACY_LOCALSTORAGE_KEY);
  } catch {}
}

/** Apply `f` to the row as it is in IndexedDB now (not to this tab's copy) and save the result. */
function persist(f: Mutation): void {
  ensureChannel();
  unsaved.push(f);
  pending = pending.then(async () => {
    try {
      const db = store();
      const saved = await db.transaction('rw', db.prefs, async () => {
        const next = clean(f((await db.prefs.get(ROW_KEY))?.value ?? {}));
        await db.prefs.put({ key: ROW_KEY, value: next });
        return next;
      });
      unsaved.shift();
      rebase(saved);
      announce();
      notify();
    } catch {
      // IndexedDB unavailable (some private modes): the change lives in memory only.
      unsaved.shift();
    }
  });
}

/** Load prefs from IndexedDB into memory, migrating any legacy localStorage copy. Safe to call repeatedly. */
export function loadPrefs(): Promise<LocalPrefs> {
  ensureChannel();
  loaded ??= (async () => {
    const legacy = readLegacy();
    // IndexedDB wins over the legacy copy; anything written in this tab before the load wins over both.
    if (legacy) updatePrefs((stored) => ({ ...legacy, ...stored }));
    const readable = await reload();
    // Only drop the legacy copy once IndexedDB works, or a private window would lose the key on reload.
    if (legacy && readable) clearLegacy();
    return { ...cache };
  })();
  return loaded;
}

/** Queue a re-read of the stored row behind every write so far. Resolves false if IndexedDB is unavailable. */
function reload(): Promise<boolean> {
  const run = pending.then(async () => {
    let stored: LocalPrefs;
    try {
      stored = (await store().prefs.get(ROW_KEY))?.value ?? {};
    } catch {
      return false;
    }
    const before = JSON.stringify(cache);
    rebase(stored);
    if (JSON.stringify(cache) !== before) notify();
    return true;
  });
  pending = run.then(() => undefined);
  return run;
}

/** Re-read the stored row (another tab may have changed it), keeping this tab's unsaved changes on top. */
export async function refreshPrefs(): Promise<LocalPrefs> {
  await reload();
  return { ...cache };
}

/** Synchronous read of the in-memory copy. `loadPrefs()` runs once at startup before the app renders. */
export function readPrefs(): LocalPrefs {
  return { ...cache };
}

/** Change prefs as a function of their current value; the same function runs against the stored row. */
export function updatePrefs(f: Mutation): LocalPrefs {
  cache = clean(f(cache));
  persist(f);
  return { ...cache };
}

/** Set (or, with `undefined`, remove) the given fields. Fields not named are left as stored. */
export function writePrefs(p: Partial<LocalPrefs>): LocalPrefs {
  return updatePrefs((cur) => ({ ...cur, ...p }));
}

/** Called with the new prefs whenever this tab or another one changes them. Returns an unsubscribe. */
export function subscribePrefs(listener: (p: LocalPrefs) => void): () => void {
  ensureChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Resolves when every write so far has reached IndexedDB. */
export function flushPrefs(): Promise<void> {
  return pending;
}

/** Remove every local pref (key, client id, AI settings) from memory, IndexedDB and legacy localStorage. */
export async function clearPrefs(): Promise<void> {
  updatePrefs(() => ({}));
  clearLegacy();
  await pending;
}

/**
 * Another row of `orbit-local`, beside the prefs (the Orbit session's refresh token lives under its own key, so
 * clearing the prefs never signs the student out by accident). Undefined when IndexedDB is unavailable.
 */
export async function readLocalRow<T>(key: string): Promise<T | undefined> {
  if (key === ROW_KEY) throw new Error('the prefs row is read through readPrefs');
  try {
    return (await store().prefs.get(key))?.value as T | undefined;
  } catch {
    return undefined;
  }
}

/** Write (or, with `undefined`, delete) a row of `orbit-local` other than the prefs. */
export async function writeLocalRow(key: string, value: unknown): Promise<void> {
  if (key === ROW_KEY) throw new Error('the prefs row is written through writePrefs');
  try {
    if (value === undefined) await store().prefs.delete(key);
    else await store().prefs.put({ key, value: value as LocalPrefs });
  } catch {
    // IndexedDB unavailable: the value lives in memory only, with the caller
  }
}

/** Test hook: forget the in-memory copy so the next `loadPrefs()` reads storage again. */
export function resetPrefsMemoryForTests(): void {
  cache = {};
  unsaved = [];
  loaded = undefined;
}

export function llmFeatures(p: LocalPrefs = cache): Record<LlmFeature, boolean> {
  return { ...DEFAULT_LLM_FEATURES, ...(p.llmFeatures ?? {}) };
}

/** Today's date on this device, YYYY-MM-DD. */
export function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function todaysLlmUsage(p: LocalPrefs = cache, now = new Date()): LlmUsage {
  const day = localDay(now);
  return p.llmUsage?.date === day ? p.llmUsage : { date: day, requests: 0, inputTokens: 0, outputTokens: 0 };
}

export function envGoogleClientId(): string | undefined {
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || undefined;
}

/**
 * The Google client id this browser signs in with: the one saved in Settings, else the one the build carries. Here, with
 * the other settings, so a screen that only needs to know whether Google is set up (the setup steps' addresses) does
 * not load the Gmail and Calendar code in integrations/google.ts, which calls it as `googleClientId`.
 */
export function configuredGoogleClientId(): string | undefined {
  return readPrefs().googleClientId || envGoogleClientId();
}
