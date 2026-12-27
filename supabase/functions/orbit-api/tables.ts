/**
 * Which orbit tables /sync/pull returns and how rows are shaped for the SPA's Dexie cache (§11.4).
 *
 * Rows are converted by a generic snake_case → camelCase converter plus the small per-table overrides below. At the
 * merge with P2 the core mappers in @orbit/core (packages/core/src/server/mappers.ts) replace these overrides, so
 * the function and the browser share one mapping.
 *
 * Plan 43 §3.2: what the browser receives follows the off rule. Each table's `sources` filter reads the student's
 * optional sources out of use through named parameters, bound by the pull: $hidden their names (people known only from
 * them, their accounts' platforms), $providers their message providers, $tieKinds their tie kinds, $identityKinds their
 * identity kinds. People not listed (§3.3) are left out of the people table.
 */
import {
  type SourceRow,
  socialLinkFromRow,
  socialLookupFromRow,
  socialMatchAskFromRow,
  sourceStateFromRow,
  textDayFromRow,
} from '@orbit/core/server/mappers';
import { WARMUP_PRIVATE_COLUMNS, WARMUP_STEPS_SQL, warmupRunFrom } from '../_shared/warmup/shape.ts';

/** A draft's after-accept approval and accept time (drafts.ask), in the browser's names (core linkedin/afterAccept). */
function afterAcceptFields(ask: unknown): Record<string, unknown> {
  const a = (ask ?? {}) as { after_accept?: { hash?: string; approved_at?: string }; accepted_at?: string };
  return {
    ...(a.after_accept?.hash
      ? { afterAccept: { hash: a.after_accept.hash, approvedAt: a.after_accept.approved_at } }
      : {}),
    ...(typeof a.accepted_at === 'string' ? { acceptedAt: a.accepted_at } : {}),
  };
}

/**
 * The off rule's people test over a person id column (plan 43 §3.2); a person who is not there passes. Asked row by row
 * and written so that Postgres expects nearly every row to pass, which is so: as a "not exists" it expected one in
 * three, and read all of a student's ties to send one page of them. "(x = any(…)) is not true" below, for "x <> all(…)",
 * is for the same reason: a plan kept for everybody does not know the list, and expected it to leave next to nothing.
 */
const personInUse = (col: string) =>
  `(select orbit.person_in_use(q.sources, q.source_account, $hidden::text[])
      from orbit.people q where q.id = ${col}) is distinct from false`;

/**
 * What the browser needs on an attached account beyond the link itself (plan 43 §4, §5):
 * - `username`, the handle, from the shared profile;
 * - `follows_you`: true when the student's own follower rows show the account following them; false when the
 *   student's own followers list was read to the end (at least 90 percent of its count) and it is not there, or on X,
 *   where the student's followers come from their own following list's relations, when that list was read to the end
 *   and the student follows the account; null when Orbit does not know;
 * - `accepts_dms` (X): the last profile read's `receives_your_dm` for this student, kept 30 days; null otherwise.
 * A change to any of these stamps the link (`refreshed_at`, `accepts_dms_at`), so the pull sends it again (graph.ts,
 * x/lists.ts).
 */
const SOCIAL_LINK_EXTRA = `jsonb_build_object(
  'username', (select a.username from orbit.social_accounts a where a.platform = t.platform and a.account_id = t.account_id),
  'follows_you', (
    select case
      when i.social_account_id is null then null
      when exists (select 1 from orbit.social_follows f
                    where f.platform = t.platform and f.owner_user_id = t.user_id and f.follower_id = t.account_id
                      and f.followed_id = i.social_account_id and f.expires_at > now()) then true
      when exists (select 1 from orbit.social_list_reads r
                    where r.platform = t.platform and r.owner_user_id = t.user_id and r.account_id = i.social_account_id
                      and r.list = 'followers' and r.ended and r.expires_at > now()
                      and (r.total is null or r.total <= 0 or r.rows_read >= 0.9 * r.total)) then false
      when t.platform = 'x'
       and exists (select 1 from orbit.social_list_reads r
                    where r.platform = 'x' and r.owner_user_id = t.user_id and r.account_id = i.social_account_id
                      and r.list = 'following' and r.ended and r.expires_at > now())
       and exists (select 1 from orbit.social_follows g
                    where g.platform = 'x' and g.owner_user_id = t.user_id and g.follower_id = i.social_account_id
                      and g.followed_id = t.account_id and g.expires_at > now()) then false
      else null end
      from orbit.integration_accounts i where i.user_id = t.user_id and i.provider = t.platform),
  'accepts_dms', case when t.platform = 'x' and t.accepts_dms_at > now() - interval '30 days' then t.accepts_dms end
)`;

export interface PullTable {
  /** orbit table name */
  table: string;
  /** primary key column used as the cursor tie-break and as the id in `deleted` */
  key: 'id' | 'person_id' | 'source' | 'day_key';
  /** SQL (over alias t) for a key that is not one column */
  keySql?: string;
  /** the off rule (plan 43 §3.2): SQL over alias t and the named parameters above */
  sources?: string;
  /** maps the stored (snake_case) row itself, through a core mapper, instead of the generic camelCase */
  fromRow?: (row: Record<string, unknown>) => Record<string, unknown>;
  /** the column changes are read by */
  cursor: 'updated_at' | 'created_at';
  /** SQL (over alias t) true for rows the client should drop rather than store */
  deletedWhen?: string;
  /** the other tables whose changes let a row of this one into the pull (its filters read them) */
  also?: string[];
  /** extra SQL filter (over alias t) on what is synced at all */
  filter?: string;
  /** columns never sent to the browser */
  omit?: string[];
  /** SQL (over alias t) giving a jsonb object of fields read from other tables, merged into the stored row */
  extra?: string;
  map?: (row: Record<string, unknown>) => Record<string, unknown>;
  /** at most this many rows a page, for a table whose rows can be long */
  page?: number;
  /** SQL (over alias t) for how long a row is: a page ends early when they add up */
  bytes?: string;
}

/**
 * A chat action left waiting or running belongs to the device it was started on: to every reader it is over, so a card
 * waiting for Approve there can never be approved, or run, from here.
 */
const LEFT_OPEN = new Set(['pending', 'running']);

function own(table: string, o: Partial<PullTable>): PullTable {
  return {
    table,
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null',
    ...o,
    omit: ['deleted_at', ...(o.omit ?? [])],
  };
}

const TABLES: PullTable[] = [
  {
    table: 'organizations',
    key: 'id',
    cursor: 'updated_at',
    // an Organization under the browser's names: without nameNormalized a company's wedge key read "n:undefined",
    // so picking a company never turned the map to it
    map: (r) => ({ ...r, nameNormalized: r.nameNorm }),
  },
  {
    table: 'people',
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null or t.merged_into is not null',
    // plan 43: people only an optional source out of use knows, and people not listed yet, are not sent
    sources: 't.listed and orbit.person_in_use(t.sources, t.source_account, $hidden::text[])',
    // a Person: the columns under the names the browser's screens read
    map: (r) => ({
      ...r,
      nameNormalized: r.nameNorm,
      currentTitle: r.title,
      currentOrganizationId: r.orgId,
      currentOrganizationRaw: r.orgRaw,
    }),
  },
  {
    table: 'person_identities',
    key: 'id',
    cursor: 'created_at',
    sources: `(t.kind = any($identityKinds::text[])) is not true and ${personInUse('t.person_id')}`,
  },
  {
    table: 'affiliations',
    key: 'id',
    cursor: 'updated_at',
    sources: personInUse('t.person_id'),
    // an Affiliation: the company as the browser names it, so a role shows where it was and the company's logo
    map: (r) => ({ ...r, nameRaw: r.orgRaw ?? '', organizationId: r.orgId }),
  },
  {
    table: 'merge_suggestions',
    key: 'id',
    cursor: 'updated_at',
    // a MergeSuggestion: the two people and the status under the browser's names (open is pending, merged accepted)
    map: (r) => ({
      ...r,
      personAId: r.personA,
      personBId: r.personB,
      status: r.status === 'open' ? 'pending' : r.status === 'merged' ? 'accepted' : r.status,
    }),
  },
  { table: 'goals', key: 'id', cursor: 'updated_at', deletedWhen: 't.deleted_at is not null' },
  // the Dexie cache keeps the last 180 days of networking threads only (§11.1)
  {
    table: 'threads',
    key: 'id',
    cursor: 'updated_at',
    filter: "t.is_networking and coalesce(t.last_at, t.created_at) > now() - interval '180 days'",
    sources: '(t.provider = any($providers::text[])) is not true',
    // which Google account brought the thread in is the server's (replies, per-account sync), not the browser's
    omit: ['account_id'],
    // LinkedIn threads carry their channel, as the browser's own LinkedIn reader writes them
    map: (r) => ({
      ...r,
      externalThreadId: r.externalId,
      firstMessageAt: r.firstAt,
      lastMessageAt: r.lastAt,
      ...(r.provider === 'linkedin' ? { channel: 'linkedin' } : {}),
    }),
  },
  {
    table: 'messages',
    key: 'id',
    cursor: 'updated_at',
    filter:
      "t.sent_at > now() - interval '180 days' and exists (select 1 from orbit.threads th where th.id = t.thread_id and th.is_networking)",
    sources: '(t.provider = any($providers::text[])) is not true',
    omit: ['embedding', 'account_id'],
    map: (r) => ({
      ...r,
      direction: r.direction === 'out' ? 'outbound' : 'inbound',
      externalMessageId: r.externalId,
      fromEmail: r.fromAddr ?? '',
      toEmails: r.toAddrs ?? [],
      ccEmails: r.ccAddrs ?? [],
      bodyText: r.bodyText ?? '',
      // what the browser reads for replies and to know a message is stored in full
      headers: {
        ...(r.rfcMessageId ? { 'message-id': r.rfcMessageId } : {}),
        ...(r.inReplyTo ? { 'in-reply-to': r.inReplyTo } : {}),
      },
      ...(r.provider === 'linkedin' ? { channel: 'linkedin' } : {}),
    }),
  },
  // a CalendarEvent: its Google id under the browser's name
  {
    table: 'calendar_events',
    key: 'id',
    cursor: 'updated_at',
    omit: ['account_id'],
    map: (r) => ({ ...r, externalEventId: r.externalId }),
  },
  {
    table: 'ties',
    key: 'id',
    cursor: 'updated_at',
    sources: `(t.kind = any($tieKinds::text[])) is not true and ${personInUse('t.a_person_id')} and ${personInUse('t.b_person_id')}`,
    // an Edge: type = kind, weight = w · c
    map: (r) => ({
      ...r,
      personAId: r.aPersonId,
      personBId: r.bPersonId,
      type: r.kind,
      rawWeight: r.weight,
      weight: Number(r.weight) * Number(r.confidence),
    }),
  },
  {
    table: 'tie_scores',
    key: 'person_id',
    cursor: 'updated_at',
    sources: personInUse('t.person_id'),
    // plan 35 B2: the browser reads a score and its band; the person page asks /scores/explain for the sentences and
    // the contributions behind them, and nothing in the browser reads the features
    omit: ['features', 'contributions', 'explanation'],
  },
  { table: 'tie_labels', key: 'person_id', cursor: 'updated_at', sources: personInUse('t.person_id') },
  {
    table: 'chats',
    key: 'id',
    cursor: 'updated_at',
    // a CoffeeChat: the stored camelCase fields spread under the columns
    map: ({ data, ...rest }) => ({
      ...((data as Record<string, unknown>) ?? {}),
      ...rest,
      ...(rest.orgId ? { organizationId: rest.orgId } : {}),
    }),
  },
  { table: 'stage_events', key: 'id', cursor: 'updated_at' },
  {
    table: 'drafts',
    key: 'id',
    cursor: 'updated_at',
    // the browser's OutboundMessage names: a reply carries its Gmail thread, so it goes out in it, under its subject
    map: (r) => ({
      ...r,
      ...(r.threadExternalId ? { externalThreadId: r.threadExternalId } : {}),
      ...(r.inReplyTo ? { inReplyToMessageId: r.inReplyTo } : {}),
      // approved for a time the student picked themselves (Schedule send)
      ...(r.status === 'approved' && (r.ask as { send_time?: string } | null)?.send_time === 'student'
        ? { pickedTime: true }
        : {}),
      // a LinkedIn follow-up approved with its connection request, and when they accepted (core linkedin/afterAccept)
      ...afterAcceptFields(r.ask),
    }),
  },
  { table: 'notes', key: 'id', cursor: 'updated_at' },
  { table: 'uploads', key: 'id', cursor: 'updated_at' },
  { table: 'facts', key: 'id', cursor: 'updated_at', deletedWhen: 't.deleted_at is not null' },
  { table: 'dossiers', key: 'id', cursor: 'updated_at' },
  { table: 'recommendations', key: 'id', cursor: 'updated_at' },
  { table: 'intro_requests', key: 'id', cursor: 'updated_at' },
  // plan 29 §B2.3: the cards and notices the reply funnel raises, in the browser's own shapes, and the browser's own
  // cards (20270214). A card still open past its time has expired, whoever raised it.
  {
    table: 'suggestions',
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null',
    omit: ['deleted_at'],
    map: (r) => ({
      ...r,
      outboundMessageId: r.draftId ?? r.draftRef ?? undefined,
      carriedOver: r.carriedOver ?? 0,
      ...(r.status === 'pending' && Date.parse(String(r.expiresAt)) < Date.now()
        ? { status: 'expired', expiredReason: r.expiredReason ?? 'the time has passed' }
        : {}),
    }),
  },
  { table: 'notifications', key: 'id', cursor: 'updated_at' },
  // plan 43: the student's optional sources, their attached accounts, the "same person" questions, the lookups (status
  // and result only) and the texts a browser sent (counts, never words); core's mappers give the browser's shapes
  {
    table: 'source_states',
    key: 'source',
    cursor: 'updated_at',
    fromRow: (r) => ({ ...sourceStateFromRow(r as unknown as SourceRow.SourceStates) }),
  },
  {
    table: 'social_links',
    key: 'id',
    cursor: 'updated_at',
    sources: `(t.platform = any($hidden::text[])) is not true and ${personInUse('t.person_id')}`,
    omit: ['accepts_dms_at', 'refreshed_at'],
    extra: SOCIAL_LINK_EXTRA,
    fromRow: (r) => ({ ...socialLinkFromRow(r as unknown as SourceRow.SocialLinks) }),
  },
  {
    table: 'social_match_asks',
    key: 'id',
    cursor: 'updated_at',
    sources: `(t.platform = any($hidden::text[])) is not true and ${personInUse('t.person_id')}`,
    fromRow: (r) => ({ ...socialMatchAskFromRow(r as unknown as SourceRow.SocialMatchAsks) }),
  },
  {
    table: 'social_lookups',
    key: 'id',
    cursor: 'updated_at',
    sources: '(t.platform = any($hidden::text[])) is not true',
    omit: ['state', 'quoted_usd', 'cost_usd', 'notified', 'target_account_id'],
    fromRow: (r) => ({ ...socialLookupFromRow(r as unknown as SourceRow.SocialLookups) }),
  },
  {
    table: 'text_days',
    key: 'day_key',
    keySql: "t.person_id::text || ':' || t.day::text",
    cursor: 'updated_at',
    sources: `('imessage' = any($hidden::text[])) is not true and ${personInUse('t.person_id')}`,
    fromRow: (r) => ({ ...textDayFromRow(r as unknown as SourceRow.TextDays) }),
  },
  // the automated LinkedIn warm-ups under way and over, each with its steps (a preview the student has not started
  // is the sheet's own business and is not sent); a step that ran raises the run's rev, so the run comes down again
  {
    table: 'warmups',
    key: 'id',
    cursor: 'updated_at',
    filter: "t.status <> 'preview'",
    omit: WARMUP_PRIVATE_COLUMNS,
    extra: WARMUP_STEPS_SQL,
    map: (r) => ({ ...warmupRunFrom(r) }),
  },
  // the suggestion strip's next actions the student put away (core suggestions/nextAction.ts); Undo sets deleted_at,
  // which reaches the browser as a deletion
  {
    table: 'action_dismissals',
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null',
    omit: ['deleted_at'],
  },
  // the Profile page's marks (core profile/achievements.ts): medals first seen earned, pins, self-reported moments and
  // unlocks already shown; taking one back sets deleted_at, which reaches the browser as a deletion
  {
    table: 'profile_marks',
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null',
    omit: ['deleted_at'],
  },
  // the student's own line for each bounty chat (plan 52); a claim that goes sets deleted_at on it
  {
    table: 'bounty_chats',
    key: 'id',
    cursor: 'updated_at',
    deletedWhen: 't.deleted_at is not null',
    omit: ['deleted_at'],
  },
  // the student's own records the browser writes (ownRecords.ts), each removed by its deleted_at
  own('action_items', { omit: ['match_key'] }),
  own('target_companies', { map: (r) => ({ ...r, organizationId: r.orgId ?? undefined }) }),
  // a plan's id in the browser is a phrase, and so is an action's: both are read by it
  own('target_plans', {
    keySql: 'coalesce(t.plan_key, t.id::text)',
    map: ({ data, ...r }) => ({ ...(data as object), ...r, id: r.planKey ?? r.id }),
  }),
  own('send_batches', { map: ({ data, ...r }) => ({ ...(data as object), ...r }) }),
  own('briefs', {
    map: ({ data, ...r }) => ({ ...(data as object), ...r, briefDate: String(r.briefDate).slice(0, 10) }),
  }),
  own('chat_conversations', { map: ({ activeAt, ...r }) => ({ ...r, updatedAt: activeAt ?? r.updatedAt }) }),
  own('chat_messages', { bytes: 'coalesce(octet_length(t.content::text), 0)' }),
  own('chat_actions', {
    keySql: 't.action_id',
    page: 200,
    bytes: 'coalesce(octet_length(t.input::text), 0) + coalesce(octet_length(t.envelope::text), 0)',
    map: ({ actionId, ...r }) => ({
      ...r,
      id: actionId,
      ...(LEFT_OPEN.has(String(r.status)) ? { status: 'expired' } : {}),
    }),
  }),
];

export const PULL_TABLES: PullTable[] = TABLES.map((t) => {
  // a row held back while its person is out of use, or its thread is not networking, comes in when that changes
  const also = [
    ...(t.sources?.includes('orbit.people q') ? ['people'] : []),
    ...(t.filter?.includes('orbit.threads th') ? ['threads'] : []),
  ];
  return also.length ? { ...t, also } : t;
});

export const PULL_BY_NAME = new Map(PULL_TABLES.map((t) => [t.table, t]));

export const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Top-level keys to camelCase; nested json (already camelCase where it came from core) is left as stored. */
export function toCamel(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[camel(k)] = v;
  return out;
}

export function shapeRow(t: PullTable, row: Record<string, unknown>): Record<string, unknown> {
  const r = { ...row };
  for (const c of t.omit ?? []) delete r[c];
  if (t.fromRow) return t.fromRow(r);
  const c = toCamel(r);
  return t.map ? t.map(c) : c;
}
