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
 * - A row whose first answer never reached the browser comes once more, marked `again`. If it did arrive the first time,
 *   only what the student changed since (`edited`) is taken: what another device did with it meanwhile stands.
 *
 * Text longer than its limit is cut, and a reference to a person or chat the server does not have is left off, so no
 * change is refused for one bad field.
 */
import { normalizeCompany } from '@orbit/core/text/normalize';
import { z } from 'zod/v4';
import { isUuid } from '../_shared/crypto.ts';
import type { Db, Row } from '../_shared/db.ts';
import { ChangeError, type ColType, dateS, isDay, obj, uuidS } from './change.ts';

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
  /** how the row that already stands for the same thing is found */
  twin?: {
    /** what a change is known by */
    of: (v: Values) => string | undefined;
    /** the same, of a stored row */
    row: (r: Row) => string | undefined;
    /** the stored rows known by the names in $2; all of them when it cannot be asked in SQL */
    where?: string;
    /** a removed row still stands for it */
    removed?: true;
  };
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
/** A time as Postgres takes it. A day that does not exist, or words that are no date, are refused. */
const when = z.string().transform((s, ctx) => {
  const t = isDay(s.slice(0, 10)) ? new Date(s) : undefined;
  if (t && !Number.isNaN(t.getTime())) return t.toISOString();
  ctx.addIssue({ code: 'custom', message: 'must be a date-time' });
  return z.NEVER;
});
/** A time something happened: never later than now, or a device whose clock runs ahead would win over every other. */
const past = when.transform((s) => (Date.parse(s) > Date.now() ? new Date().toISOString() : s));

const createdAt = f('created_at', 'timestamptz', past, { once: true });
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

const said = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

const CHAT_DONE = new Set(['done', 'error', 'cancelled']);

export const OWN: Record<string, OwnTable> = {
  action_items: {
    required: ['text'],
    fields: {
      personId: person,
      chatId: chat,
      text: f('text', 'text', text(4000)),
      dueAt: f('due_at', 'timestamptz', when.nullable()),
      status: f('status', 'text', z.enum(['open', 'done', 'dismissed'])),
      sourceTable: f('source_table', 'text', text(60).nullable()),
      sourceId: f('source_id', 'text', text(200).nullable()),
      matchKey: f('match_key', 'text', text(200), { once: true }),
      createdAt,
    },
    twin: {
      of: (v) => said(v.matchKey),
      row: (r) => said(r.match_key),
      where: 'match_key = any($2::text[])',
    },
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
      statusChangedAt: f('status_changed_at', 'timestamptz', past.nullable()),
      deadline: f('deadline', 'text', text(100).nullable()),
      notes: f('notes', 'text', text(100_000).nullable()),
      role: f('role', 'text', text(300).nullable()),
      team: f('team', 'text', text(300).nullable()),
      postingUrl: f('posting_url', 'text', text(4000).nullable()),
      postingSeenAt: f('posting_seen_at', 'timestamptz', past.nullable()),
    },
    twin: {
      of: (v) => (typeof v.nameRaw === 'string' ? targetKey(v.nameRaw) : undefined),
      row: (r) => targetKey(String(r.name_raw)),
    },
    onto: (cur, v, how) => (how.twin ? joinTarget(cur, v) : v),
  },
  target_plans: {
    required: ['targetCompanyId'],
    fields: {
      targetCompanyId: f('target_company_id', 'uuid', uuidS),
      planKey: f('plan_key', 'text', text(500)),
      builtAt: f('built_at', 'timestamptz', past),
      data: f('data', 'jsonb', obj(1_000_000)),
    },
    twin: { of: (v) => said(v.planKey), row: (r) => said(r.plan_key), where: 'plan_key = any($2::text[])' },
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
      priorityScore: f('priority_score', 'real', z.number().min(-1e30).max(1e30)),
      reasonText: f('reason_text', 'text', text(4000)),
      signals: f('signals', 'jsonb', obj(200_000)),
      payload: f('payload', 'jsonb', obj(500_000)),
      status: f(
        'status',
        'text',
        z.enum(['pending', 'approved', 'edited', 'snoozed', 'dismissed', 'sent', 'expired', 'done']),
      ),
      dedupeKey: f('dedupe_key', 'text', text(500), { once: true }),
      snoozedUntil: f('snoozed_until', 'timestamptz', when.nullable()),
      carriedOver: f('carried_over', 'int', z.number().int().min(0).max(100_000)),
      expiresAt: f('expires_at', 'timestamptz', when),
      decidedAt: f('decided_at', 'timestamptz', past.nullable()),
      expiredReason: f('expired_reason', 'text', text(500).nullable()),
      deferred: f('deferred', 'boolean', z.boolean().nullable()),
      createdAt,
      // set here, never by the browser: its words for this are not read (readFields)
      origin: f('origin', 'text', z.literal('browser'), { once: true }),
    },
    twin: {
      of: (v) => said(v.dedupeKey),
      row: (r) => said(r.dedupe_key),
      where: 'dedupe_key = any($2::text[])',
      removed: true,
    },
    onto: cardOnto,
  },
  briefs: {
    required: ['kind', 'briefDate'],
    fields: {
      kind: f('kind', 'text', z.enum(['welcome', 'daily', 'recap']), { once: true }),
      briefDate: f('brief_date', 'date', dateS, { once: true }),
      generatedAt: f('generated_at', 'timestamptz', past),
      openedAt: f('opened_at', 'timestamptz', past.nullable()),
      data: f('data', 'jsonb', obj(500_000)),
    },
    twin: {
      of: (v) => (said(v.kind) && said(v.briefDate) ? `${v.kind}|${v.briefDate}` : undefined),
      row: (r) => `${r.kind}|${String(r.brief_date).slice(0, 10)}`,
      where: `kind || '|' || to_char(brief_date, 'YYYY-MM-DD') = any($2::text[])`,
    },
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
      archivedAt: f('archived_at', 'timestamptz', past.nullable()),
      pinnedAt: f('pinned_at', 'timestamptz', past.nullable()),
      resolved: f('resolved', 'jsonb', anyJson(500_000).nullable()),
      activeAt: f('active_at', 'timestamptz', past),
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
      expiresAt: f('expires_at', 'timestamptz', when.nullable()),
      origin: f('origin', 'jsonb', anyJson(200_000).nullable()),
      createdAt,
    },
    twin: {
      of: (v) => said(v.actionId),
      row: (r) => said(r.action_id),
      where: 'action_id = any($2::text[])',
      removed: true,
    },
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

/** What a push looks up, read for all of its changes at once; the rows it writes take their place here. */
export interface OwnKnown {
  /** table → id → the stored row */
  rows: Map<string, Map<string, Row>>;
  /** table → what it is known by → the stored row */
  twins: Map<string, Map<string, Row>>;
  /** the same for rows the student removed, where a removed row does not stand for a new one */
  gone: Map<string, Map<string, Row>>;
  /** table → id → the id that stands for it now (a person merged into another is that person) */
  refs: Map<string, Map<string, string | undefined>>;
}
type OwnChange = { table: string; op: 'upsert' | 'delete'; id: string; row?: Values };

/** The long columns nothing here compares. */
const UNREAD: Record<string, string[]> = {
  chat_messages: ['content', 'usage', 'output_config'],
  chat_actions: ['input', 'envelope'],
};
const REF_ID: Record<string, string> = { people: 'coalesce(merged_into, id)', chats: 'id' };
const asRow = (table: string) => ['to_jsonb(t)', ...(UNREAD[table] ?? []).map((c) => `'${c}'`)].join(' - ');

const nested = <V>(m: Map<string, Map<string, V>>, k: string) => {
  let at = m.get(k);
  if (!at) m.set(k, (at = new Map()));
  return at;
};

/** The names a change may be known by, as they will be stored. */
function twinOf(table: string, row: Values): string | undefined {
  const t = OWN[table]!;
  if (!t.twin) return undefined;
  const read = (name: string) => {
    const r = t.fields[name]?.schema.safeParse(clean(row[name]));
    return r?.success ? r.data : undefined;
  };
  return t.twin.of(new Proxy({}, { get: (_, name) => read(String(name)) }));
}

/** A row as it is now, for the changes after it in the same push. */
function remember(k: OwnKnown, table: string, row: Row) {
  const twin = OWN[table]!.twin;
  const id = String(row.id);
  if (twin) {
    const twins = nested(k.twins, table);
    const before = nested(k.rows, table).get(id);
    const was = before && twin.row(before);
    if (was && twins.get(was)?.id === row.id) twins.delete(was);
    const key = twin.row(row);
    const at = row.deleted_at && !twin.removed ? nested(k.gone, table) : twins;
    if (key && !at.has(key)) at.set(key, row);
  }
  nested(k.rows, table).set(id, row);
}

/**
 * Everything these changes ask about, in a few statements. Two devices sending the same company at the same moment go
 * one after the other from here on, so the second finds the first's.
 */
export async function readOwn(db: Db, userId: string, changes: OwnChange[]): Promise<OwnKnown> {
  const k: OwnKnown = { rows: new Map(), twins: new Map(), gone: new Map(), refs: new Map() };
  const own = changes.filter((c) => isOwnTable(c.table));
  const tables = [...new Set(own.map((c) => c.table))].sort();
  for (const table of tables)
    if (OWN[table]!.twin)
      await db.sql`select pg_advisory_xact_lock(hashtextextended(${`${table}:${userId}`}::text, 0))`;

  const ask = new Map<string, Set<string>>();
  const want = (table: string, id: unknown) => {
    if (!ask.has(table)) ask.set(table, new Set());
    if (typeof id === 'string' && isUuid(id)) ask.get(table)!.add(id.toLowerCase());
  };
  const refs = new Map<string, Set<string>>();
  for (const c of own) {
    if (c.op !== 'upsert') continue;
    want(c.table, c.id);
    if (OWN[c.table]!.fields.conversationId) want('chat_conversations', c.row?.conversationId);
    for (const [name, field] of Object.entries(OWN[c.table]!.fields)) {
      const id = field.ref && c.row?.[name];
      if (typeof id !== 'string' || !isUuid(id)) continue;
      if (!refs.has(field.ref!)) refs.set(field.ref!, new Set());
      refs.get(field.ref!)!.add(id.toLowerCase());
    }
  }
  for (const [table, ids] of ask) {
    if (!ids.size) continue;
    for (const { row } of await db.query<{ row: Row }>(
      `select ${asRow(table)} as row from orbit.${table} t where id = any($1::uuid[])`,
      [[...ids]],
    ))
      remember(k, table, row);
  }
  for (const [table, ids] of refs) await readRefs(db, userId, k, table, [...ids]);
  for (const table of tables) {
    const twin = OWN[table]!.twin;
    if (!twin) continue;
    const keys = new Set<string>();
    for (const c of own) {
      if (c.table !== table || c.op !== 'upsert') continue;
      const held = k.rows.get(table)?.get(c.id.toLowerCase());
      if (held && !held.deleted_at) continue;
      for (const key of [twinOf(table, c.row ?? {}), held && twin.row(held)]) if (key) keys.add(key);
    }
    if (!keys.size) continue;
    const rows = await db.query<{ row: Row }>(
      `select ${asRow(table)} as row from orbit.${table} t
        where user_id = $1::uuid
          ${twin.where ? `and ${twin.where}` : 'and $2::text[] is not null'}
        order by created_at, id`,
      [userId, [...keys]],
    );
    for (const { row } of rows) remember(k, table, row);
  }
  return k;
}

async function readRefs(db: Db, userId: string, k: OwnKnown, table: string, ids: string[]) {
  const at = nested(k.refs, table);
  for (const id of ids) at.set(id, undefined);
  for (const r of await db.query<{ id: string; now: string }>(
    `select id::text as id, (${REF_ID[table]})::text as now from orbit.${table}
      where id = any($1::uuid[]) and user_id = $2::uuid`,
    [ids, userId],
  ))
    at.set(r.id, r.now);
}

/** The fields of a pushed row that hold: a bad one, or a reference to a row that is not the student's, is left out. */
async function readFields(
  db: Db,
  userId: string,
  table: string,
  row: Values,
  dropped: string[],
  k: OwnKnown,
) {
  const t = OWN[table]!;
  const out: Values = {};
  for (const [name, field] of Object.entries(t.fields)) {
    if (!(name in row) || (table === 'suggestions' && name === 'origin')) continue;
    const r = field.schema.safeParse(clean(row[name]));
    if (!r.success) {
      // a message without its words is not worth keeping
      if (t.required.includes(name) || (table === 'chat_messages' && name === 'content'))
        throw new ChangeError('invalid', `${name}: ${r.error.issues[0]?.message ?? 'invalid'}`);
      dropped.push(name);
      continue;
    }
    if (field.ref && r.data != null) {
      const id = String(r.data).toLowerCase();
      // one made earlier in this same push was not there when the push was read
      if (!k.refs.get(field.ref)?.get(id)) await readRefs(db, userId, k, field.ref, [id]);
      const now = k.refs.get(field.ref)!.get(id);
      if (!now) dropped.push(name);
      else out[name] = now;
      continue;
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

async function update(
  db: Db,
  userId: string,
  table: string,
  cur: Row,
  v: Values,
  revive: boolean,
  k: OwnKnown,
) {
  const t = OWN[table]!;
  const names = Object.keys(v);
  const sets = names.map((n, i) => `${t.fields[n]!.col} = $${i + 3}::${t.fields[n]!.type}`);
  if (revive) sets.push('deleted_at = null');
  if (!sets.length) return cur;
  const [r] = await db.query<{ row: Row }>(
    `update orbit.${table} t set ${sets.join(', ')} where id = $1::uuid and user_id = $2::uuid returning ${asRow(table)} as row`,
    [cur.id, userId, ...names.map((n) => v[n])],
  );
  if (r) remember(k, table, r.row);
  return r?.row ?? cur;
}

export async function pushOwn(
  db: Db,
  userId: string,
  c: OwnChange,
  dropped: string[],
  /** what was read for the whole push (readOwn) */
  k: OwnKnown,
): Promise<Done> {
  const t = OWN[c.table]!;
  const cid = c.id.toLowerCase();
  if (c.op === 'delete') {
    const done = await removeOwn(db, userId, c.table, cid);
    const had = k.rows.get(c.table)?.get(cid);
    if (had) remember(k, c.table, { ...had, deleted_at: new Date().toISOString() });
    return done;
  }

  let row = c.row ?? {};
  let cur = k.rows.get(c.table)?.get(cid);
  if (cur && cur.user_id !== userId) throw new ChangeError('not_found', `${c.table} ${c.id} was not found`);
  if (cur && row.again === true) {
    const edited = row.edited && typeof row.edited === 'object' ? (row.edited as Values) : undefined;
    if (cur.deleted_at) return {};
    if (!edited) return { row: t.silent ? undefined : cur };
    row = { ...edited, made: false, patch: true };
  }
  const v = await readFields(db, userId, c.table, row, dropped, k);
  const how: How = {
    made: row.made === true,
    patch: row.patch === true,
    from: typeof row.from === 'string' ? row.from : undefined,
    twin: false,
  };
  // removed on another device since: an edit does not bring it back, putting it back does
  if (cur?.deleted_at && !how.made) return {};
  if (!cur || cur.deleted_at) {
    const key = t.twin && (t.twin.of(v) ?? (cur && t.twin.row(cur)));
    // what a browser held from before is not brought back when the student removed it on another device
    const gone = key && !how.made ? k.gone.get(c.table)?.get(key) : undefined;
    const twin = (key ? k.twins.get(c.table)?.get(key) : undefined) ?? gone;
    if (twin?.deleted_at && !how.made) {
      // it joins the removed one, which the next pull takes away there: marked now, for a browser already past it
      await db.query(`update orbit.${c.table} set deleted_at = now() where id = $1::uuid`, [twin.id]);
      return { row: t.silent ? undefined : twin };
    }
    if (twin && twin.id !== cid) {
      cur = twin;
      how.twin = true;
      // a card goes up before its brief, and names it: by the id this one would have had
      if (c.table === 'briefs')
        await db.query(
          'update orbit.suggestions set brief_id = $1::uuid where user_id = $2::uuid and brief_id = $3::uuid',
          [twin.id, userId, cid],
        );
    }
  }

  if (c.table === 'chat_messages' || c.table === 'chat_actions') {
    const of = String(v.conversationId ?? cur?.conversation_id ?? '').toLowerCase();
    let conv = k.rows.get('chat_conversations')?.get(of);
    if (!conv && isUuid(of)) {
      const [r] = await db.query<{ row: Row }>(
        'select to_jsonb(t) as row from orbit.chat_conversations t where id = $1::uuid',
        [of],
      );
      if (r) remember(k, 'chat_conversations', (conv = r.row));
    }
    if (!conv || conv.user_id !== userId)
      throw new ChangeError('missing_ref', 'a referenced chat_conversations row was not found');
    if (conv.deleted_at) return {};
  }
  if (c.table === 'target_companies' && ('orgId' in v || (!cur && v.nameRaw)))
    v.orgId = (await organizationOf(db, userId, { nameRaw: cur?.name_raw, ...v })) ?? cur?.org_id ?? null;

  if (cur) {
    // what is taken once is not changed later (a card taken off and raised again keeps its key, too)
    const given = Object.fromEntries(Object.entries(v).filter(([n]) => !t.fields[n]!.once));
    const next = t.onto ? t.onto(cur, given, how) : given;
    const after = await update(db, userId, c.table, cur, next, !!cur.deleted_at, k);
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
     returning ${asRow(c.table)} as row`,
    [c.id, userId, ...names.map((n) => v[n])],
  );
  // the reply funnel raised the same card between the look and the write: the change goes again, and joins it
  if (!r) throw new ChangeError('missing_ref', 'a referenced suggestions row was not found');
  remember(k, c.table, r.row);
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
