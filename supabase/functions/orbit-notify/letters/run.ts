/**
 * The hourly run: at most one email a day to each student, picked by when.ts from what facts.ts finds.
 *
 * Nothing goes until ORBIT_EMAILS is saved as "on" (a function secret or orbit_private.secrets); "owner" sends to the
 * owner alone. The day's place is taken before the email goes, so two runs at once send one, and given back when it
 * did not go. Emails sent elsewhere (a question as it came, a bounty, "Bring your friends", "Orbit is ready") count.
 */
import { isUuid } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import type { RenderedEmail } from '../../_shared/email/layout.ts';
import { renderPictureEmail } from '../../_shared/email/picture.ts';
import { DRAWINGS, drawnPicture, type PictureDeps } from '../../_shared/email/pictures.ts';
import { lastSeenAt } from '../../_shared/replies/cards.ts';
import { type FriendsDeps, stopToken } from '../friendsEmail.ts';
import { clockIn, DAY_MS } from './clock.ts';
import { ideaOffers, type Offer, peopleOffers, type Reader } from './facts.ts';
import { LETTERS, type Letter } from './letters.ts';
import { decide, ideaHour, type Kind, type Sent, type Student } from './when.ts';

/** the most students one run looks at, and the longest it goes on */
export const EMAILS_SWEEP_MAX = 500;
const RUN_MS = 100_000;
const HOUR = 3_600_000;

export interface EmailsDeps extends FriendsDeps {
  pictures: PictureDeps;
  /** writes to this one student in a call of its own (drawing takes a good part of what one call may use) */
  pass?: (userId: string) => Promise<boolean>;
}

export interface Looked {
  userId: string;
  sent: boolean;
  kind?: Kind;
  why?: string;
}

type UserRow = {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  timezone: string | null;
  settings: Record<string, unknown> | null;
  created_at: Date;
};

export async function letterEmail(
  deps: Pick<EmailsDeps, 'pictures' | 'appUrl'>,
  l: Letter,
  foot: { stopUrl?: string; postal?: string },
): Promise<RenderedEmail> {
  const shown = l.drawing === 'often' ? undefined : l.shown;
  const picture = shown
    ? await drawnPicture(deps.pictures, l.drawing, shown)
    : { src: `${deps.appUrl}/email/base/often.gif`, height: DRAWINGS.often };
  return renderPictureEmail({
    subject: l.subject ?? [l.headline].flat().join(' '),
    preheader: l.said,
    headline: l.headline,
    under: l.under,
    picture: { ...picture, alt: l.alt },
    said: l.said,
    cta: { label: l.cta.label, url: `${deps.appUrl}${l.cta.path}` },
    settingsUrl: `${deps.appUrl}/settings`,
    ...foot,
  });
}

/** Every email that reached them in the last 60 days. */
async function sentTo(db: Db, userId: string, now: Date, hours: (t: number) => number): Promise<Sent[]> {
  const rows = await db.sql<{ at: Date; lane: Sent['lane']; kind: Kind; ids: string[]; who: string[] }>`
    select at, lane, kind, item_ids as ids, people::text[] as who from orbit.emails_sent
     where user_id = ${userId}::uuid
    union all
    select created_at, case when action = 'friends_email.mailed' then 'idea' else 'person' end,
           case action when 'friends_email.mailed' then 'friends' when 'bounty.mailed' then 'bounty' else 'reply' end,
           '{}'::text[], '{}'::text[]
      from orbit.audit_log
     where user_id = ${userId}::uuid and action in ('needs_you.mailed', 'bounty.mailed', 'friends_email.mailed')
       and created_at > ${new Date(now.getTime() - 60 * DAY_MS)}::timestamptz
    union all
    select notified_at, 'person', 'ready', '{}'::text[], '{}'::text[] from orbit.user_notify
     where user_id = ${userId}::uuid and 'email' = any(notified_via) and notified_at is not null`;
  return rows.map((r) => ({ ...r, t: hours(new Date(r.at).getTime()) }));
}

async function one(deps: EmailsDeps, db: Db, u: UserRow, now: Date, dry: boolean): Promise<Looked> {
  const no = (why: string): Looked => ({ userId: u.id, sent: false, why });
  const clock = clockIn(u.timezone);
  const t = clock.hours(now.getTime());
  // the hours Orbit was open, as each run finds them: a session only keeps its last one
  const last = await lastSeenAt(db, u.id);
  if (last && last.getTime() > now.getTime() - 3 * HOUR)
    await db.sql`
      insert into orbit.seen_hours (user_id, hour) values (${u.id}::uuid, date_trunc('hour', ${last}::timestamptz))
      on conflict do nothing`;
  const seenRows = await db.sql<{ hour: Date }>`
    select hour from orbit.seen_hours where user_id = ${u.id}::uuid
       and hour > ${new Date(now.getTime() - 70 * DAY_MS)}::timestamptz`;
  const setting = u.settings?.emails;
  const quiet = typeof u.settings?.quiet_until === 'string' ? Date.parse(u.settings.quiet_until) : Number.NaN;
  const joined = new Date(u.created_at);
  const s: Student = {
    joined: clock.hours(joined.getTime()),
    seen: [
      ...seenRows.map((r) => clock.hours(new Date(r.hour).getTime())),
      ...(last ? [clock.hours(last.getTime())] : []),
    ],
    sent: await sentTo(db, u.id, now, clock.hours),
    items: [],
    ...(setting === 'none' ? { off: 'all' as const } : setting === 'people' ? { off: 'ideas' as const } : {}),
    ...(Number.isFinite(quiet) ? { quiet: clock.hours(quiet) } : {}),
  };
  // the cheap reasons first: nothing is looked up for someone who cannot be written to now
  const idea = ideaHour(s, t);
  if (!idea) {
    const a = decide(s, t);
    if (!a.send && ['off', 'paused', 'night', 'app_open', 'mailed_today'].includes(a.why)) return no(a.why);
  }
  const r: Reader = {
    db,
    userId: u.id,
    you: { name: u.full_name, photoUrl: u.avatar_url },
    clock,
    now,
    told: new Set(s.sent.flatMap((m) => m.ids)),
  };
  const people = await peopleOffers(r);
  const offers: Offer[] = [...people];
  let a = decide({ ...s, items: offers }, t);
  if (idea && !(a.send && a.lane === 'person')) {
    offers.push(...(await ideaOffers(r, { joined, seen: Math.max(s.joined, ...s.seen), people })));
    a = decide({ ...s, items: offers }, t);
  }
  if (!a.send) return no(a.why);
  const chosen = a.send.map((i) => offers.find((o) => o.id === i.id)).filter((o): o is Offer => !!o);
  const waiting = chosen.flatMap((o) => o.note ?? []);
  const letter =
    a.kind === 'often'
      ? LETTERS.often()
      : a.kind === 'waiting'
        ? LETTERS.waiting(r.you, waiting)
        : chosen[0]?.letter;
  if (!letter) return no('nothing');
  if (dry) return { userId: u.id, sent: false, kind: a.kind, why: `would send: ${letter.drawing}` };

  const [mine] = await db.sql<{ id: string }>`
    insert into orbit.emails_sent (user_id, day, lane, kind, item_ids, people, at)
    values (${u.id}::uuid, ${clock.day(now.getTime())}::date, ${a.lane}, ${a.kind},
            ${a.send.flatMap((i) => [i.id, ...(offers.find((o) => o.id === i.id)?.also ?? [])])}::text[],
            ${a.send.flatMap((i) => i.who ?? [])}::uuid[], ${now}::timestamptz)
    on conflict (user_id, day) do nothing returning id`;
  if (!mine) return no('mailed_today');
  const result = await (async () => {
    const token = await stopToken(deps.sessionSecret!, u.id, 'emails');
    const m = await letterEmail(deps, letter, {
      stopUrl: `${deps.appUrl}/email/stop?t=${token}`,
      postal: (await deps.secret('ORBIT_POSTAL_ADDRESS'))?.trim() || undefined,
    });
    return deps.send(
      u.email,
      m,
      deps.selfUrl
        ? {
            'List-Unsubscribe': `<${deps.selfUrl}/notify/stop?t=${token}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : {},
    );
  })().catch(() => ({ ok: false as const, error: 'mailer' }));
  if (!result.ok) {
    await db.sql`delete from orbit.emails_sent where id = ${mine.id}::uuid`;
    return no('failed');
  }
  return { userId: u.id, sent: true, kind: a.kind };
}

/** POST /notify/emails (hourly). */
export async function emailsSweep(
  deps: EmailsDeps,
  db: Db,
  now: Date,
  o: { dry?: boolean; only?: string } = {},
): Promise<{ on: string; results: Looked[] }> {
  const on = (await deps.secret('ORBIT_EMAILS'))?.trim().toLowerCase() ?? 'off';
  if ((on !== 'on' && on !== 'owner' && !o.dry) || !deps.sessionSecret) return { on: 'off', results: [] };
  const owner = isUuid(deps.ownerId?.trim()) ? deps.ownerId!.trim() : null;
  const users = await db.sql<UserRow>`
    select u.id, u.email, u.full_name, u.avatar_url, u.timezone, u.settings, u.created_at from orbit.users u
      left join lateral (select max(e.at) as at from orbit.emails_sent e where e.user_id = u.id) l on true
     where u.deleted_at is null and u.email is not null and u.onboarding ->> 'completed_at' is not null
       and u.settings->>'emails' is distinct from 'none'
       and (${o.only ?? null}::uuid is null or u.id = ${o.only ?? null}::uuid)
       and (u.id = ${owner}::uuid
            or (${on !== 'owner'} and exists (select 1 from orbit.memberships ms
                                               where ms.user_id = u.id and ms.revoked_at is null)))
     order by l.at nulls first, u.created_at
     limit ${EMAILS_SWEEP_MAX}`;
  // each email that is to go is written in its own call; without that (or in it), here
  const pass = o.dry || o.only ? undefined : deps.pass;
  const look = async (u: UserRow): Promise<Looked> => {
    const r = await one(deps, db, u, now, !!o.dry || !!pass);
    if (!pass || !r.kind) return r;
    return (await pass(u.id)) ? { ...r, sent: true, why: undefined } : { ...r, why: 'failed' };
  };
  const results: Looked[] = [];
  const began = Date.now();
  // a few at a time: most need only two or three small reads
  for (let i = 0; i < users.length && Date.now() - began < RUN_MS; i += 4)
    results.push(
      ...(await Promise.all(
        users.slice(i, i + 4).map((u) =>
          look(u).catch((e) => ({
            userId: u.id,
            sent: false,
            why: `error: ${e instanceof Error ? e.message.slice(0, 120) : 'unknown'}`,
          })),
        ),
      )),
    );
  return { on, results };
}

/** Drawn pictures are kept for 90 days: a mail app has long since fetched its own copy. A few hundred an hour. */
export async function tidyPictures(deps: PictureDeps, db: Db, now: Date): Promise<number> {
  const { url, serviceKey } = deps.storage ?? {};
  if (!url || !serviceKey) return 0;
  const old = await db.sql<{ name: string }>`
    select name from storage.objects where bucket_id = 'email-pictures'
       and created_at < ${new Date(now.getTime() - 90 * DAY_MS)}::timestamptz limit 500`;
  if (!old.length) return 0;
  const r = await deps.fetch(`${url}/storage/v1/object/email-pictures`, {
    method: 'DELETE',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ prefixes: old.map((o) => o.name) }),
  });
  await r.body?.cancel().catch(() => undefined);
  return r.ok ? old.length : 0;
}
