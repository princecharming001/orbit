/**
 * "Bring your friends": one email, once ever, sent after the first big win of a student's first week.
 *
 * A big win is something good that came of a message they sent with Orbit:
 *   chat   a call with that person landed on their calendar
 *   intro  someone made the introduction they asked for
 *   reply  the person wrote back wanting to talk, and the student has answered (nobody is asked to invite friends while
 *          someone waits on them)
 * The best of them is the one the email names: a chat, then an intro, then a reply. What the first import brings in is
 * never a win: old chats and old threads were not Orbit's doing.
 *
 * It goes 2 to 48 hours after the win, inside the first 7 days, once Orbit has been closed for 4 hours, between 9am and
 * 9pm where the student is, never within 20 hours of another email from Orbit, and never while a reply needs them.
 * Someone who already invited a friend, turned these off or paused Orbit does not get it. No win, no email.
 *
 * Nothing is sent until FRIENDS_EMAIL is saved as "on" (a function secret or orbit_private.secrets).
 */
import { base64url, fromBase64url, isUuid, timingSafeEqual } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import type { RenderedEmail } from '../_shared/email/layout.ts';
import { renderPictureEmail } from '../_shared/email/picture.ts';
import { HttpError } from '../_shared/http.ts';
import { CLOSED_AFTER_MS, lastSeenAt } from '../_shared/replies/cards.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const FIRST_WEEK_MS = 7 * DAY;
/** a win settles for this long, and is old news after that */
export const WIN_SETTLES_MS = 2 * HOUR;
export const WIN_FRESH_MS = 48 * HOUR;
/** room left around any other email from Orbit */
export const APART_MS = 20 * HOUR;
export const DAY_STARTS = 9;
export const DAY_ENDS = 21;
/** the most students one run looks at */
export const FRIENDS_SWEEP_MAX = 200;

export type WinKind = 'chat' | 'intro' | 'reply';
export interface Win {
  kind: WinKind;
  personId: string;
  firstName: string;
  at: Date;
}
const RANK: Record<WinKind, number> = { chat: 0, intro: 1, reply: 2 };

/** The student's best win that is settled and still fresh, if there is one. */
export async function bigWin(db: Db, userId: string, now: Date): Promise<Win | undefined> {
  const rows = await db.sql<{ kind: WinKind; person_id: string; first_name: string | null; at: Date }>`
    with me as (
      -- nothing before the first import was done counts as news from the calendar
      select u.id, u.created_at as joined, coalesce(n.ready_at, u.created_at + interval '1 day') as imported
        from orbit.users u left join orbit.user_notify n on n.user_id = u.id where u.id = ${userId}::uuid),
    wrote as (
      select d.person_id, min(d.sent_at) as at from orbit.drafts d, me
       where d.user_id = me.id and d.status = 'sent' and d.sent_at >= me.joined group by d.person_id),
    wins as (
      select 'chat' as kind, w.person_id, min(e.created_at) as at
        from orbit.calendar_events e, me, wrote w
       where e.user_id = me.id and w.person_id = any(e.attendee_person_ids) and e.attendee_count <= 4
         and e.status = 'confirmed' and e.created_at >= greatest(w.at, me.imported) and e.start_at >= w.at
       group by w.person_id
      union all
      -- a meeting's outcome_at is when it is held, which may be next week: when Orbit saw it is the news
      select 'intro', i.target_person_id, case when i.status = 'meeting' then i.updated_at else i.outcome_at end
        from orbit.intro_requests i, me
       where i.user_id = me.id and i.status in ('intro_made', 'meeting') and i.asked_at >= me.joined
         and i.target_person_id is not null
      union all
      select 'reply', d.person_id, min(a.at)
        from orbit.drafts d, me, lateral (
          select x.sent_at as at from orbit.drafts x
           where x.user_id = me.id and x.person_id = d.person_id and x.status = 'sent' and x.sent_at > d.replied_at
          union all
          select m.sent_at from orbit.messages m join orbit.threads t on t.id = m.thread_id
           where t.user_id = me.id and t.external_id = d.thread_external_id and m.direction = 'out'
             and m.sent_at > d.replied_at) a
       where d.user_id = me.id and d.status = 'sent' and d.sent_at >= me.joined and d.replied_at is not null
         and d.reply_class in ('interested', 'scheduling', 'referral')
       group by d.person_id)
    select w.kind, w.person_id, coalesce(p.first_name, split_part(p.display_name, ' ', 1)) as first_name, w.at
      from wins w join orbit.people p on p.id = w.person_id
     where p.deleted_at is null and w.at <= ${new Date(now.getTime() - WIN_SETTLES_MS)}::timestamptz
       and w.at > ${new Date(now.getTime() - WIN_FRESH_MS)}::timestamptz`;
  const [best] = rows
    .filter((r) => r.first_name?.trim())
    .map((r) => ({
      kind: r.kind,
      personId: r.person_id,
      firstName: r.first_name!.trim(),
      at: new Date(r.at),
    }))
    .sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.at.getTime() - a.at.getTime());
  return best;
}

const SAID: Record<WinKind, (name: string) => string> = {
  chat: (n) => `${n} said yes`,
  intro: (n) => `You got an intro to ${n}`,
  reply: (n) => `${n} wrote back`,
};

export function bringFriendsEmail(o: {
  win: Pick<Win, 'kind' | 'firstName'>;
  appUrl: string;
  stopUrl: string;
  postal?: string;
}): RenderedEmail {
  const headline = [`${SAID[o.win.kind](o.win.firstName)}.`, 'Bring your friends'];
  const said = 'When a friend joins, you see who they know and can ask for an intro.';
  return renderPictureEmail({
    subject: headline.join(' '),
    preheader: said,
    headline,
    picture: {
      file: 'bring-friends.gif',
      height: 392,
      alt: 'You, two friends and the people they know. A third seat is empty, and the people behind it are out of reach.',
    },
    said,
    cta: { label: 'Invite a friend', url: `${o.appUrl}/friends` },
    settingsUrl: `${o.appUrl}/settings`,
    stopUrl: o.stopUrl,
    postal: o.postal,
  });
}

// ---- stopping them ---------------------------------------------------------------------------------------------------

const enc = new TextEncoder();

/** what an Unsubscribe turns off: the one email about friends, or every email */
export type StopWhat = 'friends' | 'emails';

async function signed(secret: string, userId: string, what: StopWhat): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return base64url(
    new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        key,
        enc.encode(`${what === 'friends' ? 'stop-friends-email' : 'stop-emails'}:${userId}`),
      ),
    ),
  );
}

/** What the Unsubscribe link carries: whose emails, signed. It can turn these off and do nothing else. */
export async function stopToken(secret: string, userId: string, what: StopWhat = 'friends'): Promise<string> {
  return `${base64url(enc.encode(userId))}.${await signed(secret, userId, what)}`;
}

/** POST /notify/stop?t=…: no sign-in, since an unsubscribe must work from any mail app. */
export async function stopEmails(db: Db, secret: string, token: string | null): Promise<StopWhat> {
  const [who = '', sig = ''] = (token ?? '').split('.');
  let userId = '';
  try {
    userId = new TextDecoder().decode(fromBase64url(who));
  } catch {
    // not base64: refused below
  }
  const [friends, all] = isUuid(userId)
    ? await Promise.all(
        (['friends', 'emails'] as const).map(async (w) =>
          timingSafeEqual(sig, await signed(secret, userId, w)),
        ),
      )
    : [false, false];
  if (!friends && !all) throw new HttpError(400, 'bad_request', 'that link is not whole');
  const off = all ? { emails: 'none' } : { friends_emails: false };
  await db.sql`
    update orbit.users set settings = coalesce(settings, '{}'::jsonb) || ${off}::jsonb
     where id = ${userId}::uuid`;
  return all ? 'emails' : 'friends';
}

// ---- sending ---------------------------------------------------------------------------------------------------------

/** The hour of the day where the student is; Eastern when their time zone is not one we know. */
export function hourIn(timeZone: string | null, now: Date): number {
  const read = (tz: string) =>
    Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now));
  try {
    return read(timeZone || 'America/New_York');
  } catch {
    return read('America/New_York');
  }
}

export interface FriendsDeps {
  secret: (name: string) => Promise<string | undefined>;
  sessionSecret?: string;
  ownerId?: string;
  appUrl: string;
  /** the function's own address, for the mail app's own Unsubscribe button */
  selfUrl?: string;
  send: (
    to: string,
    m: RenderedEmail,
    headers: Record<string, string>,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
}

type Outcome = { userId: string; sent: boolean; why?: string; win?: WinKind };

async function friendsOne(
  deps: FriendsDeps,
  db: Db,
  u: { id: string; email: string; timezone: string | null; settings: Record<string, unknown> | null },
  now: Date,
): Promise<Outcome> {
  const no = (why: string): Outcome => ({ userId: u.id, sent: false, why });
  const quiet = typeof u.settings?.quiet_until === 'string' ? Date.parse(u.settings.quiet_until) : Number.NaN;
  if (quiet > now.getTime()) return no('paused');
  const hour = hourIn(u.timezone, now);
  if (hour < DAY_STARTS || hour >= DAY_ENDS) return no('night');
  const seen = await lastSeenAt(db, u.id);
  if (seen && now.getTime() - seen.getTime() < CLOSED_AFTER_MS) return no('app_open');
  const [busy] = await db.sql<{ mailed: boolean; needed: boolean }>`
    select exists (select 1 from orbit.emails_sent
                    where user_id = ${u.id}::uuid and at > ${new Date(now.getTime() - APART_MS)}::timestamptz)
        or exists (select 1 from orbit.audit_log
                    where user_id = ${u.id}::uuid and action in ('needs_you.mailed', 'bounty.mailed')
                      and created_at > ${new Date(now.getTime() - APART_MS)}::timestamptz)
        or exists (select 1 from orbit.user_notify
                    where user_id = ${u.id}::uuid and 'email' = any(notified_via)
                      and notified_at > ${new Date(now.getTime() - APART_MS)}::timestamptz) as mailed,
           exists (select 1 from orbit.suggestions
                    where user_id = ${u.id}::uuid and kind = 'needs_you' and status = 'pending' and deleted_at is null
                      and (expires_at is null or expires_at > ${now}::timestamptz)) as needed`;
  if (busy?.mailed) return no('mailed_today');
  if (busy?.needed) return no('needed');
  const win = await bigWin(db, u.id, now);
  if (!win) return no('no_win');
  // taken before it goes, so two runs at once send one; given back when it did not go
  const [mine] = await db.sql<{ user_id: string }>`
    insert into orbit.user_notify (user_id, friends_asked_at, friends_win) values (${u.id}::uuid, ${now}, ${win.kind})
    on conflict (user_id) do update set friends_asked_at = excluded.friends_asked_at, friends_win = excluded.friends_win
      where orbit.user_notify.friends_asked_at is null
    returning user_id`;
  if (!mine) return no('asked');
  const token = await stopToken(deps.sessionSecret!, u.id);
  const r = await deps
    .send(
      u.email,
      bringFriendsEmail({
        win,
        appUrl: deps.appUrl,
        stopUrl: `${deps.appUrl}/email/stop?t=${token}`,
        postal: (await deps.secret('ORBIT_POSTAL_ADDRESS'))?.trim() || undefined,
      }),
      deps.selfUrl
        ? {
            'List-Unsubscribe': `<${deps.selfUrl}/notify/stop?t=${token}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : {},
    )
    .catch(() => ({ ok: false as const, error: 'mailer' }));
  if (!r.ok) {
    await db.sql`
      update orbit.user_notify set friends_asked_at = null, friends_win = null, last_error = ${`friends: ${r.error}`}
       where user_id = ${u.id}::uuid`;
    return no('failed');
  }
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
    values (${u.id}::uuid, 'system', 'friends_email.mailed', 'users', ${u.id}, ${{ win: win.kind }}::jsonb,
            ${now}::timestamptz)`;
  return { userId: u.id, sent: true, win: win.kind };
}

/** POST /notify/friends (hourly): everyone in their first week who has not been asked and has not invited anyone. */
export async function friendsSweep(
  deps: FriendsDeps,
  db: Db,
  now: Date,
): Promise<{ on: boolean; results: Outcome[] }> {
  const on = (await deps.secret('FRIENDS_EMAIL'))?.trim().toLowerCase() === 'on';
  if (!on || !deps.sessionSecret) return { on: false, results: [] };
  const owner = isUuid(deps.ownerId?.trim()) ? deps.ownerId!.trim() : null;
  const users = await db.sql<{
    id: string;
    email: string;
    timezone: string | null;
    settings: Record<string, unknown> | null;
  }>`
    select u.id, u.email, u.timezone, u.settings from orbit.users u
     where u.deleted_at is null and u.email is not null
       and u.created_at > ${new Date(now.getTime() - FIRST_WEEK_MS)}::timestamptz
       and u.settings->'friends_emails' is distinct from 'false'::jsonb
       and coalesce(u.settings->>'emails', '') not in ('people', 'none')
       and (exists (select 1 from orbit.memberships ms where ms.user_id = u.id and ms.revoked_at is null)
            or u.id = ${owner}::uuid)
       and not exists (select 1 from orbit.user_notify n where n.user_id = u.id and n.friends_asked_at is not null)
       and not exists (select 1 from orbit.friend_invites i
                        where i.from_user_id = u.id and (i.to_email is not null or i.to_person_id is not null))
       and not exists (select 1 from orbit.friendships f where f.requested_by = u.id)
     order by u.created_at
     limit ${FRIENDS_SWEEP_MAX}`;
  const results: Outcome[] = [];
  for (const u of users)
    results.push(
      await friendsOne(deps, db, u, now).catch(() => ({ userId: u.id, sent: false, why: 'error' })),
    );
  return { on, results };
}
