/**
 * The student's own records that used to stay in the browser they were made in, as they travel: reminders, target
 * companies and their plans, Send to many batches, the cards on Today, briefs, and conversations. serverSync.ts queues,
 * sends and pulls them; this file knows what each looks like on the wire, both ways.
 *
 * - Ids go up as the server's and come down as this browser's, wherever they are: in a field, a list, a card's key, a
 *   batch's notes by person, a tool's answer in a chat (syncIds.ts).
 * - The same thing made in two browsers is one: the server joins them and answers with the row that stays, and the row
 *   here takes its id over. A pulled row that is here under another id already lands on that one.
 * - A conversation is this browser's own where it was held: a row here is never written over. One that came from another
 *   device says so (`away`), so nothing left waiting there is approved or run here.
 *
 * Two target companies are the same when normalizeCompany says so, as engine/targets.ts has always judged it. Two
 * reminders are, only for those that were here before any of this, when they came from the same place, about the same
 * person, in the same words. Two cards by their key, two briefs by kind and day, two plans by company and role.
 */
import { normalizeCompany, sha256Hex } from '@orbit/core';
import type { Table } from 'dexie';
import type { ChatMessage } from '../chat/types';
import { db, type OutboxRow, QUIET_TABLES } from '../db/schema';
import { accountUser, type PushChange } from '../integrations/orbitApi';
import { adopt, forgetMadeHere, type IdBook, idBook, isUuid, serverIdOf } from './syncIds';

type Row = Record<string, unknown>;

interface OwnTable {
  dexie: string;
  /** server field → the field here */
  fields: Record<string, string>;
  /** every other field here travels in `data` */
  rest?: true;
  /** sent with every change, so the server can tell which of two versions is newer */
  always?: string[];
  /** kept from the row here when the server has none: it names something only this browser knows */
  keep?: string[];
  /** the server's own columns, which the row here has no place for */
  drop?: string[];
  /**
   * Sent only once nothing of an earlier step waits: a company joined onto another device's changes the id its plan
   * is for, so the plan is written after the answer.
   */
  step: 0 | 1 | 2 | 3;
}

const same = (...names: string[]) => Object.fromEntries(names.map((n) => [n, n]));

const OWN: Record<string, OwnTable> = {
  action_items: {
    dexie: 'actionItems',
    fields: same('personId', 'chatId', 'text', 'dueAt', 'status', 'sourceTable', 'sourceId', 'createdAt'),
    keep: ['personId', 'chatId'],
    drop: ['updatedAt'],
    step: 0,
  },
  target_companies: {
    dexie: 'targetCompanies',
    fields: {
      orgId: 'organizationId',
      ...same('nameRaw', 'priority', 'status', 'statusChangedAt', 'deadline', 'notes', 'role', 'team'),
      ...same('postingUrl', 'postingSeenAt'),
    },
    keep: ['organizationId'],
    drop: ['orgId', 'createdAt', 'updatedAt'],
    step: 0,
  },
  suggestions: {
    dexie: 'suggestions',
    fields: {
      draftRef: 'outboundMessageId',
      ...same('kind', 'personId', 'chatId', 'briefId', 'priorityScore', 'reasonText', 'signals', 'payload'),
      ...same(
        'status',
        'dedupeKey',
        'snoozedUntil',
        'carriedOver',
        'expiresAt',
        'decidedAt',
        'expiredReason',
      ),
      ...same('deferred', 'createdAt'),
    },
    keep: ['personId', 'chatId', 'outboundMessageId'],
    drop: ['draftRef', 'draftId', 'messageId', 'origin', 'updatedAt'],
    step: 1,
  },
  target_plans: {
    dexie: 'targetPlans',
    fields: { planKey: 'id', ...same('targetCompanyId', 'builtAt') },
    rest: true,
    always: ['planKey', 'builtAt'],
    drop: ['planKey', 'createdAt', 'updatedAt'],
    step: 2,
  },
  briefs: {
    dexie: 'briefs',
    fields: same('kind', 'briefDate', 'generatedAt', 'openedAt'),
    rest: true,
    always: ['generatedAt'],
    drop: ['createdAt', 'updatedAt'],
    step: 2,
  },
  send_batches: {
    dexie: 'batches',
    fields: same('name', 'personIds', 'draftIds', 'createdAt'),
    rest: true,
    drop: ['updatedAt'],
    step: 2,
  },
  chat_conversations: {
    dexie: 'chatConversations',
    fields: {
      activeAt: 'updatedAt',
      ...same('title', 'model', 'archivedAt', 'pinnedAt', 'resolved', 'createdAt'),
    },
    step: 3,
  },
  chat_messages: {
    dexie: 'chatMessages',
    fields: same(
      ...['conversationId', 'seq', 'role', 'content', 'meta', 'model', 'outputConfig', 'usage'],
      ...['stopReason', 'createdAt'],
    ),
    drop: ['updatedAt'],
    step: 3,
  },
  chat_actions: {
    dexie: 'chatActions',
    fields: {
      actionId: 'id',
      ...same('conversationId', 'messageId', 'toolName', 'input', 'status', 'envelope', 'summary'),
      ...same('blockedReason', 'expiresAt', 'origin', 'createdAt'),
    },
    step: 3,
  },
};

/** The order they are pulled and pushed in. */
export const OWN_TARGETS = Object.entries(OWN).map(([table, t]) => ({ table, dexie: t.dexie }));
export const isOwn = (table: string) => Object.hasOwn(OWN, table);
export const ownStep = (table: string) => OWN[table]?.step ?? 0;
/** Long, many and never urgent: they go up after everything else. */
export const isBulk = (table: string) => table === 'chat_messages' || table === 'chat_actions';
/**
 * What the brief itself writes, and conversations: a pull that brought only these does not build the brief again. (Two
 * devices would otherwise answer each other's new brief with a newer one, for good.)
 */
const NOT_NEWS = new Set([...QUIET_TABLES, 'send_batches']);
export const isNews = (tables: string[]) => tables.some((t) => !NOT_NEWS.has(t));

const dexieTable = (table: string) => db.table(OWN[table]!.dexie) as Table<Row, string>;

// ---- what is queued ----------------------------------------------------------------------------------------------------

/** What the outbox notes beside "this row changed" (db OutboxRow). */
export type Noted = Pick<
  OutboxRow,
  'userId' | 'made' | 'first' | 'fields' | 'recent' | 'from' | 'recentFrom' | 'tried'
>;

/** What a write to one of these rows queues; undefined when it is nothing to send. */
export function noteOf(
  table: string,
  how: 'creating' | 'updating' | 'deleting',
  obj: Row,
  mods?: object,
): Noted | undefined {
  // what came from another device is that device's to change
  if (table === 'chat_actions' && obj.away) return undefined;
  // a conversation's words leave the server with the conversation, never one by one
  if (how === 'deleting') return isBulk(table) ? undefined : {};
  if (how === 'creating') return { made: true };
  if (table === 'chat_messages') return undefined;
  const fields = [...new Set(Object.keys(mods ?? {}).map((k) => k.split('.')[0]!))];
  if (!fields.length) return undefined;
  if (table === 'suggestions') {
    const m = mods as Row;
    // the brief moves a card's score and its last day a little each time it is built: not worth a request
    const day = (v: unknown) => String(v).slice(0, 10);
    const still = (k: string) =>
      k === 'priorityScore' || (k === 'expiresAt' && day(m.expiresAt) === day(obj.expiresAt));
    if (fields.every(still)) return undefined;
    if (fields.includes('status')) return { fields, from: String(obj.status) };
  }
  return { fields };
}

const union = (a: string[] | undefined, b: string[] | undefined) => [
  ...new Set([...(a ?? []), ...(b ?? [])]),
];

/** Two notes about one row as one: what is waiting already, and what just happened. */
export function mergeNoted(
  had: (Noted & { op: OutboxRow['op'] }) | undefined,
  now: Noted & { op: OutboxRow['op'] },
): Noted {
  const userId = now.userId ?? had?.userId;
  if (now.op === 'delete') return { userId };
  const from = had?.from ?? now.from;
  if (now.made || now.first) return { userId, made: now.made, first: now.first, from };
  // the whole row was to go already, and still is
  const whole = had?.op === 'upsert' && !had.fields;
  return {
    userId,
    from,
    made: had?.made,
    first: had?.first,
    fields: whole || (had?.op === 'delete' && !had.fields) ? undefined : union(had?.fields, now.fields),
    recent: union(had?.recent, now.fields),
    recentFrom: had?.recentFrom ?? now.from,
    tried: had?.tried,
  };
}

// ---- up --------------------------------------------------------------------------------------------------------------------

/** A uuid made from words: the same words give the same one, on every device. */
async function uuidOf(words: string): Promise<string> {
  const h = (await sha256Hex(words)).padEnd(32, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The id a row goes up under: its uuid, the one it was joined to, or one made from its name (a plan, an action). */
async function sentId(table: string, id: string, userId: string, book: IdBook): Promise<string | undefined> {
  if (table === 'target_plans') return isUuid(id) ? id : uuidOf(`plan:${userId}:${book.up(id)}`);
  if (table === 'chat_actions') return uuidOf(`action:${userId}:${id}`);
  const up = book.up(id);
  return isUuid(up) ? up.toLowerCase() : serverIdOf(id);
}

/** What two reminders from before this are compared by: where each came from, whom it is about and its words. */
function reminderWords(a: Row, book: IdBook): string {
  const from = a.sourceId
    ? `${a.sourceTable}:${book.up(a.sourceId)}`
    : `due:${String(a.dueAt ?? '').slice(0, 10)}`;
  const words = String(a.text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return `${from}|${book.up(a.personId ?? '')}|${words}`;
}

/** The longest a message or an action goes up as; its longest parts are left out until it fits. */
export const CONTENT_MAX = 900_000;
const LEFT_OUT = '[Too long to keep here: it is on the device it was written on]';

export function fitted(value: unknown, max = CONTENT_MAX): unknown {
  let size = JSON.stringify(value)?.length ?? 0;
  if (size <= max) return value;
  const copy = structuredClone(value);
  // files first: a file with words in place of its bytes would be refused, so its whole block gives way
  const parts: { size: number; file: boolean; put: () => void }[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      const o = v as Row;
      const source = (x as { source?: { type?: string; data?: string } } | null)?.source;
      if (source?.type === 'base64')
        parts.push({
          size: String(source.data).length,
          file: true,
          put: () => {
            o[k] = { type: 'text', text: LEFT_OUT };
          },
        });
      else if (typeof x === 'string' && x.length > LEFT_OUT.length)
        parts.push({
          size: x.length,
          file: false,
          put: () => {
            o[k] = LEFT_OUT;
          },
        });
      else walk(x);
    }
  };
  const root = { v: copy };
  walk(root);
  parts.sort((a, b) => Number(b.file) - Number(a.file) || b.size - a.size);
  for (const p of parts) {
    if (size <= max) break;
    p.put();
    size = JSON.stringify(root.v)?.length ?? 0;
  }
  return size <= max ? root.v : LEFT_OUT;
}

/** Whether a field of the row is one that travels in `data`. */
const inRest = (t: OwnTable, key: string) =>
  !!t.rest && key !== 'id' && key !== 'userId' && !Object.values(t.fields).includes(key);

/** A queued row the server has answered for: from here on only edits to it. */
export const NOT_NEW = { made: undefined, first: undefined, tried: undefined };

/**
 * The change for one queued row, and the row it was made from (takeAnswer compares it with the row then); undefined
 * when there is nothing left to send.
 */
export async function buildOwn(
  entry: OutboxRow,
  book: IdBook,
): Promise<{ change: PushChange; was?: Row } | undefined> {
  const t = OWN[entry.table]!;
  const me = accountUser()?.id;
  if (!me) return undefined;
  const id = await sentId(entry.table, entry.id, me, book);
  if (!id) return undefined;
  if (entry.op === 'delete') return { change: { table: entry.table, op: 'delete', id } };
  const r = await dexieTable(entry.table).get(entry.id);
  if (!r || r.userId !== me) return undefined;

  const patch = !!entry.fields && !entry.made && !entry.first;
  const wanted = (key: string) => !patch || entry.fields!.includes(key);
  const row: Row = {};
  for (const [name, key] of Object.entries(t.fields)) {
    if (!wanted(key) && !t.always?.includes(name)) continue;
    // a field taken away: the server clears it. In a whole row it is only not there.
    if (r[key] !== undefined || patch) row[name] = r[key] ?? null;
  }
  if (t.rest) {
    const data: Row = {};
    const keys = patch ? entry.fields! : Object.keys(r);
    for (const k of keys)
      if (inRest(t, k) && (r[k] !== undefined || patch)) data[k] = r[k] === undefined ? null : r[k];
    if (Object.keys(data).length || !patch) row.data = data;
  }
  // an action's own name is not one of ours to translate
  const { actionId, ...mine } = row;
  const sent: Row = { ...book.up(mine), ...(actionId ? { actionId } : {}) };

  if (entry.table === 'action_items' && entry.first)
    sent.matchKey = await sha256Hex(`${reminderWords(r, book)}|${entry.first}`);
  if (entry.table === 'send_batches')
    for (const k of ['personIds', 'draftIds'])
      if (Array.isArray(sent[k])) sent[k] = (sent[k] as unknown[]).filter(isUuid);
  // a person, a chat or a company only this browser knows is left off; the row here keeps it (OwnTable.keep)
  for (const k of ['personId', 'chatId', 'orgId', 'draftRef', 'briefId'])
    if (sent[k] != null && !isUuid(sent[k])) sent[k] = null;
  if (entry.table === 'suggestions' && 'status' in sent) {
    if (r.decidedAt !== undefined) sent.decidedAt = r.decidedAt;
    if (r.snoozedUntil !== undefined) sent.snoozedUntil = r.snoozedUntil;
  }
  for (const k of ['content', 'input', 'envelope']) if (sent[k] != null) sent[k] = fitted(sent[k]);
  // it may have arrived the last time: then only what was changed here since is news
  const again = !!entry.tried && !patch && !!(entry.made || entry.first);
  const since = again && entry.recent?.length ? { ...entry, ...NOT_NEW, fields: entry.recent } : undefined;
  const edited = since && (await buildOwn({ ...since, from: entry.recentFrom }, book))?.change.row;
  return {
    was: r,
    change: {
      table: entry.table,
      op: 'upsert',
      id,
      row: {
        ...sent,
        ...(entry.made ? { made: true } : {}),
        ...(patch ? { patch: true } : {}),
        ...(entry.from ? { from: entry.from } : {}),
        ...(again ? { again: true, ...(edited ? { edited } : {}) } : {}),
      },
    },
  };
}

// ---- down ------------------------------------------------------------------------------------------------------------------

/** Times the screens compare as text: written as this browser writes them. */
const TIMES = [
  ...[
    'dueAt',
    'statusChangedAt',
    'postingSeenAt',
    'builtAt',
    'createdAt',
    'updatedAt',
    'generatedAt',
    'openedAt',
  ],
  ...['snoozedUntil', 'expiresAt', 'decidedAt', 'archivedAt', 'pinnedAt'],
];

/** One row from the server as this browser keeps it, over the row it has already. */
function downRow(table: string, row: Row, book: IdBook, had: Row | undefined, userId: string): Row {
  const t = OWN[table]!;
  const { id, ...rest } = row;
  const out: Row = {
    ...book.down(rest),
    // a plan's id holds its company's; an action's is its own
    id: table === 'chat_actions' ? id : book.down(id),
    userId,
  };
  for (const k of t.drop ?? []) delete out[k];
  for (const [k, v] of Object.entries(out)) if (v === null) delete out[k];
  for (const k of TIMES) {
    const at = typeof out[k] === 'string' ? Date.parse(out[k] as string) : Number.NaN;
    if (Number.isNaN(at)) continue;
    // the same moment written another way is no change
    out[k] =
      typeof had?.[k] === 'string' && Date.parse(had[k] as string) === at
        ? had[k]
        : new Date(at).toISOString();
  }
  if (!had) return out;
  for (const k of t.keep ?? []) if (out[k] === undefined && had[k] !== undefined) out[k] = had[k];
  // the score comes back rounded
  if (
    typeof out.priorityScore === 'number' &&
    Math.abs(out.priorityScore - Number(had.priorityScore)) < 1e-6 * Math.max(1, Math.abs(out.priorityScore))
  )
    out.priorityScore = had.priorityScore;
  if (table === 'send_batches')
    for (const k of ['personIds', 'draftIds']) {
      const only = ((had[k] as string[] | undefined) ?? []).filter((x) => !serverIdOf(x));
      if (only.length) out[k] = [...new Set([...((out[k] as string[]) ?? []), ...only])];
    }
  return out;
}

/**
 * A card's message can be one only the other device has (each browser writes its own). While this one has the message it
 * wrote, the card here keeps it, so two devices do not take turns writing over each other's.
 */
async function draftHere(table: string, out: Row, had: Row | undefined): Promise<void> {
  const [mine, theirs] = [had?.outboundMessageId, out.outboundMessageId];
  if (table !== 'suggestions' || typeof mine !== 'string' || mine === theirs) return;
  const [a, b] = await db.outbound.bulkGet([mine, String(theirs ?? '')]);
  if (a && a.status !== 'cancelled' && !b) out.outboundMessageId = mine;
}

const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false;
  const [x, y] = [a as Row, b as Row];
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const k of keys) if (!equal(x[k], y[k])) return false;
  return true;
};

const companyKey = (name: unknown) =>
  normalizeCompany(String(name ?? '')) ||
  String(name ?? '')
    .trim()
    .toLowerCase();

/** What stands for the same thing as each of these rows here, under another id: [the server's id, the id here]. */
async function twinsHere(
  table: string,
  rows: Row[],
  book: IdBook,
  userId: string,
): Promise<[string, string][]> {
  const strange = rows.filter((r) => isUuid(r.id) && book.down(r.id) === r.id);
  if (!strange.length) return [];
  const t = dexieTable(table);
  let keyOf: (r: Row) => string;
  let here: Row[];
  if (table === 'suggestions') {
    keyOf = (r) => String(r.dedupeKey);
    here = await t
      .where('dedupeKey')
      .anyOf(strange.map((r) => book.down(String(r.dedupeKey))))
      .toArray();
  } else if (table === 'briefs') {
    keyOf = (r) => `${r.kind}:${r.briefDate}`;
    here = await t
      .where('briefDate')
      .anyOf(strange.map((r) => String(r.briefDate)))
      .toArray();
  } else if (table === 'target_companies') {
    keyOf = (r) => companyKey(r.nameRaw);
    here = await t.where('userId').equals(userId).toArray();
  } else return [];
  const mine = new Map(here.filter((r) => r.userId === userId).map((r) => [keyOf(r), String(r.id)]));
  return strange.flatMap((r) => {
    const local = mine.get(book.down(keyOf(r)));
    return local && local !== r.id && !isUuid(local) ? [[String(r.id), local] as [string, string]] : [];
  });
}

/** Rows here that name one of these ids by the server's name for it now name the row by its id here. */
async function repoint(pairs: [server: string, local: string][], write: Write): Promise<void> {
  const names = new Map(pairs.map(([server, local]) => [server.toLowerCase(), local]));
  const find = new RegExp(`(?<![A-Za-z0-9_-])(?:${[...names.keys()].join('|')})(?![A-Za-z0-9-])`, 'gi');
  for (const table of ['suggestions', 'target_plans', 'briefs', 'send_batches']) {
    const t = dexieTable(table);
    await write([t], async () => {
      for (const r of await t.toArray()) {
        const text = JSON.stringify(r);
        const next = text.replace(find, (id) => names.get(id.toLowerCase()) ?? id);
        if (next === text) continue;
        const moved = JSON.parse(next) as Row;
        if (moved.id !== r.id) await t.delete(String(r.id));
        await t.put(moved);
      }
    });
  }
}

/** Runs a write that is not queued to go back up (serverSync.ts marks its transaction). */
type Write = (tables: Table[], fn: () => Promise<void>) => Promise<void>;

/**
 * Messages of one conversation written on two devices at once hold the same places. The two runs are put one after the
 * other, each whole and in its own order (an answer never comes between a tool's call and its result), the one begun
 * first in front. Only here: each device numbers its own.
 */
export function placed(here: ChatMessage[], arrived: ChatMessage[]): ChatMessage[] {
  const taken = new Map(here.map((m) => [m.seq, m]));
  const clash = Math.min(...arrived.filter((m) => taken.has(m.seq)).map((m) => m.seq));
  if (!Number.isFinite(clash)) return arrived;
  const bySeq = (a: ChatMessage, b: ChatMessage) => a.seq - b.seq;
  const tail = (rows: ChatMessage[]) => rows.filter((m) => m.seq >= clash).sort(bySeq);
  const [mine, theirs] = [tail(here), tail(arrived)];
  const first = mine[0]!.createdAt <= theirs[0]!.createdAt ? [...mine, ...theirs] : [...theirs, ...mine];
  return [...arrived.filter((m) => m.seq < clash), ...first.map((m, i) => ({ ...m, seq: clash + i }))];
}

/** A card of the warm-up that is gone: a step of it has nothing to do, a first message that waited for it is just ready. */
function retiredCard(r: Row): void {
  if (r.kind === 'warm_up_engage' && (r.status === 'pending' || r.status === 'snoozed'))
    Object.assign(r, { status: 'expired', expiredReason: 'superseded' });
  if (r.kind === 'new_outreach' && /warm-up/i.test(String(r.reasonText ?? '')))
    r.reasonText = 'Your first message is ready.';
}

/**
 * Rows of one of these tables from the server, written here. `waiting`: the rows with a change still to go up, which
 * are left alone. Returns how many rows really changed.
 */
export async function writeOwn(
  table: string,
  rows: Row[],
  userId: string,
  deleted: string[],
  /** a change noted a moment ago, on its way into the outbox */
  queued: (key: string) => boolean,
  write: Write,
): Promise<number> {
  if (!rows.length && !deleted.length) return 0;
  // another tab may have made and sent a row since this one looked
  forgetMadeHere([OWN[table]!.dexie]);
  const t = dexieTable(table);
  let book = await idBook(table === 'chat_messages' ? ['chatMessages'] : []);
  const twins = await twinsHere(table, rows, book, userId);
  if (twins.length) {
    await adopt(twins.map(([server, local]) => [local, server]));
    await repoint(twins, write);
    book = await idBook();
  }
  let n = 0;
  const localId = (id: string) => (table === 'chat_actions' ? id : book.down(id));
  await write([t, db.outbox, db.outbound], async () => {
    // read here, in the write itself: a change made while this page was on its way is seen too
    const keys = [...rows.map((r) => localId(String(r.id))), ...deleted.map(localId)].map(
      (id) => `${table}:${id}`,
    );
    const entries = new Map((await db.outbox.bulkGet(keys)).flatMap((e) => (e ? [[e.key, e] as const] : [])));
    const waiting = (id: unknown) => entries.has(`${table}:${id}`) || queued(`${table}:${id}`);
    // put back here since (Undo), and on its way up: it stays
    const gone = deleted.map(localId).filter((id) => {
      const e = entries.get(`${table}:${id}`);
      return !(e?.op === 'upsert' && e.made) && !queued(`${table}:${id}`);
    });
    const had = await t.bulkGet(rows.map((r) => localId(String(r.id))));
    const next: Row[] = [];
    for (const [i, r] of rows.entries()) {
      const old = had[i];
      const out = downRow(table, r, book, old, userId);
      if (table === 'suggestions') retiredCard(out);
      if (waiting(out.id)) continue;
      // held here: the words as they were said here, and what was approved or run here
      if (isBulk(table) && old && !old.away) continue;
      await draftHere(table, out, old);
      if (table === 'chat_actions') out.away = true;
      if (!old || !equal(old, out)) next.push(out);
    }
    if (table === 'chat_messages' && next.length) {
      const talks = new Map<string, ChatMessage[]>();
      for (const m of next as unknown as ChatMessage[])
        talks.set(m.conversationId, [...(talks.get(m.conversationId) ?? []), m]);
      for (const [conversationId, arrived] of talks) {
        const here = (await t
          .where('conversationId')
          .equals(conversationId)
          .toArray()) as unknown as ChatMessage[];
        await t.bulkPut(placed(here, arrived) as unknown as Row[]);
      }
    } else if (next.length) await t.bulkPut(next);
    const there = (await t.bulkGet(gone)).filter((r) => !!r).length;
    if (there) await t.bulkDelete(gone);
    n = next.length + there;
  });
  return n;
}

/**
 * The server's answer to one sent row. It may be another device's row, which this one now is. `was`: the row as it was
 * sent. A field that is something else by now was changed here while the change was out, and stays as it is here.
 */
export async function takeAnswer(
  entry: OutboxRow,
  sent: PushChange,
  row: Row,
  was: Row | undefined,
  userId: string,
  write: Write,
): Promise<void> {
  const joined = isUuid(row.id) && row.id.toLowerCase() !== sent.id;
  const t = dexieTable(entry.table);
  if (joined) {
    const server = String(row.id).toLowerCase();
    await adopt([[entry.id, server]]);
    // the other device's row may have come down here before this one went up: one of the two stays, under this id.
    // What names it may have come down too (a card names its brief, which goes up after it), by the server's name.
    if (await t.get(server)) await write([t], () => t.delete(server));
    await repoint([[server, entry.id]], write);
  }
  const book = await idBook();
  await write([t, db.outbound], async () => {
    const had = await t.get(entry.id);
    // removed here meanwhile
    if (!had) return;
    const out = { ...downRow(entry.table, row, book, had, userId), id: entry.id };
    await draftHere(entry.table, out, had);
    for (const k of was ? new Set([...Object.keys(had), ...Object.keys(was)]) : []) {
      if (equal(had[k], was![k])) continue;
      if (had[k] === undefined) delete (out as Row)[k];
      else (out as Row)[k] = had[k];
    }
    if (!equal(had, out)) await t.put(out);
  });
}

// ---- what was here before ------------------------------------------------------------------------------------------------

/** Who has had their earlier rows queued in this browser. */
const UPLOADED_KEY = 'serverSync.ownRowsQueued';
/** Goes up when rows from before must be sent once more. */
const UPLOAD = 1;

/**
 * Everything the student has here from before these records went to the server, queued once in this browser. The mark is
 * made after, so a tab closed half way does it again; a row already queued is left as it is, and one the server holds
 * already is joined there. Cards that expired are left: they say nothing any more.
 */
export async function queueEarlierRows(userId: string): Promise<number> {
  const done = ((await db.kv.get(UPLOADED_KEY))?.value as Record<string, number> | undefined) ?? {};
  if (done[userId] === UPLOAD) return 0;
  const at = new Date().toISOString();
  let n = 0;
  for (const { table, dexie } of OWN_TARGETS) {
    let rows = (await dexieTable(table)
      .filter((r) => r.userId === userId && !r.away)
      .toArray()) as Row[];
    if (dexie === 'suggestions') rows = rows.filter((r) => r.status !== 'expired');
    const order = new Map<string, number>();
    if (table === 'action_items') {
      const book = await idBook();
      const seen = new Map<string, number>();
      rows.sort((a, b) => (`${a.createdAt}${a.id}` < `${b.createdAt}${b.id}` ? -1 : 1));
      // the same words twice here are two reminders on every device: the first with the first, the second with the second
      for (const r of rows) {
        const words = reminderWords(r, book);
        seen.set(words, (seen.get(words) ?? 0) + 1);
        order.set(String(r.id), seen.get(words)!);
      }
    }
    const keys = rows.map((r) => `${table}:${r.id}`);
    const had = await db.outbox.bulkGet(keys);
    const fresh = rows.flatMap((r, i): OutboxRow[] =>
      had[i]
        ? []
        : [
            {
              key: keys[i]!,
              table,
              id: String(r.id),
              op: 'upsert',
              attempts: 0,
              createdAt: at,
              updatedAt: at,
              userId,
              first: order.get(String(r.id)) ?? 1,
            },
          ],
    );
    if (fresh.length) await db.outbox.bulkPut(fresh);
    n += fresh.length;
  }
  await db.transaction('rw', db.kv, async () => {
    const now = ((await db.kv.get(UPLOADED_KEY))?.value as Record<string, number> | undefined) ?? {};
    await db.kv.put({ key: UPLOADED_KEY, value: { ...now, [userId]: UPLOAD } });
  });
  return n;
}
