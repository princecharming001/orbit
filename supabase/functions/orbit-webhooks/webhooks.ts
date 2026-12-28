/**
 * orbit-webhooks: inbound pushes from Google Pub/Sub (Gmail) and Unipile (LinkedIn), §12.2 and §12.4. Each one is
 * authenticated by a shared secret compared in constant time, answered fast, and turned into a queued job; nothing
 * slow happens here.
 *
 *   POST /gmail?token=ORBIT_PUBSUB_TOKEN                Pub/Sub push → sync.gmail.incremental (gmail:<user>:<historyId>);
 *                                                        no token when Google signs it as GMAIL_PUBSUB_SENDER
 *   POST /unipile          x-orbit-webhook: secret      message_received → the message stored in its LinkedIn thread
 *                                                        + classify.message (the user's own: stored outbound only),
 *                                                        new_relation → the person and identities + score.person;
 *                                                        either from the author of a post the student commented on
 *                                                        lately → that author's pipeline card (comments/dm.ts),
 *                                                        account status → the account row
 *   POST /unipile/account?token=ORBIT_UNIPILE_WEBHOOK_SECRET[&provider=instagram]
 *                                                        hosted-auth notify: CREATION_SUCCESS | RECONNECTED → the
 *                                                        user's linkedin (or instagram) account (user id =
 *                                                        payload.name) + backfill (or the first days)
 *
 *   POST /zoom             x-zm-signature (ZOOM_WEBHOOK_SECRET_TOKEN)
 *                                                        endpoint.url_validation → the challenge answered;
 *                                                        recording.transcript_completed → noted on the host's zoom row
 *
 * Instagram (plan 43): a message on an Instagram account goes to the personal lane (_shared/social/chats.ts), never
 * to the LinkedIn chat writer, and only while the student has Instagram on; account status events update whichever
 * account they name.
 */

import type { OptionalSource } from '@orbit/core/sources';
import type { JWTVerifyGetKey } from 'jose';
import { authorWrote } from '../_shared/comments/dm.ts';
import { isUuid, timingSafeEqual } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import { isPubSubPush } from '../_shared/google.ts';
import {
  HttpError,
  json,
  type Logger,
  readJson,
  requestId,
  silentLogger,
  unconfigured,
} from '../_shared/http.ts';
import {
  CHAT_MAX_ATTENDEES,
  type ChatAttendeeInput,
  ingestRelations,
  storeChat,
} from '../_shared/ingest/linkedin.ts';
import { loadSelf } from '../_shared/ingest/util.ts';
import { type Queue, sqlQueue } from '../_shared/queue.ts';
import type { SocialMessage } from '../_shared/social/adapter.ts';
import { afterInbound, storeSocialChat } from '../_shared/social/chats.ts';
import { isOffered, sourceIsOn } from '../_shared/sources/states.ts';
import { zoomWebhook } from '../_shared/zoom.ts';
import { stripeEvent, stripeSigned } from './stripe.ts';

export interface WebhookDeps {
  db: Db | undefined;
  pubsubToken: string | undefined;
  /**
   * Who Pub/Sub signs its pushes as (GMAIL_PUBSUB_SENDER, the subscription's service account) and the address it signs
   * them for: then the push address needs no token in it. Undefined when not set.
   */
  pubsubSender?: () => Promise<{ audience: string; email: string; jwks?: JWTVerifyGetKey } | undefined>;
  unipileSecret: string | undefined;
  queue?: Queue;
  log?: Logger;
  /**
   * ORBIT_EXTRA_SOURCES (plan 43 §3.1), read once at cold start: the owner's env list. A writer for an optional source
   * asks `sourceIsOn(db, userId, source, offered)` before it stores anything; the owner's launch switches are joined
   * to this list there (`offeredNow`), so a source launched or stopped from Settings takes effect within a minute.
   */
  offered?: OptionalSource[];
  /** ZOOM_WEBHOOK_SECRET_TOKEN, read when a Zoom webhook arrives (a function secret, else orbit_private.secrets) */
  zoomSecret?: () => Promise<string | undefined>;
  /** the Stripe webhook endpoint's signing secret (ORBIT_STRIPE_WEBHOOK_SECRET, else the vault) */
  stripeSecret?: () => Promise<string | undefined>;
  now?: () => Date;
}

export function makeWebhookHandler(deps: WebhookDeps): (req: Request) => Promise<Response> {
  const log = deps.log ?? silentLogger;
  return async (req) => {
    const started = Date.now();
    const rid = requestId(req);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^.*\/orbit-webhooks(?=\/|$)/, '') || '/';
    let res: Response;
    let userId: string | null = null;
    try {
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'POST only');
      const queue = () => deps.queue ?? sqlQueue(deps.db!);
      if (path === '/gmail') {
        if (!deps.db || !(deps.pubsubToken || deps.pubsubSender)) return unconfigured();
        const sender = req.headers.has('authorization') ? await deps.pubsubSender?.() : undefined;
        const known =
          (!!deps.pubsubToken && (await timingSafeEqual(url.searchParams.get('token'), deps.pubsubToken))) ||
          (!!sender && (await isPubSubPush(req.headers.get('authorization'), sender)));
        if (!known) throw new HttpError(403, 'forbidden', 'bad token');
        userId = await gmailPush(deps.db, queue(), await body(req, 100_000));
        res = new Response(null, { status: 204 });
      } else if (path === '/unipile') {
        if (!deps.unipileSecret || !deps.db) return unconfigured();
        if (!(await timingSafeEqual(req.headers.get('x-orbit-webhook'), deps.unipileSecret)))
          throw new HttpError(401, 'unauthorized', 'bad signature');
        const out = await unipileEvent(
          deps.db,
          (db) => deps.queue ?? sqlQueue(db),
          await body(req),
          deps.offered ?? [],
        );
        userId = out.userId;
        res = json(200, { ok: true, result: out.result });
      } else if (path === '/unipile/account') {
        if (!deps.unipileSecret || !deps.db) return unconfigured();
        if (!(await timingSafeEqual(url.searchParams.get('token'), deps.unipileSecret)))
          throw new HttpError(403, 'forbidden', 'bad token');
        const provider = url.searchParams.get('provider') === 'instagram' ? 'instagram' : 'linkedin';
        const out = await unipileAccount(deps.db, queue(), await body(req), provider, deps.offered ?? []);
        userId = out.userId;
        res = json(200, { ok: true, result: out.result });
      } else if (path === '/zoom') {
        const secret = deps.db ? await deps.zoomSecret?.() : undefined;
        if (!secret || !deps.db) return unconfigured();
        const raw = await req.text();
        if (raw.length > 200_000) throw new HttpError(413, 'too_large', 'body too large');
        const out = await zoomWebhook(
          deps.db,
          secret,
          raw,
          {
            signature: req.headers.get('x-zm-signature'),
            timestamp: req.headers.get('x-zm-request-timestamp'),
          },
          (deps.now ?? (() => new Date()))(),
        );
        if (out.status === 401) throw new HttpError(401, 'unauthorized', 'bad signature');
        userId = out.userId ?? null;
        res = json(out.status, out.body ?? {});
      } else if (path === '/stripe') {
        const secret = deps.db ? await deps.stripeSecret?.() : undefined;
        if (!secret || !deps.db) return unconfigured();
        const raw = await req.text();
        if (raw.length > 500_000) throw new HttpError(413, 'too_large', 'body too large');
        const now = (deps.now ?? (() => new Date()))();
        if (!(await stripeSigned(raw, req.headers.get('stripe-signature'), secret, now)))
          throw new HttpError(401, 'unauthorized', 'bad signature');
        let event: Parameters<typeof stripeEvent>[1];
        try {
          event = JSON.parse(raw);
        } catch {
          throw new HttpError(400, 'bad_request', 'not JSON');
        }
        const out = await stripeEvent(deps.db, event);
        userId = out.userId;
        res = json(200, { ok: true, result: out.result });
      } else throw new HttpError(404, 'not_found', 'no such route');
    } catch (e) {
      // a provider retries on 5xx: worth it when the database hiccups, never for a bad secret or route
      res =
        e instanceof HttpError
          ? json(e.status, { error: { code: e.code, message: e.message } })
          : json(503, { error: { code: 'unavailable', message: 'try again' } });
    }
    await log.log({
      fn: 'orbit-webhooks',
      route: path,
      request_id: rid,
      status: res.status,
      duration_ms: Date.now() - started,
      userId,
    });
    return res;
  };
}

/** The JSON body; one that can never parse is acknowledged as empty so the provider stops retrying it. */
async function body(req: Request, maxBytes = 1_000_000): Promise<Record<string, unknown>> {
  try {
    return await readJson(req, { optional: true, maxBytes });
  } catch {
    return {};
  }
}

/** Decodes a Pub/Sub push envelope's `message.data` into Gmail's notification. */
export function decodePubSub(
  body: Record<string, unknown>,
): { emailAddress: string; historyId: string } | undefined {
  const message = body.message as { data?: unknown } | undefined;
  if (!message || typeof message.data !== 'string') return undefined;
  try {
    const bin = atob(message.data.replace(/-/g, '+').replace(/_/g, '/'));
    const text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const data = JSON.parse(text) as { emailAddress?: unknown; historyId?: unknown };
    if (
      typeof data.emailAddress !== 'string' ||
      (typeof data.historyId !== 'string' && typeof data.historyId !== 'number')
    )
      return undefined;
    const historyId = String(data.historyId);
    if (!/^\d{1,30}$/.test(historyId)) return undefined;
    return { emailAddress: data.emailAddress, historyId };
  } catch {
    return undefined;
  }
}

/**
 * Gmail push → one incremental sync per matching Google account per historyId. An address can be connected by more
 * than one student, and a student's several accounts each have their own history, so every matching row gets its own
 * job (the account id is in the dedupe key: history ids of two mailboxes are unrelated). Unknown or malformed pushes
 * are acknowledged. Returns the first matching student, or null when nobody matched.
 */
export async function gmailPush(db: Db, queue: Queue, body: Record<string, unknown>): Promise<string | null> {
  const n = decodePubSub(body);
  if (!n) return null;
  const accts = await db.sql<{ id: string; user_id: string }>`
    select a.id, a.user_id from orbit.integration_accounts a join orbit.users u on u.id = a.user_id
     where a.provider = 'google' and lower(a.email) = lower(${n.emailAddress}) and a.status = 'active'
       and u.deleted_at is null
     order by a.created_at, a.id`;
  for (const acct of accts)
    await queue.enqueue({
      kind: 'sync.gmail.incremental',
      userId: acct.user_id,
      payload: { historyId: n.historyId, reason: 'push', accountId: acct.id },
      dedupeKey: `gmail:${acct.id}:${n.historyId}`,
    });
  return accts[0]?.user_id ?? null;
}

/** Unipile account status → Orbit's integration status. */
export function accountStatus(
  message: string,
): 'active' | 'needs_reauth' | 'error' | 'connecting' | 'revoked' | undefined {
  const m = message.toUpperCase();
  if (['OK', 'SYNC_SUCCESS', 'RECONNECTED', 'CREATION_SUCCESS'].includes(m)) return 'active';
  if (m === 'CREDENTIALS') return 'needs_reauth';
  if (m === 'CONNECTING') return 'connecting';
  if (m === 'DELETED') return 'revoked';
  if (['ERROR', 'STOPPED', 'PERMISSIONS'].includes(m)) return 'error';
  return undefined;
}

/**
 * A message_received event: the message is stored in its LinkedIn thread (chats with more than 3 people are not
 * relationships and are skipped). The user's own message is stored as outbound and nothing else happens; a message
 * from someone else is classified and its sender re-scored.
 */
async function storeLinkedinMessage(
  db: Db,
  queue: Queue,
  userId: string,
  body: Record<string, unknown>,
  chatId: string,
  messageId: string,
): Promise<string> {
  const accountUser = str((body.account_info as { user_id?: unknown } | undefined)?.user_id);
  const sender = (body.sender ?? {}) as Record<string, unknown>;
  const senderId = str(sender.attendee_provider_id);
  const self = await loadSelf(db, userId);
  const ownIds = new Set([...self.memberIds, ...(accountUser ? [accountUser] : [])]);
  // the user's own messages come through this hook too (§12.3)
  const own = !!senderId && ownIds.has(senderId);
  const raw = Array.isArray(body.attendees) ? (body.attendees as Record<string, unknown>[]) : [];
  const attendees: ChatAttendeeInput[] = [];
  for (const a of [sender, ...raw]) {
    const providerId = str(a.attendee_provider_id);
    if (!providerId || attendees.some((x) => x.providerId === providerId)) continue;
    attendees.push({
      providerId,
      attendeeId: str(a.attendee_id) ?? null,
      name: str(a.attendee_name) ?? null,
      profileUrl: str(a.attendee_profile_url) ?? null,
      isSelf: ownIds.has(providerId),
    });
  }
  const people = attendees.filter((a) => !a.isSelf).length + 1;
  if (people > CHAT_MAX_ATTENDEES) return own ? 'own_message' : 'group_chat';
  const stored = await storeChat(
    db,
    userId,
    self,
    { id: chatId, attendees },
    [
      {
        id: messageId,
        text: str(body.message) ?? null,
        senderId: senderId ?? null,
        timestamp: str(body.timestamp) ?? new Date().toISOString(),
        isSender: own,
      },
    ],
    new Date(),
    ownIds,
  );
  if (own) return 'own_message';
  const row = stored.inbound[0];
  await queue.enqueue({
    kind: 'classify.message',
    userId,
    payload: {
      provider: 'linkedin',
      accountId: body.account_id,
      chatId,
      messageId,
      messageRowId: row?.id ?? null,
      timestamp: str(body.timestamp) ?? null,
    },
    dedupeKey: `classify:linkedin:${userId}:${messageId}`,
  });
  if (stored.personIds.length)
    await queue.enqueue({
      kind: 'score.person',
      userId,
      payload: { personIds: stored.personIds },
      dedupeKey: `score.person:${userId}:message:${messageId}`,
    });
  return 'queued';
}

async function firstSeen(db: Db, eventId: string): Promise<boolean> {
  const rows = await db.sql`
    insert into orbit.webhook_events (provider, event_id) values ('unipile', ${eventId})
    on conflict do nothing returning event_id`;
  return rows.length > 0;
}

async function linkedinUser(db: Db, accountId: unknown, only?: string): Promise<string | null> {
  const a = await unipileOwner(db, accountId, only);
  return a?.provider === 'linkedin' ? a.userId : null;
}

/** Whose Unipile account an event names, and which of their accounts it is (LinkedIn or Instagram). */
async function unipileOwner(
  db: Db,
  accountId: unknown,
  only?: string,
): Promise<{ userId: string; provider: 'linkedin' | 'instagram'; socialAccountId: string | null } | null> {
  if (typeof accountId !== 'string' || !accountId) return null;
  const [row] = await db.sql<{
    user_id: string;
    provider: 'linkedin' | 'instagram';
    social_account_id: string | null;
  }>`
    select a.user_id, a.provider, a.social_account_id from orbit.integration_accounts a
      join orbit.users u on u.id = a.user_id
     where a.provider in ('linkedin', 'instagram') and a.external_account_id = ${accountId} and u.deleted_at is null
       and (${only ?? null}::uuid is null or a.user_id = ${only ?? null}::uuid)
     order by (a.provider = 'linkedin') desc, a.created_at
     limit 1`;
  return row ? { userId: row.user_id, provider: row.provider, socialAccountId: row.social_account_id } : null;
}

/**
 * An Instagram message_received (plan 43 §3.9, §4 "Replies"): into the personal lane, keyed by Instagram's own id.
 * The student's own messages come through this hook too (the sender is the account's own user); one Orbit already
 * recorded when it sent it is not stored twice. A chat partner is offered to matching; a message on a chat the
 * student is waiting on moves it to "replied".
 */
async function storeInstagramMessage(
  db: Db,
  queue: Queue,
  owner: { userId: string; socialAccountId: string | null },
  body: Record<string, unknown>,
  chatId: string,
  messageId: string,
): Promise<string> {
  const userId = owner.userId;
  const me =
    str((body.account_info as { user_id?: unknown } | undefined)?.user_id) ?? owner.socialAccountId ?? '';
  const sender = (body.sender ?? {}) as Record<string, unknown>;
  const senderId = str(sender.attendee_provider_id) ?? '';
  const fromStudent = !!senderId && senderId === me;
  const external = str(body.provider_message_id) ?? messageId;
  if (fromStudent) {
    const sent = await db.sql`
      select 1 from orbit.messages where user_id = ${userId}::uuid and provider = 'instagram'
         and external_id in (${messageId}, ${external})`;
    if (sent.length) return 'own_message';
  }
  const raw = Array.isArray(body.attendees) ? (body.attendees as Record<string, unknown>[]) : [];
  const others: { accountId: string; name?: string }[] = [];
  const everyone = new Set<string>(me ? [me] : []);
  for (const a of [sender, ...raw]) {
    const id = str(a.attendee_provider_id);
    if (!id) continue;
    everyone.add(id);
    if (id === me || others.some((o) => o.accountId === id)) continue;
    others.push({ accountId: id, name: str(a.attendee_name) });
  }
  const text = (str(body.message) ?? '').trim();
  const at = str(body.timestamp);
  const m: SocialMessage = {
    messageId: external,
    chatId,
    at: at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : new Date().toISOString(),
    fromStudent,
    senderAccountId: senderId,
    text,
    hasWords: !!text,
  };
  const now = new Date();
  const stored = await storeSocialChat(
    db,
    userId,
    'instagram',
    { chatId, participants: Math.max(everyone.size, others.length + 1), others },
    [m],
    { now },
  );
  if (stored.skipped) return 'group_chat';
  if (stored.partner && !stored.partner.personId)
    await queue.enqueue({
      kind: 'social.match',
      userId,
      payload: { platform: 'instagram', accountIds: [stored.partner.accountId] },
      dedupeKey: `social.match:${userId}:instagram:${stored.partner.accountId}`,
    });
  if (fromStudent) return 'own_message';
  const r = await afterInbound(db, queue, userId, 'instagram', stored, now);
  return r.replied.length ? 'replied' : 'stored';
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/**
 * One LinkedIn can be shared by two Orbit accounts of the same person (one Unipile slot each LinkedIn, orbit-worker
 * shareSameLinkedin): an event for that account is handled once for every Orbit account that holds it, the first
 * (oldest) under the event's own ids and the others under ids suffixed with their user id.
 */
export async function unipileEvent(
  db: Db,
  queueFor: (db: Db) => Queue,
  body: Record<string, unknown>,
  /** the owner's env list (ORBIT_EXTRA_SOURCES); the launch switches are joined to it */
  offered: readonly OptionalSource[] = [],
): Promise<{ result: string; userId: string | null }> {
  const status = body.AccountStatus as Record<string, unknown> | undefined;
  const accountId = str(status && typeof status === 'object' ? status.account_id : body.account_id);
  const holders = accountId
    ? await db.sql<{ user_id: string }>`
        select a.user_id from orbit.integration_accounts a join orbit.users u on u.id = a.user_id
         where a.provider = 'linkedin' and a.external_account_id = ${accountId} and u.deleted_at is null
         order by a.created_at`
    : [];
  if (holders.length <= 1) return unipileEventFor(db, queueFor, body, offered);
  let out: { result: string; userId: string | null } = { result: 'ignored', userId: null };
  for (const [i, h] of holders.entries())
    out = await unipileEventFor(db, queueFor, body, offered, {
      only: h.user_id,
      key: i ? `:${h.user_id}` : '',
    });
  return out;
}

async function unipileEventFor(
  db: Db,
  queueFor: (db: Db) => Queue,
  body: Record<string, unknown>,
  offered: readonly OptionalSource[],
  scope: { only?: string; key: string } = { key: '' },
): Promise<{ result: string; userId: string | null }> {
  // account status webhooks wrap their fields in AccountStatus
  const status = body.AccountStatus as Record<string, unknown> | undefined;
  if (status && typeof status === 'object') {
    const owner = await unipileOwner(db, status.account_id, scope.only);
    const userId = owner?.userId ?? null;
    const next = accountStatus(String(status.message ?? ''));
    if (!owner || !next) return { result: 'ignored', userId };
    // a parked link (plan 35 E5) has no account at Unipile: only its student's reconnect brings it back; an
    // Instagram account held as a different account waits for the student, whatever Unipile says about it
    const changed = await db.sql`
      update orbit.integration_accounts
         set status = ${next}, last_error = ${next === 'active' ? null : String(status.message).slice(0, 40)}
       where user_id = ${owner.userId}::uuid and provider = ${owner.provider} and status <> 'parked'
         and not (status = 'error' and coalesce(last_error, '') = 'different_account')
      returning id`;
    // Instagram asked the student to confirm it is them: told once, everything else carries on (plan 43 §4)
    if (owner.provider === 'instagram' && next === 'needs_reauth' && changed.length)
      await db.sql`
        insert into orbit.notifications (user_id, kind, title, body, link)
        select ${owner.userId}::uuid, 'instagram_sign_in', 'Sign in to Instagram again',
               'Instagram asked to confirm it is you. Orbit carries on with everything else meanwhile.', '/settings'
         where not exists (select 1 from orbit.notifications where user_id = ${owner.userId}::uuid
                             and kind = 'instagram_sign_in' and read_at is null)`;
    return { result: `status:${next}`, userId };
  }

  const event = str(body.event);
  if (event === 'message_received') {
    const messageId = str(body.message_id);
    const chatId = str(body.chat_id);
    if (!messageId || !chatId) return { result: 'ignored', userId: null };
    const owner = await unipileOwner(db, body.account_id, scope.only);
    if (owner?.provider === 'instagram') {
      // nothing is stored while Instagram is not offered or the student has it off; the sync reads what arrived once
      // it is back on
      if (!(await sourceIsOn(db, owner.userId, 'instagram', offered)))
        return { result: 'source_off', userId: owner.userId };
      const result = await db.begin(async (tx) => {
        if (!(await firstSeen(tx, `instagram:${messageId}`))) return 'duplicate';
        return storeInstagramMessage(tx, queueFor(tx), owner, body, chatId, messageId);
      });
      return { result, userId: owner.userId };
    }
    const userId = owner?.provider === 'linkedin' ? owner.userId : null;
    if (!userId) return { result: 'unknown_account', userId: null };
    // the event id is recorded in the same transaction as the message, so a failed write is retried, not lost
    const result = await db.begin(async (tx) => {
      if (!(await firstSeen(tx, `${messageId}${scope.key}`))) return 'duplicate';
      return storeLinkedinMessage(tx, queueFor(tx), userId, body, chatId, messageId);
    });
    // someone else wrote (stored and queued): when they are the author of a post the student commented on, they join
    // the pipeline. After the message is kept, and never a reason for the webhook to fail
    if (result === 'queued') {
      const sender = (body.sender ?? {}) as Record<string, unknown>;
      const at = Date.parse(str(body.timestamp) ?? '');
      await afterComment(db, userId, {
        providerIds: [str(sender.attendee_provider_id) ?? ''],
        profileUrls: [str(sender.attendee_profile_url)],
        at: Number.isFinite(at) ? new Date(at) : new Date(),
      });
    }
    return { result, userId };
  }

  if (event === 'new_relation') {
    const providerId = str(body.user_provider_id);
    const userId = await linkedinUser(db, body.account_id, scope.only);
    if (!providerId || !userId) return { result: userId ? 'ignored' : 'unknown_account', userId };
    const result = await db.begin(async (tx) => {
      if (!(await firstSeen(tx, `relation:${body.account_id}:${providerId}${scope.key}`))) return 'duplicate';
      const now = new Date();
      const r = await ingestRelations(
        tx,
        userId,
        [
          {
            memberId: providerId,
            publicIdentifier: str(body.user_public_identifier) ?? null,
            profileUrl: str(body.user_profile_url) ?? null,
            fullName: str(body.user_full_name) ?? null,
            headline: str(body.user_headline) ?? null,
            photoUrl: str(body.user_picture_url) ?? null,
            connectedAt: now.toISOString(),
          },
        ],
        now,
        { queue: queueFor(tx) },
      );
      const personIds = [...r.byMember.values()];
      if (personIds.length)
        await queueFor(tx).enqueue({
          kind: 'score.person',
          userId,
          payload: { personIds },
          dedupeKey: `score.person:${userId}:relation:${providerId}`,
        });
      return 'stored';
    });
    if (result === 'stored')
      await afterComment(db, userId, {
        providerIds: [providerId],
        profileUrls: [str(body.user_profile_url)],
        at: new Date(),
      });
    return { result, userId };
  }

  return { result: 'ignored', userId: null };
}

/** The author of a post the student commented on wrote or connected: their pipeline card. Never fails the caller. */
async function afterComment(
  db: Db,
  userId: string,
  o: { providerIds: string[]; profileUrls: (string | undefined)[]; at: Date },
): Promise<void> {
  try {
    await authorWrote(db, userId, { ...o, now: new Date() });
  } catch (e) {
    console.warn('[orbit-webhooks] comments author', e instanceof Error ? e.message : e);
  }
}

/**
 * A parked link (plan 35 E5) coming back. Its Unipile account was deleted, so the new one has new chat and message
 * ids: the next pass resumes from where the last finished pass ended (`since`) instead of walking everything again.
 * It reads relations only back to `since` and chats with activity after it, and `floor` keeps any message from before
 * `since` out for good (those are stored already, under the old account's ids), so nothing is doubled.
 */
export function unparkState(li: Record<string, unknown>): Record<string, unknown> | undefined {
  const parked = li.parked as { since?: unknown; at?: unknown } | undefined;
  const since = typeof parked?.since === 'string' && parked.since ? parked.since : undefined;
  if (!since) return undefined;
  return { ...resumeFrom(li, since), unparkedAt: new Date().toISOString() };
}

/** The sync state of a pass that resumes at `since` under a new Unipile account (see unparkState). */
function resumeFrom(li: Record<string, unknown>, since: string): Record<string, unknown> {
  const { parked: _drop, ...rest } = li;
  return {
    ...rest,
    stage: 'relations',
    cursor: null,
    chatsCursor: null,
    chatIndex: 0,
    short: true,
    chatsAfter: since,
    resume: true,
    floor: typeof li.floor === 'string' && li.floor > since ? li.floor : since,
  };
}

/**
 * A link that was never parked coming back under a different Unipile account id (the student went through the hosted
 * sign-in again). The new account has new chat and message ids just as a parked one's does, so the unique key on a
 * message's id cannot tell an old message from a new one: without a floor the next pass stored the whole history a
 * second time. With a finished pass behind it the link resumes from that pass's end, as an unparked one does. With
 * none (the first walk was still going) the walk starts over, because the saved cursors page the old account; what
 * it already stored is then recognised by what it says (ingest/linkedin.ts storeChat). Undefined when there is no
 * sync state to carry over.
 */
export function reconnectState(li: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!Object.keys(li).length) return undefined;
  const since = [li.syncedAt, li.recentAt]
    .filter((d): d is string => typeof d === 'string' && !!d)
    .sort()
    .at(-1);
  if (since) return { ...resumeFrom(li, since), reconnectedAt: new Date().toISOString() };
  const { parked: _drop, chatsAfter: _after, ...rest } = li;
  return {
    ...rest,
    stage: 'relations',
    cursor: null,
    chatsCursor: null,
    chatIndex: 0,
    short: false,
    resume: false,
  };
}

/** Unipile's hosted-auth notify_url: the account was created (or reconnected) for the Orbit user named in `name`. */
export async function unipileAccount(
  db: Db,
  queue: Queue,
  body: Record<string, unknown>,
  provider: 'linkedin' | 'instagram' = 'linkedin',
  offered: readonly OptionalSource[] = [],
): Promise<{ result: string; userId: string | null }> {
  const status = String(body.status ?? '').toUpperCase();
  const accountId = str(body.account_id);
  const userId = isUuid(body.name) ? body.name : null;
  if (!['CREATION_SUCCESS', 'RECONNECTED'].includes(status) || !accountId || !userId)
    return { result: 'ignored', userId };
  const [user] = await db.sql`select 1 from orbit.users where id = ${userId}::uuid and deleted_at is null`;
  if (!user) return { result: 'unknown_user', userId: null };
  if (provider === 'instagram') {
    // Instagram not offered: nothing is stored (connecting is not offered either, so this is a stray notify)
    if (!(await isOffered(db, 'instagram', offered))) return { result: 'not_offered', userId };
    return instagramAccount(db, queue, userId, accountId, status);
  }
  const taken = await db.sql`
    select 1 from orbit.integration_accounts
     where provider = 'linkedin' and external_account_id = ${accountId} and user_id <> ${userId}::uuid
       and not exists (select 1 from orbit.integration_accounts m where m.user_id = ${userId}::uuid
                         and m.provider = 'linkedin' and m.external_account_id = ${accountId})`;
  if (taken.length) return { result: 'account_in_use', userId };
  const [prior] = await db.sql<{
    status: string;
    external_account_id: string | null;
    linkedin: Record<string, unknown> | null;
  }>`
    select status, external_account_id, sync_state -> 'linkedin' as linkedin from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin'`;
  await db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status, last_error)
    values (${userId}::uuid, 'linkedin', ${accountId}, 'active', null)
    on conflict (user_id, provider) where provider <> 'google' do update set
      external_account_id = excluded.external_account_id, status = 'active', last_error = null`;
  const unparked = prior?.status === 'parked' ? unparkState(prior.linkedin ?? {}) : undefined;
  // any other link whose Unipile account id is not the one it had: the floor applies to it as well, not only to a
  // parked one (a parked row has no account id, so a parked link without a `since` is covered here too)
  const moved = !!prior && prior.external_account_id !== accountId;
  const resumed = unparked ?? (moved ? reconnectState(prior.linkedin ?? {}) : undefined);
  if (resumed)
    await db.sql`
      update orbit.integration_accounts
         set sync_state = coalesce(sync_state, '{}'::jsonb) || jsonb_build_object('linkedin', ${resumed}::jsonb)
       where user_id = ${userId}::uuid and provider = 'linkedin'`;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, details)
    values (${userId}::uuid, 'system', ${unparked ? 'linkedin.unparked' : 'linkedin.connected'}, 'integration_accounts',
            ${{ status, ...(typeof resumed?.floor === 'string' ? { since: resumed.floor } : {}) }}::jsonb)`;
  await queue.enqueue({
    kind: 'sync.linkedin',
    userId,
    payload: { mode: 'backfill', accountId },
    dedupeKey: `linkedin-backfill:${userId}:${accountId}`,
  });
  return { result: 'connected', userId };
}

/**
 * An Instagram account connected (or reconnected) through Unipile's hosted sign-in (plan 43 §4 "Connect"). One account
 * per student: the row is the student's `instagram` integration, and connecting switches Instagram on for them. The
 * first days begin with a read of the profile, which also checks it is the same Instagram account as before: a
 * different one is held until the student says to replace the old one (orbit-api POST /instagram/connect/start
 * {replace: true}). Messages are keyed by Instagram's own ids, so a reconnect stores nothing twice.
 */
async function instagramAccount(
  db: Db,
  queue: Queue,
  userId: string,
  accountId: string,
  status: string,
): Promise<{ result: string; userId: string | null }> {
  const taken = await db.sql`
    select 1 from orbit.integration_accounts
     where provider = 'instagram' and external_account_id = ${accountId} and user_id <> ${userId}::uuid`;
  if (taken.length) return { result: 'account_in_use', userId };
  // the Unipile account linked before, kept until the first read says whether this is the same Instagram account:
  // a different one is held, and if the student keeps the old one (POST /instagram/connect/keep) Orbit goes back
  // to it and releases this one. While an account is held, the one before it stays the one to go back to.
  const [before] = await db.sql<{
    external_account_id: string | null;
    status: string;
    last_error: string | null;
    previous: string | null;
  }>`
    select external_account_id, status, last_error, sync_state -> 'instagram' ->> 'previousAccountId' as previous
      from orbit.integration_accounts where user_id = ${userId}::uuid and provider = 'instagram'`;
  const heldBefore = before?.status === 'error' && before.last_error === 'different_account';
  const previous = heldBefore
    ? (before?.previous ?? null)
    : before?.external_account_id && before.external_account_id !== accountId
      ? before.external_account_id
      : null;
  await db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status, last_error)
    values (${userId}::uuid, 'instagram', ${accountId}, 'active', null)
    on conflict (user_id, provider) where provider <> 'google' do update set
      external_account_id = excluded.external_account_id, status = 'active', last_error = null`;
  await db.sql`
    update orbit.integration_accounts
       set sync_state = coalesce(sync_state, '{}'::jsonb)
             || jsonb_build_object('instagram', coalesce(sync_state -> 'instagram', '{}'::jsonb)
                  || ${{ stage: 'profile', pending: null, previousAccountId: previous }}::jsonb)
     where user_id = ${userId}::uuid and provider = 'instagram'`;
  await db.sql`
    insert into orbit.source_states (user_id, source, state, off_since)
    values (${userId}::uuid, 'instagram', 'on', null)
    on conflict (user_id, source) do update set state = 'on', off_since = null`;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, details)
    values (${userId}::uuid, 'system', 'instagram.connected', 'integration_accounts', ${{ status }}::jsonb)`;
  await queue.enqueue({
    kind: 'sync.instagram',
    userId,
    payload: {},
    dedupeKey: `sync.instagram:${userId}:${accountId}:connect`,
  });
  return { result: 'connected', userId };
}
