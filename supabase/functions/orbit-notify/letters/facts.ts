/**
 * What is true for one student right now, as letters that could go (when.ts picks at most one). Each reads the
 * student's own rows; nothing is guessed, and a letter whose facts are not all there is simply not offered.
 *
 * Not here, for want of the facts: a promise they made, an open role where they know someone, someone's new job, and
 * an intro of theirs that worked out.
 */
import { ELO_LEVELS, type EloKind, eloLevelOf } from '@orbit/core/profile/elo';
import { dayKey } from '@orbit/core/profile/stats';
import { looksLikeSchool } from '@orbit/core/resume/schools';
import type { Db } from '../../_shared/db.ts';
import type { Shown } from '../../_shared/email/pictures.ts';
import { selfKeys, sharesPage, sharingFriends } from '../../_shared/friends/shares.ts';
import { type Clock, DAY_MS } from './clock.ts';
import { LETTERS, type Letter, listed, type Who } from './letters.ts';
import { type Standing, standingOf } from './score.ts';
import type { Item } from './when.ts';

const HOUR = 3_600_000;

export interface Offer extends Item {
  letter: Letter;
  /** how it reads beside others in "people are waiting" */
  note?: { who: Who; note: string };
  /** other things the same letter says, so they are not said again */
  also?: string[];
}

export interface Reader {
  db: Db;
  userId: string;
  you: Shown;
  clock: Clock;
  now: Date;
  /** ids already mailed */
  told: Set<string>;
}

type PersonRow = {
  id: string;
  display_name: string;
  first_name: string | null;
  photo_url: string | null;
};
const PERSON = 'p.id, p.display_name, p.first_name, p.photo_url';
/** someone an email may name */
const SHOWABLE = `not p.is_self and p.deleted_at is null and p.hidden_at is null and p.merged_into is null
  and not p.private and not coalesce(p.do_not_contact, false)`;
const whoOf = (r: PersonRow): Who => ({
  id: r.id,
  first: (r.first_name?.trim() || r.display_name.trim().split(/\s+/)[0]) ?? '',
  name: r.display_name,
  photoUrl: r.photo_url,
});
const at = (v: Date | string) => new Date(v).getTime();
const since = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

// ---- someone is waiting ----------------------------------------------------------------------------------------------

/** Questions still unanswered, and friends who asked for an introduction. */
async function waiting(r: Reader): Promise<Offer[]> {
  const [cards, asks] = await Promise.all([
    // one the worker mailed as it came is not said twice
    r.db.query<PersonRow & { card: string; created_at: Date }>(
      `select s.id as card, s.created_at, ${PERSON}
         from orbit.suggestions s join orbit.people p on p.id = s.person_id
        where s.user_id = $1::uuid and s.kind = 'needs_you' and s.status = 'pending' and s.deleted_at is null
          and s.created_at > $2::timestamptz and (s.expires_at is null or s.expires_at > $3::timestamptz) and ${SHOWABLE}
          and not exists (select 1 from orbit.audit_log a
                           where a.user_id = s.user_id and a.action = 'needs_you.mailed'
                             and a.created_at between s.created_at - interval '2 minutes'
                                                  and s.created_at + interval '10 minutes')
        order by s.created_at limit 12`,
      [r.userId, since(r.now, 5), r.now],
    ),
    r.db.query<
      PersonRow & {
        ask: string;
        created_at: Date;
        asker_id: string;
        asker: string;
        asker_photo: string | null;
      }
    >(
      `select a.id as ask, a.created_at, u.id as asker_id, coalesce(nullif(btrim(u.full_name), ''), u.first_name) as asker,
              u.avatar_url as asker_photo, ${PERSON}
         from orbit.friend_intro_asks a join orbit.users u on u.id = a.asker_user_id and u.deleted_at is null
         join orbit.people p on p.id = a.target_person_id and p.user_id = a.friend_user_id
         join orbit.friendships f on f.id = a.friendship_id and f.status = 'active'
        where a.friend_user_id = $1::uuid and a.status = 'asked' and a.created_at > $2::timestamptz and ${SHOWABLE}
        order by a.created_at limit 12`,
      [r.userId, since(r.now, 7)],
    ),
  ]);
  // several from one person are one person waiting
  const by = <T>(rows: T[], id: (x: T) => string, who: (x: T) => string) => {
    const groups = new Map<string, T[]>();
    for (const x of rows) if (!r.told.has(id(x))) groups.set(who(x), [...(groups.get(who(x)) ?? []), x]);
    return [...groups.values()];
  };
  const reply = (c: { card: string }) => `reply:${c.card}`;
  const help = (a: { ask: string }) => `help:${a.ask}`;
  return [
    ...by(cards, reply, (c) => c.id).map((same): Offer => {
      const who = whoOf(same[0]!);
      return {
        id: reply(same[0]!),
        also: same.slice(1).map(reply),
        kind: 'reply',
        t: r.clock.hours(at(same[0]!.created_at)),
        who: who.id,
        letter: LETTERS.reply(r.you, who),
        note: { who, note: `${who.first} wrote back` },
      };
    }),
    ...by(
      asks.filter((a) => a.asker),
      help,
      (a) => a.asker_id,
    ).map((same): Offer => {
      const a = same[0]!;
      const wanted = same.map(whoOf);
      const asker: Who = {
        id: a.asker_id,
        first: a.asker.trim().split(/\s+/)[0]!,
        name: a.asker,
        photoUrl: a.asker_photo,
      };
      return {
        id: help(a),
        also: same.slice(1).map(help),
        kind: 'help',
        t: r.clock.hours(at(a.created_at)),
        letter: LETTERS.help(asker, wanted),
        note: {
          who: asker,
          note: `${asker.first} wants to meet ${listed(wanted.slice(0, 3).map((w) => w.first))}`,
        },
      };
    }),
  ];
}

/** The longest a call is; anything longer on a calendar is something else. */
const CALL_MINUTES = 120;

/** A call tomorrow, and one that just ended: with one person they know, and not someone they meet every week. */
async function calls(r: Reader): Promise<Offer[]> {
  const rows = await r.db.query<
    PersonRow & {
      event: string;
      start_at: Date;
      end_at: Date | null;
      met: number;
      wrote: boolean;
      written: boolean;
    }
  >(
    `select e.id as event, e.start_at, e.end_at, ${PERSON},
            (select count(*)::int from orbit.calendar_events o
              where o.user_id = e.user_id and o.id <> e.id and p.id = any(o.attendee_person_ids)
                and o.status <> 'cancelled' and o.start_at between e.start_at - interval '45 days' and e.start_at) as met,
            exists (select 1 from orbit.messages m
                     where m.user_id = e.user_id and m.direction = 'out' and p.id = any(m.to_person_ids)
                       and m.sent_at > coalesce(e.end_at, e.start_at)) as wrote,
            exists (select 1 from orbit.drafts d
                     where d.user_id = e.user_id and d.person_id = p.id and d.kind = 'thank_you' and d.status = 'draft') as written
       from orbit.calendar_events e
       join orbit.people p on p.user_id = e.user_id and p.id = any(e.attendee_person_ids) and ${SHOWABLE}
      where e.user_id = $1::uuid and e.status = 'confirmed' and e.attendee_count between 1 and 3
        and cardinality(e.attendee_person_ids) = 1
        and e.start_at between $2::timestamptz and $3::timestamptz
        and coalesce(e.end_at, e.start_at) - e.start_at <= interval '${CALL_MINUTES} minutes'
        and not exists (select 1 from jsonb_array_elements(coalesce(e.attendees, '[]'::jsonb)) a
                         where a->>'self' = 'true' and a->>'responseStatus' = 'declined')
      order by e.start_at limit 20`,
    [r.userId, since(r.now, 2), since(r.now, -2)],
  );
  const now = r.now.getTime();
  const today = r.clock.day(now);
  const tomorrow = r.clock.day(now + DAY_MS);
  const out: Offer[] = [];
  for (const e of rows) {
    if (e.met > 1) continue;
    const who = whoOf(e);
    const start = at(e.start_at);
    const end = e.end_at ? at(e.end_at) : start;
    if (r.clock.day(start) === tomorrow) {
      const w = new Date(r.clock.wall(start));
      const h = w.getUTCHours();
      out.push({
        id: `tomorrow:${e.event}:${tomorrow}`,
        kind: 'tomorrow',
        t: Math.floor(r.clock.hours(now) / 24) * 24,
        who: who.id,
        letter: LETTERS.tomorrow(who, {
          weekday: w.getUTCDay(),
          time: `${h % 12 || 12}:${String(w.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
          minutes: Math.round((end - start) / 60_000),
        }),
      });
    } else if (end <= now && !e.wrote)
      out.push({
        id: `thanks:${e.event}`,
        kind: 'thanks',
        t: r.clock.hours(end),
        who: who.id,
        letter: LETTERS.thanks(who, { today: r.clock.day(end) === today, written: e.written }),
      });
  }
  return out;
}

/** Gmail asked them to sign in again. Named by the last time it was read, so it is one letter per time it breaks. */
async function gmail(r: Reader): Promise<Offer[]> {
  const rows = await r.db.sql<{ id: string; last_synced_at: Date | null; updated_at: Date }>`
    select id, last_synced_at, updated_at from orbit.integration_accounts
     where user_id = ${r.userId}::uuid and provider = 'google' and status = 'needs_reauth'
       and not exists (select 1 from orbit.integration_accounts o
                        where o.user_id = ${r.userId}::uuid and o.provider = 'google' and o.status = 'active')
     order by last_synced_at desc nulls last limit 1`;
  return rows.map((a): Offer => {
    const read = at(a.last_synced_at ?? a.updated_at);
    return {
      id: `broken:${a.id}:${new Date(read).toISOString().slice(0, 13)}`,
      kind: 'broken',
      t: r.clock.hours(read),
      letter: LETTERS.broken(r.you),
    };
  });
}

/** What goes as soon as it is their day: someone, or something of theirs, is waiting. */
export async function peopleOffers(r: Reader): Promise<Offer[]> {
  return (await Promise.all([waiting(r), calls(r), gmail(r)])).flat();
}

// ---- worth their time --------------------------------------------------------------------------------------------------

/** Notes already written: a first hello, follow-ups, a hello to someone they used to talk to. */
async function notes(r: Reader): Promise<Offer[]> {
  type Row = PersonRow & {
    draft: string;
    kind: string;
    created_at: Date;
    is_alumni: boolean | null;
    org: string | null;
    last_contact_at: Date | null;
    score: number | null;
    talked: boolean;
    wrote_since: boolean;
  };
  const rows = await r.db.query<Row>(
    `select d.id as draft, d.kind, d.created_at, ${PERSON}, p.is_alumni, coalesce(o.name, p.org_raw) as org,
            t.last_contact_at, t.score,
            exists (select 1 from orbit.messages m where m.user_id = d.user_id and m.from_person_id = p.id) as talked,
            exists (select 1 from orbit.messages m where m.user_id = d.user_id
                       and (m.from_person_id = p.id or p.id = any(m.to_person_ids)) and m.sent_at > d.created_at) as wrote_since
       from orbit.drafts d join orbit.people p on p.id = d.person_id and ${SHOWABLE}
       left join orbit.organizations o on o.id = p.org_id
       left join orbit.tie_scores t on t.user_id = d.user_id and t.person_id = p.id
      where d.user_id = $1::uuid and d.status = 'draft' and d.kind in ('outreach', 'cold_outreach', 'bump', 'nurture', 'reengage')
        and coalesce(cardinality(d.needs), 0) = 0 and d.created_at > $2::timestamptz
        and not exists (select 1 from orbit.drafts x
                         where x.user_id = d.user_id and x.person_id = p.id and x.status = 'sent' and x.sent_at > d.created_at)
      order by (coalesce(p.photo_url, '') = ''), d.starred_at desc nulls last, t.score desc nulls last, d.created_at desc
      limit 200`,
    [r.userId, since(r.now, 14)],
  );
  const live = rows.filter((d) => !d.wrote_since);
  const out: Offer[] = [];
  const hello = live.find(
    (d) =>
      (d.kind === 'outreach' || d.kind === 'cold_outreach') &&
      !d.talked &&
      at(d.created_at) > since(r.now, 6).getTime() &&
      !r.told.has(`first:${d.id}`),
  );
  if (hello) {
    const org = hello.org?.trim();
    out.push({
      // one per person: a note written again is not a new reason to write
      id: `first:${hello.id}`,
      kind: 'first',
      t: r.clock.hours(at(hello.created_at)),
      who: hello.id,
      letter: LETTERS.first(r.you, whoOf(hello), {
        sameSchool: !!hello.is_alumni,
        org: org && org.length <= 40 && !looksLikeSchool(org) ? org : undefined,
      }),
    });
  }
  const bumps = live.filter((d) => d.kind === 'bump' && !r.told.has(`follow:${d.draft}`)).slice(0, 3);
  if (bumps.length) {
    const ids = bumps.map((d) => `follow:${d.draft}`);
    out.push({
      id: ids[0]!,
      also: ids.slice(1),
      kind: 'follow',
      t: r.clock.hours(Math.max(...bumps.map((d) => at(d.created_at)))),
      letter: LETTERS.follow(bumps.map(whoOf)),
    });
  }
  const old = live.find(
    (d) =>
      (d.kind === 'nurture' || d.kind === 'reengage') &&
      d.talked &&
      (d.score ?? 0) >= 50 &&
      d.last_contact_at &&
      at(d.last_contact_at) < since(r.now, 90).getTime() &&
      !r.told.has(`cold:${d.id}`),
  );
  if (old)
    out.push({
      id: `cold:${old.id}`,
      kind: 'cold',
      t: r.clock.hours(at(old.created_at)),
      who: old.id,
      letter: LETTERS.cold(
        r.you,
        whoOf(old),
        Math.max(3, Math.round((r.now.getTime() - at(old.last_contact_at!)) / (30.4 * DAY_MS))),
      ),
    });
  return out;
}

/** A company an email may put a name to: not a school, and not a way of saying nowhere. */
const placeable = (name: string) =>
  name.length <= 40 &&
  !looksLikeSchool(name) &&
  !/\b(uc|univ|berkeley|stealth|self|freelance|independent|student|startup|unemployed|seeking)\b/i.test(name);

/** A friend said yes: who they know at the place where they know the most people. */
async function friendsIn(r: Reader): Promise<Offer[]> {
  const rows = await r.db.sql<{ id: string; accepted_at: Date; friend: string }>`
    select id, accepted_at, case when a = ${r.userId}::uuid then b else a end as friend from orbit.friendships
     where requested_by = ${r.userId}::uuid and status = 'active' and accepted_at > ${since(r.now, 4)}::timestamptz
     order by accepted_at desc limit 3`;
  const fresh = rows.find((f) => !r.told.has(`joined:${f.id}`));
  if (!fresh) return [];
  const [sharers, self, [u], goals] = await Promise.all([
    sharingFriends(r.db, r.userId),
    selfKeys(r.db, r.userId),
    r.db.sql<{ full_name: string | null; first_name: string | null; avatar_url: string | null }>`
      select full_name, first_name, avatar_url from orbit.users where id = ${fresh.friend}::uuid and deleted_at is null`,
    r.db.sql<{ targets: { organizations?: string[] } | null }>`
      select targets from orbit.goals where user_id = ${r.userId}::uuid and status = 'active' and deleted_at is null`,
  ]);
  const friend = sharers.find((s) => s.userId === fresh.friend);
  const name = u?.full_name?.trim() || u?.first_name?.trim();
  if (!friend || !name) return [];
  const wanted = new Set(
    goals.flatMap((g) => g.targets?.organizations ?? []).map((o) => o.trim().toLowerCase()),
  );
  const { rows: known } = await sharesPage(r.db, friend, { without: self, first: [...wanted], limit: 400 });
  const places = new Map<string, { name: string; n: number }>();
  for (const k of known) {
    const company = k.company?.trim();
    if (!company || !placeable(company)) continue;
    const key = company.toLowerCase();
    places.set(key, { name: company, n: (places.get(key)?.n ?? 0) + 1 });
  }
  const [best] = [...places.entries()].sort(
    ([a, x], [b, y]) => Number(wanted.has(b)) - Number(wanted.has(a)) || y.n - x.n || a.localeCompare(b),
  );
  if (!best) return [];
  const there = await sharesPage(r.db, friend, { without: self, company: best[1].name, limit: 12 });
  const people = there.rows
    .map((s) => ({ name: s.display_name, photoUrl: s.photo_url }))
    .sort((a, b) => Number(!a.photoUrl) - Number(!b.photoUrl))
    .slice(0, 4);
  if (!people.length) return [];
  return [
    {
      id: `joined:${fresh.id}`,
      kind: 'joined',
      t: r.clock.hours(at(fresh.accepted_at)),
      letter: LETTERS.joined(
        r.you,
        { id: fresh.friend, first: name.split(/\s+/)[0]!, name, photoUrl: u!.avatar_url },
        { company: best[1].name, total: there.total, people },
      ),
    },
  ];
}

/** They have not opened Orbit for a while: three people at one company they never wrote to. */
async function goneQuiet(r: Reader, seen: number): Promise<Offer[]> {
  const idle = 4 * 24;
  const t = seen + idle;
  if (r.clock.hours(r.now.getTime()) < t) return [];
  const rows = await r.db.query<PersonRow & { org: string; logo: string; is_alumni: boolean | null }>(
    `with free as (
       select ${PERSON}, p.is_alumni, t.score, btrim(coalesce(o.name, p.org_raw)) as org
         from orbit.people p left join orbit.organizations o on o.id = p.org_id
         left join orbit.tie_scores t on t.user_id = p.user_id and t.person_id = p.id
        where p.user_id = $1::uuid and ${SHOWABLE} and p.listed and coalesce(p.photo_url, '') <> ''
          and p.first_name is not null and t.last_contact_at is null),
     best as (
       select lower(org) as key, count(*) filter (where is_alumni) as alumni, count(*) as n
         from free where org <> '' group by 1 having count(*) >= 3
        order by least(count(*) filter (where is_alumni), 3) desc, 3 desc limit 40)
     select f.*, l.logo_url as logo from best b join free f on lower(f.org) = b.key
       join lateral (select logo_url from orbit_private.linkedin_companies l
                      where lower(l.name) = b.key and l.logo_url is not null limit 1) l on true
      order by least(b.alumni, 3) desc, b.n desc, b.key, coalesce(f.is_alumni, false) desc, f.score desc nulls last, f.id
      limit 400`,
    [r.userId],
  );
  const groups = new Map<string, typeof rows>();
  for (const p of rows) {
    if (!placeable(p.org) || r.told.has(`quiet:${p.org.toLowerCase()}`)) continue;
    const g = groups.get(p.org.toLowerCase());
    if (g) g.push(p);
    else groups.set(p.org.toLowerCase(), [p]);
  }
  const [first] = groups;
  if (!first) return [];
  const [key, there] = first;
  const three = there.slice(0, 3);
  return [
    {
      id: `quiet:${key}`,
      kind: 'quiet',
      t,
      letter: LETTERS.quiet(r.you, three.map(whoOf), {
        company: three[0]!.org,
        logo: three[0]!.logo,
        sameSchool: three.every((p) => p.is_alumni),
      }),
    },
  ];
}

// ---- how they are doing ------------------------------------------------------------------------------------------------

async function named(r: Reader, ids: string[]): Promise<Map<string, Who>> {
  if (!ids.length) return new Map();
  const rows = await r.db.query<PersonRow>(
    `select ${PERSON} from orbit.people p where p.user_id = $1::uuid and p.id = any($2::uuid[]) and ${SHOWABLE}`,
    [r.userId, [...new Set(ids)]],
  );
  return new Map(rows.map((p) => [p.id, whoOf(p)]));
}

/** An hour on the student's wall for a day key of the score's days. */
const dayHours = (r: Reader, day: string) => {
  const today = r.clock.day(r.now.getTime());
  const back = Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);
  return Math.floor(r.clock.hours(r.now.getTime()) / 24) * 24 - back * 24;
};

const SENT: ReadonlySet<EloKind> = new Set(['first_message', 'follow_up', 'answered']);

/** Streak, the week, a new level and medals: from the same count the Profile page shows. */
export async function scoreOffers(r: Reader, s: Standing, joined: Date, next?: Who): Promise<Offer[]> {
  const out: Offer[] = [];
  const { elo, stats } = s;
  const now = r.clock.hours(r.now.getTime());
  const today = Math.floor(now / 24) * 24;
  const f = stats.facts;
  const metOn = (day: string): string[] => [
    ...f.completedChats.filter((c) => dayKey(c.at) === day).map((c) => c.personId),
    ...f.replies.filter((x) => dayKey(x.at) === day).map((x) => x.personId),
    ...f.sent.filter((o) => o.sentAt && dayKey(Date.parse(o.sentAt)) === day).map((o) => o.personId),
  ];

  if (elo.streak >= 5 && !elo.today.active && next) {
    const days = elo.days.slice(-6, -1).map((d) => metOn(d.day));
    const people = await named(r, days.flat());
    const used = new Set<string>([next.id]);
    const past = days.map((ids) => {
      const shown = ids.filter((id) => people.has(id));
      const id =
        shown.find((x) => !used.has(x) && people.get(x)!.photoUrl) ??
        shown.find((x) => !used.has(x)) ??
        shown[0];
      if (id) used.add(id);
      return id ? people.get(id) : undefined;
    });
    // a day whose people cannot be named would leave a hole in the picture
    if (past.every(Boolean))
      out.push({
        id: `streak:${r.clock.day(r.now.getTime())}`,
        kind: 'streak',
        // open until midnight, so it is as fresh now as it was this morning
        t: now,
        letter: LETTERS.streak(elo.streak, (today / 24 + 1) % 7, past, next),
      });
  }

  // the week that ends this Sunday or ended last Sunday, from Sunday morning
  const weekday = (today / 24) % 7; // 0 is Monday
  const sunday = weekday === 6 ? today : today - (weekday + 1) * 24;
  const week = elo.days.filter((d) => {
    const h = dayHours(r, d.day);
    return h > sunday - 7 * 24 && h <= sunday;
  });
  const up = week.reduce((n, d) => n + d.delta, 0);
  if (up > 0 && week.length === 7) {
    const count = (of: (k: EloKind) => boolean) =>
      week.reduce((n, d) => n + d.items.filter((i) => of(i.kind)).reduce((a, i) => a + i.count, 0), 0);
    const inWeek = new Set(week.map((d) => d.day));
    const moments = [
      ...f.completedChats.map((c) => ({ id: c.personId, at: c.at, rank: 0 })),
      ...f.replies.map((x) => ({ id: x.personId, at: x.at, rank: 1 })),
      ...f.sent.map((o) => ({ id: o.personId, at: Date.parse(o.sentAt ?? ''), rank: 2 })),
    ]
      .filter((m) => Number.isFinite(m.at) && inWeek.has(dayKey(m.at)))
      .sort((a, b) => a.rank - b.rank || b.at - a.at);
    const people = await named(
      r,
      moments.slice(0, 60).map((m) => m.id),
    );
    const top: typeof moments = [];
    for (const m of moments)
      if (top.length < 3 && people.has(m.id) && !top.some((x) => x.id === m.id)) top.push(m);
    out.push({
      id: `recap:${week[0]!.day}`,
      kind: 'recap',
      t: sunday + 9,
      letter: LETTERS.recap(r.you, {
        elo: elo.elo,
        up,
        when: weekday === 6 ? 'this week' : 'last week',
        sent: count((k) => SENT.has(k)),
        replies: count((k) => k === 'reply_earned'),
        chats: count((k) => k === 'chat_done'),
        next: elo.level.next,
        people: top.sort((a, b) => a.at - b.at).map((m) => people.get(m.id)!),
      }),
    });
  }

  // a level crossed in the last three days, once each, and never the one they were placed at
  const joinedDay = r.clock.day(joined.getTime());
  const days = elo.days;
  for (let i = days.length - 1; i > 0 && i >= days.length - 4; i--) {
    const d = days[i]!;
    const level = eloLevelOf(d.elo);
    if (d.day <= joinedDay || level.floor <= eloLevelOf(days[i - 1]!.elo).floor) continue;
    if (level.name !== elo.level.name) break;
    out.push({
      id: `level:${level.name}`,
      kind: 'level',
      t: dayHours(r, d.day) + 12,
      letter: LETTERS.level(r.you, {
        index: ELO_LEVELS.findIndex((l) => l.name === level.name),
        name: level.name,
        elo: d.elo,
        next: level.next,
      }),
    });
    break;
  }

  for (const m of s.medals) {
    const say = MEDALS[m.id];
    const when = m.earned && m.earnedAt ? Date.parse(m.earnedAt) : Number.NaN;
    const real = s.real(when);
    if (!say || !(real > r.now.getTime() - 3 * DAY_MS) || real > r.now.getTime() || real < joined.getTime())
      continue;
    const who = [...f.completedChats, ...f.replies].find((x) => Math.abs(x.at - when) < HOUR / 60)?.personId;
    const person = who && (await named(r, [who])).get(who);
    if (!person) continue;
    out.push({
      id: `medal:${m.id}:${m.tier ?? 'bronze'}`,
      kind: 'medal',
      t: r.clock.hours(real),
      who: person.id,
      letter: LETTERS.medal(r.you, person, ...say(person.first, m.tier)),
    });
  }
  return out;
}

/** The medals about one person, which is what the picture shows. */
const MEDALS: Record<string, (name: string, tier?: string) => [headline: string, said: string]> = {
  first_coffee: (n) => ['Your first coffee chat', `That was with ${n}. The next one is easier.`],
  cold_to_warm: (n) => ['A stranger wrote back', `You and ${n} had never talked before.`],
  the_bump: (n) => ['Your follow-up worked', `${n} answered the second time.`],
  heard_back: (n, tier) => {
    const many = tier === 'gold' ? 100 : tier === 'silver' ? 25 : 5;
    return [`${many} people wrote back`, `${n} was number ${many}.`];
  },
  rekindled: (n) => [`${n} wrote back after six months`, 'Some people are only a message away.'],
};

/** What may earn a place in their inbox. Only asked for in the hour one could go: the score takes some reading. */
export async function ideaOffers(
  r: Reader,
  o: { joined: Date; seen: number; people: Offer[] },
): Promise<Offer[]> {
  const [written, joined, quiet, standing] = await Promise.all([
    notes(r),
    friendsIn(r),
    goneQuiet(r, o.seen),
    standingOf(r.db, r.userId, r.clock, r.now).catch(() => undefined),
  ]);
  const next =
    o.people.find((p) => p.kind === 'reply')?.note?.who ??
    (written.find((w) => w.kind === 'first')?.letter.shown.them as Who | undefined);
  const score = standing ? await scoreOffers(r, standing, o.joined, next) : [];
  return [...written, ...joined, ...quiet, ...score];
}
