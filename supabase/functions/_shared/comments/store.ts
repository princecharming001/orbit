/**
 * Plan 46: Comments' rows. One place reads and writes orbit.comment_settings and orbit.comment_posts, so the routes,
 * the look and the post step all see the same shapes.
 */
import {
  allowedToday,
  type CommentCard,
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
};

type SettingsRow = {
  mode: 'review' | 'auto';
  daily_cap: number;
  paused: boolean;
  focus: string;
  last_sourced_at: Date | string | null;
};

const settingsOf = (r: SettingsRow): CommentSettings => ({
  mode: r.mode,
  dailyCap: r.daily_cap,
  paused: r.paused,
  focus: r.focus,
});

/** The student's settings, made with the defaults the first time they are asked for. */
export async function loadSettings(
  db: Db,
  userId: string,
): Promise<CommentSettings & { lastSourcedAt?: string }> {
  await db.sql`insert into orbit.comment_settings (user_id) values (${userId}::uuid) on conflict do nothing`;
  const [r] = await db.sql<SettingsRow>`
    select mode, daily_cap, paused, focus, last_sourced_at from orbit.comment_settings where user_id = ${userId}::uuid`;
  const s = settingsOf(r!);
  return { ...s, ...(r!.last_sourced_at ? { lastSourcedAt: iso(r!.last_sourced_at)! } : {}) };
}

export async function saveSettings(
  db: Db,
  userId: string,
  patch: { mode?: 'review' | 'auto'; paused?: boolean; focus?: string },
): Promise<CommentSettings> {
  await loadSettings(db, userId);
  if (patch.mode)
    await db.sql`update orbit.comment_settings set mode = ${patch.mode} where user_id = ${userId}::uuid`;
  if (patch.paused !== undefined)
    await db.sql`update orbit.comment_settings set paused = ${patch.paused} where user_id = ${userId}::uuid`;
  if (patch.focus !== undefined)
    await db.sql`
      update orbit.comment_settings set focus = ${patch.focus.replace(/\s+/g, ' ').trim().slice(0, 200)}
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
    },
    ask: ((r.signals as { ask?: string }).ask as CommentCard['ask']) ?? 'none',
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
  };
}

const roleOf = (r: PostRow): string | undefined => (r.signals as { role?: string }).role;

const VIEW: Record<string, CommentStatus[]> = {
  ready: ['ready', 'posting', 'failed'],
  posted: ['posted'],
  skipped: ['skipped', 'expired'],
};

export async function listCards(
  db: Db,
  userId: string,
  view: 'ready' | 'posted' | 'skipped',
  now: Date,
): Promise<CommentsListResponse> {
  const statuses = VIEW[view]!;
  const rows = await db.sql<PostRow>`
    select * from orbit.comment_posts
     where user_id = ${userId}::uuid and status = any(${statuses}::text[])
     order by case when status = 'posted' then posted_at_ts end desc nulls last,
              case when status in ('ready','posting','failed') then score end desc nulls last,
              created_at desc
     limit 60`;
  const settings = await loadSettings(db, userId);
  const tz = await userZone(db, userId);
  const [c] = await db.sql<{
    ready: number;
    skipped: number;
    posted: number;
    today: number;
    first: Date | string | null;
  }>`
    select count(*) filter (where status in ('ready','posting','failed'))::int as ready,
           count(*) filter (where status in ('skipped','expired'))::int as skipped,
           count(*) filter (where status = 'posted')::int as posted,
           count(*) filter (where status = 'posted' and posted_at_ts >= ${dayStart(now, tz)}::timestamptz)::int as today,
           min(posted_at_ts) filter (where status = 'posted') as first
      from orbit.comment_posts where user_id = ${userId}::uuid`;
  const allowed = allowedToday({
    settingsCap: settings.dailyCap,
    firstPostedAt: c?.first ? new Date(c.first) : null,
    now,
  });
  const [run] = await db.sql<{
    created_at: Date | string;
    found: number;
    kept: number;
    stopped: string | null;
  }>`
    select created_at, found, kept, stopped from orbit.comment_runs
     where user_id = ${userId}::uuid order by created_at desc limit 1`;
  const acct = accountProblem(await ownLinkedin(db, userId));
  return {
    cards: rows.map(cardOf),
    settings: {
      mode: settings.mode,
      dailyCap: settings.dailyCap,
      paused: settings.paused,
      focus: settings.focus,
    },
    counts: {
      ready: c?.ready ?? 0,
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
