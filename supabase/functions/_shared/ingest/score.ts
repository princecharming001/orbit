/**
 * Tie scores from orbit rows (§3): each person's TieHistory is built with set-based queries, scored by core
 * `scoreTie` with the user's calibration, and written to orbit.tie_scores, people.strength (score / 100, or 0 for
 * someone with no tie at all, as in local mode) and people.last_interaction_at.
 *
 * History, per person P:
 *   messages      inbound from P and the user's outbound with P on To, with the thread's size (≤ 8 counted);
 *                 automated and list mail flagged; reply latency read within each thread; LinkedIn as its channel
 *   meetings      past, not cancelled, P attending and not declined, sized by the attendees who did not decline
 *   intros        introduced_by ties P is on (P introduced the user, or was introduced to them)
 *   shared        same school, overlapping employer (the self person's employment), same city
 *   linkedin      a LinkedIn relation identity (its creation time is the connection date)
 *   warmth        note extractions' warmth
 *   rapport       how warm their replies read (extraction.rapport, plan 27), unless the student turned it off
 *   structural    the previous scores of P's routable contacts
 *   label         the user's closeness rating, shown as its band midpoint until new contact
 * Family and partners are floored at 80 (§3.7). score.user also fits the per-user calibration from ≥ 8 labels.
 * Beside the score, the warm-connector pool entry (core graph/connectors.ts) from the same history, the student's jobs
 * against the person's and the pitcher flag, is written to people.connector_* (paths/connectors.ts): every score run
 * keeps the pool current, and warm paths read it from there.
 * Beside the score, share_score (plan 29 §A2.2): the same history scored with every Google-derived feature zeroed,
 * the number a friend's closeness word is cut from. It never carries the family floor: a friend sees signal, not who
 * the student's family is.
 */
import { contactStints, studentStints, type WorkStint } from '@orbit/core/graph/connectors';
import { ROUTABLE_TIE_KINDS } from '@orbit/core/graph/ties';
import { contactFactOf } from '@orbit/core/scoring/contact';
import {
  CALIBRATION_MIN_LABELS,
  fitCalibration,
  gatherRapport,
  scoreTie,
  sharedContext,
  shareScore,
  TIE_WEIGHTS,
  type TieCalibration,
  type TieHistory,
  type TieMessage,
  tieBand,
  warmthValue,
} from '@orbit/core/scoring/tieScore';
import { affiliationFromRow, type Row } from '@orbit/core/server/mappers';
import { isAtsSender } from '@orbit/core/text/email';
import type { Affiliation, Person } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { connectorRows, pitcherIds } from '../paths/connectors.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';
import { chunks, day, iso, PERSON_COLUMNS, toPerson } from './util.ts';

const HOUR = 3_600_000;
const FLOOR_TYPES = new Set(['family', 'partner']);

export interface ScoreRunResult {
  scored: number;
  calibration?: TieCalibration;
}

type MsgRow = {
  from_person_id: string | null;
  to_person_ids: string[];
  direction: 'in' | 'out';
  sent_at: unknown;
  provider: string;
  thread_id: string;
  automated: boolean;
  from_addr: string | null;
  participant_count: number;
  /** extraction.rapport: how warm their reply reads (plan 27) */
  rapport: unknown;
};

/** Messages from sources Orbit no longer reads (plan 43's Instagram, X and texts): never part of a tie score. */
const NOT_READ = new Set(['instagram', 'x', 'imessage']);

/** The channel of a stored message: LinkedIn keeps its own, everything else Orbit reads is mail. */
const channelOf = (m: Pick<MsgRow, 'provider'>): TieMessage['channel'] =>
  m.provider === 'linkedin' ? 'linkedin' : 'email';

export function readCalibration(settings: Record<string, unknown>): TieCalibration | undefined {
  const c = settings.tie_calibration as { a?: unknown; c?: unknown } | undefined;
  if (!c || typeof c.a !== 'number' || typeof c.c !== 'number') return undefined;
  if (!Number.isFinite(c.a) || !Number.isFinite(c.c)) return undefined;
  return { a: c.a, c: c.c };
}

/**
 * Builds every target's TieHistory in a handful of queries, from email, calendar and LinkedIn only. `src` says which
 * stored rows of plan 43's optional sources to leave out: people known only from them are not scored, and their
 * messages and ties are left out. Orbit offers none of them, so every history is what it was before plan 43.
 */
export async function loadHistories(
  db: Db,
  userId: string,
  now: Date,
  personIds?: string[],
  src: SourcesInUse = NO_SOURCES,
  /** false: the neighbours' previous scores are not read (the switch job's first pass, plan 43 §3.2) */
  structural = true,
): Promise<{
  people: Person[];
  histories: Map<string, TieHistory>;
  relationship: Map<string, string | null>;
  /** where each person has worked (their affiliations and current employer), for the coworker test */
  stints: Map<string, WorkStint[]>;
  /** where the student has worked: the self person's affiliations and users.current_org */
  studentJobs: WorkStint[];
  /** when a connection request went out through Orbit, for the contact state */
  requested: Map<string, string>;
}> {
  const people = (
    await db.query<Record<string, unknown>>(
      `select ${PERSON_COLUMNS} from orbit.people p
        where p.user_id = $1::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
          and ($2::uuid[] is null or p.id = any($2::uuid[]))
          and orbit.person_in_use(p.sources, p.source_account, $3::text[])`,
      [userId, personIds ?? null, src.hidden],
    )
  ).map((r) => ({ row: r, person: toPerson(r) }));
  const ids = people.map((p) => p.person.id);
  const histories = new Map<string, TieHistory>();
  const relationship = new Map<string, string | null>();
  const stints = new Map<string, WorkStint[]>();
  if (!ids.length)
    return { people: [], histories, relationship, stints, studentJobs: [], requested: new Map() };

  const [user] = await db.sql<{
    school: string | null;
    current_city: string | null;
    current_org: string | null;
    tone: boolean | null;
  }>`
    select school, current_city, current_org, (settings ->> 'read_reply_tone')::boolean as tone
      from orbit.users where id = ${userId}::uuid`;
  // the student can turn the tone of replies off (plan 27): then f16 stays 0
  const readTone = user?.tone !== false;
  const affRows = await db.sql<Record<string, unknown>>`
    select a.*, p.is_self from orbit.affiliations a join orbit.people p on p.id = a.person_id
     where a.user_id = ${userId}::uuid and (p.is_self or a.person_id = any(${ids}::uuid[]))`;
  const affs = new Map<string, Affiliation[]>();
  const userEmployers: { name: string; startDate?: string; endDate?: string }[] = [];
  const selfJobs: Parameters<typeof studentStints>[0] = [];
  for (const a of affRows) {
    const aff = affiliationFromRow({
      ...a,
      start_date: day(a.start_date),
      end_date: day(a.end_date),
    } as unknown as Row.Affiliations);
    if (a.is_self) {
      if (aff.kind === 'employment' && aff.nameRaw)
        userEmployers.push({ name: aff.nameRaw, startDate: aff.startDate, endDate: aff.endDate });
      if (aff.kind === 'employment' && (aff.nameRaw || aff.organizationId))
        selfJobs.push({
          name: aff.nameRaw,
          orgId: aff.organizationId,
          startDate: aff.startDate,
          endDate: aff.endDate,
          current: aff.isCurrent,
        });
      continue;
    }
    const arr = affs.get(aff.personId) ?? [];
    arr.push(aff);
    affs.set(aff.personId, arr);
  }

  const msgs = await db.sql<MsgRow>`
    select m.from_person_id, m.to_person_ids, m.direction, m.sent_at, m.provider, m.thread_id,
           m.is_automated or m.list_unsubscribe as automated, m.from_addr, t.participant_count,
           m.extraction -> 'rapport' as rapport
      from orbit.messages m join orbit.threads t on t.id = m.thread_id
     where m.user_id = ${userId}::uuid and m.provider <> all(${src.excluded.providers}::text[])
       and ((m.direction = 'in' and m.from_person_id = any(${ids}::uuid[]))
         or (m.direction = 'out' and m.to_person_ids && ${ids}::uuid[]))`;
  const msgsBy = new Map<string, MsgRow[]>();
  const push = <T>(map: Map<string, T[]>, k: string, v: T) => {
    const arr = map.get(k) ?? [];
    arr.push(v);
    map.set(k, arr);
  };
  const idSet = new Set(ids);
  for (const m of msgs) {
    if (m.direction === 'in' && m.from_person_id) push(msgsBy, m.from_person_id, m);
    else for (const p of m.to_person_ids ?? []) if (idSet.has(p)) push(msgsBy, p, m);
  }

  const events = await db.sql<{
    start_at: unknown;
    attendees: { responseStatus?: string | null; self?: boolean }[];
    attendee_person_ids: string[];
  }>`
    select start_at, attendees, attendee_person_ids from orbit.calendar_events
     where user_id = ${userId}::uuid and status is distinct from 'cancelled' and start_at <= ${now}::timestamptz
       and attendee_person_ids && ${ids}::uuid[]`;
  const meetingsBy = new Map<string, TieHistory['meetings']>();
  for (const e of events) {
    const going = (e.attendees ?? []).filter((a) => a.responseStatus !== 'declined').length;
    const attendees = Math.max(2, going || e.attendee_person_ids.length + 1);
    // a meeting the student declined still counts for the score as before; it is not one they talked in
    const declined = (e.attendees ?? []).some((a) => a.self && a.responseStatus === 'declined');
    for (const p of e.attendee_person_ids)
      if (idSet.has(p))
        push(meetingsBy, p, { at: iso(e.start_at)!, attendees, ...(declined ? { declined } : {}) });
  }

  const intros = await db.sql<{ a_person_id: string; b_person_id: string; introducer: string | null }>`
    select a_person_id, b_person_id, evidence ->> 'introducerId' as introducer from orbit.ties
     where user_id = ${userId}::uuid and kind = 'introduced_by'
       and (a_person_id = any(${ids}::uuid[]) or b_person_id = any(${ids}::uuid[]))
       and not exists (select 1 from orbit.people q where q.id in (a_person_id, b_person_id)
                        and not orbit.person_in_use(q.sources, q.source_account, ${src.hidden}::text[]))`;
  const introsBy = new Map<string, TieHistory['introRole'][]>();
  for (const t of intros)
    for (const p of [t.a_person_id, t.b_person_id])
      if (idSet.has(p)) push(introsBy, p, t.introducer === p ? 'they_introduced_you' : 'introduced_to_you');

  const connected = new Map(
    (
      await db.sql<{ person_id: string; at: unknown }>`
        select person_id, min(created_at) as at from orbit.person_identities
         where user_id = ${userId}::uuid and kind = 'linkedin_member' and source = 'linkedin_relation'
           and person_id = any(${ids}::uuid[])
         group by person_id`
    ).map((r) => [r.person_id, iso(r.at)!]),
  );

  // a request kept under a record since folded into another is that person's
  const requested = new Map(
    (
      await db.sql<{ person_id: string; at: unknown }>`
        select coalesce(p.merged_into, p.id) as person_id, max(coalesce(lc.sent_at, lc.created_at)) as at
          from orbit.linkedin_connects lc join orbit.people p on p.id = lc.person_id
         where lc.user_id = ${userId}::uuid and lc.status in ('sending', 'sent', 'unconfirmed')
           and coalesce(p.merged_into, p.id) = any(${ids}::uuid[])
         group by 1`
    ).map((r) => [r.person_id, iso(r.at)!]),
  );

  const notes = await db.sql<{ person_ids: string[]; warmth: string | null }>`
    select person_ids, extraction ->> 'warmth' as warmth from orbit.notes
     where user_id = ${userId}::uuid and person_ids && ${ids}::uuid[] and extraction ? 'warmth'`;
  const warmthBy = new Map<string, number[]>();
  for (const n of notes)
    for (const p of n.person_ids)
      if (idSet.has(p)) push(warmthBy, p, warmthValue(n.warmth as 'warm' | 'neutral' | 'cool' | undefined));

  // structural: the previous run's scores of contacts P knows (routable kinds only)
  const routable = [...ROUTABLE_TIE_KINDS];
  const mutualRows = await db.sql<{
    person: string;
    other: string;
    score: number | null;
    name: string | null;
  }>`
    select x.person, x.other, s.score, o.display_name as name
      from (select a_person_id as person, b_person_id as other from orbit.ties
             where user_id = ${userId}::uuid and kind = any(${routable}::text[]) and a_person_id = any(${ids}::uuid[])
               and kind <> all(${src.excluded.tieKinds}::text[])
            union
            select b_person_id, a_person_id from orbit.ties
             where user_id = ${userId}::uuid and kind = any(${routable}::text[]) and b_person_id = any(${ids}::uuid[])
               and kind <> all(${src.excluded.tieKinds}::text[])) x
      join orbit.people o on o.id = x.other and o.merged_into is null and o.deleted_at is null
       and orbit.person_in_use(o.sources, o.source_account, ${src.hidden}::text[])
      left join orbit.tie_scores s on s.user_id = ${userId}::uuid and s.person_id = x.other`;
  const mutualBy = new Map<string, { score: number; name: string }[]>();
  for (const m of mutualRows)
    if (structural && m.score != null)
      push(mutualBy, m.person, { score: Number(m.score), name: m.name ?? '' });

  const labels = new Map(
    (
      await db.sql<{ person_id: string; closeness: number; updated_at: unknown }>`
        select person_id, closeness, updated_at from orbit.tie_labels
         where user_id = ${userId}::uuid and person_id = any(${ids}::uuid[])`
    ).map((l) => [l.person_id, { closeness: Number(l.closeness), at: iso(l.updated_at)! }]),
  );

  for (const { row, person } of people) {
    relationship.set(person.id, (row.relationship_type as string | null) ?? null);
    stints.set(
      person.id,
      contactStints(affs.get(person.id) ?? [], {
        org: person.currentOrganizationRaw,
        orgId: person.currentOrganizationId,
      }),
    );
    const messages = toTieMessages(msgsBy.get(person.id) ?? []);
    const intro = introsBy.get(person.id) ?? [];
    const mutual = mutualBy.get(person.id) ?? [];
    // f13 is the student's notes only; their replies' tone is f16, read the same way as in the browser
    const warmth = warmthBy.get(person.id) ?? [];
    // replies' tone is read from mail and LinkedIn only: chat is personal and never classified (plan 43 §3.9)
    const toned = (msgsBy.get(person.id) ?? []).filter(
      (m) => m.provider === 'gmail' || m.provider === 'linkedin',
    );
    const rapport = readTone
      ? gatherRapport(
          toned.map((m) => ({
            at: iso(m.sent_at)!,
            inbound: m.direction === 'in',
            automated: !!m.automated,
            participants: Math.max(2, Number(m.participant_count ?? 1) + 1),
            channel: m.provider === 'linkedin' ? ('linkedin' as const) : ('email' as const),
            reading: m.rapport,
            fromEmail: m.from_addr ?? undefined,
          })),
        )
      : [];
    histories.set(person.id, {
      name: person.firstName || undefined,
      messages,
      meetings: meetingsBy.get(person.id) ?? [],
      intros: intro.length,
      introRole: intro.includes('they_introduced_you') ? 'they_introduced_you' : intro[0],
      shared: sharedContext({
        person,
        user: { school: user?.school ?? undefined, currentCity: user?.current_city ?? undefined },
        userEmployers,
        affiliations: affs.get(person.id) ?? [],
      }),
      linkedinConnected: connected.has(person.id),
      connectedAt: connected.get(person.id),
      noteWarmth: warmth,
      mutualScores: mutual.map((m) => m.score),
      mutualNames: mutual.map((m) => m.name),
      label: labels.get(person.id),
      ...(rapport.length ? { rapport } : {}),
    });
  }
  // the student's own current employer as their profile states it, unless an affiliation already names it
  const studentJobs = studentStints(
    user?.current_org &&
      !selfJobs.some((j) => j.name.trim().toLowerCase() === user.current_org!.trim().toLowerCase())
      ? [...selfJobs, { name: user.current_org, current: true }]
      : selfJobs,
  );
  return { people: people.map((p) => p.person), histories, relationship, stints, studentJobs, requested };
}

/** Messages of one person as TieMessages, with the reply latency read within each thread. */
export function toTieMessages(rows: MsgRow[]): TieMessage[] {
  const out: TieMessage[] = rows
    .filter((m) => !NOT_READ.has(m.provider))
    .map((m) => ({
      at: iso(m.sent_at)!,
      direction: m.direction,
      channel: channelOf(m),
      threadParticipants: Math.max(2, Number(m.participant_count ?? 1) + 1),
      threadId: m.thread_id,
      automated: !!m.automated || (m.direction === 'in' && !!m.from_addr && isAtsSender(m.from_addr)),
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const lastOut = new Map<string, number>();
  const prevDir = new Map<string, 'in' | 'out'>();
  for (const m of out) {
    const t = new Date(m.at).getTime();
    if (m.direction === 'in' && !m.automated && prevDir.get(m.threadId) === 'out') {
      const hrs = (t - lastOut.get(m.threadId)!) / HOUR;
      if (hrs >= 0) (m as TieMessage).isReplyLatencyHours = hrs;
    }
    if (m.direction === 'out') lastOut.set(m.threadId, t);
    prevDir.set(m.threadId, m.direction);
  }
  return out;
}

/**
 * Scores the given people (or everyone). `fit` also refits the user's calibration from their labels first (score.user).
 */
export async function scorePeople(
  db: Db,
  userId: string,
  opts: {
    now: Date;
    personIds?: string[];
    fit?: boolean;
    sources?: SourcesInUse;
    /** false: score without the neighbours' previous scores (the switch job's first pass) */
    structural?: boolean;
  },
): Promise<ScoreRunResult> {
  const { now } = opts;
  const src = opts.sources ?? NO_SOURCES;
  const [u] = await db.sql<{ settings: Record<string, unknown> | null }>`
    select settings from orbit.users where id = ${userId}::uuid`;
  let calibration = readCalibration(u?.settings ?? {});
  const { people, histories, relationship, stints, studentJobs, requested } = await loadHistories(
    db,
    userId,
    now,
    opts.personIds,
    src,
    opts.structural ?? true,
  );
  // the warm-connector pool entry of each person, from the same history (paths/connectors.ts)
  const pitchers = await pitcherIds(
    db,
    userId,
    people.map((p) => p.id),
  );
  const connectors = new Map(
    connectorRows(people, histories, stints, studentJobs, pitchers, now).map((c) => [c.id, c]),
  );

  if (opts.fit) {
    const labelled = [...histories.entries()].filter(([, h]) => h.label);
    if (labelled.length >= CALIBRATION_MIN_LABELS) {
      const fitted = fitCalibration(
        labelled.map(([, h]) => ({
          z: scoreTie({ ...h, label: undefined }, now).z,
          closeness: h.label!.closeness,
        })),
      );
      if (fitted) {
        calibration = fitted;
        await db.sql`
          update orbit.users set settings = settings || jsonb_build_object('tie_calibration',
            ${{ a: fitted.a, c: fitted.c, n: labelled.length, fittedAt: now.toISOString() }}::jsonb)
           where id = ${userId}::uuid`;
      }
    }
  }

  const rows = people.map((p) => {
    const h = histories.get(p.id)!;
    const tie = scoreTie(h, now, TIE_WEIGHTS, calibration);
    const score = FLOOR_TYPES.has(relationship.get(p.id) ?? '') ? Math.max(80, tie.score) : tie.score;
    const share = shareScore(h, now, TIE_WEIGHTS, calibration);
    const exists = !tie.facts.never || h.linkedinConnected || h.intros > 0;
    const contact = contactFactOf(h, now, {
      requestedAt: requested.get(p.id),
      close: FLOOR_TYPES.has(relationship.get(p.id) ?? ''),
    });
    const lastAt = [
      ...h.messages.filter((m) => !m.automated && m.threadParticipants <= 9).map((m) => m.at),
      ...h.meetings.map((m) => m.at),
    ]
      .sort()
      .pop();
    return {
      id: p.id,
      score,
      share,
      band: tieBand(score),
      features: tie.features,
      contributions: tie.contributions,
      explanation: tie.explanation,
      model: tie.modelVersion,
      strength: exists ? score / 100 : 0,
      last: lastAt ?? null,
      contact: contact.state,
      contactAt: contact.lastAt ?? null,
      contactVia: contact.via ?? null,
      hiddenLast: null as string | null,
      connector_reason: connectors.get(p.id)?.reason ?? null,
      connector_strength: connectors.get(p.id)?.strength ?? null,
      connector_at: connectors.get(p.id)?.at ?? null,
    };
  });
  // plan 43 §3.2: a last contact that came from a source now out of use goes with it (the person's newest contact in
  // use, or none), also when the owner stops offering it. Before plan 43 no row has such a provider: nothing moves.
  if (src.hidden.length && rows.length) {
    const ids = rows.map((r) => r.id);
    const hiddenLast = new Map(
      (
        await db.sql<{ person_id: string; at: unknown }>`
          select x.person_id, max(x.at) as at from (
            select m.from_person_id as person_id, m.sent_at as at from orbit.messages m
             where m.user_id = ${userId}::uuid and m.provider = any(${src.hidden}::text[])
               and m.from_person_id = any(${ids}::uuid[])
            union all
            select unnest(m.to_person_ids), m.sent_at from orbit.messages m
             where m.user_id = ${userId}::uuid and m.provider = any(${src.hidden}::text[])
               and m.to_person_ids && ${ids}::uuid[]
            union all
            select d.person_id, (d.day + 1)::timestamptz from orbit.text_days d
             where d.user_id = ${userId}::uuid and 'imessage' = any(${src.hidden}::text[])
               and d.person_id = any(${ids}::uuid[])) x
           group by x.person_id`
      ).map((r) => [r.person_id, iso(r.at)!]),
    );
    for (const r of rows) r.hiddenLast = hiddenLast.get(r.id) ?? null;
  }
  for (const part of chunks(rows, 500)) {
    const json = JSON.stringify(part);
    await db.sql`
      insert into orbit.tie_scores (user_id, person_id, score, share_score, band, features, contributions,
                                    explanation, model_version, contact_state, last_contact_at, contact_via,
                                    computed_at)
      select ${userId}::uuid, (r ->> 'id')::uuid, (r ->> 'score')::smallint, (r ->> 'share')::smallint, r ->> 'band',
             r -> 'features', r -> 'contributions', array(select jsonb_array_elements_text(r -> 'explanation')),
             r ->> 'model', r ->> 'contact', (r ->> 'contactAt')::timestamptz, r ->> 'contactVia',
             ${now}::timestamptz
        from jsonb_array_elements(${json}::jsonb) r
      on conflict (user_id, person_id) do update set
        score = excluded.score, share_score = excluded.share_score, band = excluded.band, features = excluded.features,
        contributions = excluded.contributions, explanation = excluded.explanation,
        model_version = excluded.model_version, contact_state = excluded.contact_state,
        last_contact_at = excluded.last_contact_at, contact_via = excluded.contact_via,
        computed_at = excluded.computed_at
      where (orbit.tie_scores.score, orbit.tie_scores.share_score, orbit.tie_scores.band, orbit.tie_scores.features,
             orbit.tie_scores.contributions, orbit.tie_scores.explanation, orbit.tie_scores.model_version,
             orbit.tie_scores.contact_state, orbit.tie_scores.last_contact_at, orbit.tie_scores.contact_via)
            is distinct from (excluded.score, excluded.share_score, excluded.band, excluded.features,
                              excluded.contributions, excluded.explanation, excluded.model_version,
                              excluded.contact_state, excluded.last_contact_at, excluded.contact_via)`;
    // scored_at marks the run for delta scoring (plan 35 B1); on its own it does not bump updated_at (B2's trigger),
    // so a person whose strength did not move is not sent to the browser again
    await db.sql`
      update orbit.people p set strength = (r ->> 'strength')::real,
             last_interaction_at = case
               when r ->> 'last' is not null then (r ->> 'last')::timestamptz
               when r ->> 'hiddenLast' is not null
                    and p.last_interaction_at <= (r ->> 'hiddenLast')::timestamptz + interval '1 day' then null
               else p.last_interaction_at end,
             connector_reason = r ->> 'connector_reason',
             connector_strength = (r ->> 'connector_strength')::real,
             connector_at = (r ->> 'connector_at')::timestamptz,
             scored_at = now()
        from jsonb_array_elements(${json}::jsonb) r
       where p.id = (r ->> 'id')::uuid and p.user_id = ${userId}::uuid`;
  }
  return { scored: rows.length, calibration };
}

/** Scores older than this are rebuilt for everyone (plan 35 B1): recency decay and neighbours' scores move them. */
export const FULL_RESCORE_DAYS = 7;

/**
 * Whether tonight's run rescores everyone: someone's last score is a week old (delta runs leave unchanged people at
 * their old scored_at, so this comes round weekly), or someone who is scored has no contact state yet (plan 48: once,
 * the night after the column came). People known only from a source out of use (`hidden`) are not scored, so they do
 * not count.
 */
export async function fullRescoreDue(
  db: Db,
  userId: string,
  hidden: string[] = NO_SOURCES.hidden,
): Promise<boolean> {
  // the database's clock, as scored_at is
  const [r] = await db.sql<{ due: boolean | null }>`
    select min(scored_at) < now() - make_interval(days => ${FULL_RESCORE_DAYS}) as due from orbit.people
     where user_id = ${userId}::uuid and not is_self and deleted_at is null and merged_into is null`;
  if (r?.due === true) return true;
  const [blank] = await db.sql`
    select 1 as one from orbit.tie_scores s join orbit.people p on p.id = s.person_id
     where s.user_id = ${userId}::uuid and s.contact_state is null
       and not p.is_self and p.deleted_at is null and p.merged_into is null
       and orbit.person_in_use(p.sources, p.source_account, ${hidden}::text[])
     limit 1`;
  return !!blank;
}

/**
 * The people whose score can have moved since their last one (plan 35 B1): never scored, their own row changed, or
 * one of the inputs loadHistories reads is newer than their scored_at: a message from or to them, a meeting they are
 * on (edited, or now in the past), a tie, an affiliation, a label, a note, a LinkedIn identity. Removed ties and the
 * passing of time are left to the weekly full rescore.
 */
export async function changedPeople(db: Db, userId: string): Promise<string[]> {
  const rows = await db.sql<{ id: string }>`
    with live as (
      select id, scored_at, updated_at from orbit.people
       where user_id = ${userId}::uuid and not is_self and deleted_at is null and merged_into is null),
    since as (select coalesce(min(scored_at), '-infinity'::timestamptz) as t from live),
    touched as (
      select m.from_person_id as id, m.updated_at as at from orbit.messages m, since
       where m.user_id = ${userId}::uuid and m.updated_at > since.t and m.from_person_id is not null
      union all
      select unnest(m.to_person_ids), m.updated_at from orbit.messages m, since
       where m.user_id = ${userId}::uuid and m.updated_at > since.t
      union all
      select unnest(e.attendee_person_ids),
             case when e.start_at <= now() then greatest(e.updated_at, e.start_at) else e.updated_at end
        from orbit.calendar_events e, since
       where e.user_id = ${userId}::uuid and (e.updated_at > since.t or e.start_at between since.t and now())
      union all
      select t.a_person_id, t.updated_at from orbit.ties t, since
       where t.user_id = ${userId}::uuid and t.updated_at > since.t
      union all
      select t.b_person_id, t.updated_at from orbit.ties t, since
       where t.user_id = ${userId}::uuid and t.updated_at > since.t
      union all
      select a.person_id, a.updated_at from orbit.affiliations a, since
       where a.user_id = ${userId}::uuid and a.updated_at > since.t
      union all
      select l.person_id, l.updated_at from orbit.tie_labels l, since
       where l.user_id = ${userId}::uuid and l.updated_at > since.t
      union all
      select unnest(n.person_ids), n.updated_at from orbit.notes n, since
       where n.user_id = ${userId}::uuid and n.updated_at > since.t
      union all
      select i.person_id, i.created_at from orbit.person_identities i, since
       where i.user_id = ${userId}::uuid and i.created_at > since.t
      union all
      -- a connection request sent through Orbit: the contact state says so the same night (plan 48)
      select lc.person_id, coalesce(lc.sent_at, lc.created_at) from orbit.linkedin_connects lc, since
       where lc.user_id = ${userId}::uuid and lc.person_id is not null
         and coalesce(lc.sent_at, lc.created_at) > since.t
      -- plan 43: texts a signed-in student's browser sent, and accounts attached to people
      union all
      select d.person_id, d.updated_at from orbit.text_days d, since
       where d.user_id = ${userId}::uuid and d.updated_at > since.t
      union all
      select l.person_id, l.updated_at from orbit.social_links l, since
       where l.user_id = ${userId}::uuid and l.updated_at > since.t)
    select l.id from live l
     where l.scored_at is null or l.updated_at > l.scored_at
        or exists (select 1 from touched x where x.id = l.id and x.at > l.scored_at)
     order by l.id`;
  return rows.map((r) => r.id);
}
