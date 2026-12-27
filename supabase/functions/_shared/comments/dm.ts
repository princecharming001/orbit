/**
 * Comments: the post's author as a person in the student's pipeline.
 *
 *   sendDm            a private message to the author, from the student's own LinkedIn, sent the way every message the
 *                     student writes is sent (sending/send.ts: their tap, the stop buttons, do-not-contact, the day's
 *                     limit, a connection request with the words as its note when they are not connected). The author
 *                     becomes a person first (by their LinkedIn id or profile, never by name alone), and once it went
 *                     they have a pipeline card.
 *   settleQueuedDms   a message LinkedIn was too busy for goes with the send job's retry; the next list sees how it
 *                     ended and finishes the same way.
 *   authorWrote       the author of a post the student commented on (the last 60 days) wrote to them or connected
 *                     with them: they get a pipeline card too, once.
 */
import { COMMENT_DM_MAX_CHARS } from '@orbit/core/comments/index';
import { placeholderIn } from '@orbit/core/drafts/validate';
import { draftById } from '../compose/drafts.ts';
import type { Db } from '../db.ts';
import { isRetired } from '../features.ts';
import { HttpError } from '../http.ts';
import { createPerson, resolvePersonRef } from '../paths/find.ts';
import { iso } from '../rows.ts';
import { afterSend, approveDraft } from '../sending/send.ts';
import type { Services } from '../services.ts';
import { ensureChat } from '../sourcing/run.ts';
import { accountProblem, loadRow, ownLinkedin, type PostRow } from './store.ts';

/** How long after a comment the author writing back still counts as an answer to it. */
export const AUTHOR_WROTE_DAYS = 60;
const DAY = 86_400_000;

/** LinkedIn's internal member id ("ACo…", "ADo…"): only such an id is kept on a person as their member id. */
const MEMBER_ID = /^A[CD]o[A-Za-z0-9_-]{6,}$/;

export type DmResult =
  | { ok: true; status: 'sent' | 'queued'; chatId?: string }
  | { ok: false; problem: string };

/** What a send that did not go says, in the student's words. */
export function dmProblemWords(code: string | null | undefined): string {
  switch (code) {
    case 'linkedin_not_connected':
    case 'needs_reauth':
      return 'Connect LinkedIn in Settings first.';
    case 'linkedin_note_too_long':
      return 'LinkedIn only takes 300 characters with a connection request. Make it a little shorter.';
    case 'linkedin_daily_cap':
      return "You have sent today's LinkedIn messages. Send this one tomorrow.";
    case 'linkedin_invite_cap':
    case 'linkedin_invite_week_cap':
      return 'You have sent enough connection requests for now. Try again in a few days.';
    case 'linkedin_already_invited':
      return 'A connection request to them is already waiting. Your message can go once they accept.';
    case 'no_linkedin_member':
      return 'Orbit could not find them on LinkedIn to message.';
    case 'linkedin_unconfirmed':
      return 'LinkedIn did not answer. Check your LinkedIn messages before sending again.';
    case 'do_not_contact':
      return 'They asked not to be contacted.';
    case 'sends_paused':
    case 'sends_paused_tap':
      return 'Sending is paused for now.';
    default:
      return 'LinkedIn would not take that message. Try again in a while.';
  }
}

/** The author as one of the student's people: the one they already are by LinkedIn id or profile, else a new one. */
async function authorPerson(db: Db, userId: string, row: PostRow): Promise<string | null> {
  if (row.person_id) {
    const [p] = await db.sql<{ id: string }>`
      select coalesce(merged_into, id) as id from orbit.people
       where id = ${row.person_id}::uuid and user_id = ${userId}::uuid and deleted_at is null`;
    if (p) return p.id;
  }
  const memberId = row.author_id && MEMBER_ID.test(row.author_id) ? row.author_id : undefined;
  const linkedinUrl = row.author_url ?? undefined;
  if (!memberId && !linkedinUrl) return null;
  // no name here: a name alone never joins the author to someone else the student knows
  const found = await resolvePersonRef(db, userId, {
    name: '',
    ...(memberId ? { memberId } : {}),
    ...(linkedinUrl ? { linkedinUrl } : {}),
  });
  const id =
    found ??
    (await createPerson(
      db,
      userId,
      {
        name: row.author_name,
        ...(memberId ? { memberId } : {}),
        ...(linkedinUrl ? { linkedinUrl } : {}),
        ...(row.author_headline ? { headline: row.author_headline } : {}),
        ...(row.author_company ? { org: row.author_company } : {}),
      },
      'linkedin_search',
    ));
  await db.sql`update orbit.comment_posts set person_id = ${id}::uuid where id = ${row.id}::uuid`;
  return id;
}

/** The person's open pipeline card, whatever goal it is under, or a new one. */
async function pipelineChat(
  db: Db,
  userId: string,
  personId: string,
  now: Date,
  o: { source: 'manual' | 'detected'; reason: string },
): Promise<string> {
  const [open] = await db.sql<{ id: string }>`
    select id from orbit.chats
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and archived_at is null and stage <> 'archived'
     order by updated_at desc limit 1`;
  return open?.id ?? ensureChat(db, userId, personId, null, now, o);
}

/** A message that went: the author's card (opened now if they had none), the send counted on it, the post marked. */
async function finishSent(
  db: Db,
  userId: string,
  row: Pick<PostRow, 'id'>,
  personId: string,
  draftId: string,
  text: string,
  now: Date,
): Promise<string> {
  const chatId = await pipelineChat(db, userId, personId, now, {
    source: 'manual',
    reason: 'messaged from Comments',
  });
  const [d] = await db.sql<{ id: string }>`
    update orbit.drafts set chat_id = coalesce(chat_id, ${chatId}::uuid)
     where id = ${draftId}::uuid and user_id = ${userId}::uuid and chat_id is null returning id`;
  // the send could not count on a card the author did not have yet: it counts on the new one now
  if (d) {
    const row = await draftById(db, draftId);
    if (row) await afterSend(db, userId, row, now);
  }
  await db.sql`
    update orbit.comment_posts
       set dm_status = 'sent', dm_text = ${text}, dm_sent_at = ${now}::timestamptz, dm_error = null,
           dm_draft_id = ${draftId}::uuid, person_id = ${personId}::uuid, chat_id = ${chatId}::uuid
     where id = ${row.id}::uuid and user_id = ${userId}::uuid`;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', 'comments.dm', 'comment_posts', ${row.id},
            ${{ draft_id: draftId, chat_id: chatId, chars: text.length, at: iso(now) }}::jsonb)`;
  return chatId;
}

/** The student's tap on Send message under a post. */
export async function sendDm(s: Services, userId: string, id: string, raw: string): Promise<DmResult> {
  const { db } = s;
  const now = s.now();
  const row = await loadRow(db, userId, id);
  if (!row) return { ok: false, problem: 'That post is not on your list any more.' };
  if (row.dm_status === 'sent')
    return { ok: true, status: 'sent', ...(row.chat_id ? { chatId: row.chat_id } : {}) };
  if (row.dm_status === 'queued') {
    await settleQueuedDms(db, userId, now);
    const after = await loadRow(db, userId, id);
    if (after?.dm_status === 'sent')
      return { ok: true, status: 'sent', ...(after.chat_id ? { chatId: after.chat_id } : {}) };
    if (after?.dm_status === 'queued') return { ok: true, status: 'queued' };
  }
  const text = raw
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  if (!text) return { ok: false, problem: 'Write a message first.' };
  if (text.length > COMMENT_DM_MAX_CHARS)
    return { ok: false, problem: dmProblemWords('linkedin_note_too_long') };
  if (text.includes('{{') || placeholderIn(text))
    return { ok: false, problem: 'Fill in the blanks in the message first.' };
  const acct = accountProblem(await ownLinkedin(db, userId));
  if (acct)
    return {
      ok: false,
      problem:
        acct === 'sign_in'
          ? 'LinkedIn needs you to sign in again.'
          : dmProblemWords('linkedin_not_connected'),
    };
  const personId = await authorPerson(db, userId, row);
  if (!personId) return { ok: false, problem: dmProblemWords('no_linkedin_member') };

  const draftId = crypto.randomUUID();
  let status: string;
  let error: string | null | undefined;
  try {
    const d = await approveDraft(s, userId, {
      draftId,
      write: { personId, kind: 'first_touch', channel: 'linkedin' },
      body: text,
      confirm: true,
    });
    status = d.status;
    error = d.error ?? d.cancelReason;
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    const problem = e.code === 'do_not_contact' ? dmProblemWords('do_not_contact') : e.message;
    await markFailed(db, userId, row.id, draftId, text, problem);
    return { ok: false, problem };
  }
  if (status === 'sent') {
    const chatId = await finishSent(db, userId, row, personId, draftId, text, now);
    return { ok: true, status: 'sent', chatId };
  }
  // LinkedIn was busy: the send job tries again in a minute, and the next list finishes it
  if (status === 'approved' || status === 'sending') {
    await db.sql`
      update orbit.comment_posts set dm_status = 'queued', dm_text = ${text}, dm_draft_id = ${draftId}::uuid,
             dm_error = null, person_id = ${personId}::uuid
       where id = ${row.id}::uuid and user_id = ${userId}::uuid`;
    return { ok: true, status: 'queued' };
  }
  const problem = dmProblemWords(error);
  await markFailed(db, userId, row.id, draftId, text, problem);
  return { ok: false, problem };
}

async function markFailed(
  db: Db,
  userId: string,
  id: string,
  draftId: string,
  text: string,
  problem: string,
) {
  await db.sql`
    update orbit.comment_posts set dm_status = 'failed', dm_text = ${text}, dm_error = ${problem.slice(0, 200)},
           dm_draft_id = ${draftId}::uuid
     where id = ${id}::uuid and user_id = ${userId}::uuid`;
}

/** Messages that waited for LinkedIn: the ones that went now have their card; the ones that did not say why. */
export async function settleQueuedDms(db: Db, userId: string, now: Date): Promise<void> {
  const waiting = await db.sql<{
    id: string;
    person_id: string | null;
    dm_draft_id: string;
    dm_text: string | null;
    status: string | null;
    error: string | null;
  }>`
    select p.id, p.person_id, p.dm_draft_id, p.dm_text, d.status, coalesce(d.error, d.cancel_reason) as error
      from orbit.comment_posts p left join orbit.drafts d on d.id = p.dm_draft_id
     where p.user_id = ${userId}::uuid and p.dm_status = 'queued' and p.dm_draft_id is not null`;
  for (const w of waiting) {
    if (w.status === 'sent' && w.person_id)
      await finishSent(db, userId, w, w.person_id, w.dm_draft_id, w.dm_text ?? '', now);
    else if (w.status && !['approved', 'sending'].includes(w.status))
      await markFailed(db, userId, w.id, w.dm_draft_id, w.dm_text ?? '', dmProblemWords(w.error));
  }
}

/** The public name in a LinkedIn profile address ("jane-doe" in linkedin.com/in/jane-doe/), lower case. */
export function profileSlug(url: string | null | undefined): string | undefined {
  const m = /linkedin\.com\/in\/([^/?#]+)/i.exec(url ?? '');
  return m ? decodeURIComponent(m[1]!).toLowerCase() : undefined;
}

/**
 * Someone wrote to the student, or connected with them, on LinkedIn (`providerIds`: their LinkedIn ids; `profileUrls`:
 * their profile addresses, when the event gave them; `at`: when). When one of them is the author of a post the student
 * commented on in the last AUTHOR_WROTE_DAYS days, before `at`, the author gets a pipeline card (and becomes a person
 * when they were not one). Once per author: a card the student archived later is not opened again. The chat ids opened
 * or found.
 */
export async function authorWrote(
  db: Db,
  userId: string,
  o: { providerIds: string[]; profileUrls?: (string | null | undefined)[]; at: Date; now: Date },
): Promise<string[]> {
  // Comments is switched off: an incoming message is not looked up against old comments
  if (isRetired('comments')) return [];
  const ids = [...new Set(o.providerIds.filter(Boolean))];
  const slugs = [...new Set((o.profileUrls ?? []).map(profileSlug).filter((x): x is string => !!x))];
  if (!ids.length && !slugs.length) return [];
  const since = new Date(o.now.getTime() - AUTHOR_WROTE_DAYS * DAY);
  const hits = await db.sql<PostRow>`
    select * from orbit.comment_posts
     where user_id = ${userId}::uuid and status = 'posted' and author_reached_at is null
       and posted_at_ts > ${since}::timestamptz and posted_at_ts <= ${o.at}::timestamptz
       and ((author_id is not null and author_id = any(${ids}::text[]))
         or (author_url is not null
             and lower(substring(author_url from 'linkedin\\.com/in/([^/?#]+)')) = any(${slugs}::text[])))
     order by posted_at_ts desc`;
  const out: string[] = [];
  const done = new Set<string>();
  for (const row of hits) {
    const key = row.author_id ?? profileSlug(row.author_url) ?? row.id;
    if (done.has(key)) continue;
    done.add(key);
    const personId = await authorPerson(db, userId, row);
    if (!personId) continue;
    const chatId = await pipelineChat(db, userId, personId, o.now, {
      source: 'detected',
      reason: 'wrote after your comment',
    });
    // every comment of theirs is marked, so the next message from them does nothing again
    await db.sql`
      update orbit.comment_posts set author_reached_at = ${o.now}::timestamptz, person_id = ${personId}::uuid,
             chat_id = coalesce(chat_id, ${chatId}::uuid)
       where user_id = ${userId}::uuid and status = 'posted' and author_reached_at is null
         and (id = ${row.id}::uuid or (${row.author_id}::text is not null and author_id = ${row.author_id}::text))`;
    out.push(chatId);
  }
  return out;
}
