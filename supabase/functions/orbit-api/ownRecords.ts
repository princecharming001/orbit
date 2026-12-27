/**
 * The student's own records that used to live in one browser alone: reminders, target companies and their plans, Send to
 * many batches, the cards on Today, briefs, and conversations. They go up through /sync/push like the rest, with three
 * things the plain tables (sync.ts PUSH) do not need:
 *
 * - The same thing may come from two devices under two ids (each browser made its own before there was a server copy).
 *   It is joined onto the row already here, and the answer carries that row, whose id the browser then takes over.
 * - A change says only what changed (`patch`), so an edit made on a device that has not caught up never writes older
 *   words over newer ones.
 * - A removal sets deleted_at, and putting the row back (`made`: the browser made it, or Undo did) clears it. A plain edit
 *   to a row removed elsewhere is dropped, quietly: the pull takes the row away there too.
 *
 * Text longer than its limit is cut, and a reference to a person or chat the server does not have is left off, so no
 * change is refused for one bad field.
 */
import { normalizeCompany } from '@orbit/core/text/normalize';
import { z } from 'zod/v4';
import type { Db, Row } from '../_shared/db.ts';
import { ChangeError, type ColType, dateS, obj, tsS, uuidS } from './change.ts';

interface OwnField {
  col: string;
  type: ColType;
  schema: z.ZodType;
  /** the row must be the student's: a reference that is not there is left off */
  ref?: 'people' | 'chats';
  /** taken only when the row is made */
  once?: true;
}
type Values = Record<string, unknown>;

/** What a change says about itself, beside the fields. */
interface How {
  /** the row was made in the browser (or put back by Undo), not only edited */
  made: boolean;
  /** only the fields that changed are here */
  patch: boolean;
  /** a card's status in that browser before the student's change */
  from?: string;
  /** joined onto a row that came from another device */
  twin: boolean;
}

interface OwnTable {
  fields: Record<string, OwnField>;
  required: string[];
  /** changes to different rows may share the wire: nothing here looks for the same thing under another id */
  joins?: true;
  /** the row that already stands for the same thing */
  twin?: (db: Db, userId: string, v: Values) => Promise<Row | undefined>;
  /** what to write onto a row that is there; the values themselves when left out */
  onto?: (cur: Row, v: Values, how: How) => Values;
  /** no row in the answer: the browser has nothing to learn from it */
  silent?: true;
  /** cannot be removed from the app on its own */
  keeps?: true;
}

// ---- values ---------------------------------------------------------------------------------------------------------

/** Postgres takes neither a NUL nor half of a surrogate pair (an emoji cut in two), in text or in json. */
export function cleanText(s: string): string {
  return (
    s
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the NUL is what is looked for
      .replace(/\u0000/g, '')
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
  );
}

function clean(v: unknown): unknown {
  if (typeof v === 'string') return cleanText(v);
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanText(k), clean(x)]));
  return v;
}

const text = (max: number) => z.string().transform((s) => s.slice(0, max));
/** Any json. Sent to the database as text: a list would go over as a Postgres array. */
const anyJson = (max: number) =>
  z
    .unknown()
    .refine((v) => (JSON.stringify(v) ?? '').length <= max, `must be under ${max} bytes`)
    .transform((v) => (v == null ? null : JSON.stringify(v)));

const f = (col: string, type: ColType, schema: z.ZodType, more: Partial<OwnField> = {}): OwnField => ({
  col,
  type,
  schema,
  ...more,
});
const createdAt = f('created_at', 'timestamptz', tsS, { once: true });
const person = f('person_id', 'uuid', uuidS.nullable(), { ref: 'people' });
const chat = f('chat_id', 'uuid', uuidS.nullable(), { ref: 'chats' });
const ids = z.array(uuidS).max(5000);

const blank = (v: unknown) => v == null || v === '';
const time = (v: unknown) =>
  typeof v === 'string' || v instanceof Date ? new Date(v).getTime() : Number.NaN;
/** `a` is later than `b`; a time that is there is later than none */
const later = (a: unknown, b: unknown) =>
  !Number.isNaN(time(a)) && (Number.isNaN(time(b)) || time(a) > time(b));

/** Of these values, the ones the row has nothing for yet. */
function blanksOnly(t: OwnTable, cur: Row, v: Values): Values {
  return Object.fromEntries(
    Object.entries(v).filter(([name, x]) => !blank(x) && blank(cur[t.fields[name]!.col])),
  );
}

/** `data` as it becomes: the changed keys over the row's own, a null taking one away. */
function dataOnto(cur: Row, v: Values, how: How): Values {
  if (!('data' in v) || !how.patch) return v;
  const data = { ...(cur.data as Values), ...(v.data as Values) };
  for (const [k, x] of Object.entries(data)) if (x === null) delete data[k];
  return { ...v, data };
}

// ---- target companies -------------------------------------------------------------------------------------------------

const TARGET_STATUS = ['researching', 'applied', 'interviewing', 'offer', 'closed'];

/** The name two target companies are compared by, as the browser compares them (engine/targets.ts). */
export const targetKey = (name: string) => normalizeCompany(name) || name.trim().toLowerCase();

/**
 * The same company from a second device: blanks are filled, the status that was set last stands (or the one further
 * along, when neither says when), and words that differ are all kept, in the notes.
 */
function joinTarget(cur: Row, v: Values): Values {
  const out = blanksOnly(OWN.target_companies!, cur, v);
  if (typeof v.status === 'string' && v.status !== cur.status) {
    const [mine, theirs] = [v.statusChangedAt, cur.status_changed_at];
    const takes =
      blank(mine) && blank(theirs)
        ? TARGET_STATUS.indexOf(v.status) > TARGET_STATUS.indexOf(String(cur.status))
        : later(mine, theirs);
    delete out.statusChangedAt;
    if (takes) Object.assign(out, { status: v.status, statusChangedAt: mine ?? null });
  }
  if (typeof v.priority === 'number' && cur.priority === 2) out.priority = v.priority;
  const had = String(cur.notes ?? '');
  const lines = [String(v.notes ?? '').trim()];
  for (const [name, word] of [
    ['deadline', 'Deadline'],
    ['role', 'Role'],
    ['team', 'Team'],
    ['postingUrl', 'Posting'],
  ] as const) {
    const [mine, theirs] = [v[name], cur[OWN.target_companies!.fields[name]!.col]];
    if (!blank(mine) && !blank(theirs) && mine !== theirs) lines.push(`${word}: ${mine}`);
  }
  const added = lines.filter((l) => l && !had.includes(l));
  if (added.length) out.notes = [had, ...added].filter(Boolean).join('\n\n');
  return out;
}

// ---- cards --------------------------------------------------------------------------------------------------------------

const DECIDED = new Set(['approved', 'edited', 'dismissed', 'sent', 'done']);
const OPEN_ORDER = ['expired', 'pending', 'snoozed'];
/** What a browser may change on a card the server raised: the student's decision and where the card is shown. */
const ON_SERVER_CARD = new Set([
  'status',
  'snoozedUntil',
  'decidedAt',
  'expiredReason',
  'deferred',
  'carriedOver',
  'briefId',
  'draftRef',
]);

/**
 * Whether a pushed status stands over the one here. A decision is never undone by a device that had not heard of it: only
 * one that knew the status it changed (`from`) may take a card back out of a decision (Undo).
 */
function statusStands(cur: Row, v: Values, how: How): boolean {
  const was = String(cur.status);
  const next = String(v.status);
  if (next === was) return true;
  if (cur.origin === 'server' && next === 'expired') return false;
  if (!how.twin && how.from === was) return true;
  if (DECIDED.has(was)) return DECIDED.has(next) && later(v.decidedAt, cur.decided_at);
  return DECIDED.has(next) || OPEN_ORDER.indexOf(next) > OPEN_ORDER.indexOf(was);
}

const empty = (v: unknown) =>
  blank(v) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length);

/** The server's payload with what only the browser's has. */
function notedOnto(theirs: Values, mine: Values): Values {
  const out = { ...theirs };
  for (const [k, x] of Object.entries(mine)) if (empty(out[k]) && !empty(x)) out[k] = x;
  return out;
}

function cardOnto(cur: Row, v: Values, how: How): Values {
  // a card taken off and raised again is a new one, whatever it said before
  if (cur.deleted_at) return cur.origin === 'server' ? { ...v, origin: 'browser' } : v;
  const stands = 'status' in v ? statusStands(cur, v, how) : true;
  if (!stands) return {};
  let out = { ...v };
  if (cur.origin === 'server') {
    out = Object.fromEntries(Object.entries(out).filter(([k]) => ON_SERVER_CARD.has(k)));
    // what the browser noted on it (what its Undo puts back) is kept where the server says nothing
    if (v.payload) out.payload = notedOnto(cur.payload as Values, v.payload as Values);
  }
  if ('status' in v) {
    if (!DECIDED.has(String(v.status))) out.decidedAt = null;
    else if (blank(v.decidedAt) && v.status !== cur.status) out.decidedAt = new Date().toISOString();
    if (v.status !== 'snoozed') out.snoozedUntil = null;
  }
  return out;
}

// ---- the tables --------------------------------------------------------------------------------------------------------

const one = async (db: Db, sql: string, params: unknown[]) =>
  (await db.query<{ row: Row }>(`select to_jsonb(t) as row from orbit.${sql} limit 1`, params))[0]?.row;

const CHAT_DONE = new Set(['done', 'error', 'cancelled']);

export const OWN: Record<string, OwnTable> = {
  action_items: {
    required: ['text'],
    fields: {
      personId: person,
      chatId: chat,
      text: f('text', 'text', text(4000)),
      dueAt: f('due_at', 'timestamptz', tsS.nullable()),
      status: f('status', 'text', z.enum(['open', 'done', 'dismissed'])),
      sourceTable: f('source_table', 'text', text(60).nullable()),
      sourceId: f('source_id', 'text', text(200).nullable()),
      matchKey: f('match_key', 'text', text(200), { once: true }),
      createdAt,
    },
    twin: async (db, userId, v) =>
      typeof v.matchKey === 'string'
        ? one(db, 'action_items t where user_id = $1::uuid and match_key = $2 and deleted_at is null', [
            userId,
            v.matchKey,
          ])
        : undefined,
    onto: (cur, v, how) => {
      if (!how.twin) return v;
      // ticked off on either device is ticked off
      return {
        ...blanksOnly(OWN.action_items!, cur, v),
        ...(cur.status === 'open' && v.status ? { status: v.status } : {}),
      };
    },
  },
  target_companies: {
    required: ['nameRaw'],
    fields: {
      orgId: f('org_id', 'uuid', uuidS.nullable()),
      nameRaw: f('name_raw', 'text', text(300)),
      priority: f('priority', 'int', z.number().int().min(1).max(3)),
      status: f('status', 'text', z.enum(TARGET_STATUS as [string, ...string[]])),
      statusChangedAt: f('status_changed_at', 'timestamptz', tsS.nullable()),
      deadline: f('deadline', 'text', text(100).nullable()),
      notes: f('notes', 'text', text(100_000).nullable()),
      role: f('role', 'text', text(300).nullable()),
      team: f('team', 'text', text(300).nullable()),
      postingUrl: f('posting_url', 'text', text(4000).nullable()),
      postingSeenAt: f('posting_seen_at', 'timestamptz', tsS.nullable()),
    },
    twin: async (db, userId, v) => {
      if (typeof v.nameRaw !== 'string') return undefined;
      const key = targetKey(v.nameRaw);
      const rows = await db.query<{ row: Row }>(
        `select to_jsonb(t) as row from orbit.target_companies t
          where user_id = $1::uuid and deleted_at is null order by created_at, id`,
        [userId],
      );
      return rows.find((r) => targetKey(String(r.row.name_raw)) === key)?.row;
    },
    onto: (cur, v, how) => (how.twin ? joinTarget(cur, v) : v),
  },
  target_plans: {
    required: ['targetCompanyId'],
    fields: {
      targetCompanyId: f('target_company_id', 'uuid', uuidS),
      planKey: f('plan_key', 'text', text(500)),
      builtAt: f('built_at', 'timestamptz', tsS),
      data: f('data', 'jsonb', obj(1_000_000)),
    },
    twin: async (db, userId, v) =>
      typeof v.planKey === 'string'
        ? one(db, 'target_plans t where user_id = $1::uuid and plan_key = $2 and deleted_at is null', [
            userId,
            v.planKey,
          ])
        : undefined,
    // the plan built last stands
    onto: (cur, v, how) => (later(cur.built_at, v.builtAt) ? {} : dataOnto(cur, v, how)),
  },
  send_batches: {
    required: [],
    fields: {
      name: f('name', 'text', text(500)),
      personIds: f('person_ids', 'uuid[]', ids),
      draftIds: f('draft_ids', 'uuid[]', ids),
      data: f('data', 'jsonb', obj(2_000_000)),
      createdAt,
    },
    onto: dataOnto,
  },
  suggestions: {
    required: ['kind', 'dedupeKey'],
    fields: {
      kind: f('kind', 'text', text(60)),
      personId: person,
      chatId: chat,
      draftRef: f('draft_ref', 'uuid', uuidS.nullable()),
      briefId: f('brief_id', 'uuid', uuidS.nullable()),
      priorityScore: f('priority_score', 'real', z.number()),
      reasonText: f('reason_text', 'text', text(4000)),
      signals: f('signals', 'jsonb', obj(200_000)),
      payload: f('payload', 'jsonb', obj(500_000)),
      status: f(
        'status',
        'text',
        z.enum(['pending', 'approved', 'edited', 'snoozed', 'dismissed', 'sent', 'expired', 'done']),
      ),
      dedupeKey: f('dedupe_key', 'text', text(500), { once: true }),
      snoozedUntil: f('snoozed_until', 'timestamptz', tsS.nullable()),
      carriedOver: f('carried_over', 'int', z.number().int().min(0).max(100_000)),
      expiresAt: f('expires_at', 'timestamptz', tsS),
      decidedAt: f('decided_at', 'timestamptz', tsS.nullable()),
      expiredReason: f('expired_reason', 'text', text(500).nullable()),
      deferred: f('deferred', 'boolean', z.boolean().nullable()),
      createdAt,
      // set here, never by the browser: its words for this are not read (readFields)
      origin: f('origin', 'text', z.literal('browser'), { once: true }),
    },
    twin: async (db, userId, v) =>
      typeof v.dedupeKey === 'string'
        ? one(db, 'suggestions t where user_id = $1::uuid and dedupe_key = $2', [userId, v.dedupeKey])
        : undefined,
    onto: cardOnto,
  },
  briefs: {
    required: ['kind', 'briefDate'],
    fields: {
      kind: f('kind', 'text', z.enum(['welcome', 'daily', 'recap']), { once: true }),
      briefDate: f('brief_date', 'date', dateS, { once: true }),
      generatedAt: f('generated_at', 'timestamptz', tsS),
      openedAt: f('opened_at', 'timestamptz', tsS.nullable()),
      data: f('data', 'jsonb', obj(500_000)),
    },
    twin: async (db, userId, v) =>
      typeof v.kind === 'string' && typeof v.briefDate === 'string'
        ? one(
            db,
            'briefs t where user_id = $1::uuid and kind = $2 and brief_date = $3::date and deleted_at is null',
            [userId, v.kind, v.briefDate],
          )
        : undefined,
    // the one built last stands, and a brief opened on any device was opened
    onto: (cur, v, how) => {
      const opened = cur.opened_at ?? v.openedAt;
      const keep = blank(opened) ? {} : { openedAt: opened };
      if (later(cur.generated_at, v.generatedAt)) return keep;
      return { ...dataOnto(cur, v, how), ...keep };
    },
  },
  chat_conversations: {
    required: [],
    fields: {
      title: f('title', 'text', text(500)),
      model: f('model', 'text', text(100).nullable()),
      archivedAt: f('archived_at', 'timestamptz', tsS.nullable()),
      pinnedAt: f('pinned_at', 'timestamptz', tsS.nullable()),
      resolved: f('resolved', 'jsonb', anyJson(500_000).nullable()),
      activeAt: f('active_at', 'timestamptz', tsS),
      createdAt,
    },
    onto: (cur, v) => {
      const { activeAt, ...rest } = v;
      return later(activeAt, cur.active_at) ? v : rest;
    },
  },
  chat_messages: {
    required: ['conversationId', 'seq', 'role'],
    joins: true,
    silent: true,
    keeps: true,
    fields: {
      conversationId: f('conversation_id', 'uuid', uuidS),
      seq: f('seq', 'int', z.number().int().min(0).max(1_000_000_000)),
      role: f('role', 'text', z.enum(['user', 'assistant', 'system'])),
      content: f('content', 'jsonb', anyJson(3_000_000)),
      meta: f('meta', 'text', text(100).nullable()),
      model: f('model', 'text', text(100).nullable()),
      outputConfig: f('output_config', 'jsonb', anyJson(20_000).nullable()),
      usage: f('usage', 'jsonb', anyJson(20_000).nullable()),
      stopReason: f('stop_reason', 'text', text(100).nullable()),
      createdAt,
    },
    // said once: a second copy of the same message changes nothing
    onto: () => ({}),
  },
  chat_actions: {
    required: ['actionId', 'conversationId', 'toolName', 'status'],
    silent: true,
    keeps: true,
    fields: {
      actionId: f('action_id', 'text', text(300), { once: true }),
      conversationId: f('conversation_id', 'uuid', uuidS, { once: true }),
      messageId: f('message_id', 'text', text(200).nullable()),
      toolName: f('tool_name', 'text', text(200)),
      input: f('input', 'jsonb', anyJson(2_000_000)),
      status: f('status', 'text', z.enum(['pending', 'running', 'done', 'cancelled', 'expired', 'error'])),
      envelope: f('envelope', 'jsonb', anyJson(2_000_000).nullable()),
      summary: f('summary', 'text', text(4000).nullable()),
      blockedReason: f('blocked_reason', 'text', text(1000).nullable()),
      expiresAt: f('expires_at', 'timestamptz', tsS.nullable()),
      origin: f('origin', 'jsonb', anyJson(200_000).nullable()),
      createdAt,
    },
    twin: async (db, userId, v) =>
      typeof v.actionId === 'string'
        ? one(db, 'chat_actions t where user_id = $1::uuid and action_id = $2', [userId, v.actionId])
        : undefined,
    // an action that ended stays ended
    onto: (cur, v) =>
      CHAT_DONE.has(String(cur.status)) && !CHAT_DONE.has(String(v.status ?? cur.status)) ? {} : v,
  },
};

export const isOwnTable = (table: string) => Object.hasOwn(OWN, table);
export const ownTableJoins = (table: string) => !!OWN[table]?.joins;

// ---- one change --------------------------------------------------------------------------------------------------------

interface Done {
  row?: Row;
  audit?: { action: string; id: string; fields: string[] };
}

/** The fields of a pushed row that hold: a bad one, or a reference to a row that is not the student's, is left out. */
async function readFields(db: Db, userId: string, table: string, row: Values, dropped: string[]) {
  const t = OWN[table]!;
  const out: Values = {};
  for (const [name, field] of Object.entries(t.fields)) {
    if (!(name in row) || (table === 'suggestions' && name === 'origin')) continue;
    const r = field.schema.safeParse(clean(row[name]));
    if (!r.success) {
      if (t.required.includes(name))
        throw new ChangeError('invalid', `${name}: ${r.error.issues[0]?.message ?? 'invalid'}`);
      dropped.push(name);
      continue;
    }
    if (field.ref && r.data != null) {
      const [mine] = await db.query(
        `select 1 from orbit.${field.ref} where id = $1::uuid and user_id = $2::uuid`,
        [r.data, userId],
      );
      if (!mine) {
        dropped.push(name);
        continue;
      }
    }
    out[name] = r.data;
  }
  return out;
}

/** The company's row among the student's organizations, by the id sent or by its name. */
async function organizationOf(db: Db, userId: string, v: Values): Promise<string | null> {
  const [o] = await db.query<{ id: string }>(
    `select id::text as id from orbit.organizations
      where user_id = $1::uuid and (id = $2::uuid or name_norm = $3)
      order by (id = $2::uuid) desc nulls last limit 1`,
    [userId, v.orgId ?? null, normalizeCompany(String(v.nameRaw ?? '')) || null],
  );
  return o?.id ?? null;
}

async function update(db: Db, userId: string, table: string, cur: Row, v: Values, revive: boolean) {
  const t = OWN[table]!;
  const names = Object.keys(v);
  const sets = names.map((n, i) => `${t.fields[n]!.col} = $${i + 3}::${t.fields[n]!.type}`);
  if (revive) sets.push('deleted_at = null');
  if (!sets.length) return cur;
  const [r] = await db.query<{ row: Row }>(
    `update orbit.${table} t set ${sets.join(', ')} where id = $1::uuid and user_id = $2::uuid returning to_jsonb(t) as row`,
    [cur.id, userId, ...names.map((n) => v[n])],
  );
  return r?.row ?? cur;
}

export async function pushOwn(
  db: Db,
  userId: string,
  c: { table: string; op: 'upsert' | 'delete'; id: string; row?: Values },
  dropped: string[],
): Promise<Done> {
  const t = OWN[c.table]!;
  // two devices sending the same company at the same moment: one after the other, so the second finds the first's
  if (t.twin)
    await db.sql`select pg_advisory_xact_lock(hashtextextended(${`${c.table}:${userId}`}::text, 0))`;
  if (c.op === 'delete') return removeOwn(db, userId, c.table, c.id);

  const row = c.row ?? {};
  const v = await readFields(db, userId, c.table, row, dropped);
  const how: How = {
    made: row.made === true,
    patch: row.patch === true,
    from: typeof row.from === 'string' ? row.from : undefined,
    twin: false,
  };
  const [held] = await db.query<{ row: Row }>(
    `select to_jsonb(t) as row from orbit.${c.table} t where id = $1::uuid`,
    [c.id],
  );
  let cur = held?.row;
  if (cur && cur.user_id !== userId) throw new ChangeError('not_found', `${c.table} ${c.id} was not found`);
  // removed on another device since: an edit does not bring it back, putting it back does
  if (cur?.deleted_at && !how.made) return {};
  if (!cur || cur.deleted_at) {
    const twin = await t.twin?.(db, userId, v);
    if (twin && twin.id !== c.id) {
      cur = twin;
      how.twin = true;
      // a card goes up before its brief, and names it: by the id this one would have had
      if (c.table === 'briefs')
        await db.query(
          'update orbit.suggestions set brief_id = $1::uuid where user_id = $2::uuid and brief_id = $3::uuid',
          [twin.id, userId, c.id],
        );
    }
  }

  if (c.table === 'chat_messages' || c.table === 'chat_actions') {
    const of = v.conversationId ?? cur?.conversation_id;
    const [conv] = await db.query<{ gone: boolean }>(
      'select deleted_at is not null as gone from orbit.chat_conversations where id = $1::uuid and user_id = $2::uuid',
      [of ?? null, userId],
    );
    if (!conv) throw new ChangeError('missing_ref', 'a referenced chat_conversations row was not found');
    if (conv.gone) return {};
  }
  if (c.table === 'target_companies' && ('orgId' in v || (!cur && v.nameRaw)))
    v.orgId = (await organizationOf(db, userId, { nameRaw: cur?.name_raw, ...v })) ?? cur?.org_id ?? null;

  if (cur) {
    // what is taken once is not changed later (a card taken off and raised again keeps its key, too)
    const given = Object.fromEntries(Object.entries(v).filter(([n]) => !t.fields[n]!.once));
    const next = t.onto ? t.onto(cur, given, how) : given;
    const after = await update(db, userId, c.table, cur, next, !!cur.deleted_at);
    const fields = Object.keys(next);
    return {
      row: t.silent ? undefined : after,
      ...(fields.length || cur.deleted_at
        ? { audit: { action: 'sync.update', id: String(cur.id), fields } }
        : {}),
    };
  }

  for (const name of t.required) if (!(name in v)) throw new ChangeError('invalid', `${name} is required`);
  if (c.table === 'suggestions') {
    v.origin = 'browser';
    v.expiresAt ??= new Date(Date.now() + 2 * 86_400_000).toISOString();
    v.reasonText ??= '';
    if (!DECIDED.has(String(v.status))) delete v.decidedAt;
  }
  if (c.table === 'chat_conversations') v.activeAt ??= v.createdAt ?? new Date().toISOString();
  // a null is the column's own default, or none
  const names = Object.keys(v).filter((n) => v[n] != null);
  const [r] = await db.query<{ row: Row }>(
    `insert into orbit.${c.table} as t (${['id', 'user_id', ...names.map((n) => t.fields[n]!.col)].join(', ')})
     values (${['$1::uuid', '$2::uuid', ...names.map((n, i) => `$${i + 3}::${t.fields[n]!.type}`)].join(', ')})
     ${c.table === 'suggestions' ? 'on conflict (user_id, dedupe_key) do nothing' : ''}
     returning to_jsonb(t) as row`,
    [c.id, userId, ...names.map((n) => v[n])],
  );
  // the reply funnel raised the same card between the look and the write: the change goes again, and joins it
  if (!r) throw new ChangeError('missing_ref', 'a referenced suggestions row was not found');
  return {
    row: t.silent ? undefined : r.row,
    audit: { action: 'sync.insert', id: c.id, fields: names },
  };
}

/**
 * Taken away: deleted_at, which every pull sends as a deletion. Not a `sync.delete` in the audit log, which pull also reads:
 * a row put back by Undo would be deleted again on a device that reads that entry after it.
 */
async function removeOwn(db: Db, userId: string, table: string, id: string): Promise<Done> {
  if (OWN[table]!.keeps) throw new ChangeError('not_allowed', `${table} cannot be deleted from the app`);
  const chatToo = table === 'chat_conversations';
  const rows = await db.query(
    `update orbit.${table} set deleted_at = now() ${chatToo ? ", title = '', resolved = null" : ''}
      where id = $1::uuid and user_id = $2::uuid and deleted_at is null returning 1`,
    [id, userId],
  );
  if (!rows.length) throw new ChangeError('not_found', `${table} ${id} was not found`);
  if (chatToo) {
    // the words go with it, not only its place in the list
    await db.query(
      `update orbit.chat_messages set deleted_at = now(), content = null, usage = null
        where conversation_id = $1::uuid and user_id = $2::uuid and deleted_at is null`,
      [id, userId],
    );
    await db.query(
      `update orbit.chat_actions set deleted_at = now(), input = null, envelope = null, summary = null, origin = null
        where conversation_id = $1::uuid and user_id = $2::uuid and deleted_at is null`,
      [id, userId],
    );
  }
  return { audit: { action: 'sync.update', id, fields: ['deletedAt'] } };
}
