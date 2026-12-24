/**
 * Calendar events into orbit.calendar_events (§12.3), mirroring the browser's ingestEvents with SQL writes. Rooms
 * (resource attendees) are dropped; attendees of events with at most 8 people become people (resolved in one batch);
 * on bigger events only people already known are linked. Declined attendees are kept in `attendees` but not in
 * `attendee_person_ids`, and an organizer who is not an attendee (an assistant scheduling for someone) is never
 * linked. A cancelled event keeps its row with status cancelled. A booked meeting with the target of an open intro
 * request moves the request to `meeting` (§4.3). Rows are only rewritten when something changed.
 */
import { normalizeEmail } from '@orbit/core/text/normalize';
import type { CalendarApiEvent } from '../calendar.ts';
import type { Db } from '../db.ts';
import type { Queue } from '../queue.ts';
import { type Incoming, resolvePeople } from './people.ts';
import { loadSelf, rowsJson, STORE_AT_ONCE } from './util.ts';

export const MEETING_MAX = 8;

export interface EventIngestDeps {
  db: Db;
  queue: Queue;
  userId: string;
  /** the Google account the events come from; new events are stamped with it (null: not known) */
  accountId?: string;
  now: Date;
  jobKey: string;
}

function when(t: { dateTime?: string; date?: string } | undefined): string | undefined {
  if (!t) return undefined;
  const raw = t.dateTime ?? (t.date ? `${t.date}T00:00:00Z` : undefined);
  if (!raw) return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function conference(e: CalendarApiEvent): string | null {
  if (e.hangoutLink) return e.hangoutLink;
  return e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? null;
}

export async function ingestEvents(
  d: EventIngestDeps,
  events: CalendarApiEvent[],
): Promise<{ stored: number; cancelled: number; people: number }> {
  const { db, userId } = d;
  const out = { stored: 0, cancelled: 0, people: 0 };
  if (!events.length) return out;
  const self = await loadSelf(db, userId);
  const isSelf = (a: { email?: string; self?: boolean }) =>
    !!a.self || (!!a.email && self.emails.has(normalizeEmail(a.email)));

  const live: (CalendarApiEvent & { startAt: string; endAt: string })[] = [];
  for (const e of events) {
    if (e.status === 'cancelled') {
      const rows = await db.sql`
        update orbit.calendar_events set status = 'cancelled'
         where user_id = ${userId}::uuid and external_id = ${e.id} and status is distinct from 'cancelled'
        returning id`;
      out.cancelled += rows.length;
      continue;
    }
    const startAt = when(e.start);
    if (!startAt) continue;
    live.push({ ...e, startAt, endAt: when(e.end) ?? startAt });
  }

  const items: Incoming[] = [];
  const lookupOnly: Incoming[] = [];
  for (const e of live) {
    const people = (e.attendees ?? []).filter((a) => !a.resource && a.email);
    const small = people.length <= MEETING_MAX;
    for (const a of people) {
      if (isSelf(a)) continue;
      const item: Incoming = {
        key: normalizeEmail(a.email!),
        email: a.email,
        name: a.displayName,
        source: 'calendar',
        seenAt: e.startAt,
      };
      (small ? items : lookupOnly).push(item);
    }
  }
  const created = await resolvePeople(db, userId, items, { now: d.now });
  const known = await resolvePeople(db, userId, lookupOnly, { now: d.now, create: false });
  out.people = created.created.size;
  const personOf = (email: string) => created.byKey.get(email) ?? known.byKey.get(email);

  const touched = new Set<string>();
  const rows = new Map<string, { startAt: string; pids: string[]; row: Record<string, unknown> }>();
  for (const e of live) {
    const attendees = (e.attendees ?? [])
      .filter((a) => !a.resource && a.email)
      .map((a) => ({
        email: normalizeEmail(a.email!),
        displayName: a.displayName ?? null,
        responseStatus: a.responseStatus ?? null,
        self: isSelf(a),
      }));
    const going = attendees.filter((a) => a.responseStatus !== 'declined');
    const pids = [
      ...new Set(
        going
          .filter((a) => !a.self)
          .map((a) => personOf(a.email))
          .filter((x): x is string => !!x),
      ),
    ];
    const status = e.status === 'tentative' ? 'tentative' : 'confirmed';
    // the same event twice in one page: the later one stands
    rows.set(e.id, {
      startAt: e.startAt,
      pids,
      row: {
        external_id: e.id,
        title: e.summary ?? null,
        description: e.description ?? null,
        start_at: e.startAt,
        end_at: e.endAt,
        status,
        organizer_email: e.organizer?.email ? normalizeEmail(e.organizer.email) : null,
        attendees,
        attendee_person_ids: pids,
        attendee_count: attendees.length,
        conference_url: conference(e),
        is_one_on_one: going.length === 2 && going.some((a) => a.self),
      },
    });
  }
  const all = [...rows.values()];
  const stored = new Set<string>();
  for (let i = 0; i < all.length; i += STORE_AT_ONCE)
    for (const r of await db.sql<{ external_id: string }>`
      insert into orbit.calendar_events (user_id, external_id, title, description, start_at, end_at, status,
                                         organizer_email, attendees, attendee_person_ids, attendee_count,
                                         conference_url, is_one_on_one, account_id)
      select ${userId}::uuid, r.external_id, r.title, r.description, r.start_at, r.end_at, r.status, r.organizer_email,
             r.attendees, r.attendee_person_ids, r.attendee_count, r.conference_url, r.is_one_on_one,
             ${d.accountId ?? null}::uuid
        from jsonb_to_recordset(${rowsJson(all.slice(i, i + STORE_AT_ONCE).map((x) => x.row))}::jsonb)
          as r(external_id text, title text, description text, start_at timestamptz, end_at timestamptz, status text,
               organizer_email text, attendees jsonb, attendee_person_ids uuid[], attendee_count int,
               conference_url text, is_one_on_one boolean)
      on conflict (user_id, external_id) do update set
        title = excluded.title, description = excluded.description, start_at = excluded.start_at,
        end_at = excluded.end_at, status = excluded.status, organizer_email = excluded.organizer_email,
        attendees = excluded.attendees, attendee_person_ids = excluded.attendee_person_ids,
        attendee_count = excluded.attendee_count, conference_url = excluded.conference_url,
        is_one_on_one = excluded.is_one_on_one
      where (orbit.calendar_events.title, orbit.calendar_events.description, orbit.calendar_events.start_at,
             orbit.calendar_events.end_at, orbit.calendar_events.status, orbit.calendar_events.attendees,
             orbit.calendar_events.attendee_person_ids, orbit.calendar_events.conference_url)
        is distinct from
            (excluded.title, excluded.description, excluded.start_at, excluded.end_at, excluded.status,
             excluded.attendees, excluded.attendee_person_ids, excluded.conference_url)
      returning external_id`)
      stored.add(r.external_id);
  out.stored += stored.size;
  for (const id of stored) for (const p of rows.get(id)!.pids) touched.add(p);
  // an introduction the student asked for that led to one of these meetings; few have one open
  const waiting = touched.size
    ? await db.sql<{ id: string }>`
        select target_person_id as id from orbit.intro_requests
         where user_id = ${userId}::uuid and target_person_id = any(${[...touched]}::uuid[])
           and status in ('asked', 'agreed', 'intro_made')`
    : [];
  const open = new Set(waiting.map((w) => w.id));
  for (const [id, { startAt, pids }] of rows)
    if (stored.has(id) && pids.some((p) => open.has(p)))
      await db.sql`
        update orbit.intro_requests set status = 'meeting', outcome_at = ${startAt}::timestamptz
         where user_id = ${userId}::uuid and target_person_id = any(${pids}::uuid[])
           and status in ('asked', 'agreed', 'intro_made') and asked_at <= ${startAt}::timestamptz`;
  if (touched.size)
    await d.queue.enqueue({
      kind: 'score.person',
      userId,
      payload: { personIds: [...touched] },
      dedupeKey: `score.person:${userId}:${d.jobKey}`,
    });
  return out;
}
