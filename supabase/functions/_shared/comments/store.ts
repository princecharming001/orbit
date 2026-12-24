/**
 * Plan 46: Comments' rows. One place reads and writes orbit.comment_settings and orbit.comment_posts, so the routes,
 * the look and the post step all see the same shapes.
 */
import {
  allowedToday,
  COMMENT_CAPS,
  type CommentCard,
  type CommentMedia,
  type CommentSettings,
  type CommentStatus,
  type CommentsListResponse,
} from '@orbit/core/comments/index';
import type { Db } from '../db.ts';
import { iso } from '../rows.ts';
import { localParts, validZone, zonedTime } from '../zones.ts';

export const DEFAULT_ZONE = 'America/New_York';

export type PostRow = {
  id: string;
  user_id: string;
  post_id: string;
  activity_id: string | null;
  url: string | null;
  author_id: string | null;
  author_name: string;
  author_headline: string | null;
  author_company: string | null;
  author_url: string | null;
  body: string;
  posted_at: Date | string | null;
  reactions: number | null;
  comment_count: number | null;
  query: string | null;
  score: number;
  signals: Record<string, unknown>;
  summary: string | null;
  status: CommentStatus;
  draft: string | null;
  draft_note: string | null;
  final: string | null;
  comment_id: string | null;
  skip_reason: string | null;
  error: string | null;
  attempts: number;
  due_at: Date | string | null;
  posted_at_ts: Date | string | null;
  created_at: Date | string;
  author_photo: string | null;
  media: CommentMedia[] | null;
  kind: 'hiring' | 'insider' | null;
  dm_draft: string | null;
  dm_text: string | null;
  dm_status: 'sent' | 'queued' | 'failed' | null;
  dm_error: string | null;
  dm_draft_id: string | null;
  dm_sent_at: Date | string | null;
  person_id: string | null;
  chat_id: string | null;
};

type SettingsRow = {
  mode: 'review' | 'auto';
  daily_cap: number;
  paused: boolean;
  focus: string;
  last_sourced_at: Date | string | null;
  focus_set_at: Date | string | null;
};

const settingsOf = (r: SettingsRow): CommentSettings => ({
  mode: r.mode,
  dailyCap: r.daily_cap,
  paused: r.paused,
  focus: r.focus,
  focusSet: !!r.focus_set_at,
});

/** The student's settings, made with the defaults the first time they are asked for. */
export async function loadSettings(
  db: Db,
  userId: string,
): Promise<CommentSettings & { lastSourcedAt?: string }> {
  await db.sql`insert into orbit.comment_settings (user_id) values (${userId}::uuid) on conflict do nothing`;
  const [r] = await db.sql<SettingsRow>`
    select mode, daily_cap, paused, focus, last_sourced_at, focus_set_at
      from orbit.comment_settings where user_id = ${userId}::uuid`;
  const s = settingsOf(r!);
  return { ...s, ...(r!.last_sourced_at ? { lastSourcedAt: iso(r!.last_sourced_at)! } : {}) };
}

export async function saveSettings(
  db: Db,
  userId: string,
  patch: { mode?: 'review' | 'auto'; paused?: boolean; focus?: string; dailyCap?: number },
): Promise<CommentSettings> {
  await loadSettings(db, userId);
  if (patch.mode)
    await db.sql`update orbit.comment_settings set mode = ${patch.mode} where user_id = ${userId}::uuid`;
  if (patch.paused !== undefined)
    await db.sql`update orbit.comment_settings set paused = ${patch.paused} where user_id = ${userId}::uuid`;
  if (patch.dailyCap !== undefined) {
    const cap = Math.max(1, Math.min(COMMENT_CAPS.perDay, Math.round(patch.dailyCap)));
    await db.sql`update orbit.comment_settings set daily_cap = ${cap} where user_id = ${userId}::uuid`;
  }
  if (patch.focus !== undefined)
    await db.sql`
      update orbit.comment_settings set focus = ${patch.focus.replace(/\s+/g, ' ').trim().slice(0, 200)},
             focus_set_at = now()
       where user_id = ${userId}::uuid`;
  return loadSettings(db, userId);
}

/** The student's own LinkedIn: the one place an account id is ever taken from. */
export async function ownLinkedin(
  db: Db,
  userId: string,
): Promise<{ accountId: string | null; status: string } | undefined> {
  const [a] = await db.sql<{ external_account_id: string | null; status: string }>`
    select external_account_id, status from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin'`;
  return a ? { accountId: a.external_account_id, status: a.status } : undefined;
}

export const accountProblem = (
  a: { accountId: string | null; status: string } | undefined,
): 'not_connected' | 'sign_in' | undefined => {
  if (!a) return 'not_connected';
  if (a.status === 'needs_reauth') return 'sign_in';
  if (a.status !== 'active' || !a.accountId) return 'not_connected';
  return undefined;
};

export async function userZone(db: Db, userId: string): Promise<string> {
  const [u] = await db.sql<{
    timezone: string | null;
  }>`select timezone from orbit.users where id = ${userId}::uuid`;
  return validZone(u?.timezone) ?? DEFAULT_ZONE;
}

/** The start of the student's day. */
export const dayStart = (now: Date, tz: string): Date => zonedTime(localParts(now, tz).key, 0, 0, tz);

/** The focus words a post matched when it was judged, kept short. */
const matchedOf = (signals: Record<string, unknown>): string | undefined => {
  const f = typeof signals.focus === 'string' ? signals.focus.replace(/\s+/g, ' ').trim() : '';
  return f ? f.split(' ').slice(0, 3).join(' ') : undefined;
};

export function cardOf(r: PostRow): CommentCard {
  return {
    id: r.id,
    status: r.status,
    ...(r.url ? { url: r.url } : {}),
    author: {
      name: r.author_name || 'Someone on LinkedIn',
      ...(r.author_headline ? { role: roleOf(r) } : {}),
      ...(r.author_company ? { company: r.author_company } : {}),
      ...(r.author_url ? { url: r.author_url } : {}),
      ...(r.author_headline ? { headline: r.author_headline } : {}),
      ...(r.author_photo ? { photo: r.author_photo } : {}),
    },
    ...(r.media?.length ? { media: r.media } : {}),
    ...(r.kind ? { kind: r.kind } : {}),
    ask: ((r.signals as { ask?: string }).ask as CommentCard['ask']) ?? 'none',
    ...((r.signals as { event?: boolean }).event ? { event: true } : {}),
    summary: r.summary ?? '',
    body: r.body,
    ...(r.posted_at ? { postedAt: iso(r.posted_at)! } : {}),
    ...(r.reactions !== null ? { reactions: r.reactions } : {}),
    ...(r.comment_count !== null ? { comments: r.comment_count } : {}),
    score: r.score,
    ...(r.draft ? { draft: r.draft } : {}),
    ...(r.draft_note ? { draftNote: r.draft_note } : {}),
    ...(r.final ? { final: r.final } : {}),
    ...(r.skip_reason ? { skipReason: r.skip_reason } : {}),
    ...(r.error ? { error: r.error } : {}),
    ...(r.due_at ? { dueAt: iso(r.due_at)! } : {}),
    ...(r.posted_at_ts ? { postedAtOrbit: iso(r.posted_at_ts)! } : {}),
    ...(matchedOf(r.signals) ? { matched: matchedOf(r.signals)! } : {}),
    ...(r.dm_draft ? { dmDraft: r.dm_draft } : {}),
    ...(r.dm_status
      ? {
          dm: {
            status: r.dm_status,
            ...(r.dm_text ? { text: r.dm_text } : {}),
            ...(r.dm_sent_at ? { at: iso(r.dm_sent_at)! } : {}),
            ...(r.dm_error ? { problem: r.dm_error } : {}),
          },
        }
      : {}),
  };
}

const roleOf = (r: PostRow): string | undefined => (r.signals as { role?: string }).role;

const VIEW: Record<string, CommentStatus[]> = {
  ready: ['ready', 'posting', 'failed'],
  posted: ['posted', 'queued'],
  skipped: ['skipped', 'expired'],
};

/** A page of the feed: 12 posts unless asked for fewer or more, never more than 30. */
export const FEED_PAGE = 12;
const FEED_PAGE_MAX = 30;

/**
 * Where a page of the feed ends: the day the last card's post went up (UTC), its score, when it was found (to the
 * microsecond, as Postgres keeps it, so two posts found in the same millisecond are still told apart) and its id.
 */
export function feedCursor(
  r: Pick<PostRow, 'score' | 'id'> & { created_key: string; day_key: string },
): string {
  return `${r.day_key}~${r.score}~${r.created_key}~${r.id}`;
}
export function parseFeedCursor(
  c: unknown,
): { day: string; score: number; createdAt: string; id: string } | undefined {
  if (typeof c !== 'string' || c.length > 140) return undefined;
  const [day, score, createdAt, id] = c.split('~');
  if (!day || !score || !createdAt || !id) return undefined;
  const n = Number(score);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  if (!Number.isInteger(n) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(createdAt))
    return undefined;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return { day, score: n, createdAt, id };
}

/**
 * The feed: posts still waiting with a drafted comment, the newest day's posts first and the best of each day first
 * (a comment in a post's first hours is the one its author and readers see; yesterday's best post comes after today's),
 * then newest found, one page after the cursor. Keyset paging, so a card posted or skipped meanwhile never shifts the
 * next page. A post with no time of its own counts from when Orbit found it.
 */
async function feedRows(
  db: Db,
  userId: string,
  o: { cursor?: string; limit?: number },
): Promise<{ rows: PostRow[]; next?: string }> {
  const limit = Math.max(1, Math.min(FEED_PAGE_MAX, Math.floor(o.limit ?? FEED_PAGE)));
  const at = parseFeedCursor(o.cursor);
  type FeedRow = PostRow & { created_key: string; day_key: string };
  const rows = at
    ? await db.sql<FeedRow>`
        select * from (
          select *, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_key,
                 to_char(coalesce(posted_at, created_at) at time zone 'UTC', 'YYYY-MM-DD') as day_key
            from orbit.comment_posts
           where user_id = ${userId}::uuid and status in ('ready','posting','failed') and draft is not null) f
         where (day_key, score, created_at, id) < (${at.day}::text, ${at.score}::smallint, ${at.createdAt}::timestamptz, ${at.id}::uuid)
         order by day_key desc, score desc, created_at desc, id desc
         limit ${limit + 1}`
    : await db.sql<FeedRow>`
        select *, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_key,
               to_char(coalesce(posted_at, created_at) at time zone 'UTC', 'YYYY-MM-DD') as day_key
          from orbit.comment_posts
         where user_id = ${userId}::uuid and status in ('ready','posting','failed') and draft is not null
         order by day_key desc, score desc, created_at desc, id desc
         limit ${limit + 1}`;
  const page = rows.slice(0, limit);
  return { rows: page, ...(rows.length > limit ? { next: feedCursor(page[page.length - 1]!) } : {}) };
}

export async function listCards(
  db: Db,
  userId: string,
  view: 'feed' | 'ready' | 'posted' | 'skipped',
  now: Date,
  page: { cursor?: string; limit?: number } = {},
): Promise<CommentsListResponse> {
  // the page is polled: its reads go together, not one after another
  const cards = async (): Promise<{ rows: PostRow[]; next?: string }> => {
    if (view === 'feed') return feedRows(db, userId, page);
    const rows = await db.sql<PostRow>`
      select * from orbit.comment_posts
       where user_id = ${userId}::uuid and status = any(${VIEW[view]!}::text[])
       order by case when status = 'queued' then 0 else 1 end,
                case when status = 'posted' then posted_at_ts end desc nulls last,
                case when status in ('ready','posting','failed') then score end desc nulls last,
                created_at desc
       limit 60`;
    return { rows };
  };
  const counted = async () => {
    const tz = await userZone(db, userId);
    return db.sql<{
      ready: number;
      drafted: number;
      skipped: number;
      posted: number;
      today: number;
      fresh: number;
      first: Date | string | null;
    }>`
    select count(*) filter (where status in ('ready','posting','failed'))::int as ready,
           count(*) filter (where status in ('ready','posting','failed') and draft is not null)::int as drafted,
           count(*) filter (where status in ('skipped','expired'))::int as skipped,
           count(*) filter (where status = 'new')::int as fresh,
           count(*) filter (where status in ('posted','queued'))::int as posted,
           count(*) filter (where status = 'queued'
                              or (status = 'posted' and posted_at_ts >= ${dayStart(now, tz)}::timestamptz))::int as today,
           min(posted_at_ts) filter (where status = 'posted') as first
      from orbit.comment_posts where user_id = ${userId}::uuid`;
  };
  const [{ rows, next }, settings, [c], [run], linkedin] = await Promise.all([
    cards(),
    loadSettings(db, userId),
    counted(),
    db.sql<{
      created_at: Date | string;
      found: number;
      kept: number;
      stopped: string | null;
    }>`
    select created_at, found, kept, stopped from orbit.comment_runs
     where user_id = ${userId}::uuid order by created_at desc limit 1`,
    ownLinkedin(db, userId),
  ]);
  const allowed = allowedToday({ settingsCap: settings.dailyCap });
  const acct = accountProblem(linkedin);
  return {
    cards: rows.map(cardOf),
    settings: {
      mode: settings.mode,
      dailyCap: settings.dailyCap,
      paused: settings.paused,
      focus: settings.focus,
      focusSet: !!settings.focusSet,
    },
    ...(next ? { nextCursor: next } : {}),
    ...(view === 'feed' && !next && (c?.fresh ?? 0) > 0 ? { refilling: true } : {}),
    counts: {
      ready: c?.ready ?? 0,
      drafted: c?.drafted ?? 0,
      postedToday: c?.today ?? 0,
      leftToday: Math.max(0, allowed - (c?.today ?? 0)),
      skipped: c?.skipped ?? 0,
      posted: c?.posted ?? 0,
    },
    ...(run
      ? {
          lastLook: {
            at: iso(run.created_at)!,
            found: run.found,
            kept: run.kept,
            ...(run.stopped ? { stopped: run.stopped } : {}),
          },
        }
      : {}),
    ...(acct ? { account: acct } : {}),
  };
}

export async function loadRow(db: Db, userId: string, id: string): Promise<PostRow | undefined> {
  const [r] = await db.sql<PostRow>`
    select * from orbit.comment_posts where id = ${id}::uuid and user_id = ${userId}::uuid`;
  return r;
}
