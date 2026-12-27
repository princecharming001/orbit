/**
 * The two names of a row: the server's (a uuid) and this browser's (`chat_<uuid>`, for a row made here). Used by the sync
 * (serverSync.ts) and by the student's own records (ownRows.ts), whose references sit inside json too.
 */
import Dexie from 'dexie';
import { db } from '../db/schema';

const ALIAS_KEY = 'serverSync.aliases';
/** local id → the server's, for a row that was joined onto one another device had sent (its id is not the one inside ours) */
const ADOPTED_KEY = 'serverSync.adopted';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PREFIXED = /^[a-z]+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID.test(id);
}

/** The id a local row goes up under: the uuid itself, or the uuid inside a prefixed id; undefined otherwise. */
export function serverIdOf(id: string | undefined | null): string | undefined {
  if (!id) return undefined;
  if (UUID.test(id)) return id.toLowerCase();
  const m = PREFIXED.exec(id);
  return m ? m[1]!.toLowerCase() : undefined;
}

let aliasCache: Record<string, string> | undefined;

/**
 * Server id → the id of the row this browser made. Read from storage every time and merged with what this tab
 * learned: another tab adds to it too, and a tab that kept its own copy wrote rows it made itself a second time
 * (and saved its older copy back over the other tab's).
 */
export async function aliases(): Promise<Record<string, string>> {
  const stored = await Dexie.ignoreTransaction(() => db.kv.get(ALIAS_KEY)).catch(() => undefined);
  aliasCache = { ...((stored?.value as Record<string, string> | undefined) ?? {}), ...(aliasCache ?? {}) };
  return aliasCache;
}

export async function rememberAliases(pairs: [string, string][]): Promise<void> {
  const map = await aliases();
  let changed = false;
  for (const [server, local] of pairs)
    if (server !== local && map[server] !== local) {
      map[server] = local;
      changed = true;
    }
  if (changed) await Dexie.ignoreTransaction(() => db.kv.put({ key: ALIAS_KEY, value: map }));
}

const madeHereCache = new Map<string, { at: number; map: Map<string, string> }>();

/**
 * The rows of a table this browser made itself, by the uuid inside their id: `c_<uuid>` goes up to the server as
 * `<uuid>` (serverIdOf), so the server's `<uuid>` coming down IS that row, whether or not the alias map still says
 * so. (The map is forgotten on sign-out; the rows are not. Without this, signing back in brought every person,
 * card, note and draft made in this browser down a second time: two cards for one person on the pipeline.)
 */
export async function madeHere(dexie: string): Promise<Map<string, string>> {
  const hit = madeHereCache.get(dexie);
  if (hit && Date.now() - hit.at < 10_000) return hit.map;
  const map = new Map<string, string>();
  const keys = await Dexie.ignoreTransaction(() => db.table(dexie).toCollection().primaryKeys()).catch(
    () => [] as unknown[],
  );
  for (const k of keys) {
    const m = PREFIXED.exec(String(k));
    if (m) map.set(m[1]!.toLowerCase(), String(k));
  }
  madeHereCache.set(dexie, { at: Date.now(), map });
  return map;
}

/** What madeHere knows of these tables is stale: a row of them just went up, and may come back at once. */
export function forgetMadeHere(tables?: readonly string[]): void {
  if (!tables) madeHereCache.clear();
  else for (const t of tables) madeHereCache.delete(t);
}

let adoptedCache: Record<string, string> | undefined;

async function adopted(): Promise<Record<string, string>> {
  const stored = await Dexie.ignoreTransaction(() => db.kv.get(ADOPTED_KEY)).catch(() => undefined);
  adoptedCache = {
    ...((stored?.value as Record<string, string> | undefined) ?? {}),
    ...(adoptedCache ?? {}),
  };
  return adoptedCache;
}

/** This browser's row is the server's row of another id: it is sent, and read, under that one from here on. */
export async function adopt(pairs: [local: string, server: string][]): Promise<void> {
  if (!pairs.length) return;
  const map = await adopted();
  for (const [local, server] of pairs) map[local] = server;
  await Dexie.ignoreTransaction(() => db.kv.put({ key: ADOPTED_KEY, value: map }));
  await rememberAliases(pairs.map(([local, server]) => [server, local]));
}

export function resetSyncIdsForTests(): void {
  aliasCache = undefined;
  adoptedCache = undefined;
  madeHereCache.clear();
}

// ---- ids inside text and json ---------------------------------------------------------------------------------------

/**
 * The prefixes of rows that go to the server under the uuid inside their id. Only these are changed on the way up: a
 * confirmation (`conf_`), a group of a batch (`grp_`) or a company only this browser made (`org_`) keeps its own name.
 */
const SENT_PREFIXES = 'p|c|chat|out|s|tc|batch|b|ai|n|se|conv|cm';
const HEX = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LOCAL_ID = new RegExp(`(?<![A-Za-z0-9_-])(?:${SENT_PREFIXES})_(${HEX})(?![A-Za-z0-9-])`, 'gi');
const SERVER_ID = new RegExp(`(?<![A-Za-z0-9_-])${HEX}(?![A-Za-z0-9-])`, 'gi');

/** The tables those rows are in here, for the way down. Messages are left out: there are many, and only actions name one. */
const SENT_TABLES = [
  'people',
  'chats',
  'outbound',
  'suggestions',
  'targetCompanies',
  'batches',
  'briefs',
  'actionItems',
  'notes',
  'stageEvents',
  'chatConversations',
];

export interface IdBook {
  /** every id in a text or a value, as the server knows it */
  up<T>(value: T): T;
  /** and back, as this browser does */
  down<T>(value: T): T;
}

/** Blocks the model signed or sealed: a changed letter makes them worthless, and none holds an id of ours. */
const SEALED = new Set(['thinking', 'redacted_thinking']);

function mapText(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapText(v, fn));
  if (!value || typeof value !== 'object') return value;
  const o = value as Record<string, unknown>;
  if (SEALED.has(String(o.type)) || o.type === 'base64') return value;
  // the keys too: a batch's notes and groups are kept by person
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [fn(k), mapText(v, fn)]));
}

/** The ids as they are now, both ways: one book per push or page of a pull. `also`: tables to look in besides. */
export async function idBook(also: readonly string[] = []): Promise<IdBook> {
  const [server, joined, ...made] = await Promise.all([
    aliases(),
    adopted(),
    ...[...SENT_TABLES, ...also].map((t) => madeHere(t)),
  ]);
  const up = (s: string) =>
    s.replace(LOCAL_ID, (id, uuid: string) => joined[id] ?? joined[id.toLowerCase()] ?? uuid.toLowerCase());
  const down = (s: string) =>
    s.replace(SERVER_ID, (id) => {
      const key = id.toLowerCase();
      if (server[key]) return server[key];
      for (const m of made) {
        const local = m.get(key);
        if (local) return local;
      }
      return id;
    });
  return {
    up: <T>(v: T) => mapText(v, up) as T,
    down: <T>(v: T) => mapText(v, down) as T,
  };
}
