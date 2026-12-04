/**
 * orbit.ties from the stored mail, meetings and affiliations (§2.3), with core `inferTies` doing the inference.
 *
 *   refreshTies(db, user, now)                 every kind Orbit infers itself, for the whole network —
 *                                              email_exchange, email_cc, email_cothread, meeting_coattendee,
 *                                              co_tenure, same_school_cohort, same_current_company, same_city —
 *                                              with interaction kinds decayed (w·0.5^(years/2)) and rows whose
 *                                              evidence is gone deleted
 *   refreshTies(db, user, now, {kinds})        the same for some kinds only: the nightly run (score.ties) infers
 *                                              one TIE_GROUPS entry a job, so no isolate holds the whole inference
 *   refreshTies(db, user, now, {personIds})    the incremental pass after new mail or events: the interaction kinds
 *                                              for pairs that include one of these people
 *
 * linkedin_mutual, village_path and introduced_by rows come from elsewhere (mutual search, Village, introduction
 * detection at ingest) and are never touched here. Threads with more than 8 people and events with more than 8
 * attendees carry no tie (core). The stored weight is the decayed w; first/last seen are the evidence's dates.
 */
import { decayedTieWeight, inferTies, type TieKind } from '@orbit/core/graph/ties';
import { affiliationFromRow, type Row } from '@orbit/core/server/mappers';
import { normalizeEmail } from '@orbit/core/text/normalize';
import type { CalendarEvent, EmailMessage, EmailThread, Organization } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { chunks, day, iso, toPerson } from './util.ts';

export const INTERACTION_KINDS: TieKind[] = [
  'email_exchange',
  'email_cc',
  'email_cothread',
  'meeting_coattendee',
];
const AFFILIATION_KINDS = ['co_tenure', 'same_school_cohort', 'same_current_company', 'same_city'];
/** what refreshTies owns; the other kinds are written by their own sources */
export const INFERRED_KINDS = [...INTERACTION_KINDS, ...AFFILIATION_KINDS];
/**
 * The nightly inference, one job per entry (plan 35 B1): each needs its own inputs only (mail and meetings; jobs;
 * schools; cities), and no kind's rows depend on another's, so the union is the whole-network inference.
 */
export const TIE_GROUPS: readonly { name: string; kinds: readonly string[] }[] = [
  { name: 'interaction', kinds: INTERACTION_KINDS },
  { name: 'employment', kinds: ['co_tenure', 'same_current_company'] },
  { name: 'education', kinds: ['same_school_cohort'] },
  { name: 'same_city', kinds: ['same_city'] },
];
/**
 * the columns tie inference reads of a person (core inferTies, inferEdges, sameCityTies): no text it never reads. The
 * headline stands in for a company only when a person has none ("Co-founder at Clean").
 */
const TIE_PERSON_COLUMNS = `p.id, p.user_id, p.is_self, p.display_name, p.first_name, p.last_name, p.name_norm,
  p.primary_email, p.headline, p.title, p.org_id, p.org_raw, p.location, p.school, p.strength, p.hidden_at,
  p.merged_into, p.deleted_at`;

const GROUP_MAX = 8;
/** a city with more of the user's contacts than this says nothing about who knows whom */
export const SAME_CITY_MAX = 60;

export interface TieRow {
  a: string;
  b: string;
  kind: string;
  weight: number;
  confidence: number;
  evidence: Record<string, unknown>;
  firstSeenAt?: string;
  lastSeenAt?: string;
}

/** `same_city` (§2.3): both currently in one normalized city, w 0.05, c 0.1; never routable on its own. */
export function sameCityTies(people: { id: string; location?: string }[]): TieRow[] {
  const byCity = new Map<string, string[]>();
  for (const p of people) {
    const city = (p.location ?? '').toLowerCase().split(',')[0]!.replace(/\s+/g, ' ').trim();
    if (!city || city.length < 2) continue;
    const arr = byCity.get(city) ?? [];
    arr.push(p.id);
    byCity.set(city, arr);
  }
  const out: TieRow[] = [];
  for (const [city, ids] of byCity) {
    // a whole metro of contacts is no evidence of anything: cap the pairs one city can produce
    if (ids.length > SAME_CITY_MAX) continue;
    const sorted = [...ids].sort();
    for (let i = 0; i < sorted.length; i++)
      for (let j = i + 1; j < sorted.length; j++)
        out.push({
          a: sorted[i]!,
          b: sorted[j]!,
          kind: 'same_city',
          weight: 0.05,
          confidence: 0.1,
          evidence: { city, text: 'Live in the same city' },
        });
  }
  return out;
}

export async function refreshTies(
  db: Db,
  userId: string,
  now: Date,
  scope: { personIds?: string[]; kinds?: readonly string[] } = {},
): Promise<{ upserted: number; deleted: number }> {
  const scoped = !!scope.personIds;
  const focus = scope.personIds ?? [];
  if (scoped && !focus.length) return { upserted: 0, deleted: 0 };
  const keep = new Set<string>(
    (scope.kinds ?? (scoped ? INTERACTION_KINDS : INFERRED_KINDS)).filter((k) => INFERRED_KINDS.includes(k)),
  );
  if (!keep.size) return { upserted: 0, deleted: 0 };
  const interactions = INTERACTION_KINDS.some((k) => keep.has(k));
  const employment = keep.has('co_tenure') || keep.has('same_current_company');
  const education = keep.has('same_school_cohort');

  // threads (small ones only) and their messages
  const threadRows = !interactions
    ? []
    : await db.sql<{
        id: string;
        participant_person_ids: string[];
        last_at: unknown;
        first_at: unknown;
      }>`
        select id, participant_person_ids, last_at, first_at from orbit.threads
         where user_id = ${userId}::uuid and cardinality(participant_person_ids) between 2 and ${GROUP_MAX}::int
           and (not ${scoped}::boolean or participant_person_ids && ${focus}::uuid[])`;
  const threads: EmailThread[] = threadRows.map((t) => ({
    id: t.id,
    userId,
    externalThreadId: t.id,
    messageCount: 0,
    participantEmails: [],
    participantPersonIds: t.participant_person_ids,
    isNetworking: false,
    lastMessageAt: iso(t.last_at) ?? undefined,
    firstMessageAt: iso(t.first_at) ?? undefined,
  }));
  const threadIds = threads.map((t) => t.id);
  const msgRows = threadIds.length
    ? await db.sql<{
        id: string;
        thread_id: string;
        direction: string;
        from_person_id: string | null;
        from_addr: string | null;
        to_addrs: string[];
        cc_addrs: string[];
        sent_at: unknown;
        is_automated: boolean;
      }>`
        select id, thread_id, direction, from_person_id, from_addr, to_addrs, cc_addrs, sent_at,
               is_automated or list_unsubscribe as is_automated
          from orbit.messages where user_id = ${userId}::uuid and thread_id = any(${threadIds}::uuid[])`
    : [];
  const messages: EmailMessage[] = msgRows.map((m) => ({
    id: m.id,
    userId,
    threadId: m.thread_id,
    externalMessageId: m.id,
    direction: m.direction === 'out' ? 'outbound' : 'inbound',
    fromEmail: m.from_addr ?? '',
    fromPersonId: m.from_person_id ?? undefined,
    toEmails: m.to_addrs ?? [],
    ccEmails: m.cc_addrs ?? [],
    sentAt: iso(m.sent_at)!,
    bodyText: '',
    headers: {},
    isAutomated: m.is_automated,
  }));

  // meetings in the past (a future invite is not yet a meeting)
  const eventRows = !interactions
    ? []
    : await db.sql<{
        id: string;
        start_at: unknown;
        end_at: unknown;
        status: string | null;
        attendees: { email?: string; responseStatus?: string; self?: boolean }[];
        attendee_person_ids: string[];
      }>`
        select id, start_at, end_at, status, attendees, attendee_person_ids from orbit.calendar_events
         where user_id = ${userId}::uuid and start_at <= ${now}::timestamptz
           and cardinality(attendee_person_ids) >= 2 and attendee_count <= ${GROUP_MAX}::int
           and (not ${scoped}::boolean or attendee_person_ids && ${focus}::uuid[])`;
  const events: CalendarEvent[] = eventRows.map((e) => ({
    id: e.id,
    userId,
    externalEventId: e.id,
    startAt: iso(e.start_at)!,
    endAt: iso(e.end_at) ?? iso(e.start_at)!,
    status: (e.status === 'cancelled' ? 'cancelled' : e.status === 'tentative' ? 'tentative' : 'confirmed') as
      | 'cancelled'
      | 'tentative'
      | 'confirmed',
    attendees: (e.attendees ?? []).map((a) => ({
      email: a.email ?? '',
      responseStatus: a.responseStatus,
      self: a.self,
    })),
    attendeePersonIds: e.attendee_person_ids,
  }));

  // people. A whole-network run reads everyone: inferTies needs the address book to read who wrote to whom. A run for
  // some people that infers the interaction kinds only (score.person, one job per new message or reply) reads the
  // people its threads and meetings can touch: those people, everyone on the threads and events read above, and the
  // owners of the addresses in them. Loading all 7,700 people and every address for one person's rescoring was most of
  // the job. The order is the same either way, so core meets them as the whole inference does.
  const narrow = scoped && !employment && !education && !keep.has('same_city');
  const near = new Set<string>(focus);
  const addrs = new Set<string>();
  if (narrow) {
    for (const t of threadRows) for (const id of t.participant_person_ids ?? []) near.add(id);
    for (const e of eventRows) {
      for (const id of e.attendee_person_ids ?? []) near.add(id);
      for (const a of e.attendees ?? []) if (a.email) addrs.add(normalizeEmail(a.email));
    }
    for (const m of msgRows) {
      if (m.from_person_id) near.add(m.from_person_id);
      for (const a of [m.from_addr, ...(m.to_addrs ?? []), ...(m.cc_addrs ?? [])])
        if (a) addrs.add(normalizeEmail(a));
    }
  }
  // people.primary_email is not always stored normalized (a send or a found address writes it as typed), so it is
  // normalized here the way core does: lower case, and Gmail's dots and plus tags dropped
  const rows = await db.query<Record<string, unknown>>(
    `select ${TIE_PERSON_COLUMNS} from orbit.people p
      where p.user_id = $1::uuid and p.deleted_at is null and p.merged_into is null and not p.is_self
        and (not $2::boolean or p.id = any($3::uuid[])
          or exists (select 1 from orbit.person_identities pi
                      where pi.user_id = $1::uuid and pi.person_id = p.id and pi.kind = 'email'
                        and pi.value_norm = any($4::text[]))
          or (p.primary_email is not null and
              case when lower(trim(p.primary_email)) ~ '@(gmail|googlemail)\\.com$'
                   then replace(split_part(split_part(lower(trim(p.primary_email)), '@', 1), '+', 1), '.', '')
                        || '@gmail.com'
                   else lower(trim(p.primary_email)) end = any($4::text[])))
      order by p.id`,
    [userId, narrow, [...near], [...addrs]],
  );
  const loaded = rows.map((r) => r.id as string);
  const idRows = !interactions
    ? []
    : await db.sql<{ person_id: string; kind: string; value_norm: string }>`
        select pi.person_id, pi.kind, pi.value_norm from orbit.person_identities pi
          join orbit.people p on p.id = pi.person_id
         where pi.user_id = ${userId}::uuid and pi.kind = 'email' and not p.is_self
           and (not ${narrow}::boolean or pi.person_id = any(${narrow ? loaded : []}::uuid[]))`;
  const idsBy = new Map<string, { kind: string; value_norm: string }[]>();
  for (const r of idRows) {
    const arr = idsBy.get(r.person_id) ?? [];
    arr.push(r);
    idsBy.set(r.person_id, arr);
  }
  const people = rows.map((r) => toPerson(r, idsBy.get(r.id as string)));

  // affiliations and organizations (the affiliation kinds only): jobs for co_tenure and same_current_company,
  // schools for same_school_cohort. Every row is read in a fixed order either way, and the kind this run does not
  // infer is kept with its name blanked (core groups nothing without a name): core then meets each person in the same
  // order as the whole inference does, so a tie's evidence lists people in the same order and an unchanged tie is
  // not rewritten
  const affKinds = [...(employment ? ['employment'] : []), ...(education ? ['education'] : [])];
  const affiliations = !affKinds.length
    ? []
    : (
        await db.sql<Record<string, unknown>>`
          select a.* from orbit.affiliations a join orbit.people p on p.id = a.person_id
           where a.user_id = ${userId}::uuid and p.merged_into is null and p.deleted_at is null and not p.is_self
           order by a.id`
      ).map((a) => {
        const aff = affiliationFromRow({
          ...a,
          start_date: day(a.start_date),
          end_date: day(a.end_date),
        } as unknown as Row.Affiliations);
        return affKinds.includes(aff.kind) ? aff : { ...aff, nameRaw: '', organizationId: undefined };
      });
  const organizations = new Map<string, Organization>();
  if (affKinds.length)
    for (const o of await db.sql<{
      id: string;
      name: string;
      name_norm: string;
      domains: string[];
      size_bucket: string | null;
    }>`
      select id, name, name_norm, domains, size_bucket from orbit.organizations where user_id = ${userId}::uuid`)
      organizations.set(o.id, {
        id: o.id,
        name: o.name,
        nameNormalized: o.name_norm,
        domains: o.domains,
        sizeBucket: o.size_bucket ?? undefined,
      });

  const inFocus = (t: { a: string; b: string }) => !scoped || focus.includes(t.a) || focus.includes(t.b);
  const out: TieRow[] = [];
  if (interactions || affKinds.length) {
    // a person's current company and school stand in for affiliations in core (virtual rows): left out when this
    // run does not infer those kinds, which only spares the work, since no kind's rows depend on another's
    const forEdges = people.map((p) =>
      employment && education
        ? p
        : {
            ...p,
            ...(employment
              ? {}
              : { currentOrganizationRaw: undefined, currentOrganizationId: undefined, headline: undefined }),
            ...(education ? {} : { school: undefined }),
          },
    );
    const inferred = inferTies({
      userId,
      people: forEdges,
      affiliations,
      organizations,
      threads,
      events,
      messages,
      now,
    });
    for (const t of inferred) {
      if (!keep.has(t.kind) || !inFocus({ a: t.aId, b: t.bId })) continue;
      out.push({
        a: t.aId,
        b: t.bId,
        kind: t.kind,
        weight: decayedTieWeight(t, now),
        confidence: t.confidence,
        evidence: { ...t.evidence, source: 'orbit' },
        firstSeenAt: t.firstSeenAt,
        lastSeenAt: t.lastSeenAt,
      });
    }
  }
  if (keep.has('same_city')) out.push(...sameCityTies(people.filter((p) => !p.hiddenAt)).filter(inFocus));

  for (const part of chunks(out, 500)) await upsertTies(db, userId, part, now);
  const upserted = out.length;
  // evidence that no longer exists (a deleted message, a declined meeting, a job change) loses its row
  const kinds = [...keep];
  const live = out.map((t) => `${t.a}|${t.b}|${t.kind}`);
  const gone = await db.sql<{ id: string }>`
    delete from orbit.ties t
     where t.user_id = ${userId}::uuid and t.kind = any(${kinds}::text[])
       and (not ${scoped}::boolean or t.a_person_id = any(${focus}::uuid[]) or t.b_person_id = any(${focus}::uuid[]))
       and not (t.a_person_id::text || '|' || t.b_person_id::text || '|' || t.kind = any(${live}::text[]))
    returning t.id`;
  return { upserted, deleted: gone.length };
}

/**
 * Many (pair, kind) rows in one statement; see upsertTie. A row that comes without a last-seen date (the affiliation
 * kinds and same_city: their evidence has no date) keeps the one it has: defaulting it to `now` made every such tie
 * differ on every run, so a score run rewrote 20,505 of 20,907 ties, every browser pulled them again, and delta
 * scoring (changedPeople reads ties.updated_at) rescored everyone. Only a new row takes `now`.
 */
export async function upsertTies(db: Db, userId: string, rows: TieRow[], now: Date): Promise<void> {
  const payload = rows
    .map((t) => {
      const [a, b] = t.a < t.b ? [t.a, t.b] : [t.b, t.a];
      return {
        a,
        b,
        kind: t.kind,
        w: Math.min(1, Math.max(0, t.weight)),
        c: Math.min(1, Math.max(0, t.confidence)),
        evidence: t.evidence,
        first: t.firstSeenAt ?? null,
        last: t.lastSeenAt ?? null,
      };
    })
    .filter((r) => r.a !== r.b);
  if (!payload.length) return;
  await db.sql`
    insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, first_seen_at,
                            last_seen_at)
    select ${userId}::uuid, (r ->> 'a')::uuid, (r ->> 'b')::uuid, r ->> 'kind', (r ->> 'w')::real, (r ->> 'c')::real,
           r -> 'evidence', coalesce((r ->> 'first')::timestamptz, ${now}::timestamptz),
           coalesce((r ->> 'last')::timestamptz, t.last_seen_at, ${now}::timestamptz)
      from jsonb_array_elements(${JSON.stringify(payload)}::jsonb) r
      left join orbit.ties t
        on t.user_id = ${userId}::uuid and t.a_person_id = (r ->> 'a')::uuid and t.b_person_id = (r ->> 'b')::uuid
       and t.kind = r ->> 'kind'
    on conflict (user_id, a_person_id, b_person_id, kind) do update set
      weight = excluded.weight, confidence = excluded.confidence, evidence = excluded.evidence,
      first_seen_at = least(orbit.ties.first_seen_at, excluded.first_seen_at),
      last_seen_at = excluded.last_seen_at
    where orbit.ties.weight is distinct from excluded.weight
       or orbit.ties.confidence is distinct from excluded.confidence
       or orbit.ties.evidence is distinct from excluded.evidence
       or orbit.ties.last_seen_at is distinct from excluded.last_seen_at`;
}

/**
 * One (pair, kind) row; a < b is enforced here. Unchanged rows are left alone so pulls stay small: a row without a
 * last-seen date keeps the stored one (see upsertTies).
 */
export async function upsertTie(db: Db, userId: string, t: TieRow, now: Date): Promise<void> {
  const [a, b] = t.a < t.b ? [t.a, t.b] : [t.b, t.a];
  if (a === b) return;
  const w = Math.min(1, Math.max(0, t.weight));
  const c = Math.min(1, Math.max(0, t.confidence));
  await db.sql`
    insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, first_seen_at,
                            last_seen_at)
    values (${userId}::uuid, ${a}::uuid, ${b}::uuid, ${t.kind}, ${w}::real, ${c}::real, ${t.evidence}::jsonb,
            coalesce(${t.firstSeenAt ?? null}::timestamptz, ${now}::timestamptz),
            coalesce(${t.lastSeenAt ?? null}::timestamptz,
                     (select x.last_seen_at from orbit.ties x
                       where x.user_id = ${userId}::uuid and x.a_person_id = ${a}::uuid and x.b_person_id = ${b}::uuid
                         and x.kind = ${t.kind}),
                     ${now}::timestamptz))
    on conflict (user_id, a_person_id, b_person_id, kind) do update set
      weight = excluded.weight, confidence = excluded.confidence, evidence = excluded.evidence,
      first_seen_at = least(orbit.ties.first_seen_at, excluded.first_seen_at),
      last_seen_at = excluded.last_seen_at
    where orbit.ties.weight is distinct from excluded.weight
       or orbit.ties.confidence is distinct from excluded.confidence
       or orbit.ties.evidence is distinct from excluded.evidence
       or orbit.ties.last_seen_at is distinct from excluded.last_seen_at`;
}

/** An introduction found in a thread (§2.3 introduced_by: w 0.85, c 0.95), kept until the people are merged. */
export async function upsertIntroTie(
  db: Db,
  userId: string,
  i: { introducerId: string; introducedId: string; threadId: string; messageId: string; at: string },
  now: Date,
): Promise<void> {
  await upsertTie(
    db,
    userId,
    {
      a: i.introducerId,
      b: i.introducedId,
      kind: 'introduced_by',
      weight: 0.85,
      confidence: 0.95,
      evidence: {
        introducerId: i.introducerId,
        threadIds: [i.threadId],
        messageId: i.messageId,
        at: i.at,
        source: 'gmail',
        text: 'Introduced you',
      },
      firstSeenAt: i.at,
      lastSeenAt: i.at,
    },
    now,
  );
}
