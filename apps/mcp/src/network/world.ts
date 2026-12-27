/**
 * The student's network, as the app's own search sees it: the rows /sync/pull sends a browser, kept in memory for a few
 * minutes and topped up with what changed since, then read by the same search engine (@orbit/core/search). A copy is
 * dropped after a quarter of an hour unused, or when many students are here at once.
 */
import {
  type Affiliation,
  CONTACT_STATES,
  type ContactFact,
  type ContactState,
  type ContactView,
  contactViewOf,
  keptOutOfSuggestions,
  type Person,
  shareContact,
} from '@orbit/core';
import {
  buildFactsIndex,
  buildPersonDoc,
  buildPlaceIndex,
  buildSchoolIndex,
  type Channel,
  type CompanyFact,
  type DocProfile,
  type FacetAssertion,
  type FactsIndex,
  type PersonDoc,
  type RelInfo,
  type SearchContext,
} from '@orbit/core/search';
import { PLACES_DATA } from '@orbit/core/search-places';
import { loadCompanyFacts } from '../../../../supabase/functions/_shared/search/companyFacts.ts';
import { sourcesFor } from '../../../../supabase/functions/_shared/sources/states.ts';
import { decodeCursor, pull } from '../../../../supabase/functions/orbit-api/sync.ts';
import { PULL_BY_NAME, type PullTable } from '../../../../supabase/functions/orbit-api/tables.ts';
import SCHOOLS from '../../../web/src/data/schools.json' with { type: 'json' };
import type { Db } from '../db.ts';

type Row = Record<string, unknown>;

const DAY = 86_400_000;
const IDLE_MS = 15 * 60_000;
/** Rows kept in memory over all students, at 5 to 10 KB each on a 2 GB server; the ones unused longest go first. */
const MAX_ROWS = 120_000;
const PAGE = 2000;

/** What search reads. Columns no reader here needs are left in the database. */
const TABLES: PullTable[] = [
  ['organizations', ['domains', 'size_bucket']],
  ['people', ['linkedin_activity', 'linkedin_profile', 'connector_reason']],
  ['affiliations', []],
  ['merge_suggestions', []],
  ['tie_scores', []],
  ['chats', []],
].map(([table, omit]) => {
  const t = PULL_BY_NAME.get(table as string)!;
  return { ...t, omit: [...(t.omit ?? []), ...(omit as string[])] };
});

interface Mirror {
  /** the optional sources in use when it was read: a change starts it over */
  sources: string;
  cursor: string;
  rows: Map<string, Map<string, Row>>;
  facets: Map<string, FacetAssertion[]>;
  facetsAt: string | null;
  scans: { kind: string; value: string; at: string }[];
  profiles: Map<string, { at: string; read: DocProfile }>;
  profilesAt: string | null;
  docs: Map<string, { sig: string; doc: PersonDoc }>;
  /** goes up when anything above changed, so what was built from it is built again only then */
  rev: number;
  built?: { rev: number; facts: FactsIndex; school: string | undefined; world: World };
  usedAt: number;
  size: number;
}

export interface World {
  people: Map<string, Person>;
  /** the people a search runs over: not hidden, not a cold pitch */
  docs: PersonDoc[];
  ctx: SearchContext;
  /** pipeline stage by person, for the ones on it */
  stages: Map<string, string>;
  orgName(id: string | undefined): string | undefined;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** A person as the browser holds them (apps/web/src/engine/serverSync.ts fills the same defaults). */
function personOf(r: Row, score: Row | undefined): Person {
  const name = String(r.displayName ?? '');
  const parts = name.trim().split(/\s+/);
  const kept = Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null));
  const n = score && Number(score.score);
  const state = score?.contactState as ContactState | undefined;
  const contact: ContactFact | undefined =
    state && CONTACT_STATES.includes(state)
      ? {
          state,
          ...(text(score!.lastContactAt) ? { lastAt: score!.lastContactAt as string } : {}),
          ...(text(score!.contactVia) ? { via: score!.contactVia as ContactFact['via'] } : {}),
        }
      : undefined;
  return {
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
    nameNormalized: name.toLowerCase(),
    emails: text(r.primaryEmail) ? [r.primaryEmail as string] : [],
    tags: [],
    sources: [],
    relationshipType: 'unknown',
    interactionCount: 0,
    strength: n === undefined ? 0 : n / 100,
    ...kept,
    ...(n === undefined ? {} : { tieScore: n, tieBand: score!.band }),
    ...(contact ? { contact } : {}),
    // LinkedIn's stand-in for a private profile is not a person
    isHuman: !/^linkedin member$/i.test(name.trim()),
  } as unknown as Person;
}

const BAND = (p: Person): RelInfo['band'] => {
  if (p.tieBand) return p.tieBand;
  const s = p.strength ?? 0;
  return s >= 0.8 ? 'close' : s >= 0.6 ? 'strong' : s >= 0.4 ? 'warm' : s >= 0.2 ? 'light' : 'faint';
};

// ---- shared by every student ----------------------------------------------------------------------------------------

let places: ReturnType<typeof buildPlaceIndex> | undefined;
let schools: ReturnType<typeof buildSchoolIndex> | undefined;
/** Built once, in the background when the server starts, so no student waits on it. */
export function warmIndexes() {
  places ??= buildPlaceIndex(PLACES_DATA);
  schools ??= buildSchoolIndex(
    (SCHOOLS as [string, string, string, string, number][]).map(([name, domain, , aliases, kind]) => ({
      name,
      domain,
      aliases: aliases ? aliases.split('|') : [],
      kind: kind as 1 | 2 | 3,
    })),
  );
  return { places, schools };
}

const FACTS_MS = 60 * 60_000;
const factsKept = new WeakMap<Db, { at: number; read: Promise<FactsIndex> }>();
function companyFacts(db: Db, now: number): Promise<FactsIndex> {
  const kept = factsKept.get(db);
  if (kept && now - kept.at < FACTS_MS) return kept.read;
  const read = loadCompanyFacts(db).then(({ facts }) =>
    buildFactsIndex(
      facts.map(
        (f): CompanyFact =>
          f.source === 'linkedin' && f.teamSize !== undefined ? { ...f, sizeFromLinkedIn: true } : { ...f },
      ),
    ),
  );
  factsKept.set(db, { at: now, read });
  // a failed read is tried again by the next search, and this one goes on with the last good one
  return read.catch((e) => {
    factsKept.delete(db);
    if (kept) return kept.read;
    throw e;
  });
}

// ---- one student ------------------------------------------------------------------------------------------------------

const mirrors = new Map<string, Mirror>();
/** The read going on for a student, and the one that starts when it ends. */
const working = new Map<string, { now: Promise<Mirror>; next?: Promise<Mirror> }>();

/** Many calls at once share one read, as long as it began after each of them asked. */
function read(db: Db, userId: string, now: Date): Promise<Mirror> {
  const at = working.get(userId);
  if (at) {
    at.next ??= at.now.catch(() => undefined).then(() => read(db, userId, now));
    return at.next;
  }
  const mine = {
    now: refresh(db, userId, now).finally(() => {
      working.delete(userId);
    }),
  };
  working.set(userId, mine);
  return mine.now;
}

function makeRoom(now: number) {
  for (const [id, m] of mirrors) if (now - m.usedAt > IDLE_MS) mirrors.delete(id);
  let total = 0;
  for (const m of mirrors.values()) total += m.size;
  for (const [id, m] of [...mirrors].sort((a, b) => a[1].usedAt - b[1].usedAt)) {
    if (total <= MAX_ROWS || mirrors.size <= 1) break;
    total -= m.size;
    mirrors.delete(id);
  }
}

/** Test hook, and what a source switched off or an account deleted does. */
export function forgetWorld(userId?: string): void {
  if (userId) mirrors.delete(userId);
  else mirrors.clear();
}

async function refresh(db: Db, userId: string, now: Date): Promise<Mirror> {
  const src = await sourcesFor(db, userId, []);
  const sources = JSON.stringify(src);
  let m = mirrors.get(userId);
  if (!m || m.sources !== sources) {
    m = {
      sources,
      cursor: '',
      rows: new Map(TABLES.map((t) => [t.table, new Map()])),
      facets: new Map(),
      facetsAt: null,
      scans: [],
      profiles: new Map(),
      profilesAt: null,
      docs: new Map(),
      rev: 0,
      usedAt: now.getTime(),
      size: 0,
    };
  }
  const at = m;
  const upTo = new Date(now.getTime() - 2000);
  const rows = async () => {
    for (let page = 0; page < 200; page++) {
      const out = await pull(db, userId, {
        cursor: decodeCursor(at.cursor),
        tables: TABLES,
        limit: PAGE,
        upTo,
        sources: src,
      });
      for (const [table, changed] of Object.entries(out.changes)) {
        const kept = at.rows.get(table)!;
        if (changed.length) at.rev++;
        for (const r of changed) kept.set(String(table === 'tie_scores' ? r.personId : r.id), r);
      }
      for (const [table, gone] of Object.entries(out.deleted))
        for (const id of gone) if (at.rows.get(table)?.delete(id)) at.rev++;
      at.cursor = out.cursor;
      if (!out.hasMore) return;
    }
  };
  const facets = async () => {
    const got = await db.sql<{
      person_id: string;
      kind: FacetAssertion['kind'];
      value: string;
      positive: boolean;
      at: string;
    }>`
      select person_id, kind, value, positive, at::text as at from orbit.facet_assertions
       where user_id = ${userId}::uuid and (${at.facetsAt}::timestamptz is null or at > ${at.facetsAt}::timestamptz)
       order by at`;
    if (got.length) at.rev++;
    for (const f of got) {
      const list = (at.facets.get(f.person_id) ?? []).filter((x) => x.kind !== f.kind || x.value !== f.value);
      list.push({ kind: f.kind, value: f.value, positive: f.positive, at: f.at });
      at.facets.set(f.person_id, list);
      at.facetsAt = f.at;
    }
    const scans = await db.sql<{ kind: string; value: string; at: string }>`
      select kind, value, at::text as at from orbit.facet_scans
       where user_id = ${userId}::uuid and complete and at > ${new Date(now.getTime() - 30 * DAY)}::timestamptz
       order by kind, value, at`;
    if (JSON.stringify(scans) !== JSON.stringify(at.scans)) at.rev++;
    at.scans = scans;
  };
  const profiles = async () => {
    const got = await db.sql<{
      person_id: string;
      about: string | null;
      experience: unknown;
      education: unknown;
      reading: unknown;
      at: string;
    }>`
      select person_id, about, experience, education, reading, updated_at::text as at from orbit.profile_reads
       where user_id = ${userId}::uuid and status = 'ok'
         and (${at.profilesAt}::timestamptz is null or updated_at > ${at.profilesAt}::timestamptz)
       order by updated_at`;
    if (got.length) at.rev++;
    for (const p of got) {
      const read = {
        ...(p.about ? { about: p.about } : {}),
        experience: Array.isArray(p.experience) ? p.experience : [],
        ...(Array.isArray(p.education) && p.education.length ? { education: p.education } : {}),
        ...(p.reading && typeof p.reading === 'object' ? { reading: p.reading } : {}),
      } as DocProfile;
      at.profiles.set(p.person_id, { at: p.at, read });
      at.profilesAt = p.at;
    }
  };
  await Promise.all([rows(), facets(), profiles()]);
  at.usedAt = now.getTime();
  at.size = [...at.rows.values()].reduce((n, r) => n + r.size, 0) + at.facets.size + at.profiles.size;
  mirrors.set(userId, at);
  makeRoom(now.getTime());
  return at;
}

/** The student's network now. */
export async function loadWorld(db: Db, userId: string, now: Date): Promise<World> {
  const [m, facts, [user]] = await Promise.all([
    read(db, userId, now),
    companyFacts(db, now.getTime()),
    db.sql<{ school: string | null }>`select school from orbit.users where id = ${userId}::uuid`,
  ]);
  const school = user?.school ?? undefined;
  const had = m.built;
  // nothing changed since the last call: what was built then still stands, at today's time
  const world =
    had && had.rev === m.rev && had.facts === facts && had.school === school
      ? had.world
      : build(m, facts, school);
  m.built = { rev: m.rev, facts, school, world };
  return { ...world, ctx: { ...world.ctx, now: now.getTime() } };
}

/** Everything a search reads, from the rows in memory. Shared by later calls, so nobody writes to it. */
function build(m: Mirror, facts: FactsIndex, school: string | undefined): World {
  const { places, schools } = warmIndexes();
  const orgs = m.rows.get('organizations')!;
  const orgName = (id: string | undefined) => (id ? text(orgs.get(id)?.name) : undefined);
  const scores = m.rows.get('tie_scores')!;
  const jobs = new Map<string, Affiliation[]>();
  for (const a of m.rows.get('affiliations')!.values()) {
    const pid = String(a.personId);
    const list = jobs.get(pid);
    if (list) list.push(a as unknown as Affiliation);
    else jobs.set(pid, [a as unknown as Affiliation]);
  }
  const people = new Map<string, Person>();
  const docs: PersonDoc[] = [];
  const scanSig = m.scans.map((s) => `${s.kind}:${s.value}:${s.at}`).join('|');
  const deps = { isSchool: (t: string) => schools.lookup(t), places, orgName };
  for (const [id, r] of m.rows.get('people')!) {
    if (r.isSelf) continue;
    const p = personOf(r, scores.get(id));
    people.set(id, p);
    if (!p.isHuman || keptOutOfSuggestions(p)) continue;
    const aff = jobs.get(id) ?? [];
    const fs = m.facets.get(id) ?? [];
    const prof = m.profiles.get(id);
    const sig = [
      scanSig,
      r.updatedAt,
      prof?.at,
      fs.length,
      fs.at(-1)?.at,
      ...aff.map((a) => `${a.id}${(a as unknown as Row).updatedAt}`),
    ].join();
    const kept = m.docs.get(id);
    if (kept?.sig === sig) {
      docs.push(kept.doc);
      continue;
    }
    // a complete LinkedIn lookup that did not list them is a no
    const facets = [...fs];
    if (p.linkedinMemberId)
      for (const s of m.scans)
        if (
          !fs.some((f) => f.positive && f.kind === s.kind && f.value.toLowerCase() === s.value.toLowerCase())
        )
          facets.push({ kind: s.kind as FacetAssertion['kind'], value: s.value, positive: false, at: s.at });
    const doc = buildPersonDoc(p, aff, deps, facets, undefined, prof?.read);
    m.docs.set(id, { sig, doc });
    docs.push(doc);
  }

  const stagesOf = new Map<string, string[]>();
  const stages = new Map<string, string>();
  for (const c of m.rows.get('chats')!.values()) {
    const pid = String(c.personId);
    stagesOf.set(pid, [...(stagesOf.get(pid) ?? []), String(c.stage)]);
    if (c.stage !== 'archived' && !c.archivedAt) stages.set(pid, String(c.stage));
  }
  const contacts = new Map<string, ContactView>();
  for (const [id, p] of people) contacts.set(id, contactViewOf(p, (stagesOf.get(id) ?? []) as never));
  shareContact(
    contacts,
    [...m.rows.get('merge_suggestions')!.values()]
      .filter((s) => s.status === 'pending')
      .map((s) => [String(s.personAId), String(s.personBId)] as const),
  );
  const seen = new Set<Channel>();
  for (const p of people.values()) {
    const via = p.contact && p.contact.state !== 'none' ? p.contact.via : undefined;
    if (via === 'email' || via === 'meeting' || via === 'linkedin') seen.add(via);
    if (p.linkedinConnectedOn) seen.add('linkedin');
  }
  const rels = new Map<string, RelInfo>();
  const rel = (id: string): RelInfo | undefined => {
    const had = rels.get(id);
    if (had) return had;
    const p = people.get(id);
    if (!p) return undefined;
    const info: RelInfo = {
      band: BAND(p),
      type: p.relationshipType === 'unknown' ? undefined : p.relationshipType,
      contact: contacts.get(id),
      touches: {},
      connectedOn: p.linkedinConnectedOn,
      hasChat: stages.has(id),
      tags: p.tags ?? [],
    };
    rels.set(id, info);
    return info;
  };
  const channel = (c: Channel) => ({ connected: seen.has(c), since: undefined });
  return {
    people,
    docs,
    stages,
    orgName,
    ctx: {
      facts,
      places,
      schools,
      rel,
      channels: {
        email: channel('email'),
        meeting: channel('meeting'),
        text: channel('text'),
        linkedin: channel('linkedin'),
      },
      mySchools: school ? [schools.lookup(school) ?? school] : [],
      now: 0,
      // the assistant reading the answer is the judge: Orbit pays for none
      noJudge: true,
    },
  };
}

/** Joins who wrote to whom, and when, for a search about one channel ("people I emailed this month"). */
export async function joinTouches(db: Db, userId: string, w: World): Promise<SearchContext> {
  const rows = await db.sql<{
    person_id: string;
    channel: Channel;
    way: 'in' | 'out';
    n: number;
    last: string;
    first: string;
  }>`
    select person_id, channel, way, count(*)::int as n, max(at)::text as last, min(at)::text as first from (
      select p.person_id, case when m.provider = 'linkedin' then 'linkedin' else 'email' end as channel,
             case when m.direction = 'out' then 'out' else 'in' end as way, m.sent_at as at
        from orbit.messages m
        join orbit.threads t on t.id = m.thread_id
        cross join lateral unnest(case
          when m.direction <> 'out' then array[m.from_person_id]
          when m.provider = 'linkedin' then t.participant_person_ids
          else m.to_person_ids end) as p(person_id)
       where m.user_id = ${userId}::uuid and not coalesce(m.is_automated, false)
         and m.provider in ('gmail', 'linkedin')
      union all
      select p.person_id, 'meeting', 'in', e.start_at
        from orbit.calendar_events e cross join lateral unnest(e.attendee_person_ids) as p(person_id)
       where e.user_id = ${userId}::uuid and e.status is distinct from 'cancelled'
         and coalesce(e.end_at, e.start_at) < now() and cardinality(e.attendee_person_ids) between 1 and 3
    ) x where person_id is not null
    group by 1, 2, 3`;
  // beside what is kept, never in it: another search may be reading that at the same time
  const channels = Object.fromEntries(
    Object.entries(w.ctx.channels).map(([k, v]) => [k, { ...v }]),
  ) as SearchContext['channels'];
  const touches = new Map<string, RelInfo['touches']>();
  for (const r of rows) {
    const c = channels[r.channel];
    c.connected = true;
    if (!c.since || r.first < c.since) c.since = r.first;
    let mine = touches.get(r.person_id);
    if (!mine) touches.set(r.person_id, (mine = {}));
    const t = (mine[r.channel] ??= { inCount: 0, outCount: 0 });
    if (r.way === 'in') {
      t.inCount = r.n;
      t.lastIn = r.last;
    } else {
      t.outCount = r.n;
      t.lastOut = r.last;
    }
  }
  return {
    ...w.ctx,
    channels,
    rel: (id) => {
      const info = w.ctx.rel(id);
      const mine = touches.get(id);
      return info && mine ? { ...info, touches: mine } : info;
    },
  };
}
