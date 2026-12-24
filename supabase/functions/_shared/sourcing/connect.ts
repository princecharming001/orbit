/**
 * Connect on someone a people search found (POST /source/connect).
 *
 * The student pressed Connect on a row. That click is their approval of one thing: one LinkedIn connection request,
 * with no note, from their own LinkedIn. So this saves the person to People exactly as /source/add does (`addSourced`),
 * sends that one request, and puts their chat in Warming up with the request on it (`connectionRequestedAt`): no
 * message has gone, so it is not "First message sent". Nothing else goes: no message, no draft, no follow-up. A
 * request is not a message, so the chat gets no `lastOutboundAt`, which is what the bump and "no response" timers
 * count from.
 *
 * `keep` (with a person already in People): the same one request, pressed on a LinkedIn note a free account could not
 * send ("Send a request without a note"). The note is kept as the student's draft, marked DRAFT_AFTER_ACCEPT: it waits
 * in Drafts and becomes a ready message when they accept (sending/requests.ts readyAfterAccept). It is kept when the
 * request went, when one was already out (nothing is sent twice), or when it may have gone. The same press approves
 * the kept words to go on their own about 5 to 15 minutes after they accept (core linkedin/afterAccept.ts,
 * `recordAfterAcceptApproval`): every send check holds at that time, and words changed since wait for a tap.
 *
 * It acts only through the student's own row in orbit.integration_accounts (provider linkedin, active). The Unipile
 * key is shared with another product, so nothing here lists accounts or touches a webhook: the two calls it can make
 * are GET /users/{slug} and POST /users/invite, both with the student's own account id.
 *
 * Once per student and person (orbit.linkedin_connects, its primary key: the student and who the person is on
 * LinkedIn): the row is inserted before LinkedIn is asked, so a second click, a second tab or a retry finds it and
 * sends nothing. A request that did not go removes the row again; one that may have gone (the call broke off after it
 * left) keeps it as `unconfirmed` and is never sent a second time.
 *
 * Every existing limit holds: the invite caps (SEND_CAPS, 15 a day and 60 a week, counted from the `linkedin.invite`
 * audit rows this writes too), the swarm limit on the profile look (`linkedinInvite`), and the hard rules about who
 * is never written to (do not contact, a profile that reads as under 18). `pastSafe` (the student chose, on this press,
 * to go past the safe amount) puts OVER_CAPS in place of the two numbers and lifts nothing else; a kept follow-up
 * still obeys the ordinary day when it sends. Whatever stops it, the person is saved and
 * the answer says why in words the screen shows as they are. The owner's `sends` stop button (switches.ts) stops it
 * too: the person is saved, nothing is asked of LinkedIn, and a later click can send.
 *
 * With `behind` (the route's `background: true`) the answer comes as soon as the person is saved, every check of
 * Orbit's own passed and the marker is in: `pending` and the id of an action (actions.ts). LinkedIn is asked behind the
 * answer, and how it went is the action's result. `retryConnect` is what its job does when the isolate died first.
 */

import { DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '@orbit/core/linkedin/afterAccept';
import { looksLikeMinor, OVER_CAPS, SEND_CAPS } from '@orbit/core/safety/rules';
import {
  SOURCE_CONNECT_REASONS,
  type SourceConnectCode,
  type SourceConnectRequest,
  type SourceConnectResponse,
} from '@orbit/core/server/api';
import type { CoffeeChat } from '@orbit/core/types';
import { type ActionNotice, startAction } from '../actions.ts';
import type { Behind } from '../behind.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { iso } from '../rows.ts';
import { linkedinReachOf } from '../sending/reach.ts';
import { requestTargets } from '../sending/requests.ts';
import {
  inviteCapReached,
  keepWrittenDraft,
  recordAfterAcceptApproval,
  STUCK_SENDING_MS,
} from '../sending/send.ts';
import { linkedinInvite } from '../sending/transport.ts';
import type { Services } from '../services.ts';
import { actionOn, SENDS_PAUSED_CONNECT_TEXT } from '../switches.ts';
import { addSourced, ensureChat } from './run.ts';

/** Why the student's LinkedIn cannot send, by the status of their link. */
const NOT_ACTIVE: Record<string, string> = {
  parked: 'LinkedIn is paused because you were away. Saved to People instead.',
  needs_reauth: 'LinkedIn signed Orbit out. Saved to People instead.',
  connecting: 'LinkedIn is still connecting. Saved to People instead.',
  error: 'LinkedIn stopped working with Orbit. Saved to People instead.',
};

/** What the transport's refusal means to the student. */
function codeOf(error: string): SourceConnectCode {
  switch (error) {
    case 'linkedin_invite_daily_cap':
      return 'daily_limit';
    case 'linkedin_invite_weekly_cap':
      return 'weekly_limit';
    case 'linkedin_invite_limit':
      return 'linkedin_limit';
    case 'linkedin_already_invited':
      return 'already_requested';
    case 'linkedin_already_connected':
      return 'already_connected';
    case 'no_linkedin_member':
      return 'profile_not_found';
    case 'linkedin_busy':
    case 'network':
      return 'busy';
    case 'unipile_unconfigured':
      return 'unavailable';
    default:
      // LinkedIn or Unipile slow or over its own rate (429, 5xx before anything was sent) is "try again later"
      return /^unipile_(429|5\d\d)$/.test(error) ? 'busy' : 'refused';
  }
}

type PersonRow = {
  id: string;
  display_name: string;
  title: string | null;
  headline: string | null;
  do_not_contact: boolean;
  linkedin_member_id: string | null;
  linkedin_slug: string | null;
  linkedin_connected_on: string | null;
};
const PERSON_COLUMNS = `q.id, q.display_name, q.title, q.headline, q.do_not_contact, q.linkedin_member_id,
  q.linkedin_slug, q.linkedin_connected_on`;

export async function connectSourced(
  s: Services,
  userId: string,
  who: {
    recommendationId?: string;
    personId?: string;
    keep?: SourceConnectRequest['keep'];
    pastSafe?: boolean;
  },
  behind?: Behind,
): Promise<SourceConnectResponse> {
  const db = s.db;
  const now = s.now();
  if (!who.recommendationId === !who.personId)
    throw new HttpError(400, 'bad_request', 'send one of recommendationId or personId');
  if (who.keep && !who.personId) throw new HttpError(400, 'bad_request', 'keep goes with personId');

  // 1. saved first, whatever happens next: the same code as Save
  let person: SourceConnectResponse['person'];
  /** what the search knew of them that the person's row may not hold yet */
  let found: { memberId?: string; degree?: number } = {};
  let p: PersonRow | undefined;
  if (who.recommendationId) {
    const { people } = await addSourced(s, userId, [who.recommendationId], behind);
    const saved = people[0]!;
    person = {
      id: saved.id,
      displayName: saved.displayName,
      chatId: saved.chatId ?? (await ensureChat(db, userId, saved.id, null, now)),
    };
    const [[rec], [row]] = await Promise.all([
      db.sql<{ candidate: { memberId?: string; networkDistance?: number } }>`
        select candidate from orbit.recommendations
         where id = ${who.recommendationId}::uuid and user_id = ${userId}::uuid`,
      db.query<PersonRow>(
        `select ${PERSON_COLUMNS} from orbit.people q where q.id = $1::uuid and q.user_id = $2::uuid`,
        [saved.id, userId],
      ),
    ]);
    p = row;
    found = { memberId: rec?.candidate?.memberId, degree: rec?.candidate?.networkDistance };
  } else {
    // someone merged into another person since is that person now
    const [row] = await db.query<PersonRow & { chat_id: string | null }>(
      `select ${PERSON_COLUMNS},
              (select c.id from orbit.chats c
                where c.user_id = $2::uuid and c.person_id = q.id and c.archived_at is null
                order by c.created_at desc limit 1) as chat_id
         from orbit.people p join orbit.people q on q.id = coalesce(p.merged_into, p.id)
        where p.id = $1::uuid and p.user_id = $2::uuid and p.deleted_at is null
          and q.deleted_at is null and not q.is_self`,
      [who.personId!, userId],
    );
    if (!row)
      throw new HttpError(404, 'person_not_found', 'Orbit does not have this person on your account yet');
    p = row;
    person = {
      id: row.id,
      displayName: row.display_name,
      chatId: row.chat_id ?? (await ensureChat(db, userId, row.id, null, now)),
    };
  }
  // the note the student kept for after they accept: their own draft, saved before anything is asked of LinkedIn
  const keepId = who.keep ? await keepNote(s, userId, who.personId!, person.id, who.keep) : undefined;
  /** the note waits for them to accept, or is ready now because they already are a connection */
  const keepAs = async (
    mark: typeof DRAFT_AFTER_ACCEPT | typeof DRAFT_ACCEPTED,
    /** the chat is moved here too (a request already out); a request sent on this call moved it already */
    chat = true,
  ): Promise<boolean> => {
    if (!keepId) return false;
    const [d] = await db.sql<{ id: string; channel: 'linkedin'; subject: string | null; body: string }>`
      update orbit.drafts set status = 'draft', error = ${mark}, body = ${who.keep!.body.trim()}, send_at = null,
                              cancel_reason = null, updated_at = ${now}::timestamptz
       where id = ${keepId}::uuid and user_id = ${userId}::uuid and status in ('draft', 'failed', 'cancelled')
      returning id, channel, subject, body`;
    // the press that sends the request approves these words to go on their own a few minutes after they accept
    // (core linkedin/afterAccept.ts); already a connection, they are a ready message for a tap instead
    if (d && mark === DRAFT_AFTER_ACCEPT) await recordAfterAcceptApproval(db, userId, d, now);
    if (d && chat && mark === DRAFT_AFTER_ACCEPT) await afterRequest(s, userId, person.chatId, now);
    return !!d;
  };
  const saved = (code: SourceConnectCode, reason = SOURCE_CONNECT_REASONS[code]): SourceConnectResponse => ({
    person,
    sent: false,
    code,
    reason,
  });
  /** not sent on this call, with the note kept when a request is out (or may be) or they are connected already */
  const notSent = async (code: SourceConnectCode, reason?: string): Promise<SourceConnectResponse> => {
    const mark =
      code === 'already_requested' || code === 'unconfirmed'
        ? DRAFT_AFTER_ACCEPT
        : code === 'already_connected'
          ? DRAFT_ACCEPTED
          : undefined;
    const kept = mark ? await keepAs(mark) : false;
    return { ...saved(code, reason), ...(kept ? { kept } : {}) };
  };

  // 2. who they are, and whether a request may go to them at all
  if (!p) throw new HttpError(404, 'person_not_found', 'Orbit does not have this person on your account yet');
  if (p.do_not_contact) return saved('do_not_contact');
  if (looksLikeMinor({ title: p.title ?? undefined, headline: p.headline ?? undefined }))
    return saved('minor');
  const memberId = p.linkedin_member_id ?? found.memberId ?? null;
  if (!memberId && !p.linkedin_slug) return saved('no_profile');
  if (p.linkedin_connected_on || found.degree === 1) return notSent('already_connected');
  // who on LinkedIn the marker names: their profile name when Orbit has it, else their member id
  const targets = requestTargets(p.linkedin_slug, memberId);
  const target = targets[0]!;
  // everything Orbit's own checks below read, at once: none depends on another
  const [reach, [had], [acct], sendsOn, cap] = await Promise.all([
    linkedinReachOf(db, userId, p),
    db.sql<{ status: string; created_at: Date }>`
      select status, created_at from orbit.linkedin_connects
       where user_id = ${userId}::uuid and (person_id = ${p.id}::uuid or target = any(${targets}::text[]))
       order by (status = 'sent') desc limit 1`,
    db.sql<{ external_account_id: string | null; status: string }>`
      select external_account_id, status from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin'`,
    actionOn(db, 'sends'),
    inviteCapReached(db, userId, now, who.pastSafe ? OVER_CAPS : SEND_CAPS),
  ]);
  // a conversation is already open with them, whatever their degree (the one rule, core linkedin/reach.ts): the
  // student writes to them there, so no request goes. A note sent to be kept stays a plain draft, ready as a message
  if (reach.messageable) return saved('can_message');

  // 3. a request already asked for: nothing is sent twice
  if (had) {
    // a row still `sending` long after its claim was left by a call that died mid-send: it may have gone
    const stuck =
      had.status === 'sending' && now.getTime() - new Date(had.created_at).getTime() > STUCK_SENDING_MS;
    return notSent(had.status === 'unconfirmed' || stuck ? 'unconfirmed' : 'already_requested');
  }

  // 4. the student's own LinkedIn, and only that
  const accountId = acct?.external_account_id;
  if (acct?.status !== 'active' || !accountId)
    return saved('linkedin_not_active', (acct && NOT_ACTIVE[acct.status]) || undefined);

  // the owner's stop button for every send: no request goes, and no marker is left, so a later click can send
  if (!sendsOn) return saved('unavailable', SENDS_PAUSED_CONNECT_TEXT);

  // 5. the caps, before anything is asked of LinkedIn
  if (cap) return saved(codeOf(cap));

  // 6. the marker: whoever inserts it sends; anyone else finds it there
  const [claim] = await db.sql<{ target: string }>`
    insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at)
    values (${userId}::uuid, ${target}, ${p.id}::uuid, 'sending', ${now}::timestamptz)
    on conflict (user_id, target) do nothing
    returning target`;
  if (!claim) return notSent('already_requested');
  const them = p;
  const work = () =>
    askLinkedIn({ s, userId, person, them, memberId, target, accountId, now, who, keepId, notSent, keepAs });
  // 7. LinkedIn, now or behind the answer
  if (!behind) return work();
  const jobId = await startAction(
    s,
    userId,
    'connect',
    {
      personId: person.id,
      target,
      name: person.displayName,
      ...(who.keep ? { keep: who.keep } : {}),
      ...(who.pastSafe ? { pastSafe: true } : {}),
    },
    behind,
    work,
  );
  return { person, sent: false, pending: true, jobId };
}

/** The request itself: asked of LinkedIn once the marker is this call's, and everything that follows from the answer. */
async function askLinkedIn(o: {
  s: Services;
  userId: string;
  person: SourceConnectResponse['person'];
  them: PersonRow;
  memberId: string | null;
  target: string;
  accountId: string;
  now: Date;
  who: { recommendationId?: string; pastSafe?: boolean };
  keepId: string | undefined;
  notSent: (code: SourceConnectCode, reason?: string) => Promise<SourceConnectResponse>;
  keepAs: (mark: typeof DRAFT_AFTER_ACCEPT, chat?: boolean) => Promise<boolean>;
}): Promise<SourceConnectResponse> {
  const { s, userId, person, them: p, memberId, target, accountId, now, keepId, notSent, keepAs } = o;
  const db = s.db;
  const caps = o.who.pastSafe ? OVER_CAPS : SEND_CAPS;
  const mark = (status: 'sent' | 'unconfirmed', invitationId: string | null = null) =>
    db.sql`
      update orbit.linkedin_connects
         set status = ${status}, invitation_id = ${invitationId},
             sent_at = ${status === 'sent' ? now : null}::timestamptz
       where user_id = ${userId}::uuid and target = ${target}`;
  const release = () => releaseMarker(db, userId, target);

  let out: Awaited<ReturnType<typeof linkedinInvite>>;
  try {
    out = await linkedinInvite(s, {
      accountId,
      memberId,
      slug: p.linkedin_slug,
      // asked again just before the request goes, as for a draft sent as a request
      beforeInvite: () => inviteCapReached(db, userId, now, caps),
    });
  } catch (e) {
    await release().catch(() => undefined);
    throw e;
  }
  // the member LinkedIn resolved is kept, so the next message needs no lookup
  const keepMember =
    out.memberId && !p.linkedin_member_id
      ? db.sql`
          update orbit.people set linkedin_member_id = ${out.memberId}
           where id = ${p.id}::uuid and linkedin_member_id is null`.catch(() => undefined)
      : undefined;

  if (!out.ok) {
    await keepMember;
    if (out.ambiguous) {
      // LinkedIn may have it: kept, so it is never sent a second time; the student checks on LinkedIn
      await mark('unconfirmed');
      await audit(s, userId, 'linkedin.invite_unconfirmed', p.id, {
        error: out.error,
        chatId: person.chatId,
      });
      return notSent('unconfirmed');
    }
    const code = codeOf(out.error);
    // a request the student sent on LinkedIn itself is waiting: the marker says so from now on
    if (code === 'already_requested') await mark('sent');
    else await release();
    await audit(s, userId, 'linkedin.invite_refused', p.id, {
      error: out.error,
      code,
      chatId: person.chatId,
    });
    return notSent(
      code,
      code === 'already_requested'
        ? 'LinkedIn says you already have a connection request out to them. Saved to People.'
        : undefined,
    );
  }

  // it went: the marker first, then the record, then the chat
  await mark('sent', out.invitationId);
  // `linkedin.invite` is the row the invite caps count, whoever sent the request
  await audit(s, userId, 'linkedin.invite', p.id, {
    at: iso(now),
    via: keepId ? 'note.kept' : 'source.connect',
    note: false,
    chatId: person.chatId,
    ...(o.who.recommendationId ? { recommendationId: o.who.recommendationId } : {}),
    ...(out.invitationId ? { invitationId: out.invitationId } : {}),
    ...(keepId ? { draftId: keepId } : {}),
    ...(o.who.pastSafe ? { past_safe: true } : {}),
  });
  const [kept] = await Promise.all([
    keepAs(DRAFT_AFTER_ACCEPT, false),
    afterRequest(s, userId, person.chatId, now),
    keepMember,
  ]);
  return { person, sent: true, ...(kept ? { kept } : {}) };
}

/** The marker of a request that did not go, taken back so a later click can try again. */
const releaseMarker = (db: Db, userId: string, target: string) =>
  db.sql`
    delete from orbit.linkedin_connects
     where user_id = ${userId}::uuid and target = ${target} and status = 'sending'`;

/**
 * What the `action.run` job does for a Connect whose isolate died (actions.ts). Never started: nothing was asked of
 * LinkedIn, so its marker goes and the request is sent now, through every check again. Started: it may have gone, and
 * the marker, by now long past STUCK_SENDING_MS, makes this answer `unconfirmed` and send nothing.
 */
export async function retryConnect(
  s: Services,
  userId: string,
  input: Record<string, unknown>,
  o: { fresh: boolean },
): Promise<SourceConnectResponse> {
  if (o.fresh) await releaseMarker(s.db, userId, String(input.target));
  return connectSourced(s, userId, {
    personId: String(input.personId),
    ...(input.keep ? { keep: input.keep as SourceConnectRequest['keep'] } : {}),
    ...(input.pastSafe === true ? { pastSafe: true } : {}),
  });
}

/** The notice for a request that did not go, when the tab that asked was gone before the answer. */
export const connectNotice: ActionNotice = async (_db, _userId, input, end) => {
  const r = end.result as SourceConnectResponse | undefined;
  if (r?.sent || r?.code === 'already_requested' || r?.code === 'already_connected') return undefined;
  const name = String(input.name ?? 'them');
  return {
    title:
      r?.code === 'unconfirmed'
        ? `Check your request to ${name} on LinkedIn`
        : `Your request to ${name} did not go`,
    body: r?.reason ?? 'Something went wrong. You can send it again from their page.',
    link: `/people/${String(input.personId)}`,
  };
};

/**
 * The student's note, kept as their draft before the request goes: one Orbit wrote is the draft it already is, one
 * the student wrote in the browser is saved under its id now (their tap is the confirmation, as for a send). Only a
 * LinkedIn draft of theirs, to this person, that has not gone, can be kept; anything else is a 409.
 */
async function keepNote(
  s: Services,
  userId: string,
  askedFor: string,
  personId: string,
  keep: NonNullable<SourceConnectRequest['keep']>,
): Promise<string> {
  const db = s.db;
  await keepWrittenDraft(db, userId, {
    draftId: keep.draftId,
    write: { personId: askedFor, kind: keep.kind, channel: 'linkedin' },
    confirm: true,
    body: keep.body,
  });
  const [d] = await db.sql<{ id: string; person_id: string; channel: string; status: string }>`
    select id, person_id, channel, status from orbit.drafts
     where id = ${keep.draftId}::uuid and user_id = ${userId}::uuid`;
  if (
    !d ||
    d.channel !== 'linkedin' ||
    ![askedFor, personId].includes(d.person_id) ||
    !['draft', 'failed', 'cancelled'].includes(d.status)
  )
    throw new HttpError(409, 'draft_not_keepable', 'That message cannot be kept for later.');
  return d.id;
}

async function audit(
  s: Services,
  userId: string,
  action: string,
  personId: string,
  details: Record<string, unknown>,
) {
  await s.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', ${action}, 'people', ${personId}, ${details}::jsonb)`;
}

/**
 * The chat after a request went: Warming up when it stood at "to contact" (a chat further on stays where it is: a
 * request is not a message, so it is not "First message sent", and no bump timer starts), LinkedIn as its channel,
 * and when the request went (kept from the first time, for a request that was already out).
 */
export async function afterRequest(s: Services, userId: string, chatId: string, now: Date) {
  const db = s.db;
  const [c] = await db.sql<{ stage: string; data: Partial<CoffeeChat> | null }>`
    select stage, data from orbit.chats where id = ${chatId}::uuid and user_id = ${userId}::uuid`;
  if (!c) return;
  const early = ['identified', 'warming'].includes(c.stage);
  const data: Partial<CoffeeChat> = {
    ...(c.data ?? {}),
    connectionRequestedAt: c.data?.connectionRequestedAt ?? now.toISOString(),
    ...(early || !c.data?.outreachChannel ? { outreachChannel: 'linkedin' as const } : {}),
  };
  if (c.stage !== 'identified') {
    await db.sql`update orbit.chats set data = ${data}::jsonb where id = ${chatId}::uuid`;
    return;
  }
  // the request on the chat and the move to Warming up, in one write with its history line
  await db.sql`
    with moved as (
      update orbit.chats set data = ${data}::jsonb, stage = 'warming', stage_entered_at = ${now}::timestamptz
       where id = ${chatId}::uuid and user_id = ${userId}::uuid and stage = 'identified'
      returning id)
    insert into orbit.stage_events (user_id, chat_id, from_stage, to_stage, status, actor, reason, decided_at)
    select ${userId}::uuid, moved.id, 'identified', 'warming', 'applied', 'user', 'connection request sent',
           ${now}::timestamptz
      from moved`;
}
