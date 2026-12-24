/**
 * orbit-notify (plan 40): is Orbit ready yet, and telling the student when it is.
 *
 * The student routes are a member's (402 `membership_required` otherwise, _shared/membership.ts), and the sweep looks
 * only at members.
 *
 *   POST /notify/status   (signed in)  readiness worked out here with @orbit/core's readiness(), the student's contact
 *                                      row, and whether email and texting are set up
 *   POST /notify/contact  (signed in)  { phone?, country?, emailOn?, smsOn? }: a number is checked and kept as E.164
 *   POST /notify/sweep    (pg_cron, x-orbit-cron)  everyone who signed up in the last 7 days and has not been told:
 *                                      when every step of their first import is done, "Orbit is ready" goes out by
 *                                      email (Resend) and by text (Twilio, only with a number and once its keys are
 *                                      saved), once. A student whose readiness has not moved is looked at again
 *                                      only after as long as it has stood still (2 minutes to 1 hour, next_check_at)
 *
 * Its own function, so the API and the worker are not redeployed for it. It reads the same rows /sync/status reads.
 * No message text, address or number is ever logged.
 */
import { type ReadinessInput, readiness } from '@orbit/core/sync/readiness';
import { timingSafeEqual } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import { type RenderedEmail, renderEmail } from '../_shared/email/layout.ts';
import { corsHeaders, errorResponse, HttpError, json, preflight, readJson } from '../_shared/http.ts';
import { isMember, MEMBERSHIP_REQUIRED } from '../_shared/membership.ts';
import type { QueueName } from '../_shared/queue.ts';
import { checkSession, type SessionConfig, verifyBearer } from '../_shared/session.ts';
import { NO_SOURCES } from '../_shared/sources/states.ts';

export interface NotifyDeps {
  db?: Db;
  origins: (origin: string) => boolean;
  sessionSecret?: string;
  cronSecret?: string;
  /** ORBIT_OWNER_ID: the owner is always a member */
  ownerId?: string;
  /** read when needed, so a key saved later works without a redeploy */
  secret: (name: string) => Promise<string | undefined>;
  appUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (line: Record<string, unknown>) => void;
}

/** a student who signed up longer ago than this is past their first import: the sweep leaves them */
export const WAIT_DAYS = 7;
/** readiness reached longer ago than this is not news: no email goes out late for it */
export const LATE_HOURS = 12;
/** the most students one sweep looks at */
export const SWEEP_MAX = 200;
/**
 * A student whose readiness has not moved is looked at again after as long as it has stood still, between these two
 * (2, 4, 8 ... minutes, then hourly): a running import is looked at on every sweep, one that stopped about once an
 * hour, instead of every 2 minutes for a week (audit S4). Anything that moves brings them back to every sweep.
 */
export const CHECK_MIN_MS = 2 * 60_000;
export const CHECK_MAX_MS = 60 * 60_000;

const DAY = 86_400_000;

/** the queues the first import's work runs on; sends and cadence are what Orbit does later, not the import */
export const IMPORT_QUEUES: readonly QueueName[] = [
  'orbit_sync',
  'orbit_import',
  'orbit_classify',
  'orbit_score',
  'orbit_enrich',
];

type ContactRow = {
  phone_e164: string | null;
  phone_country: string | null;
  email_on: boolean;
  sms_on: boolean;
  ready_at: Date | string | null;
  notified_at: Date | string | null;
};

type AccountRow = {
  provider: string;
  status: string;
  sync_state: Record<string, Record<string, unknown>> | null;
};

const PHASE_RANK: Record<string, number> = { recent: 0, deep: 1, complete: 2 };

/**
 * The account's Gmail import stopped: its backfill job was set aside (sync_state.gmail.backfillStopped, written by the
 * worker's dead-letter hook) and the import is not complete.
 */
export function backfillStopped(gmail: Record<string, unknown> | undefined): boolean {
  const bf = gmail?.backfill as { phase?: unknown } | undefined;
  return !!gmail?.backfillStopped && bf?.phase !== 'complete';
}

/**
 * A student with several Google accounts is ready when every one is: the one in the worst state stands for them all (an
 * account that needs signing in again first, then one whose import stopped, then the one furthest from done). A
 * revoked account counts for nothing, unless it is all there is.
 */
export function worstGoogle(rows: AccountRow[]): AccountRow | undefined {
  const live = rows.filter((r) => r.status !== 'revoked');
  const pool = live.length ? live : rows;
  const broken = pool.find((r) => r.status === 'needs_reauth') ?? pool.find((r) => r.status === 'error');
  if (broken) return broken;
  // then an import that stopped: it will not finish by itself
  const stopped = pool.find((r) => backfillStopped(r.sync_state?.gmail));
  if (stopped) return stopped;
  const rank = (r: AccountRow) => {
    const bf = r.sync_state?.gmail?.backfill as { phase?: unknown } | undefined;
    const phase = typeof bf?.phase === 'string' ? bf.phase : r.status === 'active' ? 'recent' : null;
    return PHASE_RANK[phase ?? 'recent'] ?? 0;
  };
  return pool.reduce<AccountRow | undefined>((w, r) => (!w || rank(r) < rank(w) ? r : w), undefined);
}

/** What readiness is worked out from, read from the same rows /sync/status reads. */
export async function readinessInput(db: Db, userId: string): Promise<ReadinessInput> {
  const [accounts, counts, pending] = await Promise.all([
    db.sql<AccountRow>`
      select provider, status, sync_state from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider in ('google', 'linkedin')
       order by is_primary desc, created_at, id`,
    // plan 43 §3.10: optional sources never hold up "ready", so readiness counts what LinkedIn and Google brought
    db.sql<{ people: number; messages: number; ties: number }>`
      select
        (select count(*) from orbit.people p where p.user_id = ${userId}::uuid and not p.is_self
           and p.deleted_at is null and p.merged_into is null
           and orbit.person_in_use(p.sources, p.source_account, ${NO_SOURCES.hidden}::text[]))::int as people,
        (select count(*) from orbit.messages where user_id = ${userId}::uuid
           and provider <> all(${NO_SOURCES.excluded.providers}::text[]))::int as messages,
        (select count(*) from orbit.ties where user_id = ${userId}::uuid
           and kind <> all(${NO_SOURCES.excluded.tieKinds}::text[]))::int as ties`,
    // the import's own work (reading, classifying, scoring, matching), due now or within a couple of minutes: a send
    // scheduled for tomorrow morning or a cadence check-in next week is not the import, and would keep it waiting
    db.query<{ n: number }>(
      `select (${IMPORT_QUEUES.map(
        (q) =>
          `(select count(*) from pgmq.q_${q} where message->>'userId' = $1 and vt <= now() + interval '2 minutes')`,
      ).join(' + ')})::int as n`,
      [userId],
    ),
  ]);
  const g = worstGoogle(accounts.filter((a) => a.provider === 'google'));
  const li = accounts.find((a) => a.provider === 'linkedin');
  const bf = g?.sync_state?.gmail?.backfill as Record<string, unknown> | undefined;
  const ls = li?.sync_state?.linkedin as Record<string, unknown> | undefined;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    google: g
      ? {
          status: g.status,
          phase: str(bf?.phase) ?? (g.status === 'active' ? 'recent' : null),
          done: Number(bf?.done ?? 0),
          total: bf?.total == null ? null : Number(bf.total),
          stopped: backfillStopped(g.sync_state?.gmail),
        }
      : undefined,
    linkedin: li ? { status: li.status, stage: str(ls?.stage), syncedAt: str(ls?.syncedAt) } : undefined,
    pending: pending[0]?.n ?? 0,
    counts: counts[0],
  };
}

async function contactOf(db: Db, userId: string): Promise<ContactRow | undefined> {
  const [row] = await db.sql<ContactRow>`
    select phone_e164, phone_country, email_on, sms_on, ready_at, notified_at
      from orbit.user_notify where user_id = ${userId}::uuid`;
  return row;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function channels(deps: NotifyDeps): Promise<{ email: boolean; sms: boolean }> {
  const [resend, sid, token, from] = await Promise.all([
    deps.secret('RESEND_API_KEY'),
    deps.secret('TWILIO_ACCOUNT_SID'),
    deps.secret('TWILIO_AUTH_TOKEN'),
    deps.secret('TWILIO_FROM'),
  ]);
  return { email: !!resend, sms: !!(sid && token && from) };
}

async function statusOf(deps: NotifyDeps, db: Db, userId: string) {
  const [input, row, user, avail] = await Promise.all([
    readinessInput(db, userId),
    contactOf(db, userId),
    db.sql<{ email: string | null }>`select email from orbit.users where id = ${userId}::uuid`,
    channels(deps),
  ]);
  return {
    readiness: readiness(input),
    contact: {
      email: user[0]?.email ?? null,
      phone: row?.phone_e164 ?? null,
      country: row?.phone_country ?? null,
      emailOn: row?.email_on ?? true,
      smsOn: row?.sms_on ?? false,
    },
    notifiedAt: iso(row?.notified_at),
    emailAvailable: avail.email,
    smsAvailable: avail.sms,
  };
}

/**
 * A number as E.164 with its country, or a plain reason it is not one. The app reads and formats the number with
 * libphonenumber-js and sends E.164 ("+14155550123"); here only the form is checked, so the function carries no phone
 * metadata. A number sent without its "+" is refused rather than guessed at.
 */
export function checkPhone(
  phone: unknown,
  country: unknown,
): { ok: true; e164: string | null; country: string | null } | { ok: false; message: string } {
  if (phone === null || phone === '') return { ok: true, e164: null, country: null };
  if (typeof phone !== 'string' || phone.length > 40)
    return { ok: false, message: 'That is not a phone number.' };
  const e164 = phone.replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(e164))
    return {
      ok: false,
      message: 'That number does not look complete. Check the country code and the digits.',
    };
  const cc = typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : null;
  return { ok: true, e164, country: cc };
}

async function saveContact(db: Db, userId: string, b: Record<string, unknown>, now: Date) {
  const cur = await contactOf(db, userId);
  let phone = cur?.phone_e164 ?? null;
  let country = cur?.phone_country ?? null;
  if ('phone' in b) {
    const p = checkPhone(b.phone, b.country);
    if (!p.ok) throw new HttpError(400, 'bad_phone', p.message);
    phone = p.e164;
    country = p.country;
  }
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const emailOn = bool(b.emailOn, cur?.email_on ?? true);
  // a number given turns texting on unless the student said otherwise; no number, no texts
  const smsOn = phone ? bool(b.smsOn, 'phone' in b && b.phone ? true : (cur?.sms_on ?? false)) : false;
  await db.sql`
    insert into orbit.user_notify (user_id, phone_e164, phone_country, email_on, sms_on, updated_at)
    values (${userId}::uuid, ${phone}, ${country}, ${emailOn}, ${smsOn}, ${now})
    on conflict (user_id) do update set phone_e164 = excluded.phone_e164, phone_country = excluded.phone_country,
      email_on = excluded.email_on, sms_on = excluded.sms_on, updated_at = excluded.updated_at`;
}

// ---- the message ------------------------------------------------------------------------------------------------

/** Who the note is from: the person's first name it is signed with, and whether a reply reaches them. */
export interface Sender {
  /** "Anish": the note is written in their voice and signed with this name; without it, it is signed "Orbit" */
  name?: string;
  /** a reply goes to a real inbox (a reply-to address is set), so the note may say so */
  replies?: boolean;
}

/**
 * "Your Orbit is ready". The plain part is a short note a person would type: what was read, the link on its own line,
 * and, when a reply reaches someone, an invitation to reply. With a sender's name it is in their voice ("Anish
 * here"). The HTML part says the same in Orbit's layout (email/layout.ts): the counts as two numbers, one button to
 * the app, the same sign-off. No em dashes or exclamation marks in either.
 */
export function readyEmail(
  o: { firstName: string | null; people: number; messages: number; appUrl: string },
  from: Sender = {},
): RenderedEmail {
  const who = from.name?.trim();
  const hi = o.firstName ? `Hey ${o.firstName},` : 'Hey,';
  const what = [
    o.people ? `${o.people.toLocaleString('en-US')} people` : '',
    o.messages ? `${o.messages.toLocaleString('en-US')} messages` : '',
  ].filter(Boolean);
  const read = what.length
    ? `${what.join(' and ')} are in and your network is mapped`
    : 'your accounts are read and your network is mapped';
  const lead = who
    ? `${who} here. I'm building Orbit, and yours just finished setting up: ${read}.`
    : `Your Orbit just finished setting up: ${read}.`;
  const next = 'Your first suggestions of who to reach out to are waiting.';
  const reply = from.replies
    ? who
      ? 'If anything looks off or confusing, just reply to this email. It comes straight to me.'
      : 'If anything looks off or confusing, just reply to this email.'
    : '';
  const subject = o.firstName ? `${o.firstName}, your Orbit is ready` : 'Your Orbit is ready';
  const text = [
    hi,
    `${lead} ${next}`,
    o.appUrl,
    reply,
    who ?? 'Orbit',
    'P.S. This is the one note you get about setup.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const stats = [
    ...(o.people ? [{ value: o.people.toLocaleString('en-US'), label: 'people' }] : []),
    ...(o.messages ? [{ value: o.messages.toLocaleString('en-US'), label: 'messages' }] : []),
  ];
  // with the counts shown as numbers, the paragraph does not repeat them
  const done = who
    ? `${who} here. I'm building Orbit, and yours just finished setting up.`
    : 'Your Orbit just finished setting up.';
  return renderEmail({
    subject,
    preheader: stats.length ? `${what.join(' and ')} are in. ${next}` : `Your network is mapped. ${next}`,
    headline: subject,
    paragraphs: [
      stats.length
        ? `${done} Your network is mapped and your first suggestions of who to reach out to are waiting.`
        : `${lead} ${next}`,
    ],
    stats,
    cta: { label: 'Open Orbit', url: o.appUrl },
    closing: [reply],
    signoff: who,
    footer: 'This is the one note you get about setup.',
    text,
  });
}

export function readySms(o: { firstName: string | null; appUrl: string }, from: Sender = {}): string {
  const who = from.name?.trim();
  const hi = o.firstName ? `Hey ${o.firstName}, ` : '';
  const lead = who ? `${hi}it's ${who} from Orbit. Your` : `${hi}your`;
  const start = lead.charAt(0).toUpperCase() + lead.slice(1);
  return `${start} network is in and your first suggestions are waiting: ${o.appUrl}`;
}

/** Who "Orbit is ready" comes from (NOTIFY_SIGN_NAME, RESEND_REPLY_TO): read on each send, like the keys. */
async function senderOf(deps: NotifyDeps): Promise<Sender & { replyTo?: string }> {
  const [name, replyTo] = await Promise.all([
    deps.secret('NOTIFY_SIGN_NAME'),
    deps.secret('RESEND_REPLY_TO'),
  ]);
  return {
    name: name?.trim() || undefined,
    replyTo: replyTo?.trim() || undefined,
    replies: !!replyTo?.trim(),
  };
}

async function sendEmail(
  deps: NotifyDeps,
  to: string,
  m: { subject: string; text: string; html?: string },
  replyTo?: string,
) {
  const key = await deps.secret('RESEND_API_KEY');
  if (!key) return { ok: false as const, error: 'unconfigured' };
  const from = (await deps.secret('RESEND_FROM')) || 'Orbit <orbit@tryorbit.today>';
  const res = await (deps.fetch ?? fetch)('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    // both parts: the typed note as text, its designed twin as HTML; a reply goes to a real inbox when one is set
    body: JSON.stringify({
      from,
      to: [to],
      subject: m.subject,
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
    }),
  });
  await res.body?.cancel().catch(() => undefined);
  return res.ok ? { ok: true as const } : { ok: false as const, error: `resend ${res.status}` };
}

async function sendSms(deps: NotifyDeps, to: string, body: string) {
  const [sid, token, from] = await Promise.all([
    deps.secret('TWILIO_ACCOUNT_SID'),
    deps.secret('TWILIO_AUTH_TOKEN'),
    deps.secret('TWILIO_FROM'),
  ]);
  if (!sid || !token || !from) return { ok: false as const, error: 'unconfigured' };
  const form = new URLSearchParams({ To: to, Body: body });
  // a Messaging Service id (MG…) or a number
  form.set(from.startsWith('MG') ? 'MessagingServiceSid' : 'From', from);
  const res = await (deps.fetch ?? fetch)(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        authorization: `Basic ${btoa(`${sid}:${token}`)}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    },
  );
  await res.body?.cancel().catch(() => undefined);
  return res.ok ? { ok: true as const } : { ok: false as const, error: `twilio ${res.status}` };
}

/**
 * One student: when every step is done, note when (ready_at, the first time only) and tell them once. Readiness
 * reached more than LATE_HOURS ago is noted without a message (a key saved days later must not mail old news). A
 * send that fails is retried on the next sweep; one that is not set up (no key) is not.
 */
/**
 * What readiness looks like, for telling whether anything moved since the last sweep: the state, each step's state,
 * Gmail's phase and count, LinkedIn's stage and the jobs still queued. Counts of people and messages are left out: the
 * 10-minute mail poll moves them without the import moving.
 */
export function checkKey(input: ReadinessInput, r: ReturnType<typeof readiness>): string {
  return JSON.stringify([
    r.state,
    r.steps.map((s) => `${s.key}:${s.state}`),
    input.google ? [input.google.status, input.google.phase ?? null, input.google.done ?? 0] : null,
    input.google?.stopped ? 1 : 0,
    input.linkedin ? [input.linkedin.status, input.linkedin.stage ?? null, !!input.linkedin.syncedAt] : null,
    input.pending,
  ]);
}

/** When to look at a student again: at once when something moved, else after as long as it has stood still. */
export function nextCheckAt(stillSince: Date, now: Date): Date {
  const still = now.getTime() - stillSince.getTime();
  return new Date(now.getTime() + Math.min(CHECK_MAX_MS, Math.max(CHECK_MIN_MS, still)));
}

/** Notes what readiness looked like on this look and when the sweep (and the cron) should look again. */
async function noteCheck(db: Db, userId: string, key: string, now: Date): Promise<void> {
  const [prev] = await db.sql<{ check_key: string | null; check_since: Date | string | null }>`
    select check_key, check_since from orbit.user_notify where user_id = ${userId}::uuid`;
  const same = !!prev && prev.check_key === key && !!prev.check_since;
  const since = same ? new Date(prev.check_since!) : now;
  // moved: due again on the next sweep; still: backed off
  const next = same ? nextCheckAt(since, now) : null;
  await db.sql`
    insert into orbit.user_notify (user_id, check_key, check_since, next_check_at)
    values (${userId}::uuid, ${key}, ${since}, ${next})
    on conflict (user_id) do update set check_key = excluded.check_key, check_since = excluded.check_since,
      next_check_at = excluded.next_check_at`;
}

export async function sweepOne(deps: NotifyDeps, db: Db, userId: string, now: Date) {
  const input = await readinessInput(db, userId);
  const r = readiness(input);
  await noteCheck(db, userId, checkKey(input, r), now);
  // the screen calls Orbit ready once every source is in (what is still queued is upkeep), but the one "Orbit is
  // ready" note waits for a quiet queue, so the first scores are there when the student opens it
  if (r.state !== 'ready' || input.pending > 0) return { userId, state: r.state, sent: [] as string[] };
  const [row] = await db.sql<ContactRow & { ready_at: Date | null }>`
    insert into orbit.user_notify (user_id, ready_at) values (${userId}::uuid, ${now})
    on conflict (user_id) do update set ready_at = coalesce(orbit.user_notify.ready_at, excluded.ready_at)
    returning phone_e164, phone_country, email_on, sms_on, ready_at, notified_at`;
  if (!row || row.notified_at) return { userId, state: r.state, sent: [] as string[] };
  const readyAt = new Date(row.ready_at ?? now);
  const late = now.getTime() - readyAt.getTime() > LATE_HOURS * 3_600_000;
  const [u] = await db.sql<{ email: string | null; first_name: string | null }>`
    select email, first_name from orbit.users where id = ${userId}::uuid`;
  const sent: string[] = [];
  const errors: string[] = [];
  if (!late) {
    const sender = await senderOf(deps);
    if (row.email_on && u?.email) {
      const m = readyEmail(
        {
          firstName: u.first_name,
          people: input.counts?.people ?? 0,
          messages: input.counts?.messages ?? 0,
          appUrl: deps.appUrl,
        },
        sender,
      );
      const e = await sendEmail(deps, u.email, m, sender.replyTo);
      if (e.ok) sent.push('email');
      else errors.push(e.error);
    }
    if (row.sms_on && row.phone_e164) {
      const s = await sendSms(
        deps,
        row.phone_e164,
        readySms({ firstName: u?.first_name ?? null, appUrl: deps.appUrl }, sender),
      );
      if (s.ok) sent.push('sms');
      else errors.push(s.error);
    }
  }
  // told (or too late to tell, or nothing set up to tell with): never again. A real failure is tried next sweep.
  const retry = errors.some((e) => e !== 'unconfigured') && !sent.length;
  if (!retry)
    await db.sql`
      update orbit.user_notify set notified_at = ${now}, notified_via = ${sent}::text[],
             last_error = ${errors.length ? errors.join(', ') : null}, updated_at = ${now}
       where user_id = ${userId}::uuid`;
  else
    await db.sql`update orbit.user_notify set last_error = ${errors.join(', ')}, updated_at = ${now}
                  where user_id = ${userId}::uuid`;
  return { userId, state: r.state, sent, errors };
}

export async function sweep(deps: NotifyDeps, db: Db, now: Date) {
  const since = new Date(now.getTime() - WAIT_DAYS * DAY);
  // members only: nobody without a membership is emailed or texted (the owner always is one)
  const owner = deps.ownerId && /^[0-9a-f-]{36}$/i.test(deps.ownerId.trim()) ? deps.ownerId.trim() : null;
  const users = await db.sql<{ id: string }>`
    select u.id from orbit.users u
     where u.deleted_at is null and u.created_at > ${since}
       and not exists (select 1 from orbit.user_notify n
                        where n.user_id = u.id and (n.notified_at is not null or n.next_check_at > ${now}))
       and exists (select 1 from orbit.integration_accounts a
                    where a.user_id = u.id and a.status in ('active', 'needs_reauth', 'error')
                      and a.provider in ('google', 'linkedin'))
       and (exists (select 1 from orbit.memberships ms where ms.user_id = u.id and ms.revoked_at is null)
            or u.id = ${owner}::uuid)
     order by u.created_at desc
     limit ${SWEEP_MAX}`;
  const out = [];
  for (const u of users)
    out.push(await sweepOne(deps, db, u.id, now).catch(() => ({ userId: u.id, failed: true })));
  return out;
}

// ---- the handler ------------------------------------------------------------------------------------------------

export function makeNotifyHandler(deps: NotifyDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  return async (req) => {
    const origin = req.headers.get('origin');
    const allowed = !!origin && deps.origins(origin);
    const h = corsHeaders(origin, allowed);
    const path = new URL(req.url).pathname.replace(/^.*\/orbit-notify(?=\/|$)/, '') || '/';
    try {
      if (req.method === 'OPTIONS') {
        if (!allowed) return new Response(null, { status: 403, headers: h });
        return preflight(req, h, 'POST, OPTIONS');
      }
      if (origin && !allowed) throw new HttpError(403, 'forbidden', 'origin not allowed');
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'POST');
      const db = deps.db;
      if (!db) throw new HttpError(503, 'unconfigured', 'no database');

      if (path === '/notify/sweep') {
        if (!deps.cronSecret || !(await timingSafeEqual(req.headers.get('x-orbit-cron'), deps.cronSecret)))
          throw new HttpError(401, 'unauthorized', 'cron only');
        const results = await sweep(deps, db, now());
        const told = results.filter((r) => 'sent' in r && r.sent.length).length;
        deps.log?.({ fn: 'orbit-notify', route: path, looked: results.length, told });
        return json(200, { ok: true, looked: results.length, told }, h);
      }

      if (path !== '/notify/status' && path !== '/notify/contact')
        throw new HttpError(404, 'not_found', 'no such route');
      if (!deps.sessionSecret) throw new HttpError(503, 'unconfigured', 'no session secret');
      const cfg: SessionConfig = { secret: deps.sessionSecret, now };
      const claims = await verifyBearer(cfg, req.headers.get('authorization'));
      const [, member] = await Promise.all([
        checkSession(db, cfg, claims),
        isMember(db, claims.userId, deps.ownerId),
      ]);
      // readiness and "Orbit is ready" are a member's: the first import starts only once they are one
      if (!member) throw new HttpError(402, 'membership_required', MEMBERSHIP_REQUIRED);
      if (path === '/notify/contact') await saveContact(db, claims.userId, await readJson(req), now());
      return json(200, await statusOf(deps, db, claims.userId), h);
    } catch (e) {
      return errorResponse(e, h);
    }
  };
}
