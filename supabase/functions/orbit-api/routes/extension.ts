/**
 * Orbit's Chrome extension (the contract: core extension/api.ts). It brings the student's LinkedIn connections in from
 * their own browser, and beside a LinkedIn profile it shows who can introduce them.
 *   POST /extension/pair         (the session)  → a one-time code, good for two minutes
 *   POST /extension/token        (the code)     → the extension's own token
 *   GET  /extension/state        who is signed in, where their network came from, how the reader paces itself
 *   POST /extension/connections  up to 100 connections: checked here, filed by the worker (sync.linkedin.extension)
 *   POST /extension/lookup       the ways in to the profile on screen (_shared/paths/lookup.ts); never adds the person.
 *                                `deep` asks LinkedIn and the warm-intro service too, for a member only
 *   POST /extension/ask          a friend: the same ask as /friends/asks. Someone else: the ask is written down so its
 *                                outcome can be followed; the student sends the message themselves on LinkedIn
 *   POST /extension/remove       (the token or the session) → what only the extension brought is taken out
 *   POST /extension/keep         (the session) {personIds} → people LinkedIn's own file holds too: a remove leaves them.
 *                                The file is read in the browser, so only the web app can say
 *   POST /extension/signout      this token stops working
 *
 * All of it is free, so none of it spends: no Unipile, Village or model call is made here for a student without a
 * membership (a deep lookup, and an ask to a friend that also goes out on LinkedIn, are a member's; ctx.unpaid).
 */

import {
  EXTENSION_BATCH_MAX,
  EXTENSION_NOTE_MAX,
  type ExtensionAskResponse,
  type ExtensionConnection,
  type ExtensionConnectionsResponse,
  type ExtensionPairResponse,
  type ExtensionProfile,
  type ExtensionRemoveResponse,
  type ExtensionStateResponse,
  type ExtensionTokenResponse,
} from '@orbit/core/extension/api';
import { looksLikeMinor } from '@orbit/core/safety/rules';
import { isLinkedInMemberId } from '@orbit/core/text/normalize';
import { behindOf } from '../../_shared/behind.ts';
import { sha256Hex } from '../../_shared/crypto.ts';
import {
  createPairCode,
  EXTENSION_JOB,
  EXTENSION_PROVIDER,
  type ExtensionState,
  extensionWaiting,
  FIRST_DEGREE,
  readerSettings,
  redeemPairCode,
} from '../../_shared/extension.ts';
import { removeExtensionImport } from '../../_shared/extensionRemove.ts';
import { badRequest, HttpError, json, readJson } from '../../_shared/http.ts';
import { createPerson } from '../../_shared/paths/find.ts';
import {
  leftAlone,
  lookupProfile,
  openAsks,
  personForProfile,
  profileKeys,
} from '../../_shared/paths/lookup.ts';
import { openIntroRequest } from '../../_shared/paths/outcomes.ts';
import { parseHeadline } from '../../_shared/providers/unipileSync.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { type Bucket, ipBuckets, userBuckets } from '../../_shared/ratelimit.ts';
import { iso } from '../../_shared/rows.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import type { Ctx, Route } from '../api.ts';
import { optWords, text, UUID, uuid } from './body.ts';
import { askFriend, askReach } from './friends.ts';

/** 100 connections with long headlines and photo links are about 100 KB. */
const MAX_BODY = 256_000;
const PAIRS_PER_DAY = 10;
/** per address, and a whole campus can share one; the code itself is long, used once and gone in two minutes */
const TOKENS_PER_MINUTE = 120;
const POSTS_PER_MINUTE = 30;
const POSTS_PER_DAY = 3000;
const PEOPLE_PER_DAY = 30_000;
/** whole-network runs a day; going on with a run that stopped is not a new one */
const FULL_RUNS_PER_DAY = 3;
const LOOKUPS = { perMinute: 40, perDay: 1500 };
/** a lookup that asks LinkedIn and the warm-intro service: each may cost, and LinkedIn sees it */
const DEEP_LOOKUPS = { perMinute: 6, perDay: 100 };
/** people a file import found again, told a page at a time */
const KEEPS = { perMinute: 30, perDay: 300 };
const KEEP_MAX = 2000;
/** the names LinkedIn puts on a profile are two or three; more are not read */
const MUTUALS_MAX = 10;

async function take(ctx: Ctx, buckets: Bucket[]): Promise<void> {
  let verdict: { allowed: boolean; over?: string };
  try {
    verdict = await ctx.take(buckets);
  } catch {
    throw new HttpError(503, 'unavailable', 'unavailable right now');
  }
  if (!verdict.allowed)
    throw verdict.over?.includes(':min:')
      ? limited('minute', 'Too many requests. Try again in a bit.')
      : limited('day', 'That is all for today. Try again tomorrow.');
}

/** A 429 the extension can act on: it waits out a minute, and stops until tomorrow for a day (as api.ts limit()). */
const limited = (over: 'minute' | 'day', message: string) =>
  new HttpError(429, 'rate_limited', message, {
    'x-orbit-limit': over,
    ...(over === 'minute' ? { 'retry-after': '30' } : {}),
  });

// ---- signing in ---------------------------------------------------------------------------------------------------

async function pair(ctx: Ctx): Promise<Response> {
  await take(
    ctx,
    userBuckets('ext:pair', ctx.who!, ctx.now(), { perMinute: PAIRS_PER_DAY, perDay: PAIRS_PER_DAY }),
  );
  const out: ExtensionPairResponse = await createPairCode(ctx.db, ctx.userId!, ctx.now());
  return json(200, out);
}

async function token(ctx: Ctx): Promise<Response> {
  await take(ctx, ipBuckets('ext:token', ctx.visitor ?? 'unknown', ctx.now(), TOKENS_PER_MINUTE));
  const b = await readJson(ctx.req, { maxBytes: 4000 });
  const code = text(b, 'code', 200);
  const version = text(b, 'version', 32);
  if (!/^[\w.+-]+$/.test(version)) throw badRequest('version is not a version');
  const got = await redeemPairCode(ctx.db, code, version, ctx.now());
  if (!got) throw new HttpError(400, 'bad_code', 'That code was used already or is too old. Connect again.');
  const out: ExtensionTokenResponse = got;
  return json(200, out);
}

async function signout(ctx: Ctx): Promise<Response> {
  await ctx.db.sql`
    update orbit.extension_tokens set revoked_at = ${ctx.now()}::timestamptz
     where id = ${ctx.extensionTokenId!}::uuid and revoked_at is null`;
  return new Response(null, { status: 204 });
}

// ---- where things stand -------------------------------------------------------------------------------------------

/** The reader's settings: the function's env, else the value stored in the database, which needs no new deploy. */
async function reader(ctx: Ctx) {
  const raw = ctx.env.extensionReader ?? (await ctx.secret('ORBIT_EXTENSION_READER').catch(() => undefined));
  return readerSettings(raw);
}

async function state(ctx: Ctx): Promise<Response> {
  const { db } = ctx;
  const me = ctx.userId!;
  const [[u], [n], accounts, waiting, settings] = await Promise.all([
    db.sql<{
      email: string;
      full_name: string | null;
      first_name: string | null;
      avatar_url: string | null;
      friends: number;
    }>`
      select u.email, u.full_name, u.first_name, u.avatar_url,
             (select count(*)::int from orbit.friendships f
               where f.status = 'active' and (f.a = u.id or f.b = u.id)) as friends
        from orbit.users u where u.id = ${me}::uuid`,
    db.query<{ n: number }>(
      `select count(*)::int as n from orbit.people p
        where p.user_id = $1::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
          and ${FIRST_DEGREE}`,
      [me],
    ),
    db.sql<{ provider: string; status: string; last_synced_at: Date | string | null }>`
      select provider, status, last_synced_at from orbit.integration_accounts
       where user_id = ${me}::uuid and provider in ('linkedin', ${EXTENSION_PROVIDER})`,
    extensionWaiting(db, me),
    reader(ctx),
  ]);
  const connected = accounts.find((a) => a.provider === 'linkedin' && a.status !== 'revoked');
  const brought = accounts.find((a) => a.provider === EXTENSION_PROVIDER);
  const connections = n?.n ?? 0;
  const from = connected?.last_synced_at
    ? ('linkedin' as const)
    : brought
      ? ('extension' as const)
      : connections
        ? ('file' as const)
        : null;
  const at = iso(from === 'linkedin' ? connected?.last_synced_at : brought?.last_synced_at);
  const name = u!.full_name?.trim() || u!.first_name?.trim() || u!.email.split('@')[0]!;
  const out: ExtensionStateResponse = {
    user: {
      id: me,
      name,
      firstName: u!.first_name?.trim() || name.split(/\s+/)[0]!,
      ...(u!.avatar_url ? { photoUrl: u!.avatar_url } : {}),
    },
    network: {
      connections,
      from,
      ...(at ? { lastImportAt: at } : {}),
      waiting,
      // the first accepted post writes the row, a refused one leaves none, and remove deletes it
      imported: !!brought,
    },
    friends: u!.friends,
    reader: settings,
  };
  return json(200, out);
}

// ---- checking what comes in -----------------------------------------------------------------------------------------

const SLUG = /^[\p{L}\p{N}\p{M}%._~'’-]{1,200}$/u;

function slugOf(v: unknown, key: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !SLUG.test(v)) throw badRequest(`${key} is not a LinkedIn name`);
  // a member id keeps its case, a public name has none
  return isLinkedInMemberId(v) ? v : v.toLowerCase();
}

function memberIdOf(v: unknown, key: string): string {
  if (typeof v !== 'string' || v.length > 100 || !isLinkedInMemberId(v))
    throw badRequest(`${key} is not a LinkedIn member id`);
  return v;
}

/** A photo on LinkedIn's own host; any other address is dropped, never stored. */
function photoOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 1000) return undefined;
  try {
    const u = new URL(v);
    const ours = u.protocol === 'https:' && !u.username && !u.password && !u.port;
    return ours && /(^|\.)licdn\.com$/.test(u.hostname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** When the two connected: a time between LinkedIn's start and tomorrow, else nothing. */
function connectedAtOf(v: unknown, now: Date): string | undefined {
  if (typeof v !== 'string' || v.length > 40) return undefined;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t < Date.UTC(2003, 0, 1) || t > now.getTime() + 86_400_000) return undefined;
  return new Date(t).toISOString();
}

function object(v: unknown, key: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest(`${key} must be an object`);
  return v as Record<string, unknown>;
}

/** Undefined for someone with no name (LinkedIn's "LinkedIn Member"): nobody to add. */
function connectionOf(v: unknown, now: Date): ExtensionConnection | undefined {
  const c = object(v, 'each connection');
  const memberId = memberIdOf(c.memberId, 'memberId');
  const slug = slugOf(c.slug, 'slug');
  const firstName = optWords(c.firstName, 'firstName', 100) ?? '';
  const lastName = optWords(c.lastName, 'lastName', 100) ?? '';
  const headline = optWords(c.headline, 'headline', 400);
  if (!firstName && !lastName) return undefined;
  const photoUrl = photoOf(c.photoUrl);
  const connectedAt = connectedAtOf(c.connectedAt, now);
  return {
    memberId,
    ...(slug && !isLinkedInMemberId(slug) ? { slug } : {}),
    firstName,
    lastName,
    ...(headline ? { headline } : {}),
    ...(photoUrl ? { photoUrl } : {}),
    ...(connectedAt ? { connectedAt } : {}),
  };
}

function profileOf(v: unknown): ExtensionProfile {
  const p = object(v, 'profile');
  const slug = slugOf(p.slug, 'slug');
  if (!slug) throw badRequest('slug is required');
  const name = optWords(p.name, 'name', 200);
  if (!name) throw badRequest('name is required');
  const memberId = p.memberId ? memberIdOf(p.memberId, 'memberId') : undefined;
  const headline = optWords(p.headline, 'headline', 400);
  const company = optWords(p.company, 'company', 200);
  const photoUrl = photoOf(p.photoUrl);
  const degree = p.degree === 1 || p.degree === 2 || p.degree === 3 ? p.degree : undefined;
  if (p.mutuals !== undefined && !Array.isArray(p.mutuals)) throw badRequest('mutuals is a list');
  const mutuals = ((p.mutuals as unknown[] | undefined) ?? []).slice(0, MUTUALS_MAX).flatMap((m) => {
    const o = object(m, 'each mutual');
    const who = optWords(o.name, 'name', 200);
    const s = slugOf(o.slug, 'slug');
    return who ? [{ name: who, ...(s ? { slug: s } : {}) }] : [];
  });
  return {
    slug,
    name,
    ...(memberId ? { memberId } : {}),
    ...(headline ? { headline } : {}),
    ...(company ? { company } : {}),
    ...(photoUrl ? { photoUrl } : {}),
    ...(degree ? { degree } : {}),
    ...(mutuals.length ? { mutuals } : {}),
  };
}

// ---- the import -----------------------------------------------------------------------------------------------------

const otherLinkedin = () =>
  new HttpError(
    409,
    'other_linkedin',
    'This LinkedIn is not the one your connections in Orbit came from. Sign in to that one, or take the import out first.',
  );

async function connections(ctx: Ctx): Promise<Response> {
  const { db } = ctx;
  const me = ctx.userId!;
  const now = ctx.now();
  await take(
    ctx,
    userBuckets('ext:post', ctx.who!, now, { perMinute: POSTS_PER_MINUTE, perDay: POSTS_PER_DAY }),
  );
  const b = await readJson(ctx.req, { maxBytes: MAX_BODY });
  if (!(await reader(ctx)).on) throw new HttpError(409, 'import_off', 'Imports are paused for now.');
  const runId = text(b, 'runId', 64);
  if (!/^[\w-]{6,64}$/.test(runId)) throw badRequest('runId is not an id');
  if (b.mode !== 'full' && b.mode !== 'update') throw badRequest('mode is full or update');
  const mode = b.mode;
  if (!Array.isArray(b.connections)) throw badRequest('connections is a list');
  if (b.connections.length > EXTENSION_BATCH_MAX)
    throw badRequest(`at most ${EXTENSION_BATCH_MAX} connections at a time`);
  const done = b.done === true;
  let self: { memberId: string; slug?: string } | undefined;
  if (b.self !== undefined && b.self !== null) {
    const s = object(b.self, 'self');
    const slug = slugOf(s.slug, 'slug');
    self = {
      memberId: memberIdOf(s.memberId, 'memberId'),
      ...(slug && !isLinkedInMemberId(slug) ? { slug } : {}),
    };
  }
  // one of each, and never the student as their own connection
  const people = new Map<string, ExtensionConnection>();
  let bad = 0;
  let first: unknown;
  for (const v of b.connections) {
    try {
      const c = connectionOf(v, now);
      if (c && c.memberId !== self?.memberId) people.set(c.memberId, c);
    } catch (e) {
      // one odd row never costs the other ninety-nine: it is left out and counted
      if (!(e instanceof HttpError)) throw e;
      bad++;
      first ??= e;
    }
  }
  if (bad && bad === b.connections.length) throw first;
  if (bad)
    console.warn(
      `[orbit extension] rows left out=${bad} of ${b.connections.length}: ${(first as HttpError).message}`,
    );
  const posted = [...people.values()];
  // a post sent twice (an answer lost on the way) is one post
  const key = await sha256Hex(`${done}:${[...people.keys()].sort().join(',')}`);

  const result = await db.begin(async (tx) => {
    await tx.sql`
      insert into orbit.integration_accounts (user_id, provider, status) values (${me}::uuid, ${EXTENSION_PROVIDER}, 'active')
      on conflict (user_id, provider) where provider <> 'google' do nothing`;
    const [row] = await tx.sql<{ state: ExtensionState | null; at: Date | string }>`
      select sync_state->'linkedin' as state, now() as at from orbit.integration_accounts
       where user_id = ${me}::uuid and provider = ${EXTENSION_PROVIDER}
         -- not "for update": that would wait for a post still being filed (handlers/linkedinExtension.ts)
         for no key update`;
    const was = row!.state ?? {};
    const fresh = was.runId !== runId;
    if ((fresh || !was.selfMemberId) && !self)
      throw badRequest('the first post of a run says whose LinkedIn it is');
    if (self) {
      if (was.selfMemberId && was.selfMemberId !== self.memberId) throw otherLinkedin();
      const [li] = await tx.sql<{ member: string | null }>`
        select sync_state->'linkedin'->>'selfMemberId' as member from orbit.integration_accounts
         where user_id = ${me}::uuid and provider = 'linkedin' and status <> 'revoked'`;
      if (li?.member && li.member !== self.memberId) throw otherLinkedin();
    }
    const day = now.toISOString().slice(0, 10);
    const today = was.day === day ? was : {};
    const runs = today.dayRuns ?? [];
    const newRun = mode === 'full' && !runs.includes(runId) && fresh;
    if (newRun && runs.length >= FULL_RUNS_PER_DAY)
      throw limited('day', 'Your whole network was read a few times today. Try again tomorrow.');
    if ((today.dayPeople ?? 0) + posted.length > PEOPLE_PER_DAY)
      throw limited('day', 'That is a lot of connections for one day. Go on tomorrow.');

    const queued =
      posted.length || done
        ? await sqlQueue(tx).enqueue({
            kind: EXTENSION_JOB,
            userId: me,
            payload: {
              runId,
              mode,
              // the database's own time: someone made after it is someone this import made
              at: iso(row!.at),
              ...(self ? { self } : {}),
              connections: posted,
              ...(done ? { done } : {}),
            },
            dedupeKey: `${EXTENSION_JOB}:${me}:${runId}:${key.slice(0, 32)}`,
          })
        : null;
    const next: ExtensionState = {
      ...was,
      ...(self ? { selfMemberId: self.memberId, selfSlug: self.slug ?? was.selfSlug } : {}),
      runId,
      mode,
      // a post sent again after its run ended starts nothing
      ...(queued === null && was.stage === 'done' && !fresh ? {} : { stage: 'relations' as const }),
      postedAt: now.toISOString(),
      day,
      dayPeople: (today.dayPeople ?? 0) + (queued === null ? 0 : posted.length),
      dayRuns: newRun ? [...runs, runId] : runs,
    };
    await tx.sql`
      update orbit.integration_accounts
         set status = 'active', sync_state = coalesce(sync_state, '{}'::jsonb) || ${{ linkedin: next }}::jsonb
       where user_id = ${me}::uuid and provider = ${EXTENSION_PROVIDER}`;
    if (fresh)
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${me}::uuid, 'user', 'linkedin.extension_import', 'integration_accounts', ${runId}, ${{ mode }}::jsonb)`;
    return { queued: queued === null ? 0 : posted.length };
  });

  const [known] = posted.length
    ? await db.query<{ n: number }>(
        // from the posted ids to their people, so it costs the same on a network of any size
        `with posted as materialized (select * from unnest($2::text[], $3::text[]) as c(member, slug)),
              hit as materialized (
                select c.member, i.person_id from posted c join orbit.person_identities i
                    on i.user_id = $1::uuid and i.kind = 'linkedin_member' and i.value_norm = c.member
                union all
                select c.member, i.person_id from posted c join orbit.person_identities i
                    on i.user_id = $1::uuid and i.kind = 'linkedin_slug' and i.value_norm = c.slug)
         select count(distinct hit.member)::int as n from hit join orbit.people p on p.id = hit.person_id
          where p.user_id = $1::uuid and p.deleted_at is null and not p.is_self and ${FIRST_DEGREE}`,
        [me, posted.map((c) => c.memberId), posted.map((c) => c.slug ?? null)],
      )
    : [];
  const out: ExtensionConnectionsResponse = { queued: result.queued, known: known?.n ?? 0 };
  return json(200, out);
}

async function remove(ctx: Ctx): Promise<Response> {
  const out: ExtensionRemoveResponse = {
    removed: await removeExtensionImport(ctx.db, ctx.userId!, ctx.now()),
  };
  return json(200, out);
}

async function keep(ctx: Ctx): Promise<Response> {
  await take(ctx, userBuckets('ext:keep', ctx.who!, ctx.now(), KEEPS));
  const { personIds } = await readJson(ctx.req, { maxBytes: 100_000 });
  if (!Array.isArray(personIds) || personIds.length > KEEP_MAX)
    throw badRequest(`personIds is a list of at most ${KEEP_MAX}`);
  if (!personIds.every((id) => typeof id === 'string' && UUID.test(id)))
    throw badRequest('personIds holds something that is not an id');
  const kept = await ctx.db.sql`
    delete from orbit.extension_people
     where user_id = ${ctx.userId!}::uuid and person_id = any(${personIds}::uuid[]) returning person_id`;
  return json(200, { kept: kept.length });
}

// ---- the ways in, and asking for one --------------------------------------------------------------------------------

async function lookup(ctx: Ctx): Promise<Response> {
  await take(ctx, userBuckets('ext:look', ctx.who!, ctx.now(), LOOKUPS));
  const b = await readJson(ctx.req, { maxBytes: 20_000 });
  const profile = profileOf(b.profile);
  const me = ctx.userId!;
  // without a membership a deep lookup is the quick one
  const deep = b.deep === true && !ctx.unpaid;
  if (deep) await take(ctx, userBuckets('ext:deep', ctx.who!, ctx.now(), DEEP_LOOKUPS));
  const src = await sourcesFor(ctx.db, me, ctx.offered);
  return json(
    200,
    await lookupProfile(ctx.db, me, profile, {
      now: ctx.now(),
      src,
      ...(ctx.unpaid ? {} : { outside: { deep, services: ctx.services(), behind: behindOf(ctx.waitUntil) } }),
      friendReach: async (friendUserId) =>
        // a LinkedIn message goes out through a paid service (friends.ts sendAsk)
        ctx.unpaid ? { ok: false, why: 'linkedin_not_connected' } : askReach(ctx.db, me, friendUserId),
    }),
  );
}

async function ask(ctx: Ctx): Promise<Response> {
  const b = await readJson(ctx.req, { maxBytes: 40_000 });
  if (b.kind === 'friend') {
    const linkedin = b.linkedin === true;
    const { ask: made, notSent } = await askFriend(ctx, {
      friendUserId: uuid(b, 'friendUserId'),
      targetPersonId: uuid(b, 'targetPersonId'),
      note: text(b, 'note', EXTENSION_NOTE_MAX),
      linkedin,
    });
    const out: ExtensionAskResponse = {
      at: made.createdAt,
      ...(linkedin ? { sent: !notSent } : {}),
      ...(notSent ? { why: notSent } : {}),
    };
    return json(200, out);
  }
  if (b.kind !== 'person') throw badRequest('kind is friend or person');
  return askPerson(ctx, b);
}

/** The ask is written down, nothing is sent: the student sends it themselves in LinkedIn's own message box. */
async function askPerson(ctx: Ctx, b: Record<string, unknown>): Promise<Response> {
  const { db } = ctx;
  const me = ctx.userId!;
  const now = ctx.now();
  const introducerId = uuid(b, 'introducerPersonId');
  const note = text(b, 'note', EXTENSION_NOTE_MAX);
  const profile = profileOf(b.profile);
  const route = object(b.route, 'route');
  const score = Number(route.score);
  if (!Number.isFinite(score) || score < 0 || score > 1) throw badRequest('the route has no score');
  if (!Array.isArray(route.hops) || route.hops.length < 2 || route.hops.length > 4)
    throw badRequest('the route has two to four steps');
  const steps = route.hops.map((v) => {
    const h = object(v, 'each step');
    if (typeof h.fromId !== 'string' || typeof h.toId !== 'string')
      throw badRequest('each step names two people');
    return {
      fromId: h.fromId.slice(0, 260),
      toId: h.toId.slice(0, 260),
      p: Math.min(1, Math.max(0, Number(h.weight) || 0)),
      kind: typeof h.type === 'string' ? h.type.slice(0, 40) : 'unknown',
    };
  });
  if (steps[0]!.fromId !== 'user' || steps[0]!.toId !== introducerId)
    throw badRequest('the route does not start with them');

  const [introducer] = await db.sql<{ off: boolean }>`
    select (do_not_contact or hidden_at is not null or coalesce(cold_pitch->>'verdict' = 'pitch', false)) as off
      from orbit.people
     where id = ${introducerId}::uuid and user_id = ${me}::uuid and not is_self and deleted_at is null
       and merged_into is null`;
  if (!introducer) throw new HttpError(404, 'not_found', 'no such person');
  if (introducer.off) throw new HttpError(409, 'do_not_contact', 'you marked them as not to be contacted');

  const keys = profileKeys(profile);
  const at = await db.begin(async (tx) => {
    // one at a time a student, so two presses make one person and one ask
    await tx.sql`select id from orbit.users where id = ${me}::uuid for update`;
    const found = await personForProfile(tx, me, keys);
    if (found?.isSelf) throw badRequest('that is you');
    if (found?.id === introducerId) throw badRequest('they are the person you want to meet');
    // whoever the lookup shows no way in to is not asked about either, however the route came here
    const role = parseHeadline(profile.headline);
    const [had] = found
      ? await tx.sql<{ title: string | null }>`select title from orbit.people where id = ${found.id}::uuid`
      : [];
    if (
      (found && (await leftAlone(tx, me, found.id))) ||
      looksLikeMinor({ title: had?.title ?? role.title, headline: profile.headline })
    )
      throw new HttpError(409, 'do_not_contact', 'they are not someone to be introduced to');
    const between = steps
      .slice(1)
      .map((h, i) => [h.fromId, i === steps.length - 2 ? found?.id : h.toId])
      .filter((x): x is [string, string] => x.every((id) => !!id && UUID.test(id)));
    const blocked = between.length
      ? await tx.sql`
          select 1 from orbit.blocked_pairs b
            join unnest(${between.map((x) => x[0])}::uuid[], ${between.map((x) => x[1])}::uuid[]) as h(a, z)
              on (b.a_person_id, b.b_person_id) in ((h.a, h.z), (h.z, h.a))
           where b.user_id = ${me}::uuid limit 1`
      : [];
    if (blocked.length) throw new HttpError(409, 'blocked_pair', 'you said the two do not know each other');
    // asked about, so now they are someone the student is trying to meet
    const id =
      found?.id ??
      (await createPerson(
        tx,
        me,
        {
          name: profile.name,
          linkedinUrl: `https://www.linkedin.com/in/${profile.slug}`,
          memberId: keys.memberId,
          headline: profile.headline,
          org: profile.company ?? role.company,
          title: role.title,
        },
        'paths',
      ));
    const waiting = (await openAsks(tx, me, id, [introducerId], now)).get(introducerId);
    if (waiting) return waiting;
    const last = steps.length - 1;
    const hops = steps.map((h, i) => ({ ...h, ...(i === last ? { toId: id } : {}) }));
    await openIntroRequest(tx, me, {
      introducerId,
      targetId: id,
      goalId: null,
      path: { nodes: ['user', ...hops.map((h) => h.toId)], hops, p: score, source: 'extension', note },
      pathScore: score,
      now,
    });
    return now.toISOString();
  });
  const out: ExtensionAskResponse = { at };
  return json(200, out);
}

export const extensionRoutes: Record<string, Route> = {
  '/extension/pair': { method: 'POST', auth: true, run: pair },
  '/extension/token': { method: 'POST', auth: false, run: token },
  '/extension/state': { method: 'GET', auth: 'extension', run: state },
  '/extension/connections': { method: 'POST', auth: 'extension', run: connections },
  '/extension/lookup': { method: 'POST', auth: 'extension', run: lookup },
  '/extension/ask': { method: 'POST', auth: 'extension', run: ask },
  '/extension/remove': { method: 'POST', auth: 'either', run: remove },
  '/extension/keep': { method: 'POST', auth: true, run: keep },
  '/extension/signout': { method: 'POST', auth: 'extension', run: signout },
};
