/**
 * The private chat of a bounty claim, from the writing side (plan 52): its messages, the line each of its two people
 * keeps for it (orbit.bounty_chats, which the browser pulls), and the email when the one written to has Orbit closed.
 *
 * Every move on a claim goes through `touchInbox`, the one writer of those lines: a change to a line is what moves its
 * owner's mark, so the browser hears of it through the live channel it already has.
 */
import type { BountyChatWhy, BountyMessageKind } from '@orbit/core/server/api';
import { BOUNTY_EMAILS_PER_DAY } from '@orbit/core/text/groupCommunity';
import { behindOf, behindOrNow } from '../../_shared/behind.ts';
import type { Db } from '../../_shared/db.ts';
import { bountyEmail } from '../../_shared/email/messages.ts';
import { drawnPicture } from '../../_shared/email/pictures.ts';
import { CLOSED_AFTER_MS, lastSeenAt } from '../../_shared/replies/cards.ts';
import type { Services } from '../../_shared/services.ts';
import type { Ctx } from '../api.ts';

const DAY_MS = 86_400_000;
/** The most of a message a line shows (orbit.bounty_chats.last_text). */
const LINE_MAX = 140;

export type BountySide = 'asker' | 'helper';
/** The two first names, for a line that says who did what. */
export type SideNames = { asker: string; helper: string };

/** Words on one line, cut to `max` without leaving half of an emoji. */
const oneLine = (s: string, max: number) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[\ud800-\udbff]$/, '');

const FIRST_NAME = `coalesce(nullif(trim(u.first_name), ''), nullif(split_part(trim(u.full_name), ' ', 1), ''),
                             split_part(u.email, '@', 1))`;

export async function sideNames(db: Db, claimId: string): Promise<SideNames> {
  const rows = await db.query<{ side: BountySide; name: string }>(
    `select case when u.id = c.asker_user_id then 'asker' else 'helper' end as side, ${FIRST_NAME} as name
       from orbit.group_bounty_claims c join orbit.users u on u.id in (c.asker_user_id, c.user_id)
      where c.id = $1::uuid`,
    [claimId],
  );
  const of = (side: BountySide) => rows.find((r) => r.side === side)?.name ?? 'Someone';
  return { asker: of('asker'), helper: of('helper') };
}

export interface InboxMove {
  now: Date;
  /** what each side's line now says; a side left out keeps its words */
  line?: (n: SideNames) => { asker?: string; helper?: string };
  /**
   * the side that wrote those words: they have the chat open, so nothing in it is unread for them. Left out for a move
   * made elsewhere (an intro asked for from the group, a bounty found from its card), which must not lose what waits
   */
  from?: BountySide;
  /** the side that has something new to read */
  bump?: BountySide;
}

/**
 * Brings both people's lines for a chat in step with its claim, bounty and names. The one writer of
 * orbit.bounty_chats: call it inside the transaction that moved the claim.
 */
export async function touchInbox(tx: Db, claimId: string, m: InboxMove): Promise<void> {
  const said = m.line?.(await sideNames(tx, claimId)) ?? {};
  const words = (side: BountySide) => (said[side] ? oneLine(said[side], LINE_MAX) : null);
  await tx.sql`
    insert into orbit.bounty_chats as i
      (user_id, claim_id, bounty_id, group_slug, role, other_user_id, other_name, other_avatar_url, ask, company,
       last_text, last_at, last_mine, unread, state, bounty_state)
    select x.me, c.id, b.id, b.group_slug, x.role, u.id,
           coalesce(nullif(trim(u.full_name), ''), nullif(trim(u.first_name), ''), split_part(u.email, '@', 1)),
           u.avatar_url, b.ask, b.company, x.words,
           ${m.now}::timestamptz, coalesce(x.role = ${m.from ?? null}::text, false),
           case when x.role = ${m.bump ?? null}::text then 1 else 0 end,
           c.status, case b.status when 'claimed' then 'open' else b.status end
      from orbit.group_bounty_claims c
      join orbit.group_bounties b on b.id = c.bounty_id
     cross join lateral (values (c.asker_user_id, 'asker', c.user_id, ${words('asker')}::text),
                                (c.user_id, 'helper', c.asker_user_id, ${words('helper')}::text)) as x(me, role, other, words)
      join orbit.users u on u.id = x.other
     where c.id = ${claimId}::uuid
    on conflict (user_id, claim_id) do update set
      other_user_id = excluded.other_user_id, other_name = excluded.other_name,
      other_avatar_url = excluded.other_avatar_url, ask = excluded.ask, company = excluded.company,
      last_text = coalesce(excluded.last_text, i.last_text),
      last_at = case when excluded.last_text is null then i.last_at else excluded.last_at end,
      last_mine = case when excluded.last_text is null then i.last_mine else excluded.last_mine end,
      unread = case when i.role = ${m.from ?? null}::text then 0 else i.unread + excluded.unread end,
      state = excluded.state, bounty_state = excluded.bounty_state`;
  // writing in a chat is reading it: the next thing the other side writes may email them again
  if (m.from) await markRead(tx, claimId, m.from, m.now);
}

/** The columns of a claim that belong to one side; fixed names, never a caller's words. */
const COLUMNS = {
  asker: { read: 'asker_read_at', mailed: 'asker_mailed_at', user: 'asker_user_id' },
  helper: { read: 'helper_read_at', mailed: 'helper_mailed_at', user: 'user_id' },
} as const;

export async function markRead(db: Db, claimId: string, side: BountySide, now: Date): Promise<void> {
  await db.query(
    `update orbit.group_bounty_claims set ${COLUMNS[side].read} = $2::timestamptz where id = $1::uuid`,
    [claimId, now],
  );
}

export type MessageRow = {
  id: string;
  user_id: string | null;
  kind: BountyMessageKind;
  body: string;
  client_id: string | null;
  ask_id: string | null;
  created_at: Date | string;
};
export const MESSAGE_COLUMNS = 'id, user_id, kind, body, client_id, ask_id, created_at';

/**
 * One more message in a chat, always after the last one, however fast they come. The caller holds the claim's row
 * (`for update`), so two at once queue.
 */
export async function addMessage(
  tx: Db,
  claimId: string,
  m: {
    userId: string | null;
    kind: BountyMessageKind;
    body: string;
    now: Date;
    clientId?: string;
    askId?: string;
  },
): Promise<MessageRow> {
  const [row] = await tx.query<MessageRow>(
    `insert into orbit.group_bounty_messages (claim_id, user_id, kind, body, client_id, ask_id, created_at)
     values ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6::uuid,
             greatest($7::timestamptz, (select max(created_at) + interval '1 millisecond'
                                          from orbit.group_bounty_messages where claim_id = $1::uuid)))
     returning ${MESSAGE_COLUMNS}`,
    [claimId, m.userId, m.kind, m.body, m.clientId ?? null, m.askId ?? null, m.now],
  );
  await tx.sql`
    update orbit.group_bounty_claims set messages = messages + 1, last_message_at = ${row!.created_at}::timestamptz
     where id = ${claimId}::uuid`;
  return row!;
}

/**
 * Holds a student's own row until the move is done, so what they do at once is counted one at a time and a day's limit
 * cannot be passed by asking twice together. Take it before any claim's row. It does not hold up another's writes that
 * only name this student (`no key`), so two people writing to each other never wait on one another.
 */
export async function oneAtATime(tx: Db, userId: string): Promise<void> {
  await tx.sql`select 1 from orbit.users where id = ${userId}::uuid for no key update`;
}

/** Whether two students have a block between them, whoever made it. */
export async function blockedBetween(db: Db, a: string, b: string): Promise<boolean> {
  const [r] = await db.sql<{ v: boolean }>`
    select exists (select 1 from orbit.friendships x where x.status = 'blocked'
                      and ((x.a = ${a}::uuid and x.b = ${b}::uuid) or (x.a = ${b}::uuid and x.b = ${a}::uuid))) as v`;
  return !!r?.v;
}

/**
 * Why a chat can only be read, or undefined while it can be written in. A chat of a bounty that ran out is closed from
 * that moment, whether or not its rows are closed yet (the nightly sweep, or the next move, does that).
 */
export async function chatWhy(db: Db, claimId: string, now = new Date()): Promise<BountyChatWhy | undefined> {
  const [r] = await db.sql<{
    status: string;
    closed_reason: BountyChatWhy | null;
    blocked: boolean;
    reported: boolean;
    members: number;
    ran_out: boolean;
  }>`
    select c.status, c.closed_reason,
           exists (select 1 from orbit.group_bounties b
                    where b.id = c.bounty_id and b.status in ('open', 'claimed')
                      and b.expires_at < ${now}::timestamptz) as ran_out,
           exists (select 1 from orbit.friendships x where x.status = 'blocked'
                      and ((x.a = c.user_id and x.b = c.asker_user_id)
                        or (x.b = c.user_id and x.a = c.asker_user_id))) as blocked,
           exists (select 1 from orbit.group_bounty_reports r where r.claim_id = c.id) as reported,
           (select count(*) from orbit.group_members g
             where g.group_slug = c.group_slug and g.status = 'member'
               and g.user_id in (c.user_id, c.asker_user_id))::int as members
      from orbit.group_bounty_claims c where c.id = ${claimId}::uuid`;
  if (!r) return 'former_member';
  if (r.blocked) return 'blocked';
  if (r.reported) return 'reported';
  if (r.status === 'withdrawn' || r.status === 'passed') return r.status;
  // help that was thanked keeps its status when the chat closes, with the reason beside it
  if (r.status === 'closed' || r.closed_reason) return r.closed_reason ?? 'expired';
  if (r.status === 'active' && r.ran_out) return 'expired';
  return r.members < 2 ? 'former_member' : undefined;
}

// ---- email -----------------------------------------------------------------------------------------------------------

/** Something in a chat that may be worth an email to one of its two people. */
export interface BountyNotice {
  claimId: string;
  to: BountySide;
  what: 'claim' | 'message' | 'thanked';
}

/**
 * One email about a chat, only to someone away: Orbit closed for four hours, the setting not off, Orbit not paused, not
 * mailed about this chat since they last read it, and at most BOUNTY_EMAILS_PER_DAY a day. It names who, never what
 * they wrote. The email is claimed before it goes, so two messages at once send one; one that failed gives it back.
 */
export async function mailBounty(
  s: Services,
  appUrl: string,
  now: Date,
  n: BountyNotice,
): Promise<{ sent: boolean; reason?: string }> {
  if (!s.mailer.configured) return { sent: false, reason: 'unconfigured' };
  const mine = COLUMNS[n.to];
  const [u] = await s.db.query<{ id: string; email: string; settings: Record<string, unknown> | null }>(
    `select u.id, u.email, u.settings from orbit.group_bounty_claims c join orbit.users u on u.id = c.${mine.user}
      where c.id = $1::uuid and u.deleted_at is null`,
    [n.claimId],
  );
  if (!u?.email) return { sent: false, reason: 'no_email' };
  if (u.settings?.bounty_emails === false || u.settings?.emails === 'none')
    return { sent: false, reason: 'off' };
  const quiet = typeof u.settings?.quiet_until === 'string' ? Date.parse(u.settings.quiet_until) : Number.NaN;
  if (quiet > now.getTime()) return { sent: false, reason: 'paused' };
  const seen = await lastSeenAt(s.db, u.id);
  if (seen && now.getTime() - seen.getTime() < CLOSED_AFTER_MS) return { sent: false, reason: 'app_open' };
  const claimed = await s.db.begin(async (tx) => {
    // one at a time per student, so the day's count holds across their chats
    await oneAtATime(tx, u.id);
    const [today] = await tx.sql<{ n: number }>`
      select count(*)::int as n from orbit.audit_log
       where user_id = ${u.id}::uuid and action = 'bounty.mailed'
         and created_at > ${new Date(now.getTime() - DAY_MS)}::timestamptz`;
    if ((today?.n ?? 0) >= BOUNTY_EMAILS_PER_DAY) return 'enough_today' as const;
    const [before] = await tx.query<{ at: Date | null }>(
      `select ${mine.mailed} as at from orbit.group_bounty_claims
        where id = $1::uuid and (${mine.mailed} is null or ${mine.read} > ${mine.mailed}) for update`,
      [n.claimId],
    );
    if (!before) return 'mailed_already' as const;
    await tx.query(
      `update orbit.group_bounty_claims set ${mine.mailed} = $2::timestamptz where id = $1::uuid`,
      [n.claimId, now],
    );
    const [log] = await tx.sql<{ id: string }>`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
      values (${u.id}::uuid, 'system', 'bounty.mailed', 'group_bounty_claims', ${n.claimId}, ${{ what: n.what }}::jsonb,
              ${now}::timestamptz)
      returning id::text as id`;
    return { before: before.at, log: log!.id };
  });
  if (typeof claimed === 'string') return { sent: false, reason: claimed };
  const { you, them, company, logo } = await whoIsIn(s.db, n);
  const deps = { fetch: s.fetch, storage: s.env.pictureStore };
  const picture =
    n.what === 'claim'
      ? await drawnPicture(deps, 'claim', { you, them, logo })
      : n.what === 'message'
        ? await drawnPicture(deps, 'reply', { you, them })
        : await drawnPicture(deps, 'thanks', { them: you });
  const r = await s.mailer
    .send({
      to: u.email,
      ...bountyEmail({
        what: n.what,
        firstName: them.first,
        company,
        picture,
        link: `${appUrl}/friends?chat=${n.claimId}`,
      }),
    })
    .catch(() => ({ ok: false as const, error: 'mailer' }));
  if (r.ok) return { sent: true };
  await s.db.query(
    `update orbit.group_bounty_claims set ${mine.mailed} = $2::timestamptz where id = $1::uuid`,
    [n.claimId, claimed.before],
  );
  await s.db.sql`delete from orbit.audit_log where id = ${claimed.log}::bigint`;
  return { sent: false, reason: r.error };
}

/** The two people of a chat and the company its bounty is about, as an email to one of them shows them. */
async function whoIsIn(db: Db, n: BountyNotice) {
  const names = await sideNames(db, n.claimId);
  const [r] = await db.sql<{
    company: string | null;
    logo: string | null;
    asker: string | null;
    asker_photo: string | null;
    helper: string | null;
    helper_photo: string | null;
  }>`
    select b.company, a.full_name as asker, a.avatar_url as asker_photo, h.full_name as helper,
           h.avatar_url as helper_photo,
           (select l.logo_url from orbit_private.linkedin_companies l
             where lower(l.name) = lower(trim(b.company)) and l.logo_url is not null limit 1) as logo
      from orbit.group_bounty_claims c join orbit.group_bounties b on b.id = c.bounty_id
      join orbit.users a on a.id = c.asker_user_id join orbit.users h on h.id = c.user_id
     where c.id = ${n.claimId}::uuid`;
  const asker = { first: names.asker, name: r?.asker ?? names.asker, photoUrl: r?.asker_photo };
  const helper = { first: names.helper, name: r?.helper ?? names.helper, photoUrl: r?.helper_photo };
  const company = r?.company?.trim() || null;
  return {
    ...(n.to === 'asker' ? { you: asker, them: helper } : { you: helper, them: asker }),
    company,
    logo: company ? { name: company, photoUrl: r?.logo } : undefined,
  };
}

/** The emails a move calls for, behind the answer: a press never waits for them, and one that fails changes nothing. */
export async function mailBehind(ctx: Ctx, notices: readonly BountyNotice[]): Promise<void> {
  if (!notices.length) return;
  await behindOrNow(behindOf(ctx.waitUntil), async () => {
    const s = ctx.services();
    for (const n of notices) await mailBounty(s, ctx.env.appUrl, ctx.now(), n);
  });
}
