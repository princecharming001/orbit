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
 *   POST /notify/friends  (pg_cron, x-orbit-cron)  "Bring your friends", once, after a first-week win (friendsEmail.ts)
 *   POST /notify/emails   (pg_cron, x-orbit-cron)  the emails Orbit writes itself, one a day at most (letters/run.ts)
 *   POST /notify/stop     (a signed link)  turns that email, or every email, off: the Unsubscribe link, no sign-in
 *
 * Its own function, so the API and the worker are not redeployed for it. It reads the same rows /sync/status reads.
 * No message text, address or number is ever logged.
 */
import { type ReadinessInput, readiness } from '@orbit/core/sync/readiness';
import { isUuid, timingSafeEqual } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import type { RenderedEmail } from '../_shared/email/layout.ts';
import { renderPictureEmail } from '../_shared/email/picture.ts';
import { drawnPicture, type Picture, type Shown } from '../_shared/email/pictures.ts';
import { corsHeaders, errorResponse, HttpError, json, preflight, readJson } from '../_shared/http.ts';
import { isMember, MEMBERSHIP_REQUIRED } from '../_shared/membership.ts';
import { type ContactRow, contactOf, notifyStatusOf, readinessInput } from '../_shared/notifyStatus.ts';
import { checkSession, type SessionConfig, verifyBearer } from '../_shared/session.ts';
import { friendsSweep, stopEmails } from './friendsEmail.ts';
import { emailsSweep, tidyPictures } from './letters/run.ts';

export { backfillStopped, IMPORT_QUEUES, readinessInput, worstGoogle } from '../_shared/notifyStatus.ts';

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
  /** this function's own public address (…/functions/v1/orbit-notify) */
  selfUrl?: string;
  /** where the pictures drawn for each email are kept */
  storage?: { url?: string; serviceKey?: string };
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

/** Who the text is from: the first name it is signed with. */
export interface Sender {
  /** "Anish": the text is written in their voice; without it, it comes from Orbit */
  name?: string;
}

/**
 * "Your Orbit is ready": the student in the middle of everyone they know, the closest nearest. One sentence and one
 * button, in the picture layout (email/picture.ts).
 */
export function readyEmail(o: {
  people: number;
  appUrl: string;
  picture: Picture;
  /** how many people the picture shows */
  shown: number;
  postal?: string;
}): RenderedEmail {
  const said = o.people
    ? `You know ${o.people.toLocaleString('en-US')} ${o.people === 1 ? 'person' : 'people'}.${o.shown ? ' The closest are in the middle.' : ''}`
    : 'The people you know are on your map.';
  return renderPictureEmail({
    subject: 'Your Orbit is ready',
    preheader: said,
    headline: 'Your Orbit is ready',
    picture: { ...o.picture, alt: 'You in the middle of the people you know' },
    said,
    cta: { label: 'Open Orbit', url: o.appUrl },
    settingsUrl: `${o.appUrl}/settings`,
    postal: o.postal,
  });
}

/** The people "Orbit is ready" shows: the closest first, the ones with a photo before the ones without. */
export async function closestPeople(db: Db, userId: string, n: number): Promise<Shown[]> {
  const rows = await db.sql<{ display_name: string; photo_url: string | null }>`
    select p.display_name, p.photo_url
      from orbit.people p left join orbit.tie_scores t on t.user_id = p.user_id and t.person_id = p.id
     where p.user_id = ${userId}::uuid and not p.is_self and p.deleted_at is null and p.hidden_at is null
       and p.merged_into is null and not p.private and p.first_name is not null and p.last_name is not null
     order by (coalesce(p.photo_url, '') = ''), t.score desc nulls last, p.strength desc nulls last, p.id
     limit ${n}`;
  return rows.map((r) => ({ name: r.display_name, photoUrl: r.photo_url }));
}

/** The largest drawing the student has the people for. */
export const RING_SIZES = [16, 8, 3] as const;

async function readyPicture(deps: NotifyDeps, db: Db, userId: string, you: Shown) {
  const people = await closestPeople(db, userId, RING_SIZES[0]).catch(() => []);
  const shown = RING_SIZES.find((n) => people.length >= n) ?? 0;
  const picture = await drawnPicture(
    { fetch: deps.fetch ?? fetch, storage: deps.storage },
    `ready-${shown}`,
    {
      you,
      p: people.slice(0, shown),
    },
  );
  return { picture, shown };
}

export function readySms(o: { firstName: string | null; appUrl: string }, from: Sender = {}): string {
  const who = from.name?.trim();
  const hi = o.firstName ? `Hey ${o.firstName}, ` : '';
  const lead = who ? `${hi}it's ${who} from Orbit. Your` : `${hi}your`;
  const start = lead.charAt(0).toUpperCase() + lead.slice(1);
  return `${start} network is in and your first suggestions are waiting: ${o.appUrl}`;
}

/** Who the text comes from (NOTIFY_SIGN_NAME): read on each send, like the keys. */
async function senderOf(deps: NotifyDeps): Promise<Sender> {
  return { name: (await deps.secret('NOTIFY_SIGN_NAME'))?.trim() || undefined };
}

async function sendEmail(
  deps: NotifyDeps,
  to: string,
  m: { subject: string; text: string; html?: string },
  headers?: Record<string, string>,
) {
  const key = await deps.secret('RESEND_API_KEY');
  if (!key) return { ok: false as const, error: 'unconfigured' };
  const [from, replyTo] = await Promise.all([
    deps.secret('RESEND_FROM').then((v) => v || 'Orbit <orbit@tryorbit.today>'),
    // the sending domain receives no mail: every email says where a reply goes
    deps.secret('RESEND_REPLY_TO').then((v) => v?.trim()),
  ]);
  const res = await (deps.fetch ?? fetch)('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    // both parts: the words as text, the designed email as HTML; a reply goes to a real inbox when one is set
    body: JSON.stringify({
      from,
      to: [to],
      subject: m.subject,
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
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
  const [u] = await db.sql<{
    email: string | null;
    first_name: string | null;
    full_name: string | null;
    avatar_url: string | null;
    emails: string | null;
  }>`select email, first_name, full_name, avatar_url, settings->>'emails' as emails from orbit.users where id = ${userId}::uuid`;
  const sent: string[] = [];
  const errors: string[] = [];
  if (!late) {
    if (row.email_on && u?.email && u.emails !== 'none') {
      const m = readyEmail({
        people: input.counts?.people ?? 0,
        appUrl: deps.appUrl,
        postal: (await deps.secret('ORBIT_POSTAL_ADDRESS'))?.trim() || undefined,
        ...(await readyPicture(deps, db, userId, {
          name: u.full_name ?? u.first_name,
          photoUrl: u.avatar_url,
        })),
      });
      const e = await sendEmail(deps, u.email, m);
      if (e.ok) sent.push('email');
      else errors.push(e.error);
    }
    if (row.sms_on && row.phone_e164) {
      const s = await sendSms(
        deps,
        row.phone_e164,
        readySms({ firstName: u?.first_name ?? null, appUrl: deps.appUrl }, await senderOf(deps)),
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
       and u.onboarding ->> 'completed_at' is not null
       and not exists (select 1 from orbit.user_notify n
                        where n.user_id = u.id and (n.notified_at is not null or n.next_check_at > ${now}))
       and exists (select 1 from orbit.integration_accounts a
                    where a.user_id = u.id and a.status in ('active', 'needs_reauth', 'error')
                      and a.provider in ('google', 'linkedin', 'linkedin_extension'))
       and (exists (select 1 from orbit.memberships ms where ms.user_id = u.id and ms.revoked_at is null)
            or u.id = ${owner}::uuid)
     order by u.created_at desc
     limit ${SWEEP_MAX}`;
  const out = [];
  let drawn = false;
  for (const u of users) {
    // one drawn email a call: the next student waits for the next look, two minutes on
    if (drawn) break;
    const r = await sweepOne(deps, db, u.id, now).catch(() => ({ userId: u.id, failed: true }));
    drawn = 'sent' in r && r.sent.includes('email');
    out.push(r);
  }
  return out;
}

/** One student's email in a call of its own. True when it went. */
async function passOn(deps: NotifyDeps, path: string): Promise<boolean> {
  if (!deps.selfUrl || !deps.cronSecret) return false;
  const r = await (deps.fetch ?? fetch)(`${deps.selfUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-orbit-cron': deps.cronSecret },
    body: '{}',
    signal: AbortSignal.timeout(40_000),
  });
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    return false;
  }
  return ((await r.json()) as { sent?: number }).sent === 1;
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

      if (path === '/notify/stop') {
        if (!deps.sessionSecret) throw new HttpError(503, 'unconfigured', 'no session secret');
        const what = await stopEmails(db, deps.sessionSecret, new URL(req.url).searchParams.get('t'));
        return json(200, { ok: true, what }, h);
      }

      if (path === '/notify/sweep' || path === '/notify/friends' || path === '/notify/emails') {
        if (!deps.cronSecret || !(await timingSafeEqual(req.headers.get('x-orbit-cron'), deps.cronSecret)))
          throw new HttpError(401, 'unauthorized', 'cron only');
      }
      const mail = {
        secret: deps.secret,
        sessionSecret: deps.sessionSecret,
        ownerId: deps.ownerId,
        appUrl: deps.appUrl,
        selfUrl: deps.selfUrl,
        send: (to: string, m: RenderedEmail, headers: Record<string, string>) =>
          sendEmail(deps, to, m, headers),
      };
      if (path === '/notify/emails') {
        const pictures = { fetch: deps.fetch ?? fetch, storage: deps.storage };
        // ?dry=1 says what would go to whom and sends nothing
        const dry = new URL(req.url).searchParams.get('dry') === '1';
        // ?for= is the run handing one student to a call of its own
        const asked = new URL(req.url).searchParams.get('for');
        if (asked && !isUuid(asked)) throw new HttpError(400, 'bad_request', 'for');
        const only = asked ?? undefined;
        const { on, results } = await emailsSweep(
          { ...mail, pictures, pass: (id) => passOn(deps, `/notify/emails?for=${id}`) },
          db,
          now(),
          { dry, only },
        );
        const sent = results.filter((r) => r.sent).length;
        const tidied = dry || only ? 0 : await tidyPictures(pictures, db, now()).catch(() => 0);
        const why = results.map((r) => r.kind ?? r.why ?? '');
        deps.log?.({ fn: 'orbit-notify', route: path, on, looked: results.length, sent, tidied, why });
        return json(200, { ok: true, on, looked: results.length, sent, ...(dry ? { results } : {}) }, h);
      }
      if (path === '/notify/friends') {
        const { on, results } = await friendsSweep(mail, db, now());
        const sent = results.filter((r) => r.sent).length;
        deps.log?.({ fn: 'orbit-notify', route: path, on, looked: results.length, sent });
        return json(200, { ok: true, on, looked: results.length, sent }, h);
      }
      if (path === '/notify/sweep') {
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
      return json(200, await notifyStatusOf(deps.secret, db, claims.userId), h);
    } catch (e) {
      return errorResponse(e, h);
    }
  };
}
