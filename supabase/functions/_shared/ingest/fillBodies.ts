/**
 * The text of Gmail messages Orbit stored without it, in networking threads only.
 *
 * Ingest keeps a message's text only when its thread is a networking thread at that moment and the message was read
 * in full (ingest/gmail.ts). Mail stored while its thread was not one yet, or read only as metadata, kept no text,
 * and nothing read it again unless the thread was ingested again. This reads such a thread once (threads.get
 * format=full, 40 quota units) and fills body_text, and the snippet when it has none, exactly as ingest would have
 * stored them: the first text/plain part, else the HTML as text, with the quoted reply stripped.
 *
 * Only threads the user owns that are networking threads now are read, and only messages whose body_text is null
 * are written (the write checks both again). Mail outside networking threads keeps no text: the privacy page says so.
 * Each write bumps updated_at, so the browser's next /sync/pull brings the text down.
 *
 * Used by POST /messages/fill (orbit-api, the person page asking for the threads it shows) and by the
 * sync.gmail.fill_bodies job (orbit-worker: a one-time pass per user over the last 180 days, and a thread ingest
 * stored as networking without reading it in full). Nothing here logs content, names or addresses.
 */
import { htmlToText, stripQuotedReply } from '@orbit/core/text/email';
import type { Db } from '../db.ts';
import { findBody, type GmailApi, type GmailMessage } from '../gmail.ts';
import { GoogleApiError } from '../googleApi.ts';

/** The worker job that fills bodies (queue orbit_sync). */
export const FILL_JOB = 'sync.gmail.fill_bodies';
/** threads one call of the route, or one targeted job, may ask for */
export const FILL_THREADS_MAX = 10;
/** threads read at once (each read is 40 units; the client's pacer keeps a user under 90 units a second) */
const IN_FLIGHT = 3;

/** A message's plain text from a full read (HTML converted); undefined when it has no text part (or on a metadata read). */
export function mailText(m: GmailMessage): string | undefined {
  const { text, html } = findBody(m.payload);
  return text ?? (html !== undefined ? htmlToText(html) : undefined);
}

/** What a networking thread keeps of a message read in full: its text, quoted reply stripped; null without one. */
export function storedBody(m: GmailMessage): string | null {
  const body = mailText(m);
  return body !== undefined ? stripQuotedReply(body) : null;
}

export interface FillResult {
  /** messages that got their text */
  filled: number;
  /** threads read from Gmail */
  read: number;
  /** the orbit ids of the messages filled */
  messageIds: string[];
}

/**
 * Of the given orbit thread ids, the user's networking Gmail threads that hold a message with no text: these are the
 * ones worth a read. Anything else (another user's, not networking, LinkedIn, nothing missing) is left out.
 */
export async function threadsToFill(
  db: Db,
  userId: string,
  threadIds: string[],
  account?: FillAccount,
): Promise<{ id: string; externalId: string; accountId: string | null }[]> {
  if (!threadIds.length) return [];
  const rows = await db.sql<{ id: string; external_id: string; account_id: string | null }>`
    select t.id, t.external_id, t.account_id from orbit.threads t
     where t.user_id = ${userId}::uuid and t.id = any(${threadIds}::uuid[]) and t.provider = 'gmail' and t.is_networking
       and (${account?.id ?? null}::uuid is null or t.account_id = ${account?.id ?? null}::uuid
            or (${account?.primary ?? false}::boolean and t.account_id is null))
       and exists (select 1 from orbit.messages m
                    where m.thread_id = t.id and m.provider = 'gmail' and m.body_text is null)`;
  return rows.map((r) => ({ id: r.id, externalId: r.external_id, accountId: r.account_id }));
}

/**
 * The Google account a fill works for: a thread belongs to the account that brought it in, and Gmail only knows a
 * thread by the mailbox it is in. A thread with no account is the primary's.
 */
export interface FillAccount {
  id: string;
  primary: boolean;
}

/**
 * Reads each thread in full and fills the text of its messages that have none. A thread Gmail no longer has (404) is
 * skipped; NeedsReauth and any other Gmail failure end the call (what was filled before stays filled).
 */
export async function fillThreadBodies(
  db: Db,
  api: GmailApi,
  userId: string,
  threads: { id: string; externalId: string }[],
): Promise<FillResult> {
  const out: FillResult = { filled: 0, read: 0, messageIds: [] };
  let next = 0;
  let failed: { e: unknown } | undefined;
  const worker = async () => {
    while (!failed && next < threads.length) {
      const t = threads[next++]!;
      try {
        await fillOne(t);
      } catch (e) {
        failed ??= { e };
      }
    }
  };
  async function fillOne(t: { id: string; externalId: string }) {
    let full: { messages?: GmailMessage[] };
    try {
      full = await api.thread(t.externalId);
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 404) return;
      throw e;
    }
    out.read++;
    for (const m of full.messages ?? []) {
      const body = storedBody(m);
      if (body === null) continue;
      // only a message with no text, in a thread that is still the user's networking thread
      const [row] = await db.sql<{ id: string }>`
        update orbit.messages m set body_text = ${body}, snippet = coalesce(m.snippet, ${m.snippet ?? null}),
               updated_at = now()
         where m.user_id = ${userId}::uuid and m.thread_id = ${t.id}::uuid and m.provider = 'gmail'
           and m.external_id = ${m.id} and m.body_text is null
           and exists (select 1 from orbit.threads th where th.id = m.thread_id and th.is_networking)
        returning m.id`;
      if (!row) continue;
      out.filled++;
      out.messageIds.push(row.id);
    }
  }
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, threads.length) }, worker));
  if (failed) throw failed.e;
  return out;
}

/** How far back the one-time pass goes: what the browser keeps (/sync/pull sends networking threads of 180 days). */
export const FILL_WINDOW_DAYS = 180;
/** threads one job of the pass reads: 20 reads are 800 units, about nine seconds at the pacer's 90 units a second */
export const FILL_BATCH = 20;

export interface FillCursor {
  /** the thread's last activity, as Postgres prints it (microseconds kept) */
  at: string;
  id: string;
}

/**
 * The next threads of the one-time pass, newest first: the user's networking Gmail threads active in the last 180
 * days with a message that has no text, after the cursor (a thread that could not be filled is not read twice).
 */
export async function nextThreadsToFill(
  db: Db,
  userId: string,
  now: Date,
  after: FillCursor | undefined,
  limit = FILL_BATCH,
  account?: FillAccount,
): Promise<{ id: string; externalId: string; at: string }[]> {
  const since = new Date(now.getTime() - FILL_WINDOW_DAYS * 86_400_000).toISOString();
  const rows = await db.sql<{ id: string; external_id: string; at: string }>`
    select t.id, t.external_id, coalesce(t.last_at, t.created_at)::text as at from orbit.threads t
     where t.user_id = ${userId}::uuid and t.provider = 'gmail' and t.is_networking
       and (${account?.id ?? null}::uuid is null or t.account_id = ${account?.id ?? null}::uuid
            or (${account?.primary ?? false}::boolean and t.account_id is null))
       and coalesce(t.last_at, t.created_at) > ${since}::timestamptz
       and (${after?.at ?? null}::timestamptz is null
            or (coalesce(t.last_at, t.created_at), t.id) < (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
       and exists (select 1 from orbit.messages m
                    where m.thread_id = t.id and m.provider = 'gmail' and m.body_text is null)
     order by coalesce(t.last_at, t.created_at) desc, t.id desc
     limit ${limit}`;
  return rows.map((r) => ({ id: r.id, externalId: r.external_id, at: r.at }));
}
