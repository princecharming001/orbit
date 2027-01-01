/**
 * Account mode's sync with orbit-api (plan 16 §11.3, §12): the server is the source of truth and the browser's
 * Dexie database is its cache.
 *
 * - Pull: POST /sync/pull with the cursor kept in `kv`, page by page, writing the rows (already shaped as the core
 *   types) into their tables in dependency order and deleting the ids the server says are gone.
 * - Push: the student's own changes (chats, stage events, notes, people they added and the hand-edited fields of
 *   people, resumes, draft edits and discards, closeness ratings, forgotten memories) are noted in the `outbox` table
 *   by Dexie hooks on the tables they live in, wherever in the app the write happens, and go up through POST
 *   /sync/push every few seconds and when the tab is hidden. Rows written by a pull are marked, so they never echo
 *   back.
 * - Status: /sync/status every 3 seconds while setup's import runs and every minute after, never while the tab is
 *   hidden; a change in the counts pulls. Each pull pushes the outbox first, so it never writes over a local edit.
 *
 * Ids: the server keys rows by uuid. Rows made in this browser carry a prefixed id ("chat_<uuid>"): they go up under
 * the uuid, and the alias is remembered so the copy that comes back on the next pull keeps the local id.
 */
import type {
  CoffeeChat,
  ContactFact,
  DraftEdit,
  Goal,
  MeetingNote,
  OutboundMessage,
  Person,
  Resume,
  ResumeFacet,
  StageEvent,
  User,
} from '@orbit/core';
import {
  chatToRow,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  isLinkedInMemberName,
  isRetiredTieKind,
  linkedInProfileUrl,
  normalizeCompany,
  noteToRow,
  PACING_ENABLED,
  stageEventToRow,
} from '@orbit/core';
import Dexie, { type Table, type Transaction } from 'dexie';
import { type ActionDismissalRow, db, type OutboxRow, QUIET_TABLES, type TieLabelRow } from '../db/schema';
import { buildId, reportError } from '../errorReport';
import {
  accountUser,
  askWithOpening,
  callApi,
  forgetReads,
  googleRows,
  isAccountMode,
  isSignedIn,
  type PullAsk,
  type PushChange,
  primaryGoogle,
  type SyncPullResponse,
  type SyncStatus,
  worstGoogle,
} from '../integrations/orbitApi';
import { afterOpen } from '../lib/afterOpen';
import { isOnline, subscribeOnline } from '../state/useOnline';
import { endActivity } from './activityLog';
import { heldAsPressed } from './approving';
import { contactFromScore } from './contact';
import { reconcileExtensionRow } from './linkedinExtension';
import { emailSendError, linkedinSendError } from './linkedinSendWords';
import { type LiveChannel, openLiveChannel } from './liveChannel';
import {
  buildOwn,
  isBulk,
  isNews,
  isOwn,
  mergeNoted,
  NOT_NEW,
  type Noted,
  noteOf,
  OWN_TARGETS,
  ownStep,
  queueEarlierRows,
  takeAnswer,
  writeOwn,
} from './ownRows';
import {
  isHandedOverPhoto,
  isLinkedInPhoto,
  isStoredPhoto,
  largerPhoto,
  linkedInImageExpired,
} from './photos';
import { backfillServerTouchpoints, touchpointsFromServer } from './serverTouchpoints';
import {
  aliases,
  forgetMadeHere,
  idBook,
  isUuid,
  madeHere,
  PREFIXED,
  rememberAliases,
  resetSyncIdsForTests,
  serverIdOf,
  UUID,
} from './syncIds';
import {
  isLeader,
  leaderKnown,
  oneTabAtATime,
  onLeaderChange,
  onTabMessage,
  someTabLeads,
  tellTabs,
} from './tabLeader';
import { mirrorWarmUpRuns } from './warmupMirror';

export { isUuid, serverIdOf } from './syncIds';

// ---- tables -------------------------------------------------------------------------------------------------------

/** Where each pulled orbit table goes in Dexie, in the order rows are written (parents before children). */
export const PULL_TARGETS: { table: string; dexie: string }[] = [
  { table: 'organizations', dexie: 'organizations' },
  { table: 'people', dexie: 'people' },
  { table: 'person_identities', dexie: 'personIdentities' },
  { table: 'affiliations', dexie: 'affiliations' },
  { table: 'merge_suggestions', dexie: 'merges' },
  { table: 'goals', dexie: 'userGoals' },
  { table: 'threads', dexie: 'threads' },
  { table: 'messages', dexie: 'messages' },
  { table: 'calendar_events', dexie: 'events' },
  { table: 'ties', dexie: 'edges' },
  { table: 'tie_scores', dexie: 'tieScores' },
  { table: 'tie_labels', dexie: 'tieLabels' },
  { table: 'chats', dexie: 'chats' },
  { table: 'stage_events', dexie: 'stageEvents' },
  { table: 'drafts', dexie: 'outbound' },
  { table: 'notes', dexie: 'notes' },
  { table: 'facts', dexie: 'facts' },
  { table: 'dossiers', dexie: 'dossiers' },
  { table: 'recommendations', dexie: 'recommendations' },
  { table: 'intro_requests', dexie: 'introRequests' },
  // plan 43 §6: days of texts per person, counts only, so a device that did not read the Messages file can show them
  { table: 'text_days', dexie: 'textDays' },
  // plan 43 §3.4, §3.6: Instagram and X accounts attached to people, the "same person" questions and the lookups
  { table: 'social_links', dexie: 'socialLinks' },
  { table: 'social_match_asks', dexie: 'socialAsks' },
  { table: 'social_lookups', dexie: 'socialLookups' },
  // the automated LinkedIn warm-ups Orbit runs, each with its steps (engine/warmupMirror.ts copies them onto chats)
  { table: 'warmups', dexie: 'warmups' },
  // the next actions put away from the suggestion strip on Drafts (engine/nextActions.ts)
  { table: 'action_dismissals', dexie: 'actionDismissals' },
  // the Profile page's marks: medals first seen earned, pins, self-reported moments, unlocks already shown
  { table: 'profile_marks', dexie: 'profileMarks' },
  // plan 52: the student's line for each bounty chat (engine/bountyChats.ts)
  { table: 'bounty_chats', dexie: 'bountyChats' },
  // reminders, target companies and plans, cards, briefs, batches and conversations (engine/ownRows.ts)
  ...OWN_TARGETS,
];
const DEXIE_OF = new Map(PULL_TARGETS.map((t) => [t.table, t.dexie]));

/** The order pushes go up in, so a chat exists before its stage events and notes. */
const PUSH_ORDER = [
  'people',
  'goals',
  'chats',
  'stage_events',
  'notes',
  'uploads',
  'tie_labels',
  'drafts',
  'draft_edits',
  'memories',
  'action_dismissals',
  'profile_marks',
  ...OWN_TARGETS.map((t) => t.table),
];

const CURSOR_KEY = 'serverSync.cursor';
const CURSOR_OWNER_KEY = 'serverSync.cursorUser';
const MAX_PAGES = 200;
const PULL_LIMIT = 500;

// ---- ids ----------------------------------------------------------------------------------------------------------

/** Which table a reference points into. */
const REF_TABLE: Record<string, string> = {
  personId: 'people',
  chatId: 'chats',
  goalId: 'userGoals',
  threadId: 'threads',
};

/** The alias map, with every id in these rows that is a row this browser made (learned ones are saved). */
async function aliasesFor(dexie: string, rows: Record<string, unknown>[]): Promise<Record<string, string>> {
  const map = await aliases();
  const learned: [string, string][] = [];
  const learn = async (id: unknown, table: string) => {
    if (typeof id !== 'string' || map[id] || !UUID.test(id)) return;
    const local = (await madeHere(table)).get(id.toLowerCase());
    if (local) learned.push([id, local]);
  };
  for (const r of rows) {
    await learn(r.id, dexie);
    for (const f of REF_FIELDS) await learn(r[f], REF_TABLE[f]!);
    if (Array.isArray(r.personIds)) for (const p of r.personIds) await learn(p, 'people');
  }
  if (learned.length) await rememberAliases(learned);
  return learned.length ? aliases() : map;
}

/**
 * A row made in this browser that the server is about to hold under its uuid (a message the student wrote, sent from
 * the server on their tap): remembered before the call, so the copy that comes back on a pull lands on the same row.
 */
export async function rememberAlias(serverId: string, localId: string): Promise<void> {
  await rememberAliases([[serverId, localId]]);
}

const REF_FIELDS = ['personId', 'chatId', 'goalId', 'threadId'] as const;

/** A pulled row with its id and references mapped back to the local ids of rows made in this browser. */
function localize(row: Record<string, unknown>, map: Record<string, string>): Record<string, unknown> {
  const out = { ...row };
  if (typeof out.id === 'string' && map[out.id]) out.id = map[out.id];
  for (const f of REF_FIELDS) {
    const v = out[f];
    if (typeof v === 'string' && map[v]) out[f] = map[v];
  }
  if (Array.isArray(out.personIds))
    out.personIds = out.personIds.map((v) => (typeof v === 'string' && map[v]) || v);
  return out;
}

/** Fields of a person this browser fills from their tie_scores row. */
const FROM_TIE_SCORE = ['tieScore', 'tieBand', 'tieExplanation', 'contact'] as const;

// ---- writes from the server ----------------------------------------------------------------------------------------

/** Transactions that carry rows from the server: the outbox hooks skip them. */
const serverTx = new WeakSet<object>();

/** Write rows that are not queued to go back up. */
async function serverWrite(tables: Table[], fn: () => Promise<void>): Promise<void> {
  await db.transaction('rw', tables, async (tx) => {
    serverTx.add(tx);
    await fn();
  });
}

function fromServer(trans: Transaction | undefined): boolean {
  let t = trans as (Transaction & { parent?: Transaction }) | undefined;
  for (let i = 0; t && i < 5; i++, t = t.parent) if (serverTx.has(t)) return true;
  const cur = Dexie.currentTransaction as (Transaction & { parent?: Transaction }) | null;
  for (let t2 = cur ?? undefined, i = 0; t2 && i < 5; i++, t2 = t2.parent) if (serverTx.has(t2)) return true;
  return false;
}

function nameParts(displayName: string): { first: string; last: string } {
  const parts = displayName.trim().split(/\s+/);
  return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
}

/**
 * Server column names (generic camelCase) and the names the browser's screens read, per table: a row from a server
 * that does not rename them yet (or one stored before it did) still shows its company, people and dates.
 */
const RENAMED: Record<string, [server: string, browser: string][]> = {
  affiliations: [
    ['orgRaw', 'nameRaw'],
    ['orgId', 'organizationId'],
  ],
  merge_suggestions: [
    ['personA', 'personAId'],
    ['personB', 'personBId'],
  ],
  threads: [
    ['firstAt', 'firstMessageAt'],
    ['lastAt', 'lastMessageAt'],
    ['externalId', 'externalThreadId'],
  ],
  calendar_events: [['externalId', 'externalEventId']],
  chats: [['orgId', 'organizationId']],
};
const MERGE_STATUS: Record<string, string> = { open: 'pending', merged: 'accepted' };

/** The browser's names filled in from the server's, where only the server's are there. */
export function withBrowserNames(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const pairs = RENAMED[table];
  if (!pairs) return row;
  const r = { ...row };
  for (const [from, to] of pairs) if (r[to] === undefined && r[from] != null) r[to] = r[from];
  if (table === 'affiliations' && typeof r.nameRaw !== 'string') r.nameRaw = '';
  if (table === 'merge_suggestions' && typeof r.status === 'string')
    r.status = MERGE_STATUS[r.status] ?? r.status;
  return r;
}

/** Fields the browser's screens rely on, filled where a server row leaves them out. */
function withDefaults(table: string, row: Record<string, unknown>, userId: string): Record<string, unknown> {
  const r: Record<string, unknown> = { userId, ...withBrowserNames(table, row) };
  if (table === 'people') {
    const name = typeof r.displayName === 'string' ? r.displayName : '';
    const { first, last } = nameParts(name);
    const score = typeof r.tieScore === 'number' ? r.tieScore : undefined;
    return {
      firstName: first,
      lastName: last,
      nameNormalized: name.toLowerCase(),
      emails: typeof r.primaryEmail === 'string' && r.primaryEmail ? [r.primaryEmail] : [],
      tags: [],
      sources: [],
      relationshipType: 'unknown',
      interactionCount: 0,
      isHuman: true,
      strength: score !== undefined ? score / 100 : 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...stripNulls(r),
      // "LinkedIn Member" is LinkedIn's stand-in for a private profile, not a person
      ...(isLinkedInMemberName(name) ? { isHuman: false } : {}),
      // a link stored with a lowercased member id leads to "This page doesn't exist": open the member id as it is
      ...(typeof r.linkedinUrl === 'string' || typeof r.linkedinMemberId === 'string'
        ? { linkedinUrl: linkedInProfileUrl(r.linkedinUrl as string, r.linkedinMemberId as string) }
        : {}),
    };
  }
  if (table === 'goals')
    return {
      targets: { organizations: [], roles: [], geographies: [], people: [] },
      criteria: {},
      priority: 2,
      status: 'active',
      source: 'user',
      ...stripNulls(r),
    };
  if (table === 'tie_labels' || table === 'tie_scores') return { updatedAt: new Date().toISOString(), ...r };
  // a day of texts is keyed by its person and day on the server: one id here, which the server's deletions use too
  if (table === 'text_days')
    return stripNulls({
      ...r,
      id: typeof r.id === 'string' ? r.id : `${String(r.personId)}:${String(r.day).slice(0, 10)}`,
      day: String(r.day).slice(0, 10),
    });
  // the map keys a company's wedge by nameNormalized: a server row names it nameNorm
  if (table === 'organizations')
    return stripNulls({ ...r, nameNormalized: r.nameNormalized ?? r.nameNorm ?? companyNorm(r.name) });
  // a message's Message-ID and In-Reply-To: the Gmail sync and replies read them from headers
  if (table === 'messages') return stripNulls({ ...r, headers: messageHeaders(r) });
  if (table === 'drafts' && typeof r.bodyDraft !== 'string' && typeof r.body === 'string')
    return stripNulls({ ...r, bodyDraft: r.body });
  return stripNulls(r);
}

/** The headers a stored message carries: the server's own when it sent them, else built from its columns. */
function messageHeaders(r: Record<string, unknown>): Record<string, string> {
  const given = r.headers;
  if (given && typeof given === 'object') return given as Record<string, string>;
  const h: Record<string, string> = {};
  if (typeof r.rfcMessageId === 'string' && r.rfcMessageId) h['message-id'] = r.rfcMessageId;
  if (typeof r.inReplyTo === 'string' && r.inReplyTo) h['in-reply-to'] = r.inReplyTo;
  return h;
}

/**
 * Messages pulled before the server sent headers have none, and the Gmail sync stopped on them ("Cannot read
 * properties of undefined (reading 'message-id')"): give each the headers its columns hold, once, as a server write.
 */
export async function repairStoredMessages(): Promise<number> {
  const t = db.messages as unknown as Table<Record<string, unknown>, string>;
  return db.transaction('rw', t, async (tx) => {
    serverTx.add(tx);
    return t
      .filter((m) => !m.headers || typeof m.headers !== 'object')
      .modify((m) => {
        m.headers = messageHeaders({ ...m, headers: undefined });
      });
  });
}

/**
 * Same-city ties pulled before Orbit stopped counting them (core RETIRED_TIE_KINDS) are still in this browser, and
 * the server never sends their deletion (its rows are kept, left out of every read): drop them here, once a start.
 * This browser's copy only; nothing goes back up.
 */
export async function dropRetiredTies(): Promise<number> {
  return db.transaction('rw', db.edges, async (tx) => {
    serverTx.add(tx);
    return db.edges.filter((e) => isRetiredTieKind(e.type)).delete();
  });
}

const companyNorm = (name: unknown) => (typeof name === 'string' ? normalizeCompany(name) : undefined);

/**
 * Companies pulled before the server named nameNormalized carry only nameNorm, so picking one never turned the map to
 * its wedge: fill it in once, as a server write (nothing is queued to go back up).
 */
export async function repairStoredCompanies(): Promise<number> {
  return db.transaction('rw', db.organizations, async (tx) => {
    serverTx.add(tx);
    return db.organizations
      .filter((o) => !o.nameNormalized && !!((o as { nameNorm?: string }).nameNorm || o.name))
      .modify((o) => {
        o.nameNormalized = (o as { nameNorm?: string }).nameNorm || normalizeCompany(o.name);
      });
  });
}

/**
 * Rows pulled before the server sent the browser's names (a role's company, a merge suggestion's two people, a
 * thread's dates) carry only the server's: fill the browser's in once, as a server write. Pulls only send rows that
 * changed, so without this the old ones would stay blank.
 */
export async function repairStoredNames(): Promise<number> {
  let n = 0;
  for (const [table, dexie] of [
    ['affiliations', db.affiliations],
    ['merge_suggestions', db.merges],
    ['threads', db.threads],
    ['calendar_events', db.events],
    ['chats', db.chats],
  ] as const) {
    const t = dexie as unknown as Table<Record<string, unknown>, string>;
    const [server] = RENAMED[table]![0]!;
    n += await db.transaction('rw', t, async (tx) => {
      serverTx.add(tx);
      return t
        .filter((r) => r[server] != null || (table === 'merge_suggestions' && r.status === 'open'))
        .modify((r) => {
          const fixed = withBrowserNames(table, r);
          for (const [k, v] of Object.entries(fixed)) if (r[k] !== v) r[k] = v;
        });
    });
  }
  return n;
}

/**
 * "LinkedIn Member" rows pulled before this rule are set aside here, in this browser only (a server write: nothing goes
 * back up), so they leave routes, lists and searches at once. Anyone the server later names comes back with the name.
 */
export async function repairLinkedInMembers(): Promise<number> {
  return db.transaction('rw', db.people, async (tx) => {
    serverTx.add(tx);
    return db.people
      .filter((p) => p.isHuman && isLinkedInMemberName(p.displayName))
      .modify({ isHuman: false });
  });
}

/**
 * Whether the student has talked to someone comes down with their tie score and is copied onto the person as it
 * arrives (`writeFromServer`). A tab that was open on a version from before that copy took the scores in without it,
 * and the pull never sends an unchanged score again: those people had no state, and "haven't talked to" listed people
 * with a year of messages. The scores are kept here, so the state is read from them: no request.
 */
export async function repairContactStates(): Promise<number> {
  const scores = (await db.tieScores.toArray()) as unknown as Record<string, unknown>[];
  const facts = new Map<string, ContactFact>();
  for (const s of scores) {
    const fact = contactFromScore(s)?.contact;
    if (fact && typeof s.personId === 'string') facts.set(s.personId, fact);
  }
  if (!facts.size) return 0;
  const same = (a: ContactFact | undefined, b: ContactFact) =>
    !!a && a.state === b.state && a.lastAt === b.lastAt && a.via === b.via;
  return db.transaction('rw', db.people, async (tx) => {
    serverTx.add(tx);
    const people = await db.people.bulkGet([...facts.keys()]);
    const changes = people.flatMap((p) => {
      const fact = p && facts.get(p.id);
      return p && fact && !same(p.contact, fact) ? [{ key: p.id, changes: { contact: fact } }] : [];
    });
    if (changes.length) await db.people.bulkUpdate(changes);
    return changes.length;
  });
}

/** The photos a person's row may carry up: LinkedIn's image host or Gravatar, as the server accepts. */
const PUSHABLE_PHOTO = /^https:\/\/([a-z0-9-]+\.)*(licdn\.com|gravatar\.com)\//;
const PHOTO_MAX = 2000;

/** Whether the server takes this photo link: https on licdn.com or gravatar.com, short enough, not expired. */
export function pushablePhoto(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.length <= PHOTO_MAX &&
    PUSHABLE_PHOTO.test(url) &&
    !linkedInImageExpired(url)
  );
}

/** What a company row learns in this browser alone (enrichment/logos adoptCompany), never sent by the server. */
const LOCAL_ORG_FIELDS = ['logoUrl', 'linkedinCompanyId', 'linkedinSlug'];

/** Postgres nulls become absent fields, as the core types expect. */
function stripNulls(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (v !== null) out[k] = v;
  return out;
}

function dexieTable(name: string): Table<Record<string, unknown>, string> {
  return db.table(name) as Table<Record<string, unknown>, string>;
}

/**
 * Write rows that came from the server (a pull, or a route's answer) into Dexie, unchanged but for local ids and
 * defaults, without queueing them to go back up. Tie scores also land on the person, whose strength is score / 100.
 * `pending` holds outbox keys (`${table}:${id}`) whose rows are left as they are: a local edit not yet pushed. With it,
 * edits made since it was read are looked for once more in the write itself.
 */
export async function writeFromServer(
  table: string,
  rows: Record<string, unknown>[] | Goal[],
  userId: string,
  deleted: string[] = [],
  pending?: Set<string>,
): Promise<number> {
  const dexie = DEXIE_OF.get(table);
  if (!dexie || (!rows.length && !deleted.length)) return 0;
  if (isOwn(table))
    return writeOwn(table, rows as Record<string, unknown>[], userId, deleted, isQueued, serverWrite);
  const map = await aliasesFor(dexie, rows as Record<string, unknown>[]);
  const t = dexieTable(dexie);
  let ready = (rows as Record<string, unknown>[]).map((r) => withDefaults(table, localize(r, map), userId));
  // a closeness rating is queued under its person's id, everything else under its own
  const keyOf = (r: Record<string, unknown>) =>
    `${table}:${String(table === 'tie_labels' ? r.personId : r.id)}`;
  if (pending?.size) ready = ready.filter((r) => !pending.has(keyOf(r)));
  // a sourced candidate the server keeps for Find people is not a recommendation from the network yet
  if (table === 'recommendations')
    ready = ready.filter((r) => typeof r.personId === 'string' && typeof r.score === 'number');
  const gone = deleted.map((id) => map[id] ?? id);
  // living in the same city is no tie: a row of a retired kind is never kept here, and one kept before goes
  if (table === 'ties') {
    for (const r of ready) if (isRetiredTieKind(r.type ?? r.kind)) gone.push(String(r.id));
    ready = ready.filter((r) => !isRetiredTieKind(r.type ?? r.kind));
  }
  const held = table === 'drafts' && ready.length ? await heldAsPressed(userId) : undefined;
  const tables = [t, ...(table === 'tie_scores' ? [db.people] : []), ...(pending ? [db.outbox] : [])];
  await db.transaction('rw', tables, async (tx) => {
    serverTx.add(tx);
    // an edit made since `pending` was read, while the tables before this one were being written: someone taken off
    // the pipeline just then came back with the server's older row, and went up again as still on it
    if (pending && ready.length) {
      const since = await db.outbox.bulkGet(ready.map(keyOf));
      ready = ready.filter((r, i) => !since[i] && !isQueued(keyOf(r)));
    }
    // a company's LinkedIn logo and id are kept in this browser only (the server has no columns for them): a newer
    // row of the company from the server keeps them, or every pull would blank the logos the queue just fetched
    if (table === 'organizations' && ready.length) {
      const had = await t.bulkGet(ready.map((r) => String(r.id)));
      ready = ready.map((r, i) => {
        const old = had[i];
        if (!old) return r;
        const kept: Record<string, unknown> = {};
        for (const k of LOCAL_ORG_FIELDS) if (r[k] === undefined && old[k] !== undefined) kept[k] = old[k];
        return { ...r, ...kept };
      });
    }
    // a person's photo this browser renewed stays when the server's row has none, or only an expired link
    if (table === 'people' && ready.length) {
      const had = await t.bulkGet(ready.map((r) => String(r.id)));
      ready = ready.map((r, i) => {
        // the score and the contact state come with tie_scores, not with the person: a newer row of the person (a new
        // title) keeps them, or they would be blank until the next score
        const old = had[i];
        if (old) {
          const kept: Record<string, unknown> = {};
          for (const k of FROM_TIE_SCORE) if (r[k] === undefined && old[k] !== undefined) kept[k] = old[k];
          if (r.tieScore === undefined && old.tieScore !== undefined) kept.strength = old.strength;
          r = { ...r, ...kept };
        }
        const mine = old?.photoUrl;
        const theirs = r.photoUrl;
        if (typeof mine !== 'string' || mine === theirs || linkedInImageExpired(mine)) return r;
        // the larger copy Orbit stores is not a link the server's row carries: LinkedIn's small one never replaces it
        const stored =
          isStoredPhoto(mine) &&
          !isHandedOverPhoto(mine) &&
          isLinkedInPhoto(typeof theirs === 'string' ? theirs : undefined);
        return typeof theirs !== 'string' ||
          linkedInImageExpired(theirs) ||
          stored ||
          largerPhoto(mine, theirs)
          ? { ...r, photoUrl: mine }
          : r;
      });
    }
    // a draft's files live in this browser (their ids are this browser's): the server's newer row keeps them
    if (table === 'drafts' && ready.length) {
      const had = await t.bulkGet(ready.map((r) => String(r.id)));
      ready = ready.map((r, i) => {
        const old = had[i];
        if (!old) return r;
        // sent or taken back here a moment ago, and the server had not heard when it answered
        if (held?.(String(r.id), r)) return old;
        // a message the student wrote here: this browser's row is the one they see, the server holds a copy to send
        if (serverIdOf(String(r.id)) !== r.id) return ownDraftAfterServer(old, r);
        // the student stopped it themselves (Cancel, Undo): their draft again here, as the page said, and the server
        // takes it when they send it again
        if (
          !PACING_ENABLED &&
          r.status === 'cancelled' &&
          (!r.cancelReason || r.cancelReason === 'user') &&
          (old.status === 'draft' || old.status === 'approved')
        ) {
          // with the words as they are here, which may have changed since
          const { sendAt: _s, approvedAt: _a, pickedTime: _p, error: _e, ...mine } = old;
          return { ...mine, status: 'draft' };
        }
        return old.attachments ? { ...r, attachments: old.attachments } : r;
      });
    }
    // plan 43: an account's handle and name come from GET /social/asks or the status, not the pulled row: kept
    if ((table === 'social_links' || table === 'social_match_asks') && ready.length) {
      const had = await t.bulkGet(ready.map((r) => String(r.id)));
      ready = ready.map((r, i) => {
        const old = had[i] as Record<string, unknown> | undefined;
        if (!old) return r;
        const kept: Record<string, unknown> = {};
        for (const k of ['username', 'name', 'personName', 'followsYou', 'acceptsDms'])
          if (r[k] === undefined && old[k] !== undefined) kept[k] = old[k];
        return { ...r, ...kept };
      });
    }
    if (ready.length) await t.bulkPut(ready);
    if (gone.length) await t.bulkDelete(gone);
    if (table === 'tie_scores') {
      // everyone's score in one write: a page of them used to be a page of writes, each telling every open list
      const scored = new Map<string, Partial<Person>>();
      for (const s of ready) {
        const score = Number(s.score);
        if (!Number.isFinite(score) || typeof s.personId !== 'string') continue;
        scored.set(s.personId, {
          tieScore: score,
          tieBand: s.band as Person['tieBand'],
          tieExplanation: Array.isArray(s.explanation) ? (s.explanation as string[]) : undefined,
          strength: score / 100,
          ...contactFromScore(s),
        });
      }
      if (scored.size) await db.people.bulkUpdate([...scored].map(([key, changes]) => ({ key, changes })));
    }
  });
  // an Orbit account's timeline: the touchpoints a browser account records while it reads mail and meetings
  if ((table === 'messages' || table === 'calendar_events') && ready.length)
    await touchpointsFromServer(userId, table === 'messages' ? { messages: ready } : { events: ready }).catch(
      (e) => console.warn('[orbit sync] timeline', e),
    );
  return ready.length + gone.length;
}

// ---- pull ---------------------------------------------------------------------------------------------------------

export interface PullOutcome {
  ok: boolean;
  /** rows written or deleted */
  changed: number;
  pages: number;
  /** which orbit tables changed */
  tables: string[];
  /** pages remain: the pull stopped at its page cap, and the next pull carries on from the cursor */
  more?: boolean;
  /** the server asks to be pulled from once more in a moment (SyncPullResponse.again) */
  again?: boolean;
  message?: string;
}

let pulling: Promise<PullOutcome> | undefined;

/**
 * Run `fn` holding the cross-tab pull lock (a Web Lock where the browser has them): two tabs pulling at once read
 * the same cursor, fetch the same pages and save each other's cursor back over their own.
 */
function withPullLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  if (locks?.request) return locks.request('orbit-sync-pull', fn) as Promise<T>;
  return fn();
}

/**
 * A message the student wrote in this browser, after the server's copy of it changed. The row here keeps everything
 * it knows (the card it answers, the chat, the words as drafted); from the server it learns only how the send ended:
 * that it went (an answer this browser never heard, or a retry a minute later), or that a send still waiting there did
 * not go, with the reason in words.
 */
function ownDraftAfterServer(
  had: Record<string, unknown>,
  server: Record<string, unknown>,
): Record<string, unknown> {
  let mine = had;
  if (server.status === 'sent' && mine.status !== 'sent') {
    const { error: _e, sendAt: _s, ...rest } = mine;
    return { ...rest, status: 'sent', sentAt: server.sentAt ?? new Date().toISOString() };
  }
  // a LinkedIn message kept for after a request: the press's approval and the accept time come onto this row too
  // (core linkedin/afterAccept.ts), so it says whether it goes on its own and when
  if (mine.channel === 'linkedin' && (server.afterAccept !== undefined || server.acceptedAt !== undefined))
    mine = {
      ...mine,
      ...(server.afterAccept !== undefined ? { afterAccept: server.afterAccept } : {}),
      ...(server.acceptedAt !== undefined ? { acceptedAt: server.acceptedAt } : {}),
    };
  // a LinkedIn note kept for after a request is accepted, and ready once it is (sending/requests.ts on the server):
  // the mark comes onto the row the student sees, so it leaves To send while it waits and comes back with its reason
  // (a follow-up stopped from going on its own after the accept is a ready draft again the same way)
  const mark = server.error;
  if (
    (mark === DRAFT_AFTER_ACCEPT || mark === DRAFT_ACCEPTED) &&
    server.status === 'draft' &&
    (((mine.status === 'draft' || mine.status === 'failed') && mine.error !== mark) ||
      (mine.channel === 'linkedin' && mine.status === 'approved'))
  ) {
    const { sendAt: _s, ...rest } = mine;
    return { ...rest, status: 'draft', error: mark };
  }
  const email = mine.channel === 'gmail';
  // an email waits on the server for its undo window or its planned time (a LinkedIn message for the time Send to
  // many's one click paced it for): the row here says so, with the time it goes and the words it goes with, so Undo
  // and "sending at" read as they do for one the server wrote
  if ((email || mine.channel === 'linkedin') && server.status === 'approved' && mine.status !== 'sent') {
    const { error: _e, ...rest } = mine;
    const words = typeof server.bodyDraft === 'string' ? server.bodyDraft : mine.bodyFinal;
    return {
      ...rest,
      status: 'approved',
      sendAt: server.sendAt ?? mine.sendAt,
      // a time the student picked themselves (Schedule send), or none: only such a time goes on its own with pacing off
      pickedTime: server.pickedTime === true ? true : undefined,
      approvedAt: mine.approvedAt ?? new Date().toISOString(),
      ...(typeof words === 'string' ? { bodyFinal: words } : {}),
      ...(typeof server.subject === 'string' ? { subject: server.subject } : {}),
    };
  }
  // approved: the server was to try again in a minute. sending: its answer to the tap never arrived here.
  const waiting = mine.status === 'approved' || mine.status === 'sending';
  if (waiting && ['failed', 'cancelled', 'discarded', 'draft'].includes(String(server.status))) {
    const { sendAt: _s, error: _e, ...rest } = mine;
    const code = (server.error ?? server.cancelReason) as string | undefined;
    // the student stopped it themselves: a draft again, with nothing to explain
    if (server.status === 'cancelled' && (!code || code === 'user')) return { ...rest, status: 'draft' };
    return { ...rest, status: 'failed', error: email ? emailSendError(code) : linkedinSendError(code) };
  }
  return mine;
}

/**
 * A draft a route just changed (an answer filled in, an approval, a reply drafted), written into this browser at once:
 * the chat's draft tools and the Drafts page read Dexie, and the next pull may be minutes away. Never fails the action.
 */
export async function keepServerDraft(draft: unknown, userId: string): Promise<void> {
  if (!draft || typeof draft !== 'object') return;
  await writeFromServer('drafts', [draft as Record<string, unknown>], userId).catch(() => 0);
}

/**
 * Pull every page of changes since the stored cursor. One pull at a time, in this tab and across tabs. `given`: the first
 * page, when the status brought it along; used only while it still carries on from the cursor here.
 */
export function pullNow(
  userId: string,
  opts: { signal?: AbortSignal; given?: GivenPage } = {},
): Promise<PullOutcome> {
  pulling ??= withPullLock(async () => {
    // what this browser alone held goes up once, before anything comes down over it
    await queueEarlierRows(userId).catch((e) => console.warn('[orbit sync] earlier rows', e));
    // local edits go up first, so the rows that come down already carry them
    await pushOutbox().catch(() => undefined);
    await openCursorToOwnRows();
    // a page read before one of them went up may still hold that row as it was
    let given = opts.given?.pushes === pushes ? opts.given : undefined;
    // the cursor belongs to the account it was saved for: one saved for another account (or before cursors said whose
    // they were) is dropped, so this account's pull starts from the beginning and nothing older than it is skipped
    const owner = (await db.kv.get(CURSOR_OWNER_KEY))?.value;
    if (owner !== userId) {
      await db.kv.delete(CURSOR_KEY);
      await db.kv.put({ key: CURSOR_OWNER_KEY, value: userId });
    }
    let changed = 0;
    let pages = 0;
    let more = true;
    let again = false;
    const tables = new Set<string>();
    for (; pages < MAX_PAGES && more; ) {
      const cursor = (await db.kv.get(CURSOR_KEY))?.value as string | undefined;
      const page = given?.from === cursor ? given?.page : undefined;
      given = undefined;
      const r = page
        ? { ok: true as const, value: page }
        : await callApi('/sync/pull', { cursor, limit: PULL_LIMIT }, { signal: opts.signal });
      if (!r.ok) return { ok: false, changed, pages, tables: [...tables], message: r.message };
      pages++;
      const { changes, deleted, hasMore } = r.value;
      // what is still queued (the push failed, or an edit since): the server's copy of those rows waits
      await flushQueue();
      const pending = new Set((await db.outbox.toCollection().primaryKeys()) as string[]);
      for (const { table } of PULL_TARGETS) {
        const n = await writeFromServer(
          table,
          changes?.[table] ?? [],
          userId,
          deleted?.[table] ?? [],
          pending,
        );
        if (n) {
          changed += n;
          tables.add(table);
        }
      }
      await db.kv.bulkPut([
        { key: CURSOR_KEY, value: r.value.cursor },
        { key: OWN_CURSOR_KEY, value: r.value.cursor },
      ]);
      more = !!hasMore;
      again = !!r.value.again;
      // a warm-up Orbit runs moved (a step ran, it finished or stopped), or its chat arrived: the chat's plan follows
      if (!more && (tables.has('warmups') || tables.has('chats')))
        await mirrorWarmUpRuns(userId).catch((e) => console.warn('[orbit sync] warm-ups', e));
    }
    return { ok: true, changed, pages, tables: [...tables], more, ...(again ? { again } : {}) };
  }).finally(() => {
    pulling = undefined;
  });
  return pulling;
}

/** The cursor as this version of Orbit last saved it (openCursorToOwnRows). */
const OWN_CURSOR_KEY = 'serverSync.ownCursor';

/**
 * A version of Orbit from before the student's own records came down (a browser that has just been updated, or a tab
 * still open on the old one) read past them: its cursor says they were seen, and they never came again. Their places are
 * taken out of a cursor this version did not save, so they are read from the start.
 */
async function openCursorToOwnRows(): Promise<void> {
  const [cursor, ours] = await db.kv.bulkGet([CURSOR_KEY, OWN_CURSOR_KEY]);
  const text = cursor?.value;
  if (typeof text !== 'string' || !text || ours?.value === text) return;
  let opened: string;
  try {
    const at = JSON.parse(atob(text.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    const marks = at._marks as Record<string, string> | undefined;
    for (const { table } of OWN_TARGETS) {
      delete at[table];
      if (marks) delete marks[table];
    }
    opened = btoa(JSON.stringify(at)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    // not a cursor this version can read: the server takes it or refuses it, as before
    return;
  }
  await db.kv.put({ key: CURSOR_KEY, value: opened });
}

/**
 * Forget the cursor (sign-out, a different account): the next pull starts from the beginning. The aliases are kept:
 * the rows this browser made are still here under their own ids, and the pull that starts over must land on them.
 */
export async function resetSyncState(): Promise<void> {
  forgetMadeHere();
  await db.kv.bulkDelete([CURSOR_KEY, CURSOR_OWNER_KEY, REPAIRS_KEY, PULLED_KEY]);
  // a change to the student's own records says whose it is: it waits for them to be back (dueNow), and is not lost
  await db.outbox.filter((e) => !e.userId).delete();
}

/**
 * Heal rows that are in this browser twice: once as the row it made (`c_<uuid>`) and once as the server's copy of
 * that same row (`<uuid>`), from a pull made after the alias map was forgotten. The row made here stays (everything
 * else in this browser points at it), takes what the server's copy says unless an edit is still waiting to go up,
 * and the copy goes. References to the copy are moved to the row. Nothing is sent to the server and nothing there
 * changes. Returns how many doubles were healed.
 */
export async function repairDoubledRows(): Promise<number> {
  const pairs: [string, string][] = [];
  const waiting = new Set((await db.outbox.toCollection().primaryKeys()).map(String));
  for (const { table, dexie } of PULL_TARGETS) {
    const t = dexieTable(dexie);
    const keys = (await t.toCollection().primaryKeys()).map(String);
    const bare = new Map(keys.filter((k) => UUID.test(k)).map((k) => [k.toLowerCase(), k]));
    const found: [string, string][] = [];
    for (const k of keys) {
      const m = PREFIXED.exec(k);
      const server = m ? bare.get(m[1]!.toLowerCase()) : undefined;
      if (server) found.push([server, k]);
    }
    if (!found.length) continue;
    await db.transaction('rw', t, async (tx) => {
      serverTx.add(tx);
      for (const [server, local] of found) {
        const [theirs, mine] = await Promise.all([t.get(server), t.get(local)]);
        if (!theirs) continue;
        const merged =
          mine && waiting.has(`${table}:${local}`)
            ? mine
            : dexie === 'outbound' && mine
              ? ownDraftAfterServer(mine, { ...theirs, id: local })
              : { ...(mine ?? {}), ...theirs, id: local };
        await t.put(merged);
        await t.delete(server);
      }
    });
    pairs.push(...found);
  }
  if (!pairs.length) return 0;
  await rememberAliases(pairs);
  forgetMadeHere();
  // whatever pointed at a copy points at the row
  const map = Object.fromEntries(pairs);
  const points = (r: Record<string, unknown>) =>
    REF_FIELDS.some((f) => typeof r[f] === 'string' && map[r[f] as string]) ||
    (Array.isArray(r.personIds) && r.personIds.some((p) => typeof p === 'string' && map[p]));
  const names = new Set([...PULL_TARGETS.map((x) => x.dexie), ...OUTBOX_SOURCES.map((x) => x.dexie)]);
  for (const dexie of names) {
    const t = dexieTable(dexie);
    await db
      .transaction('rw', t, async (tx) => {
        serverTx.add(tx);
        await t.filter(points).modify((r) => {
          for (const f of REF_FIELDS) {
            const v = r[f];
            if (typeof v === 'string' && map[v]) r[f] = map[v];
          }
          if (Array.isArray(r.personIds))
            r.personIds = r.personIds.map((p: unknown) => (typeof p === 'string' && map[p]) || p);
        });
      })
      .catch((e) => console.warn('[orbit sync] repair refs', dexie, e));
  }
  return pairs.length;
}

// ---- push ---------------------------------------------------------------------------------------------------------

/**
 * Which Dexie tables feed the outbox, and the orbit table each goes to. `key` names the field that holds the id the
 * change goes up under: a closeness rating goes up as its person, a resume line as its resume (the whole upload is
 * sent again with the line as edited; `owned: false` because a line carries no user id, so the upload's own row is
 * checked when it is built).
 */
const OUTBOX_SOURCES: { dexie: string; table: string; key?: 'personId' | 'resumeId'; owned?: false }[] = [
  { dexie: 'chats', table: 'chats' },
  { dexie: 'stageEvents', table: 'stage_events' },
  { dexie: 'notes', table: 'notes' },
  { dexie: 'people', table: 'people' },
  { dexie: 'outbound', table: 'drafts' },
  { dexie: 'tieLabels', table: 'tie_labels', key: 'personId' },
  { dexie: 'resumes', table: 'uploads' },
  { dexie: 'resumeFacets', table: 'uploads', key: 'resumeId', owned: false },
  // plan 29 §B2.4: each edit the student made before a send, for the server's distillation
  { dexie: 'draftEdits', table: 'draft_edits' },
  // a next action put away from the suggestion strip, and its Undo (deletedAt)
  { dexie: 'actionDismissals', table: 'action_dismissals' },
  // a Profile page mark, and taking one back (deletedAt)
  { dexie: 'profileMarks', table: 'profile_marks' },
  // what used to stay in the browser it was made in (engine/ownRows.ts)
  ...OWN_TARGETS,
];

/** Whether a write to this row should go to the server: account mode, signed in, and the student's own row. */
function outboxWanted(row: { userId?: unknown } | undefined, owned = true): boolean {
  if (!isAccountMode() || !isSignedIn()) return false;
  const me = accountUser()?.id;
  if (!me || !row) return false;
  return !owned || row.userId === me;
}

type Queued = Pick<OutboxRow, 'table' | 'id' | 'op'> & Noted;
let queued = new Map<string, Queued>();
let queueTimer: ReturnType<typeof setTimeout> | undefined;
/** the writes to the outbox table, one after another, so a flush waits for one the timer already started */
let persisting: Promise<void> = Promise.resolve();

function persistSoon(): Promise<void> {
  persisting = persisting.then(persistQueued, persistQueued);
  return persisting;
}

/** Note a change for the outbox; written to the `outbox` table just after the transaction that made it. */
export function queueChange(table: string, id: string, op: OutboxRow['op'] = 'upsert', noted?: Noted): void {
  const key = `${table}:${id}`;
  queued.set(key, { table, id, op, ...(noted ? mergeNoted(queued.get(key), { ...noted, op }) : {}) });
  queueTimer ??= setTimeout(() => {
    queueTimer = undefined;
    void persistSoon();
  }, 0);
}

/** the changes being written to the outbox at this moment */
let writing = new Map<string, Queued>();
const isQueued = (key: string) => queued.has(key) || writing.has(key);

async function persistQueued(): Promise<void> {
  const batch = queued;
  if (!batch.size) return;
  queued = new Map();
  writing = batch;
  await writeQueued(batch).finally(() => {
    writing = new Map();
  });
}

async function writeQueued(batch: Map<string, Queued>): Promise<void> {
  const now = new Date().toISOString();
  await Dexie.ignoreTransaction(async () => {
    const existing = await db.outbox.bulkGet([...batch.keys()]);
    await db.outbox.bulkPut(
      [...batch.entries()].map(([key, c], i) => ({
        key,
        ...c,
        ...(isOwn(c.table) ? mergeNoted(existing[i], c) : {}),
        attempts: 0,
        createdAt: existing[i]?.createdAt ?? now,
        updatedAt: now,
      })),
    );
  });
}

/** Resolves when every queued change has reached the outbox table. */
export async function flushQueue(): Promise<void> {
  if (queueTimer) {
    clearTimeout(queueTimer);
    queueTimer = undefined;
  }
  await persistSoon();
}

let hooksInstalled = false;
/** how many times this tab has sent edits up (GivenPage) */
let pushes = 0;

/** Watch the student's tables for changes to send up. Installed once; does nothing outside account mode. */
export function installOutboxHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  for (const src of OUTBOX_SOURCES) {
    const t = dexieTable(src.dexie);
    const idOf = (obj: Record<string, unknown>, key: unknown) =>
      String(src.key ? (obj[src.key] ?? key) : (obj.id ?? key));
    // a resume line changed or removed: its upload goes up again, never deleted for one line
    const delOp: OutboxRow['op'] = src.dexie === 'resumeFacets' ? 'upsert' : 'delete';
    /** beside the change itself, for the student's own records; false when it is nothing to send */
    const note = (how: Parameters<typeof noteOf>[1], obj: Record<string, unknown>, mods?: object) => {
      if (!isOwn(src.table)) return undefined;
      const noted = noteOf(src.table, how, obj, mods);
      return noted ? { ...noted, userId: accountUser()?.id } : false;
    };
    t.hook('creating', function (key, obj, trans) {
      if (fromServer(trans) || !outboxWanted(obj, src.owned ?? true)) return;
      const noted = note('creating', obj);
      if (noted !== false) this.onsuccess = () => queueChange(src.table, idOf(obj, key), 'upsert', noted);
    });
    t.hook('updating', function (mods, key, obj, trans) {
      if (fromServer(trans) || !outboxWanted(obj, src.owned ?? true)) return;
      const noted = note('updating', obj, mods);
      if (noted !== false) this.onsuccess = () => queueChange(src.table, idOf(obj, key), 'upsert', noted);
    });
    t.hook('deleting', function (key, obj, trans) {
      if (fromServer(trans) || !outboxWanted(obj, src.owned ?? true)) return;
      const noted = note('deleting', obj);
      if (noted !== false) this.onsuccess = () => queueChange(src.table, idOf(obj, key), delOp, noted);
    });
  }
}

/** Queue a memory's deletion (the memory itself lives only on the server). */
export function queueMemoryDelete(memoryId: string): void {
  queueChange('memories', memoryId, 'delete');
}

const ACTORS = new Set(['user', 'agent', 'system']);

function pick<T extends Record<string, unknown>>(row: T, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in row) out[k] = row[k] === undefined ? null : row[k];
  return out;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What the student typed about someone they added, in the server's field names; values it would refuse are left out. */
function typedPersonFields(p: Person): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, v: string | undefined, max: number) => {
    const t = v?.trim();
    if (t && t.length <= max) out[key] = t;
  };
  put('firstName', p.firstName, 100);
  put('lastName', p.lastName, 100);
  if (p.primaryEmail && EMAIL.test(p.primaryEmail.trim())) put('primaryEmail', p.primaryEmail, 320);
  put('title', p.currentTitle, 300);
  put('orgRaw', p.currentOrganizationRaw, 300);
  put('linkedinUrl', p.linkedinUrl, 500);
  put('location', p.location, 200);
  return out;
}

export const UPLOAD_TEXT_MAX = 500_000;
export const UPLOAD_PARSED_MAX = 200_000;

/**
 * The facets read from a resume, as the upload's `parsed`, in the server's field names (`org`, which its drafting
 * reads); lines the student unticked are left out, since they must never describe the student. The longest lists are
 * cut to stay under the limit.
 */
export function parsedResume(r: Resume, facets: ResumeFacet[]): Record<string, unknown> | null {
  let kept = facets
    .filter((f) => !f.excluded)
    .map(({ resumeId: _r, organizationName, excluded: _e, ...f }) => ({
      ...f,
      ...(organizationName ? { org: organizationName } : {}),
    }));
  for (;;) {
    const parsed = { parseSource: r.parseSource ?? null, parsedAt: r.parsedAt ?? null, facets: kept };
    if (JSON.stringify(parsed).length <= UPLOAD_PARSED_MAX) return parsed;
    if (!kept.length) return null;
    kept = kept.slice(0, Math.floor(kept.length / 2));
  }
}

/**
 * The change for one outbox entry, built from the row as it is now; undefined when it cannot go to the server (a
 * row the server does not keep, a reference to someone only this browser knows) or when nothing is left to send.
 */
async function buildChange(entry: OutboxRow, pairs: [string, string][]): Promise<PushChange | undefined> {
  const sid = serverIdOf(entry.id);
  if (!sid) return undefined;
  if (sid !== entry.id) pairs.push([sid, entry.id]);
  const ref = (id: string | undefined | null) => (id ? (serverIdOf(id) ?? null) : null);
  if (entry.op === 'delete') {
    // the server deletes notes, uploads, closeness ratings and memories; a chat or a person is never deleted here
    if (!['notes', 'uploads', 'tie_labels', 'memories'].includes(entry.table)) return undefined;
    return { table: entry.table, op: 'delete', id: sid };
  }
  const at = new Date().toISOString();
  switch (entry.table) {
    case 'chats': {
      const c = (await db.chats.get(entry.id)) as CoffeeChat | undefined;
      if (!c) return undefined;
      const r = chatToRow(c);
      const personId = ref(r.person_id);
      if (!personId) return undefined;
      return {
        table: 'chats',
        op: 'upsert',
        id: sid,
        row: {
          personId,
          goalId: ref(r.goal_id),
          orgId: ref(r.org_id),
          stage: r.stage,
          stageEnteredAt: r.stage_entered_at,
          data: r.data,
          archivedAt: r.archived_at,
        },
      };
    }
    case 'stage_events': {
      const e = (await db.stageEvents.get(entry.id)) as StageEvent | undefined;
      if (!e) return undefined;
      const r = stageEventToRow(e, at);
      const chatId = ref(r.chat_id);
      if (!chatId) return undefined;
      const actor = String(r.actor ?? 'user');
      return {
        table: 'stage_events',
        op: 'upsert',
        id: sid,
        row: {
          chatId,
          fromStage: r.from_stage,
          toStage: r.to_stage,
          status: r.status,
          actor: ACTORS.has(actor) ? actor : actor.startsWith('user') ? 'user' : 'system',
          reason: r.reason,
          evidence: r.evidence,
          confidence: r.confidence,
          decidedAt: r.decided_at,
        },
      };
    }
    case 'notes': {
      const n = (await db.notes.get(entry.id)) as MeetingNote | undefined;
      if (!n) return undefined;
      const r = noteToRow(n, at);
      return {
        table: 'notes',
        op: 'upsert',
        id: sid,
        row: {
          personIds: (r.person_ids ?? []).map((p) => serverIdOf(p)).filter((p): p is string => !!p),
          chatId: ref(r.chat_id),
          source: r.source,
          title: r.title,
          occurredAt: r.occurred_at,
          rawText: r.raw_text,
          extraction: r.extraction,
        },
      };
    }
    case 'people': {
      const p = (await db.people.get(entry.id)) as Person | undefined;
      if (!p) return undefined;
      // the hand-edited fields; everything else about a person the server knows is derived there
      const row = pick(p as unknown as Record<string, unknown>, [
        'displayName',
        'notes',
        'tags',
        'relationshipType',
        'hiddenAt',
        'doNotContact',
        // plan 29 §A1: hidden from friends
        'private',
        // the student's "Not a cold pitch" or "This is a cold pitch" (core text/coldPitch.ts)
        'coldPitch',
        // the student's "I've talked to them" (plan 48, engine/contact.ts)
        'contactMark',
      ]);
      // a photo this browser fetched (an expired LinkedIn link renewed, a missing one found) goes up while it works,
      // so the next pull, and every other device, shows it instead of initials
      // any other link is left out here, so the server is never asked to refuse it
      if (pushablePhoto(p.photoUrl)) row.photoUrl = p.photoUrl;
      // someone added in this browser: the server creates them from what was typed (and ignores these afterwards)
      if (sid !== entry.id) Object.assign(row, { displayName: p.displayName }, typedPersonFields(p));
      return { table: 'people', op: 'upsert', id: sid, row };
    }
    case 'uploads': {
      const r = (await db.resumes.get(entry.id)) as Resume | undefined;
      // a resume line's change names its upload: only the student's own goes up
      if (!r || r.userId !== accountUser()?.id) return undefined;
      const facets = await db.resumeFacets.where('resumeId').equals(entry.id).toArray();
      return {
        table: 'uploads',
        op: 'upsert',
        id: sid,
        row: {
          kind: 'resume',
          filename: r.filename?.slice(0, 300) || null,
          text: r.text.slice(0, UPLOAD_TEXT_MAX),
          parsed: parsedResume(r, facets),
          isCurrent: r.isCurrent,
        },
      };
    }
    case 'drafts': {
      if (sid !== entry.id) return undefined;
      const d = (await db.outbound.get(entry.id)) as OutboundMessage | undefined;
      if (!d) return undefined;
      if (d.status === 'cancelled')
        return {
          table: 'drafts',
          op: 'upsert',
          id: sid,
          row: { status: 'discarded', ...(d.discardReason ? { discardReason: d.discardReason } : {}) },
        };
      if (d.status !== 'draft') return undefined;
      return {
        table: 'drafts',
        op: 'upsert',
        id: sid,
        row: {
          body: d.bodyFinal ?? d.bodyDraft,
          subject: d.subject ?? null,
          // only from a browser where the star was set or taken off, so an edit elsewhere never clears one it has not seen
          ...('starredAt' in d ? { starredAt: d.starredAt ?? null } : {}),
        },
      };
    }
    case 'draft_edits': {
      const e = (await db.draftEdits.get(entry.id)) as DraftEdit | undefined;
      if (!e) return undefined;
      return {
        table: 'draft_edits',
        op: 'upsert',
        id: sid,
        row: {
          draftId: ref(e.draftId),
          kind: e.kind,
          replyClass: e.replyClass ?? null,
          before: e.before.slice(0, 20_000),
          after: e.after.slice(0, 20_000),
          distance: e.distance,
          createdAt: e.createdAt,
          ...(e.personId && serverIdOf(e.personId) ? { personId: serverIdOf(e.personId) } : {}),
          ...(e.channel ? { channel: e.channel } : {}),
          ...(e.stage ? { stage: e.stage, move: e.move ?? null, basis: e.basis ?? null } : {}),
        },
      };
    }
    case 'tie_labels': {
      const l = (await db.tieLabels.get(entry.id)) as TieLabelRow | undefined;
      if (!l || !isUuid(entry.id)) return undefined;
      return { table: 'tie_labels', op: 'upsert', id: sid, row: { closeness: l.closeness } };
    }
    case 'action_dismissals': {
      const d = (await db.actionDismissals.get(entry.id)) as ActionDismissalRow | undefined;
      if (!d) return undefined;
      return {
        table: 'action_dismissals',
        op: 'upsert',
        id: sid,
        row: {
          actionKey: d.actionKey,
          kind: d.kind,
          // a person only this browser knows (the demo's ids) is left off; the dismissal still holds by its key
          personId: ref(d.personId),
          dismissedAt: d.dismissedAt,
          deletedAt: d.deletedAt ?? null,
        },
      };
    }
    case 'profile_marks': {
      const m = await db.profileMarks.get(entry.id);
      if (!m) return undefined;
      return {
        table: 'profile_marks',
        op: 'upsert',
        id: sid,
        row: {
          markKey: m.markKey,
          kind: m.kind,
          tier: m.tier ?? null,
          rank: m.rank ?? null,
          at: m.at,
          deletedAt: m.deletedAt ?? null,
        },
      };
    }
    default:
      return undefined;
  }
}

/**
 * Refusals the server will repeat however often the change is sent. Anything else is tried again: five times at the
 * push timer's pace, then at long intervals. Nothing the student changed is dropped without a word: a refused or
 * failing change stays in the outbox, flagged, and the app says what was not saved (components/sync/UnsavedNotice).
 */
const PERMANENT = new Set(['invalid', 'not_allowed', 'not_found', 'conflict']);
const MAX_ATTEMPTS = 5;
const PUSH_BATCH = 500;
/** after the fifth failure: 5 minutes, then double each time, never more than 6 hours */
export const STUCK_RETRY_MS = 5 * 60_000;
const STUCK_RETRY_MAX_MS = 6 * 3_600_000;

export function stuckRetryDelay(attempts: number): number {
  return Math.min(STUCK_RETRY_MS * 2 ** Math.max(0, attempts - MAX_ATTEMPTS), STUCK_RETRY_MAX_MS);
}

/**
 * A message taken back (Cancel, Undo) is a draft here, while the server keeps it as stopped, or as waiting until it has
 * heard, and takes no edits to it. Its words stay in this browser and go up with the approval when it is sent again.
 */
async function stoppedDraft(entry: OutboxRow, e: { code: string; message: string }): Promise<boolean> {
  if (entry.table !== 'drafts' || e.code !== 'conflict') return false;
  if (!/already (cancelled|approved|scheduled)/.test(e.message)) return false;
  return (await db.outbound.get(entry.id))?.status === 'draft';
}

/** Bookkeeping the student never sees or misses: a refusal of one of these is dropped, not reported. */
const QUIET = new Set(['draft_edits', ...QUIET_TABLES]);
/**
 * A conversation is quiet too, but it is the student's own words: one the server refused stays queued, still with
 * nothing said of it, and every new build sends it again (autoRetryStuck). Let go, it would live in this browser alone
 * and be gone for good the day the browser is cleared.
 */
const CHAT_TABLES = new Set(['chat_conversations', 'chat_messages', 'chat_actions']);
const letGo = (e: Pick<OutboxRow, 'table'>) => QUIET.has(e.table) && !CHAT_TABLES.has(e.table);

/**
 * The server does not hold a row this change points at (a chat's person, a stage change's chat): `missing_ref`, or
 * from a server before that code, a `not_found` that says "a referenced ...". Never a refusal for good: the row it
 * points at goes up from this browser, and the change after it.
 */
export function isMissingRef(err: { code?: string; message?: string } | undefined): boolean {
  if (!err) return false;
  return (
    err.code === 'missing_ref' || (err.code === 'not_found' && /^a referenced\b/.test(err.message ?? ''))
  );
}

/** The orbit tables a reference can be healed from, and the Dexie table that holds their rows here. */
const REF_SOURCE: Record<string, string> = { people: 'people', chats: 'chats' };

/** What a change points at that the server must hold first, as [orbit table, local id], from the row as it is now. */
async function refsOf(e: Pick<OutboxRow, 'table' | 'id' | 'op'>): Promise<[string, string][]> {
  if (e.op !== 'upsert') return [];
  switch (e.table) {
    case 'chats': {
      const c = await db.chats.get(e.id);
      return c?.personId ? [['people', c.personId]] : [];
    }
    case 'stage_events': {
      const se = await db.stageEvents.get(e.id);
      return se?.chatId ? [['chats', se.chatId]] : [];
    }
    case 'notes': {
      const n = await db.notes.get(e.id);
      const out: [string, string][] = (n?.personIds ?? []).map((p) => ['people', p]);
      if (n?.chatId) out.push(['chats', n.chatId]);
      return out;
    }
    // a closeness rating is keyed by its person
    case 'tie_labels':
      return [['people', e.id]];
    case 'action_dismissals': {
      const d = await db.actionDismissals.get(e.id);
      return d?.personId ? [['people', d.personId]] : [];
    }
    case 'action_items':
    case 'suggestions': {
      const r = await (e.table === 'suggestions' ? db.suggestions : db.actionItems).get(e.id);
      const out: [string, string][] = [];
      if (r?.personId) out.push(['people', r.personId]);
      if (r?.chatId) out.push(['chats', r.chatId]);
      return out;
    }
    default:
      return [];
  }
}

/** The row is in this browser, and it is the signed-in student's own. */
async function existsHere(table: string, id: string): Promise<boolean> {
  const dexie = REF_SOURCE[table];
  const row = dexie ? await dexieTable(dexie).get(id) : undefined;
  return !!row && row.userId === accountUser()?.id;
}

/**
 * Before a push: the rows the batch's changes point at that the server may not have, to go in the same push. A row
 * the server sent (its id is the server's own) is there; one made in this browser went up before when its id is in
 * the alias map and nothing of it is queued. Anything else that is still here (never queued, or queued and waiting)
 * goes now, so a chat never reaches the server before its person. A row refused for good waits for its own retry.
 */
async function parentsToSend(entries: OutboxRow[]): Promise<OutboxRow[]> {
  const have = new Set(entries.map((e) => e.key));
  const map = await aliases();
  const out: OutboxRow[] = [];
  let look = entries;
  // a stage change's chat, then that chat's person
  for (let round = 0; round < 2 && look.length; round++) {
    const next: OutboxRow[] = [];
    for (const e of look)
      for (const [table, id] of await refsOf(e)) {
        const key = `${table}:${id}`;
        if (have.has(key)) continue;
        have.add(key);
        const sid = serverIdOf(id);
        if (!sid || sid === id || !REF_SOURCE[table]) continue;
        const queued = await db.outbox.get(key);
        if (queued?.stuck === 'rejected') continue;
        if (!queued && map[sid] === id) continue;
        if (!(await existsHere(table, id))) continue;
        if (queued) next.push(queued);
        else {
          const at = new Date().toISOString();
          const row: OutboxRow = { key, table, id, op: 'upsert', attempts: 0, createdAt: at, updatedAt: at };
          await db.outbox.put(row);
          next.push(row);
        }
      }
    out.push(...next);
    look = next;
  }
  return out;
}

/**
 * After a `missing_ref`: queue the row the change points at from this browser, when it is here and not queued
 * already, so the next push sends it first (PUSH_ORDER) and the change after it. Returns how many were queued.
 */
async function queueMissingRefs(e: OutboxRow, message: string | undefined): Promise<number> {
  const named = /^a referenced (\w+) row/.exec(message ?? '')?.[1];
  let n = 0;
  for (const [table, id] of await refsOf(e)) {
    if (named && named !== table) continue;
    if (await db.outbox.get(`${table}:${id}`)) continue;
    if (!(await existsHere(table, id))) continue;
    queueChange(table, id);
    n++;
  }
  return n;
}

/** table+code pairs reported this session: each is reported once */
const reportedStuck = new Set<string>();

/**
 * A change became stuck: one report to Orbit's server (errorReport.ts, scrubbed again there), so the owner can read
 * in the function logs why changes fail. It says the table, the operation, the code and the server's words, never an
 * id, a name or what the row holds; quoted values are left out. Once per table and code in a session.
 */
function reportStuck(
  e: Pick<OutboxRow, 'table' | 'op'>,
  code: string | undefined,
  message: string | undefined,
) {
  const c = code || 'unknown';
  const key = `${e.table}:${c}`;
  if (reportedStuck.has(key)) return;
  reportedStuck.add(key);
  const words = (message ?? '').replace(/(["'`]).*?\1/g, '[value]').slice(0, 200);
  reportError({ name: 'sync_stuck', message: `${e.table} ${e.op} ${c}: ${words}`.trim() });
}

export interface PushOutcome {
  ok: boolean;
  sent: number;
  failed: number;
  /** changes with nothing to send (the row is gone, or not the server's kind) */
  dropped: number;
  /** changes the server refused for good: kept in the outbox, flagged, for the student to retry or discard */
  rejected?: number;
  message?: string;
}

let pushing: Promise<PushOutcome> | undefined;
/** how many changes go in one request: halved when the server refuses a whole request, back to full when one works */
let batchLimit = PUSH_BATCH;

/** Whether a queued change is due: one the server refused waits for the student, a failing one for its next time. */
function due(e: OutboxRow, now: number): boolean {
  if (e.stuck === 'rejected') return false;
  if ((absentUntil.get(e.table) ?? 0) > now) return false;
  return !e.nextAttemptAt || Date.parse(e.nextAttemptAt) <= now;
}

/**
 * Tables a server from before them said it does not know (the web app is out a little before the functions), and until
 * when they are left alone: their changes wait in the outbox, with no try counted and nothing said to the student.
 */
const absentUntil = new Map<string, number>();
const ABSENT_FOR_MS = 10 * 60_000;

function notThereYet(table: string, err: { code?: string; message?: string } | undefined): boolean {
  return (
    isOwn(table) && err?.code === 'not_allowed' && /cannot be changed from the app/.test(err.message ?? '')
  );
}

/** The change is the signed-in student's, not one left by someone else who used this browser. */
const mine = (e: OutboxRow) => !e.userId || e.userId === accountUser()?.id;

/** A push's size: the server takes 5 MB. */
const PUSH_BYTES = 4_000_000;
/** Requests one push makes when a later step waited for an earlier one (ownRows OwnTable.step), or not all fitted. */
const PUSH_ROUNDS = 6;

/** What goes in the next request: everything due, the long and many (conversations) only in the room that is left. */
async function dueNow(clock: number, stuck: (e: OutboxRow) => boolean) {
  const all = db.outbox.orderBy('createdAt').filter((e) => mine(e) && (stuck(e) || due(e, clock)));
  const first = await all
    .clone()
    .and((e) => !isBulk(e.table))
    .limit(batchLimit)
    .toArray();
  const room = batchLimit - first.length;
  const long =
    room > 0
      ? await all
          .and((e) => isBulk(e.table))
          .limit(room)
          .toArray()
      : [];
  const found = [...first, ...long];
  // a row that may be joined onto another device's goes first, and what names it after the answer
  const step = Math.min(
    ...found.filter((e) => isOwn(e.table) && (e.made || e.first)).map((e) => ownStep(e.table)),
  );
  const now = found.filter((e) => !isOwn(e.table) || ownStep(e.table) <= step);
  return { now, waits: now.length < found.length || (found.length === batchLimit && long.length > 0) };
}

/** An answered change to one of the student's own records: the row that stands comes back, maybe another device's. */
async function answered(
  entry: OutboxRow,
  change: PushChange,
  was: Record<string, unknown> | undefined,
  res: { row?: Record<string, unknown>; dropped?: string[] },
): Promise<void> {
  const userId = accountUser()?.id;
  if (!userId) return;
  if (res.row && entry.op === 'upsert') await takeAnswer(entry, change, res.row, was, userId, serverWrite);
  // the person or chat it names was not there: once it is, the change goes again and names it
  const left = res.dropped?.some((f) => f === 'personId' || f === 'chatId');
  const again = !!left && entry.attempts < MAX_ATTEMPTS;
  if (again) await queueMissingRefs(entry, undefined);
  await flushQueue();
  await db.transaction('rw', db.outbox, async () => {
    const now = await db.outbox.get(entry.key);
    if (!now) return;
    if (now.updatedAt !== entry.updatedAt) {
      // edited again meanwhile: only what changed since goes next (without `recent`, the row as it is, whole)
      if (now.op === 'upsert' && now.recent && !again)
        await db.outbox.update(entry.key, {
          ...NOT_NEW,
          fields: now.recent,
          from: now.recentFrom,
        });
    } else if (again) await db.outbox.update(entry.key, { attempts: entry.attempts + 1, ...NOT_NEW });
    else await db.outbox.delete(entry.key);
  });
}

/**
 * Send what the outbox holds through /sync/push. One push at a time. With `stuck`, the changes the server refused or
 * that kept failing go too, now, with their flags left on until the server answers: the student's Try again
 * (retryStuckChanges). A push already under way is waited for first, so Try again is never swallowed by it.
 */
export function pushOutbox(opts: { stuck?: boolean; only?: string[] } = {}): Promise<PushOutcome> {
  if (opts.stuck && pushing) return pushing.catch(() => undefined).then(() => pushOutbox(opts));
  // one tab at a time: two tabs' timers reading the same queue would each send the same change
  pushing ??= oneTabAtATime('orbit-sync-push', async (): Promise<PushOutcome> => {
    const out = await pushOnce(opts);
    // a plan waits for its company's answer, a long conversation for the room it needs: the rest goes right after
    for (let i = 1; i < PUSH_ROUNDS && out.waits && out.ok && out.sent; i++) {
      const next = await pushOnce({});
      out.sent += next.sent;
      out.failed += next.failed;
      out.dropped += next.dropped;
      if (next.rejected) out.rejected = (out.rejected ?? 0) + next.rejected;
      out.ok = next.ok;
      out.waits = next.waits && next.sent > 0;
      if (next.message) out.message = next.message;
    }
    const { waits: _w, ...rest } = out;
    return rest;
  }).finally(() => {
    pushing = undefined;
  });
  return pushing;
}

/** One request's worth. `waits`: there is more to send as soon as this is answered. */
async function pushOnce(opts: {
  stuck?: boolean;
  only?: string[];
}): Promise<PushOutcome & { waits?: boolean }> {
  await flushQueue();
  const clock = Date.now();
  // `only`: the stuck changes to send now are these (autoRetryStuck); without it, every stuck change
  const only = opts.only ? new Set(opts.only) : undefined;
  const { now: found, waits: later } = await dueNow(
    clock,
    (e) => !!opts.stuck && !!e.stuck && (!only || only.has(e.key)),
  );
  let waits = later;
  if (!found.length) return { ok: true, sent: 0, failed: 0, dropped: 0 };
  // what these changes point at, when the server may not have it yet, goes first in the same push
  const entries = [...(await parentsToSend(found)), ...found].slice(0, Math.max(1, batchLimit));
  const pairs: [string, string][] = [];
  const changes: { entry: OutboxRow; change: PushChange; was?: Record<string, unknown> }[] = [];
  const unsendable: string[] = [];
  const book = entries.some((e) => isOwn(e.table)) ? await idBook() : undefined;
  let bytes = 0;
  for (const entry of entries) {
    const own = book && isOwn(entry.table) ? await buildOwn(entry, book) : undefined;
    const change = isOwn(entry.table) ? own?.change : await buildChange(entry, pairs);
    if (!change) {
      unsendable.push(entry.key);
      continue;
    }
    if (isOwn(entry.table)) {
      bytes += new Blob([JSON.stringify(change)]).size;
      if (bytes > PUSH_BYTES && changes.length) {
        waits = true;
        break;
      }
    }
    changes.push({ entry, change, was: own?.was });
  }
  // what is changed from here on, while the request is out, is told apart from what is in it
  const isNew = (e: OutboxRow) => isOwn(e.table) && e.op === 'upsert' && !!(e.made || e.first);
  const marked = changes
    .map((c) => c.entry)
    .filter((e) => (isNew(e) ? !e.tried : e.recent || e.recentFrom))
    .map((e) => e.key);
  if (marked.length)
    await db.outbox
      .where('key')
      .anyOf(marked)
      .modify((e) => {
        delete e.recent;
        delete e.recentFrom;
        if (isNew(e)) e.tried = true;
      });
  if (unsendable.length) await db.outbox.bulkDelete(unsendable);
  if (!changes.length) return { ok: true, sent: 0, failed: 0, dropped: unsendable.length, waits };
  changes.sort((a, b) => PUSH_ORDER.indexOf(a.change.table) - PUSH_ORDER.indexOf(b.change.table));
  await rememberAliases(pairs);
  pushes++;
  const r = await callApi('/sync/push', { changes: changes.map((c) => c.change) });
  if (!r.ok) {
    // the server answered and refused the request as a whole (too big, or a shape it does not take): the next
    // push sends half as many, and a change refused on its own is the one at fault
    const refusedWhole =
      r.reason === 'error' && !!r.status && r.status >= 400 && r.status < 500 && r.status !== 409;
    if (refusedWhole && changes.length > 1) batchLimit = Math.max(1, Math.floor(changes.length / 2));
    else if (refusedWhole) {
      const { entry } = changes[0]!;
      const now = await db.outbox.get(entry.key);
      if (now && now.updatedAt === entry.updatedAt) {
        if (letGo(entry)) await db.outbox.delete(entry.key);
        else {
          await db.outbox.update(entry.key, {
            stuck: 'rejected',
            code: r.code ?? 'invalid',
            attempts: now.attempts + 1,
            lastError: r.message,
          });
          reportStuck(entry, r.code ?? 'invalid', r.message);
        }
      }
      batchLimit = PUSH_BATCH;
      return { ok: false, sent: 0, failed: 0, dropped: unsendable.length, rejected: 1, message: r.message };
    }
    // nothing went up; everything stays queued for the next try
    return { ok: false, sent: 0, failed: changes.length, dropped: unsendable.length, message: r.message };
  }
  batchLimit = PUSH_BATCH;
  // rows of these tables are on the server from now on, and may come back at once
  if (book) forgetMadeHere(OWN_TARGETS.map((t) => t.dexie));
  let sent = 0;
  let failed = 0;
  let rejected = 0;
  let dropped = unsendable.length;
  const results = r.value.results ?? [];
  for (let i = 0; i < changes.length; i++) {
    const { entry, change, was } = changes[i]!;
    const res = results[i];
    if (res?.error && notThereYet(entry.table, res.error)) {
      absentUntil.set(entry.table, Date.now() + ABSENT_FOR_MS);
      continue;
    }
    // a row edited again while this push was out stays queued: its newer version goes next time
    const now = await db.outbox.get(entry.key);
    const same = !!now && now.updatedAt === entry.updatedAt;
    if (res?.ok) {
      sent++;
      if (isOwn(entry.table)) await answered(entry, change, was, res);
      else if (same) await db.outbox.delete(entry.key);
    } else if (isMissingRef(res?.error)) {
      // what it points at is not on the server: that row is queued from here, and this change goes after it on the
      // next push, on the normal path (five tries, then long intervals). Never a refusal for good.
      failed++;
      await queueMissingRefs(entry, res?.error?.message);
      if (!same) continue;
      const attempts = now.attempts + 1;
      const stuck = attempts >= MAX_ATTEMPTS;
      await db.outbox.update(entry.key, {
        attempts,
        lastError: res?.error?.message,
        code: res?.error?.code,
        stuck: stuck ? 'failing' : undefined,
        nextAttemptAt: stuck ? new Date(Date.now() + stuckRetryDelay(attempts)).toISOString() : undefined,
      });
      if (stuck) reportStuck(entry, res?.error?.code, res?.error?.message);
    } else if (res?.error && PERMANENT.has(res.error.code)) {
      // already gone on the server, or bookkeeping: nothing of the student's is lost
      const nothingLost =
        (entry.op === 'delete' && res.error.code === 'not_found') ||
        letGo(entry) ||
        (await stoppedDraft(entry, res.error));
      if (nothingLost) {
        dropped++;
        if (same) await db.outbox.delete(entry.key);
        // it stays in this browser only: nothing for the student to do, something for us to see
        if (isOwn(entry.table) && entry.op === 'upsert')
          reportStuck(entry, res.error.code, res.error.message);
      } else {
        rejected++;
        if (same) {
          await db.outbox.update(entry.key, {
            stuck: 'rejected',
            code: res.error.code,
            attempts: now.attempts + 1,
            lastError: res.error.message,
            nextAttemptAt: undefined,
          });
          reportStuck(entry, res.error.code, res.error.message);
        }
      }
    } else {
      failed++;
      if (!same) continue;
      const attempts = now.attempts + 1;
      if (attempts >= MAX_ATTEMPTS || now.stuck === 'rejected')
        reportStuck(entry, res?.error?.code ?? 'failed', res?.error?.message);
      // five failures: kept, and tried again at long intervals instead of every few seconds. One the server had
      // refused that now fails for another reason stays listed, and the push timer takes it up again.
      await db.outbox.update(
        entry.key,
        attempts >= MAX_ATTEMPTS
          ? {
              attempts,
              lastError: res?.error?.message,
              code: res?.error?.code,
              stuck: 'failing',
              nextAttemptAt: new Date(Date.now() + stuckRetryDelay(attempts)).toISOString(),
            }
          : now.stuck === 'rejected'
            ? { attempts, lastError: res?.error?.message, code: res?.error?.code, stuck: 'failing' }
            : { attempts, lastError: res?.error?.message },
      );
    }
  }
  return { ok: failed === 0 && rejected === 0, sent, failed, dropped, rejected, waits };
}

// ---- changes that did not save ------------------------------------------------------------------------------------

/** The queued changes the server would not take: what the notice lists. */
export async function stuckChanges(): Promise<OutboxRow[]> {
  return db.outbox.filter((e) => !!e.stuck && mine(e) && !QUIET.has(e.table)).sortBy('createdAt');
}

/** One stuck change in plain words ("your note about Priya Shah"), from the row as it is in this browser. */
export async function describeChange(e: Pick<OutboxRow, 'table' | 'id' | 'op'>): Promise<string> {
  const nameOf = async (id: unknown) =>
    typeof id === 'string' ? ((await db.people.get(id))?.displayName ?? undefined) : undefined;
  const about = (what: string, link: string, name?: string) => (name ? `${what} ${link} ${name}` : what);
  switch (e.table) {
    case 'people':
      return e.op === 'delete' ? 'removing a person' : about('your edit', 'to', await nameOf(e.id));
    case 'chats': {
      const c = await db.chats.get(e.id);
      return about(e.op === 'delete' ? 'removing a chat' : 'a chat', 'with', await nameOf(c?.personId));
    }
    case 'stage_events': {
      const s = await db.stageEvents.get(e.id);
      const c = s ? await db.chats.get(s.chatId) : undefined;
      return about('a stage change', 'for', await nameOf(c?.personId));
    }
    case 'notes': {
      const n = await db.notes.get(e.id);
      return about(
        e.op === 'delete' ? 'removing a note' : 'a note',
        'about',
        await nameOf(n?.personIds?.[0]),
      );
    }
    case 'drafts': {
      const d = await db.outbound.get(e.id);
      return about('a draft', 'to', await nameOf(d?.personId));
    }
    case 'tie_labels':
      return about('how close you are', 'to', await nameOf(e.id));
    case 'action_dismissals': {
      const d = await db.actionDismissals.get(e.id);
      return about('a suggestion you put away', 'for', await nameOf(d?.personId));
    }
    case 'profile_marks':
      return 'a medal on your profile';
    case 'uploads':
      return 'your resume';
    case 'goals':
      return 'a goal';
    case 'memories':
      return 'forgetting a memory';
    case 'action_items': {
      const a = await db.actionItems.get(e.id);
      return about(
        e.op === 'delete' ? 'removing a reminder' : 'a reminder',
        'about',
        await nameOf(a?.personId),
      );
    }
    case 'target_companies': {
      if (e.op === 'delete') return 'taking a company off your list';
      return about('your notes', 'on', (await db.targetCompanies.get(e.id))?.nameRaw);
    }
    case 'send_batches':
      return e.op === 'delete' ? 'discarding a batch of messages' : 'a batch of messages';
    default:
      return 'a change';
  }
}

/**
 * Try the stuck changes again now. Their flags stay on while the push is out, so the line that lists them does not
 * go away and come back: a change leaves it only when the server took it (the outbox row is deleted then).
 */
export async function retryStuckChanges(): Promise<PushOutcome> {
  return pushOutbox({ stuck: true });
}

/**
 * Each build tries the stuck changes once by itself before they are left for the student: a change refused under an
 * older build (or before a fix on the server) is often taken now. Runs on app start, after the first pull that worked;
 * the build is noted on each row first, so a change refused again stays listed and is not tried in a loop. The next
 * build tries it once more. Returns undefined when nothing was stuck.
 */
export async function autoRetryStuck(build: string = buildId()): Promise<PushOutcome | undefined> {
  const rows = await db.outbox.filter((e) => !!e.stuck && mine(e) && e.autoRetryBuild !== build).toArray();
  if (!rows.length) return undefined;
  const keys = rows.map((e) => e.key);
  // a fresh start under this build: five tries again if it fails for now, and a missing row is healed first
  await db.outbox.where('key').anyOf(keys).modify({ autoRetryBuild: build, attempts: 0 });
  return pushOutbox({ stuck: true, only: keys });
}

/**
 * Give up on the stuck changes: they leave the outbox, and the next pull starts from the beginning so this browser
 * shows what the account holds for those rows again.
 */
export async function discardStuckChanges(): Promise<number> {
  const stuck = await stuckChanges();
  if (!stuck.length) return 0;
  await db.outbox.bulkDelete(stuck.map((e) => e.key));
  await db.kv.delete(CURSOR_KEY);
  if (syncUserId) void pullNow(syncUserId).catch(() => undefined);
  return stuck.length;
}

// ---- status ---------------------------------------------------------------------------------------------------------

let lastStatus: SyncStatus | undefined;
const statusListeners = new Set<(s: SyncStatus | undefined) => void>();

export function syncStatusNow(): SyncStatus | undefined {
  return lastStatus;
}

export function subscribeSyncStatus(fn: (s: SyncStatus | undefined) => void): () => void {
  statusListeners.add(fn);
  // listeners hear only changes, so a new one starts from the latest answer (one that came between its render and
  // this call would otherwise never reach it)
  fn(lastStatus);
  return () => {
    statusListeners.delete(fn);
  };
}

let lastStatusJson = '';
/** the user the loop runs for: their Google row in this browser is kept to what the server says */
let syncUserId: string | undefined;

/**
 * The browser's Google row follows the server's. For an Orbit account the server holds the Google connection, so its
 * status is the truth; the row this browser keeps is read by the activity line's problems and the chat's status, and
 * a "needs_reauth" left on it (seen: from a code error in an old sync) sat as "Google needs you to sign in again"
 * for days while Settings, which asks the server, showed Google connected with nothing to click. Returns whether
 * the row changed.
 */
export async function reconcileGoogleRow(userId: string, s: SyncStatus | undefined): Promise<boolean> {
  const server = googleStatus(s);
  if (!server) return false;
  const row = await db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === 'google')
    .first();
  if (!row) return false;
  const next =
    server.status === 'needs_reauth'
      ? {
          status: 'needs_reauth' as const,
          lastError: server.lastError ?? 'Google needs you to sign in again',
        }
      : server.status === 'active'
        ? { status: 'active' as const, lastError: undefined }
        : undefined;
  if (!next || (row.status === next.status && row.lastError === next.lastError)) return false;
  await db.integrations.update(row.id, next);
  return true;
}

function setStatus(s: SyncStatus | undefined, from: 'server' | 'tab' = 'server'): void {
  // an answer this tab got from the server is every tab's: the others take it without asking (engine/tabLeader.ts)
  if (from === 'server' && s) tellTabs({ t: 'status', status: s });
  if (syncUserId) {
    void reconcileGoogleRow(syncUserId, s).catch(() => undefined);
    if (s) void reconcileExtensionRow(syncUserId, s.integrations).catch(() => undefined);
  }
  // the same answer as last time changes nothing on screen
  const json = JSON.stringify(s ?? null);
  if (json === lastStatusJson) return;
  lastStatusJson = json;
  // LinkedIn moved: an answer about it from before (a look's, or the opening's) is out of date
  if (lastStatus?.marks && s?.marks && s.marks.linkedin !== lastStatus.marks.linkedin)
    forgetReads('linkedin');
  lastStatus = s;
  // what the server still has queued is shown by the setup chip (plan 40: components/sync/ReadinessChip), which
  // says it per step; the activity line keeps to what this browser is doing
  endActivity('server-jobs');
  for (const l of statusListeners) l(s);
}

/**
 * What this browser last pulled to its end: the status's pull key at that moment, with the cursor the pull left. While
 * the server still says that key and the cursor here is still that one, there is nothing to pull: opening Orbit again,
 * or another tab coming to the front, reads the status and stops there. Any pull that moves the cursor, a cursor
 * dropped to start over or another account's makes the pair stale, and the next look pulls as before.
 */
const PULLED_KEY = 'serverSync.pulled';

async function pulledFor(userId: string, key: string): Promise<boolean> {
  // only the server's own mark says "nothing changed": the counts an older server sends can stay the same through
  // an edit, so by them every opening pulls, as before
  if (!key.startsWith('m:')) return false;
  const [kept, cursor, owner, ours] = await db.kv.bulkGet([
    PULLED_KEY,
    CURSOR_KEY,
    CURSOR_OWNER_KEY,
    OWN_CURSOR_KEY,
  ]);
  const v = kept?.value as { key?: string; cursor?: string } | undefined;
  // read to its end by a version that did not know the student's own records (openCursorToOwnRows)
  if (ours?.value !== cursor?.value) return false;
  return !!cursor?.value && owner?.value === userId && v?.cursor === cursor.value && v?.key === key;
}

async function keepPulled(key: string): Promise<void> {
  const cursor = (await db.kv.get(CURSOR_KEY))?.value;
  if (typeof cursor === 'string' && cursor) await db.kv.put({ key: PULLED_KEY, value: { key, cursor } });
}

/** Whether this account's rows have been pulled into this browser at least once. */
export async function pulledOnce(userId: string): Promise<boolean> {
  const [cursor, owner] = await db.kv.bulkGet([CURSOR_KEY, CURSOR_OWNER_KEY]);
  return !!cursor?.value && owner?.value === userId;
}

/** The first page of a pull that came with the status, and what was true when it was asked for. */
interface GivenPage {
  /** the cursor it carries on from */
  from: string;
  /** how many times this tab had sent edits up */
  pushes: number;
  page: SyncPullResponse;
}

/**
 * What a status is asked with, so the changes it tells of come with it: where this browser's pull of this account
 * ended, and the key it was pulled to its end for. Nothing while hidden, or before the first pull.
 */
async function pullAsk(): Promise<{ pull?: PullAsk }> {
  if (typeof document !== 'undefined' && document.hidden) return {};
  const [cursor, owner, kept] = await db.kv.bulkGet([CURSOR_KEY, CURSOR_OWNER_KEY, PULLED_KEY]);
  const at = cursor?.value;
  if (typeof at !== 'string' || !at || !owner?.value || owner.value !== accountUser()?.id) return {};
  const v = kept?.value as { key?: string; cursor?: string } | undefined;
  const tag = String(++asks);
  askedWith.set(tag, { from: at, pushes });
  // the few asked last: an older page is not used
  for (const old of [...askedWith.keys()].slice(0, -4)) askedWith.delete(old);
  return {
    pull: { cursor: at, limit: PULL_LIMIT, tag, ...(v?.cursor === at && v.key ? { key: v.key } : {}) },
  };
}
/** what was true when each page was asked for, by the tag it comes back with (one request can answer several looks) */
const askedWith = new Map<string, Pick<GivenPage, 'from' | 'pushes'>>();
let asks = 0;
const askPull = () => pullAsk().catch(() => ({}));
// the app's opening request asks the same, whichever part of the page starts it; one tab of a browser does the syncing,
// and the opening waits only a moment to know whether it is this one
askWithOpening(async () => {
  const leads = await Promise.race([
    leaderKnown(),
    new Promise<boolean>((r) => setTimeout(() => r(false), OPENING_WAIT_MS)),
  ]);
  return leads ? askPull() : undefined;
});

/** Ask the server where the import is; the answer is kept for the Setup line and the progress card. */
export async function refreshSyncStatus(): Promise<SyncStatus | undefined> {
  return (await lookForChanges()).status;
}

/** The status, and the first page of what changed when the server sent it along. */
async function lookForChanges(): Promise<{ status: SyncStatus | undefined; given?: GivenPage }> {
  const r = await callApi('/sync/status', await askPull());
  if (!r.ok) return { status: lastStatus };
  const { pull: page, ...status } = r.value;
  setStatus(status);
  const asked = page?.tag ? askedWith.get(page.tag) : undefined;
  return { status, ...(page && asked ? { given: { ...asked, page } } : {}) };
}

/**
 * The Google integration as the server sees it. A student may have connected several Google accounts: this is the one
 * that stands for them (one that needs signing in again first, else the primary), and with one account it is that one.
 */
export function googleStatus(s: SyncStatus | undefined = lastStatus) {
  return worstGoogle(s?.integrations);
}

/** The account the student signed in with, the only one Orbit sends from (what sending and replying ask about). */
export function primaryGoogleStatus(s: SyncStatus | undefined = lastStatus) {
  return primaryGoogle(s?.integrations);
}

/**
 * A student who signs in with a name only and has not connected Gmail yet (engine/googleConnect.ts). Said only where the
 * feature is on: elsewhere mail came with the sign-in, or was left unticked on Google's screen.
 */
export function gmailNotConnected(s: SyncStatus | undefined = lastStatus): boolean {
  const g = primaryGoogleStatus(s);
  return (
    !!g &&
    !!accountUser()?.features?.includes('google_via_composio') &&
    !g.scopes.some((x) => x.endsWith('gmail.readonly'))
  );
}

/**
 * An Orbit account's Google is out of reach: Google signed it out, or its last sync did not go through. Settings' Google
 * row and the reply line on People and Drafts both read this, so the two never disagree. Without a word from the
 * server yet the account's Google counts as connected, as it was at sign-in.
 */
export function googleSignedOut(s: SyncStatus | undefined = lastStatus): boolean {
  // the account that sends and replies: another account of the student that needs signing in again is Settings' to say
  const g = primaryGoogleStatus(s);
  return (!!g && ['needs_reauth', 'revoked', 'error'].includes(g.status)) || gmailNotConnected(s);
}

/** The LinkedIn integration as the server sees it. */
export function linkedinStatus(s: SyncStatus | undefined = lastStatus) {
  return s?.integrations.find((i) => i.provider === 'linkedin');
}

/** A kept "LinkedIn is not active" is asked about again at most this often by the screens; a tap always asks. */
export const LINKEDIN_RECHECK_MS = 20_000;
let linkedinAskedAt = 0;
let linkedinAsking: Promise<SyncStatus | undefined> | undefined;

/**
 * The status of the LinkedIn link on the server, for deciding whether Orbit can send a message itself. The status
 * this browser keeps is minutes old, so one that says LinkedIn is not active (or no status at all) is asked about
 * once more before it is believed: a link made a minute ago counts. `now` (the tap on Send) always asks; a screen
 * only looking asks at most every 20 seconds. `asked` is false when the server could not be reached.
 */
export async function freshLinkedinStatus(
  opts: { now?: boolean } = {},
): Promise<{ status?: string; asked: boolean }> {
  const kept = linkedinStatus(lastStatus)?.status;
  if (kept === 'active') return { status: kept, asked: true };
  if (!opts.now && Date.now() - linkedinAskedAt < LINKEDIN_RECHECK_MS)
    return { status: kept, asked: !!lastStatus };
  linkedinAsking ??= (async () => {
    linkedinAskedAt = Date.now();
    const r = await callApi('/sync/status', {}).catch(() => undefined);
    if (!r?.ok) return undefined;
    setStatus(r.value);
    return r.value;
  })().finally(() => {
    linkedinAsking = undefined;
  });
  const fresh = await linkedinAsking;
  return fresh ? { status: linkedinStatus(fresh)?.status, asked: true } : { status: kept, asked: false };
}

/** Google's import has finished (both the recent and the older email are in), for every account connected. */
export function backfillDone(s: SyncStatus | undefined): boolean {
  const rows = googleRows(s?.integrations);
  return (
    rows.length > 0 &&
    rows.every((i) => {
      const phase = i.backfill?.phase;
      return !!phase && phase !== 'recent' && phase !== 'deep';
    })
  );
}

// ---- the loop -------------------------------------------------------------------------------------------------------

/** During setup the status is read every 3 seconds, so the import's progress moves on screen. */
export const STATUS_EVERY_ONBOARDING_MS = 3_000;
/**
 * After setup (plan 35 B3): every 5 minutes while the tab is visible, at once when it becomes visible again, never
 * while it is hidden. The status is one row on the server, and a pull follows only when its mark moved.
 */
export const STATUS_EVERY_MS = 5 * 60_000;
export const PUSH_EVERY_MS = 10_000;
/** After an action whose result the server works out (a send, a lookup), it is asked this often, for this long. */
export const NEWS_EVERY_MS = 2_500;
export const NEWS_FOR_MS = 60_000;
/** Long enough that whatever the last pull might have missed is in (the server's pull lag is 2 s). */
export const PULL_AGAIN_MS = 2_500;
/**
 * Nobody has touched the page for this long: the status poll rests. The live channel still says when something
 * changed; without it the poll runs every IDLE_LOOK_EVERY ticks. The first move or key after that looks at once.
 */
export const IDLE_AFTER_MS = 15 * 60_000;
export const IDLE_LOOK_EVERY = 6;
/** A tab that asked the leading tab to look does it itself when no answer came in this long. */
export const LEADER_ANSWER_MS = 10_000;

/** How long the app's opening request waits to know whether this tab does the syncing. */
const OPENING_WAIT_MS = 300;

/** This many live signals are followed at once; after that one look each LIVE_LOOK_EVERY_MS (an import signals each second). */
export const LIVE_LOOKS_AT_ONCE = 3;
export const LIVE_LOOK_EVERY_MS = 15_000;

/**
 * Follows live signals without a look for each: LIVE_LOOKS_AT_ONCE at once, then one every LIVE_LOOK_EVERY_MS, and the
 * last signal is always followed by a look (unless something else has looked since). `hurry`: every one is followed.
 */
export function paceSignals(o: { look: () => void; lookedAt: () => number; hurry: () => boolean }): {
  signal: () => void;
  stop: () => void;
} {
  let left = LIVE_LOOKS_AT_ONCE;
  let refilledAt = Date.now();
  let signalAt = 0;
  let later: ReturnType<typeof setTimeout> | undefined;
  const signal = () => {
    const now = Date.now();
    signalAt = now;
    const back = Math.floor((now - refilledAt) / LIVE_LOOK_EVERY_MS);
    if (back > 0) {
      left = Math.min(LIVE_LOOKS_AT_ONCE, left + back);
      refilledAt += back * LIVE_LOOK_EVERY_MS;
    }
    if (o.hurry()) o.look();
    else if (left > 0) {
      left--;
      o.look();
    } else {
      later ??= setTimeout(
        () => {
          later = undefined;
          if (o.lookedAt() <= signalAt) signal();
        },
        Math.max(0, refilledAt + LIVE_LOOK_EVERY_MS - now),
      );
    }
  };
  return { signal, stop: () => clearTimeout(later) };
}

let wantNews: (() => void) | undefined;
/**
 * The student just did something the server finishes in the background: look for its result soon, not at the next poll.
 * Does nothing without an Orbit account.
 */
export function expectNews(): void {
  wantNews?.();
}
/** after a pull that changed rows, the brief is rebuilt at most this often */
const DERIVED_EVERY_MS = 5 * 60_000;

/**
 * What says the server has something new to pull: its "changed" mark, or for a server from before the marks, the
 * counts it used to send. A different key than last time means a pull.
 */
export function pullKey(s: SyncStatus): string {
  return s.marks ? `m:${s.marks.changed ?? ''}` : `c:${JSON.stringify(s.counts ?? {})}`;
}

/** The status's mark for LinkedIn's answer: undefined from a server from before the marks. */
export function statusMark(kind: 'linkedin', s: SyncStatus | undefined = lastStatus) {
  return s?.marks ? (s.marks[kind] ?? '') : undefined;
}

export interface SyncLoopOptions {
  user: Pick<User, 'id' | 'onboardingCompletedAt'>;
  /** setup is in progress: poll every 3 seconds until Google's import is done */
  onboarding: boolean;
  /** rebuild the brief and suggestions after rows change (the app passes generateBrief) */
  onPulled?: (outcome: PullOutcome) => Promise<void> | void;
}

let lastDerived = 0;

/** Goes up when a repair below is added or changed: every browser then runs them once more. */
const REPAIRS = 2;
const REPAIRS_KEY = 'serverSync.repairs';
/** They also run again now and then, in case a row an older tab wrote needs one. */
const REPAIRS_AGAIN_MS = 7 * 86_400_000;

/** Mend what older versions left in this browser. Between them they read nine whole tables, so not on every open. */
function repairsOnce(): (() => Promise<void>)[] {
  const repairs = [
    repairStoredCompanies,
    repairStoredMessages,
    dropRetiredTies,
    repairDoubledRows,
    repairLinkedInMembers,
    repairStoredNames,
    repairContactStates,
  ];
  let due: Promise<boolean> | undefined;
  let left = repairs.length;
  return repairs.map((repair) => async () => {
    due ??= repairsDue();
    if (!(await due)) return;
    try {
      await repair();
    } catch (e) {
      // not counted, so all of them run again at the next open
      console.warn('[orbit sync] repair', e);
      return;
    }
    if (!--left) await db.kv.put({ key: REPAIRS_KEY, value: { v: REPAIRS, at: Date.now() } });
  });
}

async function repairsDue(): Promise<boolean> {
  const last = (await db.kv.get(REPAIRS_KEY))?.value as { v?: number; at?: number } | undefined;
  return last?.v !== REPAIRS || Date.now() - (last.at ?? 0) >= REPAIRS_AGAIN_MS;
}

/**
 * Start syncing for the signed-in user: the status at once (and a pull when it says something changed, or when it
 * cannot be read), the status poll while the tab is visible, the outbox flush on a timer and when the tab hides.
 * Returns a stop function.
 */
export function startServerSync(o: SyncLoopOptions): () => void {
  installOutboxHooks();
  syncUserId = o.user.id;
  // repairs of what older versions stored, each a read of whole tables: once a release, one at a time, once the page
  // is up
  const dropRepairs = [...repairsOnce(), () => backfillServerTouchpoints(o.user.id)].map((job) =>
    afterOpen(job),
  );
  let stopped = false;
  let lastKey = '';
  let retriedStuck = false;
  const derived = async (out: PullOutcome) => {
    if (!out.changed || !o.onPulled || !isNews(out.tables)) return;
    const now = Date.now();
    if (now - lastDerived < DERIVED_EVERY_MS && !o.onboarding) return;
    lastDerived = now;
    await o.onPulled(out);
  };
  let againTimer: ReturnType<typeof setTimeout> | undefined;
  // the status key a pull was made for and has not yet reached the end of (the server asked to be pulled from again)
  let owedKey: string | undefined;
  const pull = async (forKey?: string, given?: GivenPage) => {
    if (stopped) return;
    const key = forKey ?? owedKey;
    // a pull already on its way may have read the server before the status that asked for this one: it is waited
    // for, and this one starts after, so "pulled to the end for this key" is true when it is written down
    if (forKey !== undefined && pulling) await pulling.catch(() => undefined);
    let out = await pullNow(o.user.id, { given }).catch(() => undefined);
    // a first pull of a big network runs past the page cap: carry on until the server has nothing more
    for (let changed = out?.changed ?? 0; out?.ok && out.more && !stopped; ) {
      const next = await pullNow(o.user.id).catch(() => undefined);
      if (!next) break;
      changed += next.changed;
      out = { ...next, changed, tables: [...new Set([...out.tables, ...next.tables])] };
    }
    if (out?.again && !stopped) {
      clearTimeout(againTimer);
      againTimer = setTimeout(() => void pull(), PULL_AGAIN_MS);
    }
    // read to its end with nothing more to come: the next look that finds this key again has nothing to pull
    owedKey = out?.ok && !out.more && !out.again ? undefined : key;
    if (key !== undefined && owedKey === undefined) await keepPulled(key).catch(() => undefined);
    if (out?.ok) await derived(out).catch(() => undefined);
    // the first pull that worked: what is stuck from before is tried once more by this build (autoRetryStuck)
    if (out?.ok && !retriedStuck && !stopped) {
      retriedStuck = true;
      await autoRetryStuck().catch(() => undefined);
    }
  };
  const hidden = () => typeof document !== 'undefined' && document.hidden;
  // the poll, the live channel and the news timer are one tab's: a hidden tab, and a visible one beside the tab that
  // leads, rest (engine/tabLeader.ts)
  const resting = () => hidden() || !isLeader();
  // when the page was last touched: a page nobody is at is polled less (IDLE_AFTER_MS)
  let touchedAt = Date.now();
  let restedTicks = 0;
  let every = o.onboarding ? STATUS_EVERY_ONBOARDING_MS : STATUS_EVERY_MS;
  let statusTimer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = undefined;
  };
  // the poll's timer runs only while the tab is visible and leads
  const startTimer = () => {
    stopTimer();
    if (stopped || resting()) return;
    statusTimer = setInterval(() => {
      // setup's progress is watched without a touch; after it, a page left alone is looked at rarely
      const idle = every === STATUS_EVERY_MS && Date.now() - touchedAt >= IDLE_AFTER_MS;
      if (idle && (live?.on() || ++restedTicks % IDLE_LOOK_EVERY !== 0)) {
        restedTicks ||= 1;
        return;
      }
      void poll();
    }, every);
  };
  const onTouch = () => {
    touchedAt = Date.now();
    if (!restedTicks) return;
    // back at the page after a rest: what the skipped polls would have found is asked for now
    restedTicks = 0;
    void poll();
  };
  // the live channel, held while the tab is visible; each change it tells of is a poll
  let live: LiveChannel | undefined;
  let liveTo = '';
  const listen = (s: SyncStatus | undefined = lastStatus) => {
    const to = s?.live;
    const next = to && !stopped && !resting() && typeof WebSocket !== 'undefined' ? JSON.stringify(to) : '';
    if (next === liveTo) return;
    liveTo = next;
    live?.close();
    live = next && to ? openLiveChannel(to, news) : undefined;
  };
  // A change that lands while a poll is under way may be too late for it: one more follows. An import signals about
  // once a second for minutes: a few looks go at once (a reply, a send), then one every LIVE_LOOK_EVERY_MS, and the
  // last signal is always followed by a look. While the student waits for something they did, none waits.
  let newsWaiting = false;
  let lookedAt = 0;
  const lookNow = () => {
    if (!polling) void poll();
    else if (!newsWaiting) {
      newsWaiting = true;
      void polling.finally(() => {
        newsWaiting = false;
        void poll();
      });
    }
  };
  const paced = paceSignals({ look: lookNow, lookedAt: () => lookedAt, hurry: () => Date.now() < newsUntil });
  const news = paced.signal;
  let newsTimer: ReturnType<typeof setInterval> | undefined;
  let newsUntil = 0;
  wantNews = () => {
    // another tab leads: it is the one that looks
    if (!isLeader()) {
      if (!hidden()) tellTabs({ t: 'news' });
      return;
    }
    newsUntil = Date.now() + NEWS_FOR_MS;
    if (newsTimer || stopped) return;
    let tick = 0;
    newsTimer = setInterval(() => {
      if (stopped || Date.now() > newsUntil) {
        clearInterval(newsTimer);
        newsTimer = undefined;
      } else if (!live?.on() || ++tick % 8 === 0) void poll(); // the live channel says when; a look every 20 s besides
    }, NEWS_EVERY_MS);
  };
  const myNews = wantNews;
  let polling: Promise<SyncStatus | undefined> | undefined;
  // a tab that does not lead: it asked the leader to look, and no status has come from another tab since
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  let asked = false;
  const poll = (): Promise<SyncStatus | undefined> => {
    if (stopped || hidden()) return Promise.resolve(undefined);
    // another tab leads: it looks, and its answer comes to every tab. One that does not answer is not waited for long.
    if (!isLeader()) {
      asked = true;
      tellTabs({ t: 'poll' });
      clearTimeout(unanswered);
      unanswered = setTimeout(() => {
        if (!stopped && !hidden() && !isLeader() && asked) void look();
      }, LEADER_ANSWER_MS);
      return Promise.resolve(lastStatus);
    }
    return look();
  };
  const look = (): Promise<SyncStatus | undefined> => {
    polling ??= (async () => {
      lookedAt = Date.now();
      const { status: s, given } = await lookForChanges().catch(() => ({
        status: undefined,
        given: undefined,
      }));
      // the import is in (or the server says setup is over): no need to watch it every 3 seconds
      if (every !== STATUS_EVERY_MS && s && (backfillDone(s) || s.setup === false)) {
        every = STATUS_EVERY_MS;
        startTimer();
      }
      listen(s);
      if (s) {
        const key = pullKey(s);
        if (key !== lastKey) {
          lastKey = key;
          // already pulled to its end for this key (before a reload, or by another tab): nothing to ask for
          if (!(await pulledFor(o.user.id, key).catch(() => false))) await pull(key, given);
          else if (!retriedStuck && !stopped) {
            // what the first pull of a visit does besides pulling: this build's one try at what is stuck
            retriedStuck = true;
            await autoRetryStuck().catch(() => undefined);
          }
        }
      }
      return s;
    })().finally(() => {
      polling = undefined;
    });
    return polling;
  };
  // an empty outbox makes no request, so the timer runs while hidden too (a send can finish in the background)
  const push = () => {
    if (!stopped) void pushOutbox().catch(() => undefined);
  };
  void (async () => {
    const leads = await leaderKnown();
    if (stopped) return;
    if (leads) {
      // the status says whether there is anything to pull; a server that cannot answer it is pulled from anyway
      const s = await poll();
      if (!s && !stopped) await pull();
      return;
    }
    // beside the tab that leads: that tab looks (asked only by a tab someone is at), and what it pulls shows here too
    if (await someTabLeads()) {
      if (!hidden()) void poll();
      return;
    }
    // opened in the background with no tab leading: no status is read while hidden, so it pulls, as it always did
    if (!stopped) await pull();
  })();
  startTimer();
  const pushTimer = setInterval(push, PUSH_EVERY_MS);
  // resting stops the poll and the live channel; leading again checks the server at once, then on the timer
  const wake = () => {
    if (resting()) {
      stopTimer();
      listen();
    } else {
      listen();
      void poll();
      startTimer();
    }
  };
  // hiding sends what is queued; coming back beside a tab that leads asks that tab to look
  const onVisibility = () => {
    if (hidden()) {
      push();
      wake();
      return;
    }
    touchedAt = Date.now();
    restedTicks = 0;
    if (isLeader()) wake();
    else
      void leaderKnown().then((leads) => {
        // leading by now: the change of lead already looked
        if (!leads && !stopped) void poll();
      });
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  const offLeader = onLeaderChange(wake);
  const offTabs = onTabMessage((m) => {
    if (stopped) return;
    if (m.t === 'status') {
      asked = false;
      setStatus(m.status as SyncStatus, 'tab');
    } else if (m.t === 'poll' && isLeader()) lookNow();
    else if (m.t === 'news' && isLeader()) myNews();
  });
  const touches = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
  if (typeof window !== 'undefined')
    for (const t of touches) window.addEventListener(t, onTouch, { passive: true, capture: true });
  // the connection came back: what waited goes up and the server is checked at once, not at the next timer tick
  let wasOnline = isOnline();
  const offOnline = subscribeOnline(() => {
    const online = isOnline();
    if (online && !wasOnline && !stopped) {
      push();
      void poll();
    }
    wasOnline = online;
  });
  return () => {
    stopped = true;
    for (const drop of dropRepairs) drop();
    stopTimer();
    listen(undefined);
    clearTimeout(againTimer);
    paced.stop();
    clearTimeout(unanswered);
    clearInterval(newsTimer);
    if (wantNews === myNews) wantNews = undefined;
    clearInterval(pushTimer);
    offOnline();
    offLeader();
    offTabs();
    if (typeof window !== 'undefined')
      for (const t of touches) window.removeEventListener(t, onTouch, { capture: true });
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Test hook: forget in-memory state (aliases, status, the queue). */
export function resetServerSyncForTests(): void {
  resetSyncIdsForTests();
  absentUntil.clear();
  lastStatus = undefined;
  lastStatusJson = '';
  queued = new Map();
  if (queueTimer) clearTimeout(queueTimer);
  queueTimer = undefined;
  persisting = Promise.resolve();
  batchLimit = PUSH_BATCH;
  lastDerived = 0;
  linkedinAskedAt = 0;
  linkedinAsking = undefined;
  statusListeners.clear();
  reportedStuck.clear();
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [RENAMED, MERGE_STATUS]) Object.setPrototypeOf(table, null);
