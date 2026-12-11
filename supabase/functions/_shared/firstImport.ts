/**
 * The first import of a student's mail starts when they become a member, not when they sign in: someone who has not
 * paid (or used a code) gets no import. Called where a membership begins or comes back: the sign-in of someone who is
 * already a member (orbit-api auth.ts), a code accepted (routes/membership.ts), a checkout completed and a dispute won
 * (orbit-webhooks stripe.ts).
 *
 * It queues the same job sign-in always queued, with the same dedupe key: the primary Google account's recent mail,
 * when the student gave Gmail access. The job itself does nothing once that import is complete.
 */
import type { Db } from './db.ts';
import { sqlQueue } from './queue.ts';

/** Queues the first Gmail import for the student's primary Google account; true when a job was queued. */
export async function queueFirstImport(db: Db, userId: string): Promise<boolean> {
  const [acct] = await db.sql<{ scopes: string[] | null }>`
    select scopes from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'google' and is_primary and status <> 'revoked'
     limit 1`;
  if (!acct?.scopes?.some((s) => s.endsWith('gmail.readonly'))) return false;
  const id = await sqlQueue(db).enqueue({
    kind: 'sync.gmail.backfill',
    userId,
    payload: { phase: 'recent' },
    dedupeKey: `gmail-backfill:${userId}:recent`,
  });
  return id !== null;
}
