/**
 * The Chrome extension's side of the server, shared by its routes (orbit-api/routes/extension.ts), its import job
 * (orbit-worker/handlers/linkedinExtension.ts) and the places that say where a student's network stands.
 *
 * Its sign-in: the web app asks for a one-time code with the student's session, the extension trades the code for a
 * token of its own. Codes and tokens are random, kept only as hashes, in tables nothing else reads: a code made here
 * cannot sign in to the web app, and the token (`oext_…`, not a session's shape) opens /extension/* alone.
 */
import {
  EXTENSION_CODE_TTL_SEC,
  EXTENSION_IDS,
  EXTENSION_TOKEN_DAYS,
  EXTENSION_TOKEN_PREFIX,
  type ExtensionReaderSettings,
  READER_DEFAULTS,
} from '@orbit/core/extension/api';
import { randomToken, sha256Hex } from './crypto.ts';
import type { Db } from './db.ts';

export const EXTENSION_PROVIDER = 'linkedin_extension';
export const EXTENSION_JOB = 'sync.linkedin.extension';
/** The queue EXTENSION_JOB waits on (queue.ts KIND_QUEUE). */
const EXTENSION_QUEUE_TABLE = 'pgmq.q_orbit_extension';

const DAY_MS = 86_400_000;

// ---- origins ----------------------------------------------------------------------------------------------------------

/** Whether a call comes from Orbit's own extension. Asked for /extension/* only (orbit-api/api.ts). */
export function extensionOrigin(origin: string): boolean {
  return EXTENSION_IDS.some((id) => origin === `chrome-extension://${id}`);
}

// ---- the code and the token -----------------------------------------------------------------------------------------

/** A code for this student, good once and for two minutes. */
export async function createPairCode(
  db: Db,
  userId: string,
  now: Date,
): Promise<{ code: string; expiresAt: string }> {
  const code = randomToken(32);
  const expires = new Date(now.getTime() + EXTENSION_CODE_TTL_SEC * 1000);
  // old codes go as new ones come: there is nothing to keep of them
  await db.sql`delete from orbit.extension_codes where expires_at < ${new Date(now.getTime() - DAY_MS)}::timestamptz`;
  await db.sql`
    insert into orbit.extension_codes (code_hash, user_id, created_at, expires_at)
    values (${await sha256Hex(code)}, ${userId}::uuid, ${now}::timestamptz, ${expires}::timestamptz)`;
  return { code, expiresAt: expires.toISOString() };
}

/** How many Chromes one student may have signed in at once; the longest unused gives way to a new one. */
export const TOKENS_PER_USER = 5;

/** Trade a code for a token. Undefined when the code is unknown, used or too old. */
export async function redeemPairCode(
  db: Db,
  code: string,
  version: string,
  now: Date,
): Promise<{ token: string; userId: string } | undefined> {
  const hash = await sha256Hex(code);
  const token = `${EXTENSION_TOKEN_PREFIX}${randomToken(32)}`;
  const tokenHash = await sha256Hex(token);
  return db.begin(async (tx) => {
    const [row] = await tx.sql<{ user_id: string }>`
      update orbit.extension_codes c set used_at = ${now}::timestamptz
        from orbit.users u
       where c.code_hash = ${hash} and c.used_at is null and c.expires_at > ${now}::timestamptz
         and u.id = c.user_id and u.deleted_at is null
      returning c.user_id`;
    if (!row) return undefined;
    await tx.sql`
      insert into orbit.extension_tokens (user_id, token_hash, version, created_at)
      values (${row.user_id}::uuid, ${tokenHash}, ${version}, ${now}::timestamptz)`;
    await tx.sql`
      update orbit.extension_tokens set revoked_at = ${now}::timestamptz
       where revoked_at is null and user_id = ${row.user_id}::uuid and id not in (
         select id from orbit.extension_tokens where user_id = ${row.user_id}::uuid and revoked_at is null
          order by coalesce(last_used_at, created_at) desc, created_at desc limit ${TOKENS_PER_USER}::int)`;
    return { token, userId: row.user_id };
  });
}

/** The extension token a request carries, when it carries one. */
export function extensionBearer(header: string | null): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return m?.[1]?.startsWith(EXTENSION_TOKEN_PREFIX) ? m[1] : undefined;
}

/** Whose token this is, while it works: not signed out, used within the last 90 days, of an account that exists. */
export async function checkExtensionToken(
  db: Db,
  token: string,
  now: Date,
): Promise<{ tokenId: string; userId: string } | undefined> {
  if (token.length > 200) return undefined;
  const since = new Date(now.getTime() - EXTENSION_TOKEN_DAYS * DAY_MS);
  const [row] = await db.sql<{ id: string; user_id: string; used: Date | string }>`
    select t.id, t.user_id, coalesce(t.last_used_at, t.created_at) as used
      from orbit.extension_tokens t join orbit.users u on u.id = t.user_id and u.deleted_at is null
     where t.token_hash = ${await sha256Hex(token)} and t.revoked_at is null
       and coalesce(t.last_used_at, t.created_at) > ${since}::timestamptz`;
  if (!row) return undefined;
  // its last use is written once a day, not on every request
  if (now.getTime() - new Date(row.used).getTime() > DAY_MS)
    await db.sql`
      update orbit.extension_tokens set last_used_at = ${now}::timestamptz where id = ${row.id}::uuid`;
  return { tokenId: row.id, userId: row.user_id };
}

// ---- how the reader paces itself --------------------------------------------------------------------------------------

/**
 * The reader's settings: Orbit's defaults with what ORBIT_EXTENSION_READER says on top (JSON; `{"on": false}` stops
 * every import), held to the limits the extension keeps itself. One that cannot be read changes nothing.
 */
export function readerSettings(raw: string | undefined): ExtensionReaderSettings {
  let said: Record<string, unknown> = {};
  try {
    const v = raw ? JSON.parse(raw) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) said = v as Record<string, unknown>;
  } catch {
    // not JSON: the defaults stand
  }
  const whole = (v: unknown, least: number, most: number, otherwise: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(most, Math.max(least, Math.round(v))) : otherwise;
  const d = READER_DEFAULTS;
  const gap = Array.isArray(said.gapMs) ? said.gapMs : [];
  const low = whole(gap[0], 2000, 600_000, d.gapMs[0]);
  return {
    on: said.on !== false,
    gapMs: [low, Math.max(low, whole(gap[1], 2000, 600_000, d.gapMs[1]))],
    batch: whole(said.batch, 1, 40, d.batch),
    max: whole(said.max, 1, 10_000, d.max),
  };
}

// ---- where an import stands -------------------------------------------------------------------------------------------

/** sync_state.linkedin of the student's `linkedin_extension` row. */
export interface ExtensionState {
  /** the LinkedIn account every import must come from: the first one seen */
  selfMemberId?: string;
  selfSlug?: string;
  runId?: string;
  mode?: 'full' | 'update';
  stage?: 'relations' | 'done';
  /** when the last post came */
  postedAt?: string;
  /** when the last run ended */
  syncedAt?: string;
  /** the UTC day the two below are of */
  day?: string;
  dayPeople?: number;
  /** the whole-network runs started that day */
  dayRuns?: string[];
}

/** An import that sent nothing for this long was given up (a closed tab): nothing waits for its end. */
export const QUIET_MS = 60 * 60_000;

/** Whether a first import is still bringing people in. */
export function extensionImporting(state: unknown, now = Date.now()): boolean {
  const s = (state ?? {}) as ExtensionState;
  if (s.syncedAt || s.stage !== 'relations') return false;
  return now - Date.parse(s.postedAt ?? '') < QUIET_MS;
}

/** Connections posted and not saved yet, counted where they wait. */
export async function extensionWaiting(db: Db, userId: string): Promise<number> {
  const [r] = await db.query<{ n: number }>(
    `select coalesce(sum(jsonb_array_length(message->'payload'->'connections')), 0)::int as n
       from ${EXTENSION_QUEUE_TABLE}
      where message->>'kind' = $1 and message->>'userId' = $2`,
    [EXTENSION_JOB, userId],
  );
  return r?.n ?? 0;
}

/** Drop what waits: the student took the import out. */
export async function dropWaiting(db: Db, userId: string): Promise<void> {
  await db.query(
    `delete from ${EXTENSION_QUEUE_TABLE} where message->>'kind' = $1 and message->>'userId' = $2`,
    [EXTENSION_JOB, userId],
  );
}

/**
 * Someone the student is connected to on LinkedIn, whichever way Orbit learned it (Unipile, the extension, LinkedIn's
 * own file): SQL over orbit.people as `p`.
 */
export const FIRST_DEGREE = `(p.linkedin_connected_on is not null or 'linkedin_csv' = any(p.sources)
  or exists (select 1 from orbit.person_identities fd
              where fd.person_id = p.id and fd.kind = 'linkedin_member' and fd.source = 'linkedin_relation'))`;
