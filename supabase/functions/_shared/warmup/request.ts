/**
 * The last step of a warm-up Orbit runs: the connection request, sent by the server on day 2 from the student's own
 * LinkedIn, with the note they saw on the plan, and the follow-up kept for after the person accepts.
 *
 * The student's press of Warm up is their approval of this one request and of the follow-up's words (docs/pacing.md).
 * Everything that guards a request sent by hand guards this one too:
 *
 *   - once per student and person (orbit.linkedin_connects): a request already out, or one that may have gone, is
 *     never sent again;
 *   - SEND_CAPS (15 requests a day, 60 a week, counted from the `linkedin.invite` audit rows this writes too), asked
 *     again just before the request leaves;
 *   - the owner's stop buttons, do not contact, hidden and cold pitch are checked by the caller (warmup.ts) before
 *     this is reached.
 *
 * A note LinkedIn would not take (a free account's few notes a month) is tried once more with no note. When that is
 * refused too it is a limit on the account: nothing else is tried and the caller stops the run.
 *
 * The follow-up is the student's draft marked DRAFT_AFTER_ACCEPT with their approval recorded
 * (`recordAfterAcceptApproval`, marked `via: 'warmup'`): the after-accept path sends it 5 to 15 minutes after the
 * accept, through every check a send goes through, and the warm-up never sends it.
 */
import { DRAFT_AFTER_ACCEPT } from '@orbit/core/linkedin/afterAccept';
import { iso } from '../rows.ts';
import { requestTargets } from '../sending/requests.ts';
import { inviteCapReached, recordAfterAcceptApproval, STUCK_SENDING_MS } from '../sending/send.ts';
import { linkedinInvite } from '../sending/transport.ts';
import type { Services } from '../services.ts';
import { afterRequest } from '../sourcing/connect.ts';

export type RequestOutcome =
  /** it went; `blank`: with no note, because LinkedIn took none */
  | { kind: 'sent'; blank: boolean }
  /** a request to them was already waiting: nothing was sent, the follow-up is kept */
  | { kind: 'already' }
  /** LinkedIn may have it: never tried again, the follow-up is kept */
  | { kind: 'unconfirmed' }
  /** they are a connection already */
  | { kind: 'connected' }
  /** LinkedIn refused it in a way that reads as a limit or a restriction on the account */
  | { kind: 'restricted'; error: string }
  /** LinkedIn turned the account away: it needs the student to sign in */
  | { kind: 'sign_in'; error: string }
  /** Orbit's own cap on requests is full: not sent, try another day */
  | { kind: 'cap'; error: string }
  /** nothing left this machine, or nothing reached LinkedIn: try again later */
  | { kind: 'later'; error: string }
  /** LinkedIn would not take it, for another reason: the request is the student's to send */
  | { kind: 'refused'; error: string };

export interface WarmupRequest {
  warmupId: string;
  personId: string;
  accountId: string;
  memberId: string | null;
  slug: string | null;
  note: string | null;
  followUp: string | null;
}

/** A refusal that reads as LinkedIn limiting or restricting the account. */
const LIMIT = /^(linkedin_invite_limit|linkedin_note_limit|unipile_(403|429))$/;

export async function sendWarmupRequest(
  s: Services,
  userId: string,
  r: WarmupRequest,
  now: Date,
): Promise<RequestOutcome> {
  const db = s.db;
  const note = r.note?.trim() ?? '';
  const targets = requestTargets(r.slug, r.memberId);
  const target = targets[0];
  if (!target) return { kind: 'refused', error: 'no_linkedin_member' };
  const [chat] = await db.sql<{ id: string }>`
    select id from orbit.chats
     where user_id = ${userId}::uuid and person_id = ${r.personId}::uuid and archived_at is null
     order by created_at desc limit 1`;
  const requested = async () => {
    if (chat) await afterRequest(s, userId, chat.id, now);
  };

  // a request already asked for: nothing is sent twice
  const [had] = await db.sql<{ status: string; created_at: Date }>`
    select status, created_at from orbit.linkedin_connects
     where user_id = ${userId}::uuid and (person_id = ${r.personId}::uuid or target = any(${targets}::text[]))
     order by (status = 'sent') desc limit 1`;
  if (had) {
    const stuck =
      had.status === 'sending' && now.getTime() - new Date(had.created_at).getTime() > STUCK_SENDING_MS;
    if (had.status === 'sending' && !stuck) return { kind: 'later', error: 'request_in_flight' };
    await keepFollowUp(s, userId, r, r.followUp, now);
    await requested();
    return had.status === 'unconfirmed' || stuck ? { kind: 'unconfirmed' } : { kind: 'already' };
  }
  const cap = await inviteCapReached(db, userId, now);
  if (cap) return { kind: 'cap', error: cap };

  // the marker: whoever inserts it sends; anyone else finds it there
  const [claim] = await db.sql<{ target: string }>`
    insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at)
    values (${userId}::uuid, ${target}, ${r.personId}::uuid, 'sending', ${now}::timestamptz)
    on conflict (user_id, target) do nothing
    returning target`;
  if (!claim) return { kind: 'later', error: 'request_in_flight' };
  const mark = (status: 'sent' | 'unconfirmed', invitationId: string | null = null) =>
    db.sql`
      update orbit.linkedin_connects
         set status = ${status}, invitation_id = ${invitationId},
             sent_at = ${status === 'sent' ? now : null}::timestamptz
       where user_id = ${userId}::uuid and target = ${target}`;
  const release = () =>
    db.sql`
      delete from orbit.linkedin_connects
       where user_id = ${userId}::uuid and target = ${target} and status = 'sending'`;
  const audit = (action: string, details: Record<string, unknown>) =>
    db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'system', ${action}, 'people', ${r.personId},
              ${{ via: 'warmup', warmupId: r.warmupId, ...(chat ? { chatId: chat.id } : {}), ...details }}::jsonb)`;
  const invite = (withNote: string) =>
    linkedinInvite(s, {
      accountId: r.accountId,
      memberId: r.memberId,
      slug: r.slug,
      ...(withNote ? { note: withNote } : {}),
      // asked again just before the request goes, as for a request sent by hand
      beforeInvite: () => inviteCapReached(db, userId, now),
    });

  let out: Awaited<ReturnType<typeof linkedinInvite>>;
  let blank = !note;
  try {
    out = await invite(note);
    // a note LinkedIn would not take: the same request once more with no note
    if (!out.ok && !out.ambiguous && note && /^linkedin_(invite|note)_limit$/.test(out.error)) {
      await audit('linkedin.invite_refused', { error: out.error, note: true });
      blank = true;
      out = await invite('');
    }
  } catch (e) {
    await release().catch(() => undefined);
    throw e;
  }
  if (out.memberId && !r.memberId)
    await db.sql`
      update orbit.people set linkedin_member_id = ${out.memberId}
       where id = ${r.personId}::uuid and user_id = ${userId}::uuid and linkedin_member_id is null`.catch(
      () => undefined,
    );

  if (out.ok) {
    await mark('sent', out.invitationId);
    // `linkedin.invite` is the row the invite caps count, whoever sent the request
    await audit('linkedin.invite', {
      at: iso(now),
      note: !blank,
      ...(out.invitationId ? { invitationId: out.invitationId } : {}),
    });
    await requested();
    // with no note sent and no follow-up written, the note's words are what waits for the accept
    await keepFollowUp(s, userId, r, r.followUp?.trim() || (blank ? note : ''), now);
    return { kind: 'sent', blank: blank && !!note };
  }
  if (out.ambiguous) {
    await mark('unconfirmed');
    await audit('linkedin.invite_unconfirmed', { error: out.error });
    await keepFollowUp(s, userId, r, r.followUp, now);
    await requested();
    return { kind: 'unconfirmed' };
  }
  if (out.error === 'linkedin_already_invited') {
    // a request the student sent on LinkedIn itself is waiting: the marker says so from now on
    await mark('sent');
    await keepFollowUp(s, userId, r, r.followUp, now);
    await requested();
    return { kind: 'already' };
  }
  await release();
  if (out.error === 'linkedin_already_connected') return { kind: 'connected' };
  if (/^linkedin_invite_(daily|weekly)_cap$/.test(out.error)) return { kind: 'cap', error: out.error };
  await audit('linkedin.invite_refused', { error: out.error, note: !blank });
  if (out.error === 'unipile_401') return { kind: 'sign_in', error: out.error };
  if (LIMIT.test(out.error)) return { kind: 'restricted', error: out.error };
  if (out.retry) return { kind: 'later', error: out.error };
  return { kind: 'refused', error: out.error };
}

/**
 * The follow-up as the student's draft, waiting for the accept, with their approval of these exact words on it. One
 * per run: a second call finds the first draft and leaves it as it is.
 */
async function keepFollowUp(
  s: Services,
  userId: string,
  r: WarmupRequest,
  text: string | null | undefined,
  now: Date,
): Promise<string | undefined> {
  const body = text?.trim();
  if (!body) return undefined;
  const db = s.db;
  const [had] = await db.sql<{ id: string }>`
    select id from orbit.drafts
     where user_id = ${userId}::uuid and person_id = ${r.personId}::uuid
       and via ->> 'warmupId' = ${r.warmupId} limit 1`;
  if (had) return had.id;
  const [chat] = await db.sql<{ id: string }>`
    select id from orbit.chats
     where user_id = ${userId}::uuid and person_id = ${r.personId}::uuid and archived_at is null
     order by created_at desc limit 1`;
  const [d] = await db.sql<{ id: string; channel: 'linkedin'; subject: string | null; body: string }>`
    insert into orbit.drafts (user_id, person_id, chat_id, channel, kind, subject, body, status, autonomy_level,
                              error, via)
    values (${userId}::uuid, ${r.personId}::uuid, ${chat?.id ?? null}::uuid, 'linkedin', 'outreach', null, ${body},
            'draft', 0::smallint, ${DRAFT_AFTER_ACCEPT}, ${{ warmupId: r.warmupId }}::jsonb)
    returning id, channel, subject, body`;
  if (!d) return undefined;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'system', 'draft.write', 'drafts', ${d.id},
            ${{ via: 'warmup', warmupId: r.warmupId, chars: body.length }}::jsonb)`;
  // the press of Warm up (or the student's last change to these words) approved them for after the accept
  await recordAfterAcceptApproval(db, userId, d, now, { via: 'warmup', warmupId: r.warmupId });
  return d.id;
}
