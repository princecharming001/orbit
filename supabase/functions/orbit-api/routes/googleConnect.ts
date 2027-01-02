/**
 * Connecting a student's mail and calendar through Composio (_shared/composio.ts), for a student the feature
 * `google_via_composio` is shown to:
 *
 *   POST /google/connect/start {from?}  → {url, service}: Google's consent screen, through Composio, for what is missing
 *   POST /google/connect/finish {state} → {status, next?}: called by the app once the student is back
 *
 * The student comes back to the app, not to this function: whoever finishes is signed in, and must be the one who
 * started. The connection asked about is the one stored with the attempt, never one named in the address. The mailbox
 * must be the account they signed in with, as Google itself says it is; any other is let go at once.
 *
 * With `group`, the same round trip proves a school address instead: any Google account at the school will do, since
 * many students sign in with a personal one. The address is read, the student joins the group, and the connection is
 * let go whatever the answer was: nothing of the school account is kept or synced.
 */
import type { GoogleConnectFinishResponse, GoogleConnectStartResponse } from '@orbit/core/server/api';
import { emailInSchoolGroup, type SchoolGroupDef, schoolGroup } from '@orbit/core/text/schoolGroups';
import {
  type ComposioConfig,
  type ConnectionIds,
  type ConnectService,
  composioConfigOf,
  composioFetch,
  composioTicket,
  connectionState,
  deleteConnection,
  narrowScopes,
  startConnection,
} from '../../_shared/composio.ts';
import { randomToken } from '../../_shared/crypto.ts';
import { featuresShownTo } from '../../_shared/features.ts';
import { queueFirstImport } from '../../_shared/firstImport.ts';
import { type GoogleAccountRow, googleAccounts } from '../../_shared/googleAccounts.ts';
import { badRequest, HttpError, json, readJson } from '../../_shared/http.ts';
import { slot } from '../../_shared/ingest/util.ts';
import { isMember } from '../../_shared/membership.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { providerSecret } from '../../_shared/secrets.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';
import { heldElsewhere } from './googleAccounts.ts';
import { admit } from './groups.ts';

export const PURPOSE = 'composio_connect';
const ATTEMPT_MS = 20 * 60_000;
export const DEFAULT_MAX_STUDENTS = 300;

export interface Attempt {
  service: ConnectService;
  connectionId: string;
  /** a school check, and the group it is for */
  group?: string;
  /** who Composio made it for, when that is not the student's Orbit id (a sign-in) */
  owner?: string;
  /** Composio's link, when the student goes by way of /auth/composio/go */
  url?: string;
}

/** Composio is set to hold each connection at Orbit's callback until Orbit says who came back (composioSignIn.ts). */
export const verifierOn = async (ctx: Ctx): Promise<boolean> =>
  !!ctx.env.functionsUrl &&
  (await providerSecret(() => undefined, ctx.db, 'ORBIT_COMPOSIO_VERIFIER'))?.trim().toLowerCase() === 'on';

const can = (scopes: readonly string[], end: string) => scopes.some((s) => s.endsWith(end));
export const hasMail = (s: readonly string[]) => can(s, 'gmail.readonly') && can(s, 'gmail.send');
const hasCalendar = (s: readonly string[]) => can(s, 'calendar.events');

/** What to connect next: both at once when Composio is set up that way, else mail and then the calendar. */
function nextService(cfg: ComposioConfig, acct: GoogleAccountRow): ConnectService | undefined {
  const live = acct.via === 'composio' && acct.status === 'active';
  const mail = live && hasMail(acct.scopes);
  const calendar = live && hasCalendar(acct.scopes);
  if (cfg.googleConfig) return mail && calendar ? undefined : 'google';
  if (!mail) return 'mail';
  return cfg.calendarConfig && !calendar ? 'calendar' : undefined;
}

async function allowed(ctx: Ctx): Promise<ComposioConfig> {
  const shown = await featuresShownTo(ctx.db, ctx.env.features ?? [], isOwner(ctx));
  if (!shown.includes('google_via_composio'))
    throw new HttpError(404, 'not_found', 'That is not available yet.');
  const cfg = composioConfigOf(ctx.services().env);
  if (!cfg) throw new HttpError(503, 'unconfigured', 'Connecting Gmail is not set up yet.');
  return cfg;
}

/** The sign-in account, which is the only one connected this way. */
async function primary(ctx: Ctx, userId = ctx.userId!): Promise<GoogleAccountRow> {
  const acct = (await googleAccounts(ctx.db, userId))[0];
  if (!acct) throw new HttpError(409, 'not_connected', 'Sign in with Google first.');
  return acct;
}

/** The page each place that connects is on, to come back to: setup's Welcome, setup's connect screen. */
const BACK: Record<string, string> = { welcome: '/onboarding/0', onboarding: '/onboarding/mail' };

export async function connectStart(ctx: Ctx): Promise<Response> {
  const body = (await readJson(ctx.req, { optional: true })) as {
    from?: unknown;
    group?: unknown;
  };
  const cfg = await allowed(ctx);
  if (body.group !== undefined) return schoolStart(ctx, cfg, body.group);
  const acct = await primary(ctx);
  const service = nextService(cfg, acct);
  if (!service) throw new HttpError(409, 'already_connected', 'Gmail and Calendar are already connected.');
  if (acct.via !== 'composio') {
    const max = Number(ctx.services().env.composioMaxStudents);
    const [n] = await ctx.db.sql<{ n: number }>`
      select count(distinct user_id)::int as n from orbit.integration_accounts where via = 'composio'`;
    if (Number(n?.n ?? 0) >= (Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_STUDENTS))
      throw new HttpError(409, 'full', 'Connecting Gmail is full right now. Try again in a few days.');
  }
  const back = (typeof body.from === 'string' && BACK[body.from]) || '/settings/integrations';
  return open(ctx, cfg, { service, back });
}

/**
 * A school address, proved with whichever Google account the student picks. The calendar's permission is asked for where
 * there is one: its id is the account's address, and it leaves their school mail alone.
 */
async function schoolStart(ctx: Ctx, cfg: ComposioConfig, slug: unknown): Promise<Response> {
  const def = schoolGroup(typeof slug === 'string' ? slug : undefined);
  if (!def || def.open) throw badRequest('group is a school group');
  const service = cfg.calendarConfig ? 'calendar' : cfg.googleConfig ? 'google' : 'mail';
  return open(ctx, cfg, { service, back: '/friends', group: def.slug });
}

/** Google's screen, and the attempt kept until the student is back. */
async function open(
  ctx: Ctx,
  cfg: ComposioConfig,
  { service, back, group }: { service: ConnectService; back: string; group?: string },
): Promise<Response> {
  const userId = ctx.userId!;
  const state = randomToken(32);
  let made: Awaited<ReturnType<typeof startConnection>>;
  try {
    made = await startConnection(cfg, ctx.fetch, {
      userId,
      service,
      callbackUrl: `${ctx.env.appUrl}${back}?connect=${state}`,
    });
  } catch {
    throw new HttpError(502, 'upstream', 'Google could not be opened. Try again in a minute.');
  }
  const now = ctx.now();
  const byWay = await verifierOn(ctx);
  const details: Attempt = {
    service,
    connectionId: made.connectionId,
    ...(group ? { group } : {}),
    ...(byWay ? { url: made.url } : {}),
  };
  await ctx.db.sql`
    insert into orbit.oauth_states (state, code_verifier, redirect_to, user_id, scopes, purpose, details, created_at,
                                    expires_at)
    values (${state}, '', ${back}, ${userId}::uuid, ${[]}::text[], ${PURPOSE}, ${details}::jsonb,
            ${now}::timestamptz, ${new Date(now.getTime() + ATTEMPT_MS)}::timestamptz)`;
  const url = byWay ? `${ctx.env.functionsUrl}/orbit-api/auth/composio/go?state=${state}` : made.url;
  return json(200, { url, service } satisfies GoogleConnectStartResponse);
}

interface Identity {
  sub?: string;
  email?: string;
  scopes: string[];
  name?: string;
  givenName?: string;
  familyName?: string;
  picture?: string;
}

/** Whose Google a connection is and what it may do, from Google's own answer to the connection's token. */
export async function whose(
  ctx: Ctx,
  apiKey: string,
  a: Attempt,
  named = false,
): Promise<Identity | undefined> {
  const ids: ConnectionIds =
    a.service === 'calendar' ? { calendar: a.connectionId } : { mail: a.connectionId, mailOwner: a.owner };
  // a sign-in is nobody's call yet, so it is not counted against anyone
  const ask = composioFetch(ctx.fetch, { apiKey, db: ctx.userId ? ctx.db : undefined });
  const get = async (url: string) => {
    const res = await ask(url, {
      headers: { authorization: `Bearer ${composioTicket({ userId: ctx.userId ?? '', ids, cap: 0 })}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return undefined;
    }
    return (await res.json()) as Record<string, unknown>;
  };
  // the calendar connection answers under a calendar address only, so the token question is asked of whichever there is
  const token = await get(
    a.service === 'calendar'
      ? 'https://www.googleapis.com/calendar/v3/calendars/primary'
      : 'https://www.googleapis.com/oauth2/v3/tokeninfo',
  );
  if (!token) return undefined;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  // the main calendar's id is the account's address; reading it proves the calendar permission
  if (a.service === 'calendar')
    return { email: text(token.id), scopes: narrowScopes(['https://www.googleapis.com/auth/calendar']) };
  const who = named
    ? await get('https://www.googleapis.com/oauth2/v3/userinfo').catch(() => undefined)
    : undefined;
  const verified = token.email_verified === true || token.email_verified === 'true';
  return {
    sub: text(token.sub),
    email: verified ? text(token.email) : undefined,
    scopes: narrowScopes((text(token.scope) ?? '').split(/\s+/).filter(Boolean)),
    ...(who && who.sub === token.sub
      ? {
          name: text(who.name),
          givenName: text(who.given_name),
          familyName: text(who.family_name),
          picture: text(who.picture),
        }
      : {}),
  };
}

/** In, when Google says the address is at the school and no other Orbit account holds it. */
async function proveSchool(
  ctx: Ctx,
  def: SchoolGroupDef | undefined,
  id: Identity,
): Promise<GoogleConnectFinishResponse> {
  if (!def || !id.email) return { status: 'failed' };
  if (!emailInSchoolGroup(id.email, def)) return { status: 'wrong_school', email: id.email };
  if (await heldElsewhere(ctx.db, ctx.userId!, id.sub ?? '', id.email)) return { status: 'in_use' };
  await admit(ctx, def, 'email');
  return { status: 'joined' };
}

/** Makes a finished connection the student's own: stored, what it replaced let go, and the first reads queued. */
export async function attachConnection(
  ctx: Ctx,
  cfg: ComposioConfig,
  userId: string,
  attempt: Attempt,
  granted: string[],
): Promise<{ acct: GoogleAccountRow; scopes: string[] }> {
  const acct = await primary(ctx, userId);
  const was = acct.via === 'composio' ? (acct.connectionIds ?? {}) : {};
  const ids: ConnectionIds =
    attempt.service === 'google'
      ? { mail: attempt.connectionId, calendar: attempt.connectionId }
      : { ...was, [attempt.service]: attempt.connectionId };
  if (attempt.service !== 'calendar') {
    delete ids.mailOwner;
    if (attempt.owner) ids.mailOwner = attempt.owner;
  }
  // a calendar connection that ended is what may have signed the account out: kept, it would do so again at once
  const calendar = ids.calendar;
  const calendarDead =
    attempt.service === 'mail' &&
    !!calendar &&
    ['ended', 'gone'].includes(await connectionState(cfg.apiKey, ctx.fetch, calendar).catch(() => 'active'));
  if (calendarDead) delete ids.calendar;
  // a reconnected mailbox keeps the calendar it had, and the other way round
  const isCal = (s: string) => s.includes('/auth/calendar');
  const kept =
    acct.via !== 'composio' || attempt.service === 'google'
      ? []
      : acct.scopes.filter((s) => (attempt.service === 'mail' ? isCal(s) && !calendarDead : !isCal(s)));
  const scopes = [...new Set([...kept, ...granted])];
  await ctx.db.sql`
    update orbit.integration_accounts
       set via = 'composio', connection_ids = ${ids}::jsonb, scopes = ${scopes}::text[], status = 'active',
           last_error = null, watch_expires_at = null
     where id = ${acct.id}::uuid and user_id = ${userId}::uuid and provider = 'google'`;
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', 'google.connected_via_composio', 'integration_accounts', ${acct.id},
            ${{ service: attempt.service }}::jsonb)`;
  // what this one replaced is let go; one left behind would only be an unused connection
  const inUse = new Set([ids.mail, ids.calendar]);
  for (const old of new Set([was.mail, was.calendar]))
    if (old && !inUse.has(old)) await deleteConnection(cfg.apiKey, ctx.fetch, old).catch(() => false);

  // nobody's mail is read before they are a member; the first import then starts with the membership
  if (!(await isMember(ctx.db, userId, ctx.env.ownerId))) return { acct, scopes };
  const q = sqlQueue(ctx.db);
  const s = slot(ctx.now());
  const [sync] = await ctx.db.sql<{ phase: string | null }>`
    select sync_state->'gmail'->'backfill'->>'phase' as phase from orbit.integration_accounts
     where id = ${acct.id}::uuid`;
  if (attempt.service !== 'calendar' && sync?.phase !== 'complete') await queueFirstImport(ctx.db, userId);
  else if (attempt.service !== 'calendar')
    await q.enqueue({
      kind: 'sync.gmail.incremental',
      userId,
      payload: { reason: 'reconnect', accountId: acct.id },
      dedupeKey: `gmail-reconnect:${userId}:${acct.id}:${s}`,
    });
  if (attempt.service !== 'mail' && hasCalendar(scopes))
    await q.enqueue({
      kind: 'sync.calendar',
      userId,
      payload: { reason: 'connect', accountId: acct.id },
      dedupeKey: `calendar-connect:${userId}:${acct.id}:${s}`,
    });
  return { acct, scopes };
}

export async function connectFinish(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req);
  if (typeof body.state !== 'string' || !body.state) throw badRequest('state is required');
  const userId = ctx.userId!;
  const cfg = await allowed(ctx);
  let group: Attempt['group'];
  // a school check's answers name its group, so the right card says how it went
  const done = (r: GoogleConnectFinishResponse) => {
    const def = schoolGroup(group);
    return json(200, def ? { ...r, group: def.slug } : r);
  };
  const [st] = await ctx.db.sql<{ details: Attempt; expires_at: Date }>`
    select details, expires_at from orbit.oauth_states
     where state = ${body.state} and user_id = ${userId}::uuid and purpose = ${PURPOSE}`;
  group = st?.details.group;
  if (!st || new Date(st.expires_at).getTime() < ctx.now().getTime()) return done({ status: 'expired' });
  const attempt = st.details;
  let where: Awaited<ReturnType<typeof connectionState>>;
  try {
    where = await connectionState(cfg.apiKey, ctx.fetch, attempt.connectionId);
  } catch {
    return done({ status: 'waiting' });
  }
  // Composio may still be finishing: the attempt stays, and the app asks again
  if (where === 'waiting') return done({ status: 'waiting' });
  // one answer for each attempt, whichever of two tabs gets here first
  const [mine] = await ctx.db.sql<{ state: string }>`
    delete from orbit.oauth_states where state = ${body.state} and user_id = ${userId}::uuid returning state`;
  if (!mine) return done({ status: 'expired' });
  if (where !== 'active') return done({ status: 'denied' });

  const letGo = () => deleteConnection(cfg.apiKey, ctx.fetch, attempt.connectionId).catch(() => false);
  const id = await whose(ctx, cfg.apiKey, attempt).catch(() => undefined);
  if (!id) {
    await letGo();
    return done({ status: 'failed' });
  }
  if (attempt.group) {
    await letGo();
    return done(await proveSchool(ctx, schoolGroup(attempt.group), id));
  }
  const [me] = await ctx.db.sql<{ google_sub: string; email: string }>`
    select google_sub, email from orbit.users where id = ${userId}::uuid and deleted_at is null`;
  const same = id.sub
    ? id.sub === me?.google_sub
    : !!id.email && id.email.toLowerCase() === me?.email.toLowerCase();
  if (!same) {
    await letGo();
    return done({ status: 'wrong_account', email: me?.email });
  }
  if (attempt.service !== 'calendar' && !hasMail(id.scopes)) {
    await letGo();
    return done({ status: 'missing_permission' });
  }

  const { acct, scopes } = await attachConnection(ctx, cfg, userId, attempt, id.scopes);
  const next = nextService(cfg, { ...acct, via: 'composio', status: 'active', scopes });
  return done({ status: 'connected', ...(next ? { next } : {}) });
}

export const googleConnectRoutes: Record<string, Route> = {
  '/google/connect/start': { method: 'POST', auth: true, run: connectStart },
  '/google/connect/finish': { method: 'POST', auth: true, run: connectFinish },
};
