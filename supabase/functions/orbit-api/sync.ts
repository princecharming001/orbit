/**
 * The sync endpoints (§11.1, §11.4, §18):
 *
 *   POST /sync/status                      counts, integration states, backfill progress, pending jobs (during setup),
 *                                          and the marks: when pulled data, LinkedIn and autopilot last changed.
 *                                          With {pull: {cursor, limit?, key?, tag?}} the first page of /sync/pull comes
 *                                          along as `pull` (with that tag), unless the changed mark is still `key`
 *   POST /sync/pull {cursor?, tables?, limit?}
 *        → {changes: {table: rows[]}, deleted: {table: ids[]}, cursor, hasMore, again?}
 *        again: something changed in the last moments, so ask once more in a few seconds
 *        cursor = base64url JSON {table: {t: last cursor time, k: last key}, _audit: last audit_log id}
 *   POST /sync/push {changes: [{table, op: 'upsert'|'delete', id, row?}]}
 *        → {results: [{table, id, ok, row?, error?}]}; user-authored tables only, every change audited. The row's id
 *        may be another one than was sent: the same company, reminder, card or brief was there from another device
 *
 * People made in the browser are inserted with what the student typed (name, email, title, organization, LinkedIn,
 * location); the server derives name_norm and sources and adds the email and LinkedIn identities, so imports later
 * resolve to the same person. After that only the hand-edited fields change from the app.
 */
import { phoneRegionFor, toE164 } from '@orbit/core/entity/phone';
import { normalizeEmailForMatch } from '@orbit/core/entity/resolve';
import { linkedInSlug, normalizeEmail, parseName } from '@orbit/core/text/normalize';
import { z } from 'zod/v4';
import { base64url, fromBase64url, isUuid } from '../_shared/crypto.ts';
import type { Db, Row } from '../_shared/db.ts';
import { EXTENSION_PROVIDER, extensionImporting } from '../_shared/extension.ts';
import { badRequest, json, readJson } from '../_shared/http.ts';
import { keepChatTimesQuietly } from '../_shared/ingest/chatTimes.ts';
import { QUEUES } from '../_shared/queue.ts';
import { NO_SOURCES, type SourcesInUse, sourcesFor } from '../_shared/sources/states.ts';
import { pushDraftEdit, recordDraftEdit } from '../_shared/voice/voice.ts';
import type { Ctx } from './api.ts';
import { ChangeError, type ColType, dateS, obj, tsS, uuidS } from './change.ts';
import { isOwnTable, type OwnKnown, ownTableJoins, pushOwn, readOwn } from './ownRecords.ts';
import { PULL_BY_NAME, PULL_TABLES, type PullTable, shapeRow } from './tables.ts';

// ---- status -------------------------------------------------------------------------------------------------------

export async function syncStatus(ctx: Ctx): Promise<Response> {
  const s = await statusFor(ctx.db, ctx.userId!, await sourcesFor(ctx.db, ctx.userId!, ctx.offered));
  const { liveUrl, liveKey } = ctx.env;
  const page = await pullBeside(ctx, s.marks.changed);
  return json(200, {
    ...s,
    live: s.live && liveUrl && liveKey ? { url: liveUrl, key: liveKey, topic: `orbit:${s.live}` } : null,
    ...(page ? { pull: page } : {}),
  });
}

/**
 * The first page of changes, sent with the status that says there are some, so a change costs the browser one request
 * and not two. Read after the marks, as a pull that followed the status was: "pulled to the end for this mark" stays
 * true. Only for a browser that already holds a cursor (a first pull is many big pages, and the status must not wait
 * for one). A page that cannot be read is left out, and the browser pulls as it always did.
 */
async function pullBeside(ctx: Ctx, changed: string | null) {
  if (ctx.req.method !== 'POST') return undefined;
  const asked = (await readJson(ctx.req, { optional: true }).catch(() => ({}) as Record<string, unknown>))
    .pull as { cursor?: unknown; limit?: unknown; key?: unknown; tag?: unknown } | undefined;
  if (!asked || typeof asked !== 'object' || typeof asked.cursor !== 'string' || !asked.cursor)
    return undefined;
  // the key the browser last pulled to its end for (its pullKey: `m:` and the changed mark)
  if (!changed || asked.key === `m:${changed}`) return undefined;
  try {
    const page = await pullPage(ctx, asked);
    return typeof asked.tag === 'string' ? { ...page, tag: asked.tag.slice(0, 40) } : page;
  } catch {
    return undefined;
  }
}

/** A mark as the browser compares it: ISO time with microseconds, so two moves in one millisecond still differ. */
const MARK_ISO = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

export interface StatusMarks {
  /** anything /sync/pull returns last changed (plan 35 B3); the browser pulls only when this moved */
  changed: string | null;
  /** what /linkedin/status answers last changed */
  linkedin: string | null;
  /** what /autopilot/status answers last changed */
  autopilot: string | null;
  /**
   * Plan 43 §3.2: the graph version, moved by the switch job when an optional source goes on, off or is removed. When
   * it differs from the one the browser last saw, the browser drops its cached graph (people, ties, scores, messages)
   * and pulls again from the start, so rows a source out of use left behind in its cache go. 0 until the first switch.
   */
  graph: number;
}

/**
 * Plan 35 B3: one row (orbit.user_marks) instead of nine counts and a scan of every queue. The counts older browsers
 * pull by are kept on that row and counted again only after something changed since; the queue depth is read only
 * while setup runs (onboarding unfinished, Google's import or LinkedIn's first pass still going), the only time a
 * screen shows it.
 */
export async function statusFor(db: Db, userId: string, src: SourcesInUse = NO_SOURCES) {
  const [marks, accounts, users] = await Promise.all([
    db.sql<{
      changed_at: string;
      linkedin_at: string;
      autopilot_at: string;
      graph_version: number;
      counts: Record<string, number> | null;
      fresh: boolean;
      recent: boolean;
      live_topic: string;
    }>`
    select to_char(changed_at at time zone 'utc', ${MARK_ISO}) as changed_at,
           to_char(linkedin_at at time zone 'utc', ${MARK_ISO}) as linkedin_at,
           to_char(autopilot_at at time zone 'utc', ${MARK_ISO}) as autopilot_at, graph_version,
           counts, (counts is not null and counts_at >= changed_at) as fresh,
           (counts is not null and counts_at > now() - interval '1 day') as recent, live_topic
      from orbit.user_marks where user_id = ${userId}::uuid`,
    db.sql<{
      id: string;
      is_primary: boolean;
      provider: string;
      status: string;
      email: string | null;
      scopes: string[];
      linked: boolean;
      sync_state: Record<string, Record<string, unknown>>;
      last_synced_at: Date | null;
      last_error: string | null;
      watch_expires_at: Date | null;
      via: string;
    }>`
    select id, is_primary, via, provider, status, email, scopes, external_account_id is not null as linked, sync_state,
           last_synced_at, last_error, watch_expires_at
      from orbit.integration_accounts where user_id = ${userId}::uuid
     order by provider, is_primary desc, created_at, id`,
    db.sql<{ onboarded: boolean }>`
    select coalesce(onboarding->>'completed_at', '') <> '' as onboarded from orbit.users where id = ${userId}::uuid`,
  ]);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const integrations = accounts.map((a) => {
    const bf = a.sync_state?.gmail?.backfill as Record<string, unknown> | undefined;
    const li = a.sync_state?.linkedin as Record<string, unknown> | undefined;
    return {
      // LinkedIn's first full pass is still bringing connections in (a later refresh walks known people again)
      ...(a.provider === 'linkedin'
        ? { importing: !!li && !li.syncedAt && typeof li.stage === 'string' && li.stage !== 'done' }
        : a.provider === EXTENSION_PROVIDER
          ? { importing: extensionImporting(li) }
          : {}),
      // the account's own id (a student may have several Google accounts) and whether it is the one they signed in with
      id: a.id,
      isPrimary: a.is_primary,
      ...(a.via === 'composio' ? { via: 'composio' } : {}),
      provider: a.provider,
      status: a.status,
      email: a.email,
      scopes: a.scopes,
      linked: a.linked,
      lastSyncedAt: iso(a.last_synced_at),
      lastError: a.last_error,
      watchExpiresAt: iso(a.watch_expires_at),
      backfill: bf
        ? {
            phase: bf.phase ?? null,
            done: Number(bf.done ?? 0),
            total: bf.total == null ? null : Number(bf.total),
            // the import's job was set aside and nothing runs it again by itself (orbit-worker's dead-letter hook)
            ...(a.sync_state?.gmail?.backfillStopped && bf.phase !== 'complete' ? { stopped: true } : {}),
          }
        : null,
    };
  });
  const setup =
    users[0]?.onboarded === false ||
    integrations.some(
      (i) =>
        i.importing === true ||
        (i.provider === 'google' &&
          i.status === 'active' &&
          !i.backfill?.stopped &&
          (i.backfill?.phase === 'recent' || i.backfill?.phase === 'deep')),
    );
  let mark = marks[0];
  // only the setup screen shows the counts: after setup a day-old count does, and the browser goes by the marks
  let counts = mark && (mark.fresh || (!setup && mark.recent)) ? (mark.counts ?? {}) : undefined;
  const [pending] = await Promise.all([
    setup
      ? db.query<{ n: number }>(
          `select (${QUEUES.map((q) => `(select count(*) from pgmq.q_${q} where message->>'userId' = $1)`).join(' + ')})::int as n`,
          [userId],
        )
      : Promise.resolve([{ n: 0 }]),
    (async () => {
      if (counts) return;
      counts = await countsFor(db, userId, src);
      // kept as of the mark just read: a change after it moves changed_at past counts_at and counts again
      const [m] = await db.sql<{
        changed_at: string;
        linkedin_at: string;
        autopilot_at: string;
        live_topic: string;
      }>`
        insert into orbit.user_marks as m (user_id, counts, counts_at)
        values (${userId}::uuid, ${counts}::jsonb, coalesce(${mark?.changed_at ?? null}::timestamptz, now()))
        on conflict (user_id) do update set counts = excluded.counts, counts_at = excluded.counts_at
        returning to_char(m.changed_at at time zone 'utc', ${MARK_ISO}) as changed_at,
                  to_char(m.linkedin_at at time zone 'utc', ${MARK_ISO}) as linkedin_at,
                  to_char(m.autopilot_at at time zone 'utc', ${MARK_ISO}) as autopilot_at, m.live_topic`;
      if (m) mark = { ...m, graph_version: mark?.graph_version ?? 0, counts, fresh: true, recent: true };
    })(),
  ]);
  const out: {
    counts: Record<string, number>;
    integrations: typeof integrations;
    jobs: { pending: number };
    marks: StatusMarks;
    setup: boolean;
    /** the student's own live channel (20270115_orbit_speed_marks.sql): a "look now" the moment `changed` moves */
    live: string | null;
  } = {
    counts: counts ?? {},
    integrations,
    jobs: { pending: pending[0]?.n ?? 0 },
    marks: {
      changed: mark?.changed_at ?? null,
      linkedin: mark?.linkedin_at ?? null,
      autopilot: mark?.autopilot_at ?? null,
      graph: Number(mark?.graph_version ?? 0),
    },
    setup,
    live: mark?.live_topic ?? null,
  };
  return out;
}

/**
 * The counts the setup screen and older browsers read; run only after something changed. Plan 43 §3.2: rows of the
 * optional sources out of use, and people only they know or not listed yet, are not counted.
 */
async function countsFor(db: Db, userId: string, src: SourcesInUse): Promise<Record<string, number>> {
  const [counts] = await db.sql<Record<string, number>>`
    select
      (select count(*) from orbit.people p where p.user_id = ${userId}::uuid and not p.is_self
         and p.deleted_at is null and p.merged_into is null and p.listed
         and orbit.person_in_use(p.sources, p.source_account, ${src.hidden}::text[]))::int as people,
      (select count(*) from orbit.organizations where user_id = ${userId}::uuid)::int as organizations,
      (select count(*) from orbit.threads where user_id = ${userId}::uuid
         and provider <> all(${src.excluded.providers}::text[]))::int as threads,
      (select count(*) from orbit.messages where user_id = ${userId}::uuid
         and provider <> all(${src.excluded.providers}::text[]))::int as messages,
      (select count(*) from orbit.calendar_events where user_id = ${userId}::uuid)::int as events,
      (select count(*) from orbit.ties where user_id = ${userId}::uuid
         and kind <> all(${src.excluded.tieKinds}::text[]))::int as ties,
      (select count(*) from orbit.goals where user_id = ${userId}::uuid and deleted_at is null and status = 'active')::int as goals,
      (select count(*) from orbit.chats where user_id = ${userId}::uuid and archived_at is null)::int as chats,
      (select count(*) from orbit.drafts where user_id = ${userId}::uuid and status = 'draft')::int as drafts`;
  return counts ?? {};
}

// ---- pull ---------------------------------------------------------------------------------------------------------

interface CursorPos {
  t: string;
  k: string;
}
/**
 * `_marks`: for each table read to its end, its "last changed" mark at that moment (orbit.user_marks.tables). While the
 * mark is still that one the table has nothing new and is not asked, so a pull after one reply asks two tables, not 31.
 */
type Cursor = Record<string, CursorPos | number | Record<string, string>> & {
  _audit?: number;
  _marks?: Record<string, string>;
};

export function encodeCursor(c: Cursor): string {
  return base64url(new TextEncoder().encode(JSON.stringify(c)));
}

export function decodeCursor(raw: unknown): Cursor {
  if (raw == null || raw === '') return {};
  if (typeof raw !== 'string' || raw.length > 20_000) throw badRequest('cursor is not valid');
  try {
    const c = JSON.parse(new TextDecoder().decode(fromBase64url(raw))) as Cursor;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('shape');
    for (const [k, v] of Object.entries(c)) {
      if (k === '_audit') {
        if (typeof v !== 'number') throw new Error('audit');
        continue;
      }
      if (k === '_marks') {
        if (!v || typeof v !== 'object' || Object.values(v).some((m) => typeof m !== 'string'))
          throw new Error('marks');
        continue;
      }
      const p = v as CursorPos;
      if (
        !PULL_BY_NAME.has(k) ||
        typeof p?.t !== 'string' ||
        typeof p?.k !== 'string' ||
        Number.isNaN(Date.parse(p.t))
      )
        throw new Error('entry');
    }
    return c;
  } catch {
    throw badRequest('cursor is not valid');
  }
}

export const PULL_DEFAULT_LIMIT = 500;
/** Where a table's first pull starts: before any row Orbit can hold. */
export const PULL_FROM = '1970-01-01T00:00:00.000Z';
export const PULL_MAX_LIMIT = 2000;
/** About how much text one table's page may hold, for tables with long rows (PullTable.bytes). */
const PAGE_BYTES = 4_000_000;

export async function syncPull(ctx: Ctx): Promise<Response> {
  return json(200, await pullPage(ctx, await readJson(ctx.req, { optional: true })));
}

/** One page of /sync/pull for the signed-in student. */
async function pullPage(ctx: Ctx, body: { cursor?: unknown; tables?: unknown; limit?: unknown }) {
  const cursor = decodeCursor(body.cursor);
  const limit = Math.min(
    PULL_MAX_LIMIT,
    Math.max(1, Math.floor(Number(body.limit ?? PULL_DEFAULT_LIMIT)) || 1),
  );
  let tables: PullTable[] = PULL_TABLES;
  if (body.tables !== undefined) {
    if (!Array.isArray(body.tables) || body.tables.some((t) => typeof t !== 'string' || !PULL_BY_NAME.has(t)))
      throw badRequest(`tables must be a list of: ${PULL_TABLES.map((t) => t.table).join(', ')}`);
    tables = PULL_TABLES.filter((t) => (body.tables as string[]).includes(t.table));
  }
  const upTo = new Date(ctx.now().getTime() - ctx.pullLagMs);
  const sources = await sourcesFor(ctx.db, ctx.userId!, ctx.offered);
  return pull(ctx.db, ctx.userId!, { cursor, tables, limit, upTo, sources });
}

/** Binds a table's off-rule filter (plan 43 §3.2): each named parameter it uses becomes the next positional one. */
function sourceFilter(t: PullTable, src: SourcesInUse, params: unknown[]): string {
  if (!t.sources) return '';
  const values: Record<string, unknown> = {
    hidden: src.hidden,
    providers: src.excluded.providers,
    tieKinds: src.excluded.tieKinds,
    identityKinds: src.excluded.identityKinds,
  };
  const at = new Map<string, number>();
  const sql = t.sources.replace(/\$(hidden|providers|tieKinds|identityKinds)\b/g, (_, name: string) => {
    if (!at.has(name)) {
      params.push(values[name]);
      at.set(name, params.length);
    }
    return `$${at.get(name)}`;
  });
  return `and ${sql}`;
}

/** When each table last changed for this student, or undefined when nothing has been marked for them yet. */
async function tableMarks(db: Db, userId: string) {
  const [m] = await db.sql<{ tables: Record<string, string>; since: string; graph: number }>`
    select tables, to_jsonb(tables_since) #>> '{}' as since, graph_version as graph
      from orbit.user_marks where user_id = ${userId}::uuid`;
  if (!m) return undefined;
  const at = (table: string) => m.tables[table] ?? m.since;
  return {
    // a row can also come into the pull when a row of another table changes (PullTable.also)
    of: (t: PullTable) => [m.graph, at(t.table), ...(t.also ?? []).map(at)].join('|'),
    latest: (t: PullTable) => Math.max(...[t.table, ...(t.also ?? [])].map((x) => Date.parse(at(x)))),
  };
}

export async function pull(
  db: Db,
  userId: string,
  o: { cursor: Cursor; tables: PullTable[]; limit: number; upTo: Date; sources?: SourcesInUse },
) {
  const src = o.sources ?? NO_SOURCES;
  const changes: Record<string, Row[]> = {};
  const deleted: Record<string, string[]> = {};
  const next: Cursor = { ...o.cursor };
  let hasMore = false;

  // read before the tables: a change that lands while they are read has a later mark, so the next pull asks again
  const marks = await tableMarks(db, userId);
  const seen = o.cursor._marks ?? {};
  const settled: Record<string, string> = { ...seen };
  const asked = o.tables.filter((t) => !marks || !seen[t.table] || seen[t.table] !== marks.of(t));

  const limitOf = (t: PullTable) => Math.min(o.limit, t.page ?? o.limit);

  // every table's page and the audit log go out together (the pool runs a few at a time), not one after another
  const names = o.tables.map((t) => t.table);
  const [pages, audits] = await Promise.all([
    Promise.all(
      asked.map((t) => {
        const pos = o.cursor[t.table] as CursorPos | undefined;
        const del = t.deletedWhen ? `(${t.deletedWhen})` : 'false';
        // columns the browser never gets are dropped here, so they never cross the wire
        const stored = ['to_jsonb(t)', ...(t.omit ?? []).map((c) => `'${c}'`)].join(' - ');
        const row = t.extra ? `(${stored}) || ${t.extra}` : stored;
        const key = t.keySql ?? `t.${t.key}::text`;
        // The cursor time goes over as text and is cast in SQL: a timestamptz parameter is turned into a JS Date
        // by postgres.js first, which keeps milliseconds only, so a page of rows sharing one microsecond (a score
        // run writes thousands in one statement) came back again and again and the pull never got past it. A
        // table never pulled starts from a real date ('-infinity' is not one; every pull failed on it once).
        const params: unknown[] = [userId, pos?.t ?? PULL_FROM, pos?.k ?? '', limitOf(t)];
        const off = sourceFilter(t, src, params);
        // a page of long rows ends early (PAGE_BYTES), always with one row in it at least
        const [head, foot] = t.bytes
          ? [
              `select row, _ts, _k, _del, _n from (
                 select p.*, count(*) over () as _n,
                        sum(_size) over (order by _ts, _at rows between unbounded preceding and 1 preceding) as _before
                   from (`,
              `) p) q where coalesce(_before, 0) < ${PAGE_BYTES} order by _ts, _at`,
            ]
          : ['', ''];
        const size = t.bytes
          ? `, ${t.bytes} as _size, row_number() over (order by t.${t.cursor}, ${key}) as _at`
          : '';
        return db.query<{ row: Row; _ts: string; _k: string; _del: boolean; _n?: number | string }>(
          `${head} select ${row} as row,
                  to_char(t.${t.cursor} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as _ts,
                  ${key} as _k, ${del} as _del ${size}
             from orbit.${t.table} t
            where t.user_id = $1::uuid
              and (t.${t.cursor}, ${key}) > (($2::text)::timestamptz, $3::text)
              ${t.filter ? `and ${t.filter}` : ''}
              ${off}
            order by t.${t.cursor}, ${key}
            limit $4 ${foot}`,
          params,
        );
      }),
    ),
    // hard deletes made through /sync/push (and later by jobs) are recorded in the audit log
    db.sql<{ id: number | string; target_table: string; target_id: string }>`
      select id, target_table, target_id from orbit.audit_log
       where user_id = ${userId}::uuid and action = 'sync.delete' and id > ${o.cursor._audit ?? 0}::bigint
         and target_table = any(${names}::text[])
       order by id limit 5000`,
  ]);
  // A row carries the time its transaction began, so another that began earlier can still land behind it: rows from
  // the last moments (after upTo) are sent, for the screen, but the cursor waits before them and they come once more.
  const settledTo = o.upTo.toISOString().replace('Z', '000Z');
  let again = false;
  asked.forEach((t, i) => {
    const rows = pages[i]!;
    const old = rows.filter((r) => r._ts <= settledTo);
    const full = rows.length === limitOf(t) || Number(rows[0]?._n ?? 0) > rows.length;
    if (full && old.length) hasMore = true;
    // read to its end, unless its last change is newer than what this pull may return yet (upTo)
    const mark = marks?.of(t);
    if (mark && !full && marks!.latest(t) < o.upTo.getTime()) settled[t.table] = mark;
    else {
      delete settled[t.table];
      if (mark) again = true;
    }
    const live = rows.filter((r) => !r._del).map((r) => shapeRow(t, r.row));
    // one removed and made again under the same name is there
    const here = new Set(rows.filter((r) => !r._del).map((r) => r._k));
    const gone = rows.filter((r) => r._del && !here.has(r._k)).map((r) => r._k);
    if (live.length) changes[t.table] = live;
    if (gone.length) deleted[t.table] = gone;
    const last = old.at(-1);
    if (last) next[t.table] = { t: last._ts, k: last._k };
  });
  for (const a of audits) (deleted[a.target_table] ??= []).push(a.target_id);
  if (audits.length === 5000) hasMore = true;
  const lastAudit = audits.at(-1);
  if (lastAudit) next._audit = Number(lastAudit.id);
  if (Object.keys(settled).length) next._marks = settled;

  return { changes, deleted, cursor: encodeCursor(next), hasMore, ...(again && !hasMore ? { again } : {}) };
}

// ---- push ---------------------------------------------------------------------------------------------------------

interface Field {
  col: string;
  type: ColType;
  schema: z.ZodType;
  /** the orbit table the referenced id(s) must belong to the user in */
  owned?: 'people' | 'goals' | 'organizations' | 'chats';
  /**
   * An optional field that is derived or only cosmetic: a value that fails its check (or a reference the server does
   * not have) is left out of the write, and the rest of the row is saved, instead of the whole change being refused.
   */
  lenient?: true;
}

/** A column the server computes from the validated values instead of taking it from the app. */
interface Derived {
  col: string;
  type: ColType;
  value: unknown;
}

interface PushSpec {
  table: string;
  /** upsert: insert or update; update: existing rows only */
  write: 'upsert' | 'update' | 'none';
  /** soft: sets deleted_at; hard: deletes and records it for pull */
  del?: 'soft' | 'hard';
  key: 'id' | 'person_id';
  fields: Record<string, Field>;
  /** accepted when the row is created; ignored (never an error) on later updates */
  insertOnly?: Record<string, Field>;
  required?: string[];
  /** columns computed from the validated values, by field name: on insert, and on update from what changed */
  derive?: (v: Record<string, unknown>, op: 'insert' | 'update') => Derived[];
  /** runs in the same transaction right after an insert */
  /** runs just before a new row is written */
  beforeInsert?: (db: Db, userId: string, id: string, v: Record<string, unknown>) => Promise<void>;
  afterInsert?: (db: Db, userId: string, id: string, v: Record<string, unknown>) => Promise<void>;
}

/** A browser still on an older Orbit can send the retired stage "warming": To contact now. */
const stageNow = (s: string) => (s === 'warming' ? 'identified' : s);
const f = (col: string, type: ColType, schema: z.ZodType, owned?: Field['owned']): Field => ({
  col,
  type,
  schema,
  owned,
});
/** A field whose bad value is dropped from the write rather than refusing the row (Field.lenient). */
const lenient = (field: Field): Field => ({ ...field, lenient: true });

export const PUSH: Record<string, PushSpec> = {
  goals: {
    table: 'goals',
    write: 'upsert',
    del: 'soft',
    key: 'id',
    required: ['kind', 'title'],
    fields: {
      kind: f(
        'kind',
        'text',
        z.enum([
          'recruiting',
          'fundraising',
          'sales',
          'hiring',
          'advice',
          'cofounder',
          'community',
          'collaboration',
        ]),
      ),
      title: f('title', 'text', z.string().trim().min(1).max(200)),
      description: f('description', 'text', z.string().max(4000).nullable()),
      targets: f(
        'targets',
        'jsonb',
        z.object({
          organizations: z.array(z.string().max(200)).max(50).default([]),
          roles: z.array(z.string().max(200)).max(50).default([]),
          geographies: z.array(z.string().max(200)).max(50).default([]),
          people: z.array(z.string().max(200)).max(50).default([]),
        }),
      ),
      criteria: f('criteria', 'jsonb', obj(20_000)),
      successMetric: f('success_metric', 'text', z.string().max(500).nullable()),
      priority: f('priority', 'int', z.number().int().min(1).max(3)),
      status: f('status', 'text', z.enum(['active', 'paused', 'done'])),
      autonomyLevel: f('autonomy_level', 'int', z.number().int().min(0).max(2).nullable()),
      dueAt: f('due_at', 'date', dateS.nullable()),
      source: f('source', 'text', z.enum(['user', 'onboarding', 'inferred'])),
      evidence: f('evidence', 'text', z.string().max(2000).nullable()),
    },
  },
  chats: {
    table: 'chats',
    write: 'upsert',
    key: 'id',
    required: ['personId', 'stage'],
    fields: {
      personId: f('person_id', 'uuid', uuidS, 'people'),
      // goals and companies only ever come from the server: a chat whose goal or company is gone is saved without it
      goalId: lenient(f('goal_id', 'uuid', uuidS.nullable(), 'goals')),
      orgId: lenient(f('org_id', 'uuid', uuidS.nullable(), 'organizations')),
      stage: f('stage', 'text', z.string().min(1).max(40).transform(stageNow)),
      stageEnteredAt: f('stage_entered_at', 'timestamptz', tsS),
      data: lenient(f('data', 'jsonb', obj(64_000))),
      archivedAt: f('archived_at', 'timestamptz', tsS.nullable()),
    },
    // a chat the app opened as the student wrote to someone: the messages to them sent from Orbit just before (a
    // draft the student wrote is kept without a chat) count on it, and so does what is stored with them, so a reply
    // is measured against it (ingest/chatTimes.ts)
    afterInsert: async (db, userId, id) => {
      await db.sql`
        update orbit.drafts d set chat_id = c.id
          from orbit.chats c
         where c.id = ${id}::uuid and c.user_id = ${userId}::uuid and d.user_id = c.user_id
           and d.person_id = c.person_id and d.chat_id is null and d.status not in ('discarded', 'cancelled')
           and coalesce(d.sent_at, d.created_at) >= c.created_at - interval '14 days'`;
      await keepChatTimesQuietly(db, userId, { chatIds: [id] });
    },
  },
  stage_events: {
    table: 'stage_events',
    write: 'upsert',
    key: 'id',
    required: ['chatId', 'toStage', 'status', 'actor'],
    fields: {
      chatId: f('chat_id', 'uuid', uuidS, 'chats'),
      fromStage: f('from_stage', 'text', z.string().max(40).nullable()),
      toStage: f('to_stage', 'text', z.string().min(1).max(40)),
      status: f('status', 'text', z.string().min(1).max(40)),
      actor: f('actor', 'text', z.enum(['user', 'agent', 'system'])),
      reason: lenient(f('reason', 'text', z.string().max(2000).nullable())),
      evidence: lenient(f('evidence', 'jsonb', obj(20_000).nullable())),
      confidence: lenient(f('confidence', 'real', z.number().min(0).max(1).nullable())),
      decidedAt: f('decided_at', 'timestamptz', tsS.nullable()),
    },
  },
  notes: {
    table: 'notes',
    write: 'upsert',
    del: 'hard',
    key: 'id',
    required: ['source', 'occurredAt', 'rawText'],
    fields: {
      personIds: f('person_ids', 'uuid[]', z.array(uuidS).max(50), 'people'),
      chatId: f('chat_id', 'uuid', uuidS.nullable(), 'chats'),
      source: f('source', 'text', z.string().min(1).max(40)),
      title: f('title', 'text', z.string().max(300).nullable()),
      occurredAt: f('occurred_at', 'timestamptz', tsS),
      rawText: f('raw_text', 'text', z.string().max(100_000)),
      extraction: lenient(f('extraction', 'jsonb', obj(64_000).nullable())),
    },
  },
  people: {
    table: 'people',
    write: 'upsert',
    key: 'id',
    required: ['displayName'],
    // what the user edits by hand; everything else is derived on the server
    fields: {
      displayName: f('display_name', 'text', z.string().trim().min(1).max(200)),
      notes: f('notes', 'text', z.string().max(20_000).nullable()),
      tags: lenient(f('tags', 'text[]', z.array(z.string().max(60)).max(50))),
      relationshipType: lenient(f('relationship_type', 'text', z.string().max(40).nullable())),
      hiddenAt: f('hidden_at', 'timestamptz', tsS.nullable()),
      doNotContact: f('do_not_contact', 'boolean', z.boolean()),
      // plan 29 §A1: hidden from friends; the people_unshare trigger drops the projection row at once
      private: f('private', 'boolean', z.boolean()),
      // the student's own word on a cold pitch (core text/coldPitch.ts); Orbit's own mark is set by the sweep
      coldPitch: f(
        'cold_pitch',
        'jsonb',
        z
          .object({
            verdict: z.enum(['pitch', 'not']),
            by: z.enum(['orbit', 'student']),
            reasons: z.array(z.string().max(200)).max(6).optional(),
            at: tsS,
          })
          .nullable(),
      ),
      // the student's own word on whether they have talked (plan 48): a call or a meeting Orbit cannot see
      contactMark: f(
        'contact_mark',
        'jsonb',
        z.object({ verdict: z.enum(['talked', 'not']), by: z.literal('student'), at: tsS }).nullable(),
      ),
      // a fresh LinkedIn photo (or a Gravatar) the browser fetched for someone whose link had expired or was missing:
      // only those hosts, so a person's picture is never an arbitrary address (another is left out, not the person)
      photoUrl: lenient(
        f(
          'photo_url',
          'text',
          z
            .string()
            .max(2000)
            .regex(
              /^https:\/\/([a-z0-9-]+\.)*(licdn\.com|gravatar\.com)\//,
              'must be a LinkedIn or Gravatar image',
            )
            .nullable(),
        ),
      ),
    },
    // a person added in the app: what the student typed, once; imports keep these up to date afterwards
    insertOnly: {
      firstName: f('first_name', 'text', z.string().trim().max(100).nullable()),
      lastName: f('last_name', 'text', z.string().trim().max(100).nullable()),
      primaryEmail: f(
        'primary_email',
        'text',
        z
          .string()
          .trim()
          .max(320)
          .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address')
          .transform((e) => normalizeEmail(e))
          .nullable(),
      ),
      title: f('title', 'text', z.string().trim().max(300).nullable()),
      orgRaw: f('org_raw', 'text', z.string().trim().max(300).nullable()),
      linkedinUrl: f('linkedin_url', 'text', z.string().trim().max(500).nullable()),
      location: f('location', 'text', z.string().trim().max(200).nullable()),
    },
    derive: (v, op) => {
      const out: Derived[] = [];
      const name = typeof v.displayName === 'string' ? v.displayName : undefined;
      if (name !== undefined) {
        const n = parseName(name);
        out.push({ col: 'name_norm', type: 'text', value: n.normalized || name.toLowerCase() });
        if (op === 'insert') {
          if (!('firstName' in v)) out.push({ col: 'first_name', type: 'text', value: n.first || null });
          if (!('lastName' in v)) out.push({ col: 'last_name', type: 'text', value: n.last || null });
        }
      }
      if (op === 'insert') {
        out.push({ col: 'sources', type: 'text[]', value: ['manual'] });
        const slug = typeof v.linkedinUrl === 'string' ? linkedInSlug(v.linkedinUrl) : undefined;
        if (slug) out.push({ col: 'linkedin_slug', type: 'text', value: slug });
      }
      return out;
    },
    afterInsert: async (db, userId, id, v) => {
      const add = (kind: string, norm: string, raw: string) => db.sql`
        insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
        values (${userId}::uuid, ${id}::uuid, ${kind}, ${norm}, ${raw}, 'manual')
        on conflict (user_id, kind, value_norm) do nothing`;
      if (typeof v.primaryEmail === 'string' && v.primaryEmail)
        await add('email', normalizeEmailForMatch(v.primaryEmail), v.primaryEmail);
      const slug = typeof v.linkedinUrl === 'string' ? linkedInSlug(v.linkedinUrl) : undefined;
      if (slug) await add('linkedin_slug', slug, v.linkedinUrl as string);
    },
  },
  tie_labels: {
    table: 'tie_labels',
    write: 'upsert',
    del: 'hard',
    key: 'person_id',
    required: ['closeness'],
    fields: { closeness: f('closeness', 'int', z.number().int().min(1).max(5)) },
  },
  uploads: {
    table: 'uploads',
    write: 'upsert',
    del: 'hard',
    key: 'id',
    required: ['kind', 'text'],
    fields: {
      kind: f('kind', 'text', z.enum(['resume', 'note', 'transcript', 'linkedin_export'])),
      filename: f('filename', 'text', z.string().max(300).nullable()),
      text: f('text', 'text', z.string().max(500_000)),
      parsed: f('parsed', 'jsonb', obj(200_000).nullable()),
      isCurrent: f('is_current', 'boolean', z.boolean()),
    },
  },
  // drafts: handled by pushDraft (status transitions and edits while still a draft)
  drafts: { table: 'drafts', write: 'update', key: 'id', fields: {} },
  // an edit the browser recorded as it sent (plan 29 §B2.4): handled by pushDraftEdit, one row per draft
  draft_edits: { table: 'draft_edits', write: 'upsert', key: 'id', fields: {} },
  memories: { table: 'memories', write: 'none', del: 'hard', key: 'id', fields: {} },
  // a next action put away from the suggestion strip (core suggestions/nextAction.ts); Undo sets deletedAt
  action_dismissals: {
    table: 'action_dismissals',
    write: 'upsert',
    key: 'id',
    required: ['actionKey', 'kind'],
    fields: { deletedAt: f('deleted_at', 'timestamptz', tsS.nullable()) },
    insertOnly: {
      actionKey: f('action_key', 'text', z.string().trim().min(1).max(300)),
      kind: f(
        'kind',
        'text',
        z.enum(['email', 'linkedin_connect', 'linkedin_message', 'follow_up', 'intro_ask', 'thank_you']),
      ),
      // the person it was for: theirs, or left out (a person only the browser knows yet) rather than refusing the row
      personId: lenient(f('person_id', 'uuid', uuidS.nullable(), 'people')),
      dismissedAt: f('dismissed_at', 'timestamptz', tsS),
    },
  },
  // a Profile page mark (core profile/achievements.ts): a medal first seen earned, a pin, a self-reported moment or an
  // unlock already shown; taking one back sets deletedAt
  profile_marks: {
    table: 'profile_marks',
    write: 'upsert',
    key: 'id',
    required: ['markKey', 'kind'],
    fields: {
      tier: f('tier', 'int', z.number().int().min(0).max(3).nullable()),
      rank: f('rank', 'int', z.number().int().min(1).max(3).nullable()),
      at: f('at', 'timestamptz', tsS),
      deletedAt: f('deleted_at', 'timestamptz', tsS.nullable()),
    },
    insertOnly: {
      markKey: f('mark_key', 'text', z.string().trim().min(1).max(80)),
      kind: f('kind', 'text', z.enum(['earned', 'pinned', 'moment', 'seen'])),
    },
    // one live mark of a kind per medal: the newest write stands, and the one it replaces reaches the student's other
    // browsers as a deletion (two browsers recording the same medal used to fail the second one for good)
    beforeInsert: async (db, userId, id, v) => {
      if (v.deletedAt) return;
      await db.sql`
        update orbit.profile_marks set deleted_at = now()
         where user_id = ${userId}::uuid and kind = ${String(v.kind)} and mark_key = ${String(v.markKey)}
           and deleted_at is null and id <> ${id}::uuid`;
    },
  },
};

const ChangeS = z.object({
  table: z.string(),
  op: z.enum(['upsert', 'delete']),
  id: uuidS,
  row: z.record(z.string(), z.unknown()).optional(),
});

export const PUSH_MAX_CHANGES = 500;

export async function syncPush(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req, { maxBytes: 5_000_000 });
  if (!Array.isArray(body.changes)) throw badRequest('changes must be a list');
  if (body.changes.length > PUSH_MAX_CHANGES)
    throw badRequest(`at most ${PUSH_MAX_CHANGES} changes per push`);
  return json(200, { results: await applyChanges(ctx.db, ctx.userId!, body.changes) });
}

/**
 * Every change of a push, in order. They go in short transactions, `TOGETHER` at a time, so the rows of a long push are
 * not hidden from a pull for longer than it looks back (pullLagMs): what each change must look up first (is
 * the row there, are the people it names theirs) is read for all of them at once, changes to different rows of one
 * table share the wire, and the audit rows go in together. If any of them is refused, nothing of it is kept and they
 * are applied one by one, each on its own, so a bad change still fails alone.
 */
export async function applyChanges(db: Db, userId: string, raws: unknown[]) {
  const results: Awaited<ReturnType<typeof applyChange>>[] = [];
  for (let i = 0; i < raws.length; i += TOGETHER) {
    const some = raws.slice(i, i + TOGETHER);
    const all = some.length > 1 ? await applyTogether(db, userId, some).catch(() => undefined) : undefined;
    if (all) results.push(...all);
    else for (const raw of some) results.push(await applyChange(db, userId, raw));
  }
  return results;
}
const TOGETHER = 100;

/** What a push already knows, so a change need not ask again. Rows it writes are added as they go in. */
interface Known {
  /** table → row key → whose it is */
  rows: Map<string, Map<string, string>>;
  audits: { action: string; table: string; id: string; fields: string[] }[];
  /** the same for the student's own records, read when the first of them comes up */
  own?: Promise<OwnKnown>;
  changes: Change[];
}
const known = new WeakMap<Db, Known>();

type Change = z.infer<typeof ChangeS>;

async function readKnown(db: Db, userId: string, changes: Change[]): Promise<Known> {
  const want = new Map<string, Set<string>>();
  const ask = (table: string, id: unknown) => {
    if (!want.has(table)) want.set(table, new Set());
    if (typeof id === 'string' && isUuid(id)) want.get(table)!.add(id.toLowerCase());
  };
  for (const c of changes) {
    const spec = PUSH[c.table];
    if (!spec || c.op !== 'upsert' || !Object.keys(spec.fields).length) continue;
    ask(spec.table, c.id);
    if (spec.key === 'person_id') ask('people', c.id);
    for (const [name, field] of Object.entries({ ...spec.fields, ...spec.insertOnly })) {
      if (!field.owned) continue;
      const v = c.row?.[name];
      for (const id of Array.isArray(v) ? v : [v]) ask(field.owned, id);
    }
  }
  const out: Known = { rows: new Map([...want.keys()].map((t) => [t, new Map()])), audits: [], changes };
  const tables = [...want].filter(([, ids]) => ids.size);
  if (!tables.length) return out;
  const rows = await db.query<{ t: string; k: string; u: string }>(
    tables
      .map(([t], i) => {
        const key = PUSH[t]?.key ?? 'id';
        const mine = key === 'id' ? '' : ' and user_id = $1::uuid';
        return `select '${t}' as t, ${key}::text as k, user_id::text as u from orbit.${t}
                 where $1::uuid is not null and ${key} = any($${i + 2}::uuid[])${mine}`;
      })
      .join(' union all '),
    [userId, ...tables.map(([, ids]) => [...ids])],
  );
  for (const r of rows) out.rows.get(r.t)!.set(r.k, r.u);
  return out;
}

/** Tables whose changes read or write other rows as they go in (chat times, a draft's own state and its edit). */
const ONE_AT_A_TIME = new Set(['chats', 'drafts', 'draft_edits']);

async function applyTogether(db: Db, userId: string, raws: unknown[]) {
  const changes = raws.map((r) => ChangeS.parse(r));
  // runs of changes to different rows of one table; a table whose insert touches other rows goes one at a time
  const runs: { c: Change; i: number }[][] = [];
  changes.forEach((c, i) => {
    const run = runs.at(-1);
    const alone =
      !!PUSH[c.table]?.beforeInsert ||
      ONE_AT_A_TIME.has(c.table) ||
      (isOwnTable(c.table) && !ownTableJoins(c.table));
    const joins =
      !alone &&
      run &&
      run.length < 50 &&
      run[0]!.c.table === c.table &&
      run[0]!.c.op === c.op &&
      !run.some((x) => x.c.id.toLowerCase() === c.id.toLowerCase());
    if (joins) run.push({ c, i });
    else runs.push([{ c, i }]);
  });
  const results: Awaited<ReturnType<typeof applyChange>>[] = [];
  await db.begin(async (tx) => {
    const k = await readKnown(tx, userId, changes);
    known.set(tx, k);
    for (const run of runs) {
      const done = await Promise.allSettled(
        run.map(async ({ c, i }) => {
          const dropped: string[] = [];
          const row = await applyIn(tx, userId, c, dropped);
          results[i] = {
            table: c.table,
            id: c.id,
            ok: true,
            ...(row ? { row } : {}),
            ...(dropped.length ? { dropped } : {}),
          };
        }),
      );
      const bad = done.find((d) => d.status === 'rejected');
      if (bad) throw (bad as PromiseRejectedResult).reason;
    }
    known.delete(tx);
    if (k.audits.length)
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        select ${userId}::uuid, 'user', a->>'action', a->>'table', a->>'id', jsonb_build_object('fields', a->'fields')
          from jsonb_array_elements(${JSON.stringify(k.audits)}::jsonb) with ordinality x(a, n) order by n`;
  });
  return results;
}

export async function applyChange(db: Db, userId: string, raw: unknown) {
  const parsed = ChangeS.safeParse(raw);
  const table = (raw as { table?: unknown })?.table;
  const id = (raw as { id?: unknown })?.id;
  const ref = { table: typeof table === 'string' ? table : null, id: typeof id === 'string' ? id : null };
  try {
    if (!parsed.success)
      throw new ChangeError('invalid', 'each change needs table, op (upsert|delete) and a uuid id');
    // lenient fields left out of the write (a bad photo link, say): the rest of the row is saved
    const dropped: string[] = [];
    const row = await db.begin((tx) => applyIn(tx, userId, parsed.data, dropped));
    return { ...ref, ok: true as const, ...(row ? { row } : {}), ...(dropped.length ? { dropped } : {}) };
  } catch (e) {
    if (e instanceof ChangeError)
      return { ...ref, ok: false as const, error: { code: e.code, message: e.message } };
    // a database refusal (a constraint the checks above did not foresee) fails this change only
    return {
      ...ref,
      ok: false as const,
      error: { code: 'failed', message: 'this change could not be applied' },
    };
  }
}

/** One change, inside a transaction. Throws when it is refused. */
async function applyIn(tx: Db, userId: string, c: Change, dropped: string[]) {
  // reminders, target companies, batches, cards, briefs and conversations: joined, not only written (ownRecords.ts)
  if (isOwnTable(c.table)) {
    const all = known.get(tx);
    const own = all ? (all.own ??= readOwn(tx, userId, all.changes)) : readOwn(tx, userId, [c]);
    const done = await pushOwn(tx, userId, c, dropped, await own);
    if (done.audit) await audit(tx, userId, done.audit.action, c.table, done.audit.id, done.audit.fields);
    return shape(c.table, done.row);
  }
  const spec = PUSH[c.table];
  if (!spec) throw new ChangeError('not_allowed', `${c.table} cannot be changed from the app`);
  // plan 43 §6: a person may carry phone numbers (a friend known from texts); they become phone identities
  const phones = spec.table === 'people' && c.op === 'upsert' ? phonesOf(c.row ?? {}) : undefined;
  if (c.op === 'delete') return remove(tx, userId, spec, c.id);
  if (spec.table === 'drafts') return pushDraft(tx, userId, c.id, c.row ?? {});
  if (spec.table === 'draft_edits') return pushEdit(tx, userId, c.id, c.row ?? {});
  if (spec.write === 'none')
    throw new ChangeError('not_allowed', `${c.table} can only be deleted from the app`);
  const out = await write(tx, userId, spec, c.id, c.row ?? {}, dropped);
  if (phones?.length) await addPhoneIdentities(tx, userId, c.id, phones, 'manual');
  return out;
}

const PhonesS = z.array(z.string().trim().min(3).max(40)).max(20);

/** The `phones` a pushed person carries, checked; undefined when there are none. */
function phonesOf(row: Record<string, unknown>): string[] | undefined {
  if (!('phones' in row) || row.phones == null) return undefined;
  const r = PhonesS.safeParse(row.phones);
  if (!r.success) throw new ChangeError('invalid', `phones: ${r.error.issues[0]?.message ?? 'invalid'}`);
  return r.data;
}

/**
 * Phone numbers as identities of one person (kind `phone`, E.164 read in the country of the student's time zone, the
 * same key the browser uses). A number another of the student's people already has stays theirs. Returns the numbers
 * written.
 */
export async function addPhoneIdentities(
  db: Db,
  userId: string,
  personId: string,
  raw: readonly string[],
  source: string,
): Promise<string[]> {
  const [u] = await db.sql<{ timezone: string | null; current_city: string | null }>`
    select timezone, current_city from orbit.users where id = ${userId}::uuid`;
  const region = phoneRegionFor({
    timezone: u?.timezone ?? undefined,
    currentCity: u?.current_city ?? undefined,
  });
  const out: string[] = [];
  for (const p of raw) {
    const e164 = toE164(p, region);
    if (!e164 || out.includes(e164)) continue;
    await db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${userId}::uuid, ${personId}::uuid, 'phone', ${e164}, ${p}, ${source})
      on conflict (user_id, kind, value_norm) do nothing`;
    out.push(e164);
  }
  return out;
}

const shape = (table: string, row: Row | undefined) => {
  const t = PULL_BY_NAME.get(table);
  return row && t ? shapeRow(t, row) : row;
};

async function audit(
  db: Db,
  userId: string,
  action: string,
  table: string,
  id: string,
  fields: string[] = [],
) {
  const k = known.get(db);
  if (k) {
    k.audits.push({ action, table, id, fields });
    return;
  }
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', ${action}, ${table}, ${id}, ${{ fields }}::jsonb)`;
}

/**
 * The referenced rows must be the user's. A miss is `missing_ref`, not `not_found`: the row it points at may simply
 * not have reached the server yet (the browser sends it, then this change again), so the app retries it.
 */
async function checkOwned(db: Db, userId: string, table: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const held = known.get(db)?.rows.get(table);
  if (held) {
    if (unique.some((id) => held.get(id.toLowerCase()) !== userId))
      throw new ChangeError('missing_ref', `a referenced ${table} row was not found`);
    return;
  }
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int as n from orbit.${table} where user_id = $1::uuid and id = any($2::uuid[])`,
    [userId, unique],
  );
  if ((r?.n ?? 0) !== unique.length)
    throw new ChangeError('missing_ref', `a referenced ${table} row was not found`);
}

/** Validates the provided fields of a row against the spec (unknown keys, and insert-only ones on update, are ignored). */
async function validFields(
  db: Db,
  userId: string,
  spec: PushSpec,
  row: Record<string, unknown>,
  insert: boolean,
  dropped: string[] = [],
) {
  const out: { field: Field; name: string; value: unknown }[] = [];
  const all = insert ? { ...spec.fields, ...spec.insertOnly } : spec.fields;
  for (const [name, field] of Object.entries(all)) {
    if (!(name in row)) continue;
    const r = field.schema.safeParse(row[name]);
    if (!r.success) {
      // a cosmetic or derived field: the row is saved without it
      if (field.lenient) {
        dropped.push(name);
        continue;
      }
      throw new ChangeError('invalid', `${name}: ${r.error.issues[0]?.message ?? 'invalid'}`);
    }
    if (field.owned && r.data != null) {
      const ids = Array.isArray(r.data) ? (r.data as string[]) : [r.data as string];
      try {
        await checkOwned(db, userId, field.owned, ids);
      } catch (e) {
        if (!field.lenient || !(e instanceof ChangeError)) throw e;
        dropped.push(name);
        continue;
      }
    }
    out.push({ field, name, value: r.data });
  }
  return out;
}

async function write(
  db: Db,
  userId: string,
  spec: PushSpec,
  id: string,
  row: Record<string, unknown>,
  dropped: string[] = [],
) {
  const keyCol = spec.key;
  // tie_labels are keyed by the person: the change id is the person's id
  if (keyCol === 'person_id') await checkOwned(db, userId, 'people', [id]);
  const held = known.get(db)?.rows.get(spec.table);
  const owner = held?.get(id.toLowerCase());
  const [existing] = held
    ? [owner ? { user_id: owner } : undefined]
    : await db.query<{ user_id: string }>(
        `select user_id from orbit.${spec.table} where ${keyCol} = $1::uuid ${keyCol === 'person_id' ? 'and user_id = $2::uuid' : ''}`,
        keyCol === 'person_id' ? [id, userId] : [id],
      );
  if (existing && existing.user_id !== userId)
    throw new ChangeError('not_found', `${spec.table} ${id} was not found`);
  const insert = !existing && spec.write !== 'update';
  const fields = await validFields(db, userId, spec, row, insert, dropped);
  const values = Object.fromEntries(fields.map((x) => [x.name, x.value]));
  const derived = spec.derive?.(values, insert ? 'insert' : 'update') ?? [];
  const cols = [...fields.map((x) => ({ col: x.field.col, type: x.field.type })), ...derived];
  const params = [...fields.map((x) => x.value), ...derived.map((d) => d.value)];
  const softDeleted = spec.del === 'soft' ? ' and t.deleted_at is null' : '';

  if (!insert) {
    if (!existing) throw new ChangeError('not_found', `${spec.table} ${id} was not found`);
    if (!fields.length) {
      const [cur] = await db.query<{ row: Row }>(
        `select to_jsonb(t) as row from orbit.${spec.table} t where t.${keyCol} = $1::uuid and t.user_id = $2::uuid`,
        [id, userId],
      );
      return shape(spec.table, cur?.row);
    }
    const sets = cols.map((c, i) => `${c.col} = $${i + 3}::${c.type}`).join(', ');
    const [r] = await db.query<{ row: Row }>(
      `update orbit.${spec.table} t set ${sets}
        where t.${keyCol} = $1::uuid and t.user_id = $2::uuid${softDeleted} returning to_jsonb(t) as row`,
      [id, userId, ...params],
    );
    if (!r) throw new ChangeError('not_found', `${spec.table} ${id} was not found`);
    await audit(
      db,
      userId,
      'sync.update',
      spec.table,
      id,
      fields.map((x) => x.name),
    );
    return shape(spec.table, r.row);
  }

  for (const name of spec.required ?? [])
    if (!fields.some((x) => x.name === name)) throw new ChangeError('invalid', `${name} is required`);
  await spec.beforeInsert?.(db, userId, id, values);
  const names = [keyCol, 'user_id', ...cols.map((c) => c.col)];
  const vals = ['$1::uuid', '$2::uuid', ...cols.map((c, i) => `$${i + 3}::${c.type}`)];
  const [r] = await db.query<{ row: Row }>(
    `insert into orbit.${spec.table} as t (${names.join(', ')}) values (${vals.join(', ')}) returning to_jsonb(t) as row`,
    [id, userId, ...params],
  );
  held?.set(id.toLowerCase(), userId);
  await spec.afterInsert?.(db, userId, id, values);
  await audit(
    db,
    userId,
    'sync.insert',
    spec.table,
    id,
    fields.map((x) => x.name),
  );
  return shape(spec.table, r?.row);
}

async function remove(db: Db, userId: string, spec: PushSpec, id: string) {
  if (!spec.del) throw new ChangeError('not_allowed', `${spec.table} cannot be deleted from the app`);
  const sql =
    spec.del === 'soft'
      ? `update orbit.${spec.table} set deleted_at = now() where ${spec.key} = $1::uuid and user_id = $2::uuid and deleted_at is null returning 1`
      : `delete from orbit.${spec.table} where ${spec.key} = $1::uuid and user_id = $2::uuid returning 1`;
  const rows = await db.query(sql, [id, userId]);
  if (!rows.length) throw new ChangeError('not_found', `${spec.table} ${id} was not found`);
  known.get(db)?.rows.get(spec.table)?.delete(id.toLowerCase());
  // soft deletes reach other devices through deleted_at; hard deletes through this audit row
  await audit(db, userId, 'sync.delete', spec.table, id);
  return undefined;
}

const DISMISSED = new Set(['discarded', 'cancelled']);

const DraftPatchS = z.object({
  status: z.enum(['approved', 'discarded', 'cancelled']).optional(),
  subject: z.string().max(200).nullable().optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
  // plan 43 §6: a draft moved to Messages ("Open in Messages"), or back to where it was. A Messages draft is a
  // handoff the student completes: the server keeps it and never sends it (sending/send.ts)
  channel: z.enum(['gmail', 'linkedin', 'instagram', 'x', 'imessage']).optional(),
  // the student's star on a draft; null takes it off
  starredAt: z.string().datetime({ offset: true }).nullable().optional(),
  // why the student threw it away, when they said
  discardReason: z
    .enum(['too_long', 'too_formal', 'too_casual', 'wrong_context', 'not_now'])
    .nullable()
    .optional(),
});

/**
 * Drafts move only out of `draft` (to approved, discarded or cancelled), and are edited only while still drafts. A
 * draft's channel may change while it is a draft.
 */
async function pushDraft(db: Db, userId: string, id: string, row: Record<string, unknown>) {
  const p = DraftPatchS.safeParse({
    status: row.status,
    subject: row.subject,
    body: row.body,
    channel: row.channel,
    starredAt: row.starredAt,
    discardReason: row.discardReason,
  });
  if (!p.success) throw new ChangeError('invalid', p.error.issues[0]?.message ?? 'invalid draft change');
  const { status, subject, body, channel, starredAt, discardReason } = p.data;
  const hasSubject = 'subject' in row;
  const hasStar = starredAt !== undefined;
  if (!status && !hasSubject && body === undefined && !channel && !hasStar)
    throw new ChangeError('invalid', 'nothing to change');
  // dismissing a draft: allowed from a draft and from one whose send failed, never from one on its way or sent
  const dismissing = status === 'discarded' || status === 'cancelled';
  const [r] = await db.sql<{ row: Row }>`
    update orbit.drafts t set
      subject = case when ${hasSubject}::boolean then ${subject ?? null}::text else t.subject end,
      body = coalesce(${body ?? null}::text, t.body),
      channel = coalesce(${channel ?? null}::text, t.channel),
      starred_at = case when ${hasStar}::boolean then ${starredAt ?? null}::timestamptz else t.starred_at end,
      status = coalesce(${status ?? null}::text, t.status),
      discard_reason = coalesce(${discardReason ?? null}::text, t.discard_reason),
      cancel_reason = case when ${status ?? null}::text = 'cancelled' then 'user' else t.cancel_reason end
     where t.id = ${id}::uuid and t.user_id = ${userId}::uuid
       and (t.status = 'draft' or (t.status = 'failed' and ${dismissing}::boolean))
    returning to_jsonb(t) as row`;
  if (!r) {
    const [cur] = await db.sql<{ status: string; row: Row }>`
      select status, to_jsonb(t) as row from orbit.drafts t where id = ${id}::uuid and user_id = ${userId}::uuid`;
    if (!cur) throw new ChangeError('not_found', `drafts ${id} was not found`);
    // dismissing a draft that is already dismissed is the same answer, not a conflict: nothing is left to save
    if (dismissing && body === undefined && !hasSubject && !channel && DISMISSED.has(cur.status)) {
      // the reason is pressed after the draft is gone
      if (discardReason)
        await db.sql`update orbit.drafts set discard_reason = ${discardReason}
                      where id = ${id}::uuid and user_id = ${userId}::uuid`;
      return shape('drafts', cur.row);
    }
    throw new ChangeError('conflict', `the draft is already ${cur.status}`);
  }
  const changed = ['status', 'subject', 'body', 'channel', 'starredAt'].filter((k) => k in row);
  await audit(db, userId, 'sync.update', 'drafts', id, changed);
  // an edit to Orbit's words is the student's voice (plan 29 §B2.4): one draft_edits row per draft
  if (body !== undefined)
    await recordDraftEdit(db, r.row as unknown as Parameters<typeof recordDraftEdit>[1]);
  return shape('drafts', r.row);
}

const DraftEditS = z.object({
  draftId: uuidS.nullable().optional(),
  kind: z.string().trim().min(1).max(40),
  replyClass: z.string().max(40).nullable().optional(),
  before: z.string().min(1).max(20_000),
  after: z.string().min(1).max(20_000),
  distance: z.number().int().min(0).max(100_000),
  createdAt: tsS.nullable().optional(),
  personId: uuidS.nullable().optional(),
  channel: z.string().max(20).nullable().optional(),
  stage: z.string().max(20).nullable().optional(),
  move: z.string().max(20).nullable().optional(),
  basis: z.string().max(20).nullable().optional(),
});

/** An edit the browser recorded: a new row, or the server's own row for the same draft brought up to date. */
async function pushEdit(db: Db, userId: string, id: string, row: Record<string, unknown>) {
  const p = DraftEditS.safeParse(row);
  if (!p.success) throw new ChangeError('invalid', p.error.issues[0]?.message ?? 'invalid edit');
  const r = await pushDraftEdit(db, userId, id, p.data);
  if (!r) throw new ChangeError('not_found', `draft_edits ${id} was not found`);
  await audit(db, userId, 'sync.insert', 'draft_edits', id, ['before', 'after']);
  return r;
}
