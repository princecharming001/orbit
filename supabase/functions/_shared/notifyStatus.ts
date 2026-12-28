/**
 * Where a student's first import stands and how they are told when it is done (plan 40): what POST /notify/status
 * answers. Shared, because orbit-notify answers it on its own and orbit-api answers it with the rest of what the app
 * asks when it opens (POST /open).
 */
import { type ReadinessInput, readiness } from '@orbit/core/sync/readiness';
import type { Db } from './db.ts';
import { EXTENSION_PROVIDER, extensionImporting } from './extension.ts';
import type { QueueName } from './queue.ts';
import { NO_SOURCES } from './sources/states.ts';

/** a provider key by name; read when needed, so one saved later works without a redeploy */
export type Secret = (name: string) => Promise<string | undefined>;

/** the queues the first import's work runs on; sends and cadence are what Orbit does later, not the import */
export const IMPORT_QUEUES: readonly QueueName[] = [
  'orbit_sync',
  'orbit_import',
  'orbit_extension',
  'orbit_classify',
  'orbit_score',
  'orbit_enrich',
];

export type ContactRow = {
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

/**
 * What readiness is worked out from, read from the same rows /sync/status reads. `kept`: the counts may be the ones
 * kept with the student's marks (orbit-api/sync.ts statusFor), when nothing changed since or setup is over; counting
 * reads the whole network, and every opening of the app asks. The note that says Orbit is ready counts for itself.
 */
export async function readinessInput(
  db: Db,
  userId: string,
  { kept = false }: { kept?: boolean } = {},
): Promise<ReadinessInput> {
  const [accounts, counts, pending] = await Promise.all([
    db.sql<AccountRow>`
      select provider, status, sync_state from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider in ('google', 'linkedin', 'linkedin_extension')
       order by is_primary desc, created_at, id`,
    // plan 43 §3.10: optional sources never hold up "ready", so readiness counts what LinkedIn and Google brought
    // (coalesce looks at the second only when there is no first)
    db.sql<{ people: number; messages: number; ties: number }>`
      with kept as (
        select m.counts from orbit.user_marks m join orbit.users u on u.id = m.user_id
         where ${kept}::boolean and m.user_id = ${userId}::uuid and m.counts is not null
           and (m.counts_at >= m.changed_at
                or (coalesce(u.onboarding->>'completed_at', '') <> '' and m.counts_at > now() - interval '1 day')))
      select
        coalesce(
          (select (counts->>'people')::int from kept),
          (select count(*) from orbit.people p where p.user_id = ${userId}::uuid and not p.is_self
             and p.deleted_at is null and p.merged_into is null
             and orbit.person_in_use(p.sources, p.source_account, ${NO_SOURCES.hidden}::text[]))::int) as people,
        coalesce(
          (select (counts->>'messages')::int from kept),
          (select count(*) from orbit.messages where user_id = ${userId}::uuid
             and provider <> all(${NO_SOURCES.excluded.providers}::text[]))::int) as messages,
        coalesce(
          (select (counts->>'ties')::int from kept),
          (select count(*) from orbit.ties where user_id = ${userId}::uuid
             and kind <> all(${NO_SOURCES.excluded.tieKinds}::text[]))::int) as ties`,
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
  // a LinkedIn that is connected, or was; without one, the network the Chrome extension brought stands in for it
  const own = accounts.find((a) => a.provider === 'linkedin');
  const brought = accounts.find((a) => a.provider === EXTENSION_PROVIDER);
  const li =
    brought &&
    (!own || own.status === 'revoked' || (own.status === 'connecting' && !own.sync_state?.linkedin))
      ? undefined
      : own;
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
    linkedin: li
      ? { status: li.status, stage: str(ls?.stage), syncedAt: str(ls?.syncedAt) }
      : brought
        ? {
            status: brought.status,
            // an import that went quiet is not waited for
            stage: extensionImporting(brought.sync_state?.linkedin) ? 'relations' : 'done',
            syncedAt: str((brought.sync_state?.linkedin as Record<string, unknown> | undefined)?.syncedAt),
          }
        : undefined,
    pending: pending[0]?.n ?? 0,
    counts: counts[0],
  };
}

export async function contactOf(db: Db, userId: string): Promise<ContactRow | undefined> {
  const [row] = await db.sql<ContactRow>`
    select phone_e164, phone_country, email_on, sms_on, ready_at, notified_at
      from orbit.user_notify where user_id = ${userId}::uuid`;
  return row;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function channels(secret: Secret): Promise<{ email: boolean; sms: boolean }> {
  const [resend, sid, token, from] = await Promise.all([
    secret('RESEND_API_KEY'),
    secret('TWILIO_ACCOUNT_SID'),
    secret('TWILIO_AUTH_TOKEN'),
    secret('TWILIO_FROM'),
  ]);
  return { email: !!resend, sms: !!(sid && token && from) };
}

/** What POST /notify/status answers. */
export async function notifyStatusOf(secret: Secret, db: Db, userId: string) {
  const [input, row, user, avail] = await Promise.all([
    readinessInput(db, userId, { kept: true }),
    contactOf(db, userId),
    db.sql<{
      email: string | null;
    }>`select email from orbit.users where id = ${userId}::uuid`,
    channels(secret),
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
