/**
 * The owner's views (plan 34 E3, plan 43 §3.1). Only the owner may use them: the signed-in user's id must equal
 * ORBIT_OWNER_ID (a function secret, else orbit_private.secrets).
 *
 *   GET or POST /admin/costs → the last 30 `cost.digest` rows the worker writes every morning (orbit.audit_log), newest
 *                      first: `{ rows: [{ at, details }] }`. Anyone else gets 404, so the route does not say it exists.
 *   GET /admin/sources → `{ sources: [{ source, offered, env, ready, missing, students: { on, connected } }] }`: each
 *                      optional source, whether students are offered it now (ORBIT_EXTRA_SOURCES, `env`, or the
 *                      launch switch), whether what it needs is set (`missing` in plain words; no key is ever
 *                      returned), and how many students have it on and connected. Anyone else gets 403.
 *   PUT /admin/sources/:source {offered: boolean} → `{ ok: true }`: the launch switch (orbit_private.source_launch,
 *                      20261204_orbit_launch.sql), in effect everywhere within a minute with no redeploy. Turning a
 *                      source off keeps what students took and stops reading, as the student's Off does; turning it
 *                      on brings it back. Each student who has it on gets the switch job (sources/switch.ts
 *                      `queueOwnerSwitch`). Audit-logged. 409 when a source listed in ORBIT_EXTRA_SOURCES is turned
 *                      off (that list wins), or when one is launched before what it needs is set. Anyone else: 403.
 *   GET /admin/features → `{ features: [{ feature, offered }] }`: each known feature (plan 44 §9.4) and whether it is
 *                      offered now (ORBIT_FEATURES or its switch). Anyone else: 403.
 *   PUT /admin/features/:feature {offered: boolean} → `{ ok: true }`: the feature's launch switch
 *                      (orbit_private.feature_launch), in effect within a minute. Audit-logged. Anyone else: 403.
 *   GET /admin/switches → `{ switches: [{ name, on, held }] }`: the owner's stop buttons for what Orbit does to the
 *                      outside world (switches.ts: sends, auto_sends, warmups, signups), all on unless turned off, and
 *                      for the two send switches how many messages are waiting behind them. Anyone else: 403.
 *   PUT /admin/switches/:name {on: boolean} → `{ ok: true, resumed }`: flips one
 *                      (orbit_private.provider_switches through public.orbit_provider_switch_set), in effect
 *                      everywhere within half a minute with no redeploy. Turning `sends` or `auto_sends` back on
 *                      queues every send they were holding (`resumed`). Audit-logged. Anyone else: 403.
 *   POST /admin/photos/backfill {userId?, limit?} → `{ ok: true, queued }`: the one-time photo pass for people saved
 *                      from a search or the chat before their photo was looked up on save (_shared/sourcing/photos.ts):
 *                      one `people.photo_backfill` job for that student, or with no userId for every student with an
 *                      active LinkedIn link; each queues up to `limit` (default 25, at most 50) photo jobs. Once a day
 *                      per target (dedupe key). Audit-logged. Anyone else: 403.
 */
import { OPTIONAL_SOURCES, type OptionalSource } from '@orbit/core/sources';
import { isUuid } from '../../_shared/crypto.ts';
import {
  featuresOffered,
  forgetFeatures,
  isFeature,
  isRetired,
  KNOWN_FEATURES,
} from '../../_shared/features.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { resolveSecret } from '../../_shared/secrets.ts';
import { resumePausedSends } from '../../_shared/sending/send.ts';
import { forgetOffered } from '../../_shared/sources/states.ts';
import { queueOwnerSwitch } from '../../_shared/sources/switch.ts';
import { PHOTO_BACKFILL_JOB } from '../../_shared/sourcing/photos.ts';
import {
  ACTION_SWITCHES,
  type ActionSwitch,
  AUTO_SENDS_PAUSED,
  actionsOff,
  forgetSwitches,
  isActionSwitch,
  SENDS_PAUSED,
} from '../../_shared/switches.ts';
import type { Ctx, Route } from '../api.ts';
import { body } from './body.ts';

export const COST_DIGEST_ROWS = 30;

/** The signed-in user is the owner (ORBIT_OWNER_ID). */
export function isOwner(ctx: Pick<Ctx, 'env' | 'userId'>): boolean {
  const owner = ctx.env.ownerId?.trim().toLowerCase();
  return !!owner && ctx.userId?.toLowerCase() === owner;
}

async function costs(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const rows = await ctx.db.sql<{ at: string | Date; details: Record<string, unknown> | null }>`
    select created_at as at, details from orbit.audit_log
     where action = 'cost.digest' order by created_at desc limit ${COST_DIGEST_ROWS}`;
  return json(200, {
    rows: rows.map((r) => ({
      at: r.at instanceof Date ? r.at.toISOString() : String(r.at),
      details: r.details ?? {},
    })),
  });
}

export interface AdminSourceView {
  source: OptionalSource;
  /** students are offered it now */
  offered: boolean;
  /** ORBIT_EXTRA_SOURCES lists it, so it stays offered whatever the switch says */
  env: boolean;
  /** everything it needs is set */
  ready: boolean;
  /** what is not set, in plain words */
  missing: string[];
  students: { on: number; connected: number };
}

export interface AdminSourcesResponse {
  sources: AdminSourceView[];
}

function owner(ctx: Ctx): void {
  if (!isOwner(ctx)) throw new HttpError(403, 'forbidden', 'Only the owner of this Orbit can do this.');
}

/** The owner's env list: ORBIT_EXTRA_SOURCES, and X's own reading of it. */
const envList = (ctx: Ctx): OptionalSource[] =>
  ctx.env.x?.offered && !ctx.offered.includes('x') ? [...ctx.offered, 'x'] : [...ctx.offered];

/** What each source needs that is not set, in words the owner reads (never a value). */
async function missingFor(ctx: Ctx, source: OptionalSource): Promise<string[]> {
  const m: string[] = [];
  if (source === 'instagram') {
    if (!ctx.env.unipileKey) m.push('The Unipile API key (UNIPILE_API_KEY)');
    if (!ctx.env.unipileBase) m.push('The Unipile base URL (UNIPILE_BASE_URL)');
    const hook = await resolveSecret(
      (name) => (name === 'ORBIT_UNIPILE_WEBHOOK_SECRET' ? ctx.env.unipileWebhookSecret : undefined),
      ctx.db,
      'ORBIT_UNIPILE_WEBHOOK_SECRET',
      'orbit_unipile_webhook_secret',
    ).catch(() => undefined);
    if (!hook) m.push('The Unipile webhook secret (ORBIT_UNIPILE_WEBHOOK_SECRET)');
  }
  if (source === 'x') {
    const x = ctx.env.x;
    if (!x?.clientId) m.push('The X app client ID (ORBIT_X_CLIENT_ID)');
    if (!x?.clientSecret) m.push('The X app client secret (ORBIT_X_CLIENT_SECRET)');
    if (!x || !(x.orbitMonthlyUsd > 0))
      m.push('A monthly X spending limit above 0 dollars (ORBIT_X_MONTHLY_USD)');
  }
  return m;
}

async function sourcesList(ctx: Ctx): Promise<Response> {
  owner(ctx);
  const env = envList(ctx);
  const launch = await ctx.db.sql<{ source: string; offered: boolean }>`
    select source, offered from orbit_private.source_launch`;
  const counts = await ctx.db.sql<{ source: string; on: number; connected: number }>`
    select s.source,
           (select count(*)::int from orbit.source_states st join orbit.users u on u.id = st.user_id
             where st.source = s.source and st.state = 'on' and u.deleted_at is null) as on,
           case when s.source = 'imessage'
                then (select count(distinct t.user_id)::int from orbit.text_days t)
                else (select count(*)::int from orbit.integration_accounts a join orbit.users u on u.id = a.user_id
                       where a.provider = s.source and a.status <> 'revoked' and u.deleted_at is null) end as connected
      from unnest(${[...OPTIONAL_SOURCES]}::text[]) as s(source)`;
  const sources: AdminSourceView[] = [];
  for (const source of OPTIONAL_SOURCES) {
    const missing = await missingFor(ctx, source);
    const c = counts.find((r) => r.source === source);
    sources.push({
      source,
      offered: env.includes(source) || !!launch.find((r) => r.source === source)?.offered,
      env: env.includes(source),
      ready: missing.length === 0,
      missing,
      students: { on: c?.on ?? 0, connected: c?.connected ?? 0 },
    });
  }
  const out: AdminSourcesResponse = { sources };
  return json(200, out);
}

async function sourcesPut(ctx: Ctx, raw: string): Promise<Response> {
  owner(ctx);
  const source = raw.toLowerCase() as OptionalSource;
  if (!(OPTIONAL_SOURCES as readonly string[]).includes(source))
    throw new HttpError(404, 'not_found', 'no such source');
  const b = await body(ctx);
  if (typeof b.offered !== 'boolean') throw badRequest('offered is true or false');
  const env = envList(ctx);
  if (!b.offered && env.includes(source))
    throw new HttpError(
      409,
      'env_listed',
      'It is listed in ORBIT_EXTRA_SOURCES, so it stays on until that setting is changed.',
    );
  if (b.offered) {
    const missing = await missingFor(ctx, source);
    if (missing.length)
      return json(409, {
        error: { code: 'not_ready', message: `Set these first: ${missing.join('; ')}.` },
        missing,
      });
  }
  const [r] = await ctx.db.sql<{ was: boolean }>`
    select public.orbit_source_launch_set(${source}, ${b.offered}, ${ctx.userId!}::uuid) as was`;
  const was = !!r?.was || env.includes(source);
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', ${b.offered ? 'source.launch' : 'source.unlaunch'}, 'source_launch',
            ${source}, ${{ offered: b.offered, was }}::jsonb)`;
  forgetOffered(ctx.db);
  // what students are offered changed: each who has it on is rescored with it in or out, and Off pauses their drafts
  if (was !== b.offered) await queueOwnerSwitch(ctx.db, sqlQueue(ctx.db), source, b.offered, ctx.now());
  return json(200, { ok: true });
}

export interface AdminFeaturesResponse {
  features: { feature: string; offered: boolean }[];
}

async function featuresList(ctx: Ctx): Promise<Response> {
  owner(ctx);
  forgetFeatures(ctx.db);
  const on = await featuresOffered(ctx.db, ctx.env.features ?? []);
  const out: AdminFeaturesResponse = {
    // a retired feature has no switch: nothing would turn it on
    features: KNOWN_FEATURES.filter((f) => !isRetired(f)).map((feature) => ({
      feature,
      offered: on.includes(feature),
    })),
  };
  return json(200, out);
}

async function featuresPut(ctx: Ctx, raw: string): Promise<Response> {
  owner(ctx);
  const feature = raw.toLowerCase();
  if (!isFeature(feature) || isRetired(feature)) throw new HttpError(404, 'not_found', 'no such feature');
  const b = await body(ctx);
  if (typeof b.offered !== 'boolean') throw badRequest('offered is true or false');
  const [r] = await ctx.db.sql<{ was: boolean }>`
    select public.orbit_feature_launch_set(${feature}, ${b.offered}, ${ctx.userId!}::uuid) as was`;
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', ${b.offered ? 'feature.launch' : 'feature.unlaunch'}, 'feature_launch',
            ${feature}, ${{ offered: b.offered, was: !!r?.was }}::jsonb)`;
  forgetFeatures(ctx.db);
  return json(200, { ok: true });
}

export interface AdminSwitchesResponse {
  switches: {
    name: ActionSwitch;
    on: boolean;
    /** messages waiting behind a send switch (0 for the others) */
    held: number;
  }[];
}

async function switchesList(ctx: Ctx): Promise<Response> {
  owner(ctx);
  forgetSwitches(ctx.db);
  const off = await actionsOff(ctx.db);
  const held = await ctx.db.sql<{ error: string; n: number }>`
    select error, count(*)::int as n from orbit.drafts
     where status = 'approved' and error in (${SENDS_PAUSED}, ${AUTO_SENDS_PAUSED}) group by error`;
  const waiting = (reason: string) => held.find((h) => h.error === reason)?.n ?? 0;
  const out: AdminSwitchesResponse = {
    switches: ACTION_SWITCHES.map((name) => ({
      name,
      on: !off.has(name),
      held: name === 'sends' ? waiting(SENDS_PAUSED) : name === 'auto_sends' ? waiting(AUTO_SENDS_PAUSED) : 0,
    })),
  };
  return json(200, out);
}

async function switchesPut(ctx: Ctx, raw: string): Promise<Response> {
  owner(ctx);
  const name = raw.toLowerCase();
  if (!isActionSwitch(name)) throw new HttpError(404, 'not_found', 'no such switch');
  const b = await body(ctx);
  if (typeof b.on !== 'boolean') throw badRequest('on is true or false');
  const [r] = await ctx.db.sql<{ was: boolean }>`
    select public.orbit_provider_switch_set(${name}, ${b.on}, ${b.on ? null : 'turned off by the owner'}::text) as was`;
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', ${b.on ? 'switch.on' : 'switch.off'}, 'provider_switches',
            ${name}, ${{ on: b.on, was: r?.was ?? true }}::jsonb)`;
  forgetSwitches(ctx.db);
  // back on: what the switch was holding goes now rather than at its next look
  const resumed =
    b.on && (name === 'sends' || name === 'auto_sends')
      ? await resumePausedSends(ctx.db, sqlQueue(ctx.db), ctx.now())
      : 0;
  return json(200, { ok: true, resumed });
}

async function photosBackfill(ctx: Ctx): Promise<Response> {
  owner(ctx);
  const b = await body(ctx, true);
  if (b.userId !== undefined && b.userId !== null && !isUuid(b.userId))
    throw badRequest('userId is a user id');
  if (b.limit !== undefined && (typeof b.limit !== 'number' || !(b.limit > 0)))
    throw badRequest('limit is a number');
  const userId = (b.userId as string | null | undefined) ?? null;
  const day = ctx.now().toISOString().slice(0, 10);
  const id = await sqlQueue(ctx.db).enqueue({
    kind: PHOTO_BACKFILL_JOB,
    userId,
    payload: typeof b.limit === 'number' ? { limit: Math.floor(b.limit) } : {},
    dedupeKey: `${PHOTO_BACKFILL_JOB}:${userId ?? 'all'}:${day}:admin`,
  });
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', 'photos.backfill', 'people', ${userId ?? 'all'},
            ${{ queued: id != null }}::jsonb)`;
  return json(200, { ok: true, queued: id != null });
}

export const adminRoutes: Record<string, Route> = {
  '/admin/costs': { method: 'GET|POST', auth: true, run: costs },
  '/admin/sources': { method: 'GET', auth: true, run: sourcesList },
  '/admin/features': { method: 'GET', auth: true, run: featuresList },
  '/admin/switches': { method: 'GET', auth: true, run: switchesList },
  '/admin/photos/backfill': { method: 'POST', auth: true, run: photosBackfill },
};

/** PUT /admin/sources/:source, /admin/features/:feature and /admin/switches/:name, matched by pattern. */
export function adminPatternRoute(path: string): Route | undefined {
  const m = /^\/admin\/sources\/([a-z]{1,20})$/i.exec(path);
  if (m) return { method: 'PUT', auth: true, run: (ctx) => sourcesPut(ctx, m[1]!) };
  const f = /^\/admin\/features\/([a-z_]{1,40})$/i.exec(path);
  if (f) return { method: 'PUT', auth: true, run: (ctx) => featuresPut(ctx, f[1]!) };
  const s = /^\/admin\/switches\/([a-z_]{1,40})$/i.exec(path);
  if (s) return { method: 'PUT', auth: true, run: (ctx) => switchesPut(ctx, s[1]!) };
  return undefined;
}
