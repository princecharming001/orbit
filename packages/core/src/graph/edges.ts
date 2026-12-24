import { roleFromHeadline } from '../linkedin/headline';
import {
  companyDisplayName,
  companyKeyResolver,
  isPlaceholderCompany,
  normalizeCompany,
} from '../text/normalize';
import type { Affiliation, CalendarEvent, Edge, EmailThread, Organization, Person } from '../types';
import { knownSizeBucket, sizeFactor } from './orgSize';
import { foundingPair, functionOf, seniorityFit } from './titles';

const DAY = 86_400_000;
/** Employers this big: "founder" in a title there is more often a club or a program than the company's founder. */
const BIG_BUCKETS = new Set(['5001-10000', '10001+']);
/** A company of unknown size that this few of the student's people work at counts as small (plan 21 §3.6). */
export const TINY_COMPANY = 3;
/** Employers that are big whatever the student's network says: a university, a hospital, a government, a bank. */
const INSTITUTION =
  /\b(?:universit(?:y|ies)|college|school|institute|hospital|health(?:care)?|clinic|medical|government|department|ministry|county|city of|state of|army|navy|air force|marines|bank|police|public schools?)\b/i;

/**
 * How a company reads in a route: among the names its people give, one that is the company's own key ("Clean"
 * before "tryclean.ai"), the most used, then the shortest, shown without brackets or programs ("Clean • YC F26"
 * reads "Clean").
 */
function plainestName(key: string, names: (string | undefined)[]): string {
  const count = new Map<string, number>();
  for (const n of names) {
    const shown = companyDisplayName(n);
    if (shown) count.set(shown, (count.get(shown) ?? 0) + 1);
  }
  const shown = [...count.keys()];
  const own = shown.filter((n) => normalizeCompany(n) === key);
  return (
    (own.length ? own : shown).sort(
      (a, b) => count.get(b)! - count.get(a)! || a.length - b.length || a.localeCompare(b),
    )[0] ?? ''
  );
}

export * from './explain';
export { knownSizeBucket, sizeFactor } from './orgSize';

/** Affiliation groups up to this size get every pair as an edge (at most ~11k pairs). */
export const FULL_PAIRING_MAX = 150;
/**
 * Larger groups (a big employer, the student's own university) are not dropped: every member is paired with the
 * group's strongest ties to the student (its likely connectors), which keeps every useful route and grows linearly.
 */
export const CONNECTORS_PER_LARGE_GROUP = 20;

function time(d: string | undefined): number | undefined {
  if (!d) return undefined;
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function utcYear(t: number): number {
  return new Date(t).getUTCFullYear();
}

function monthsOverlap(a: Affiliation, b: Affiliation, now: Date): number {
  const aStart = time(a.startDate) ?? Number.NEGATIVE_INFINITY;
  const bStart = time(b.startDate) ?? Number.NEGATIVE_INFINITY;
  const aEnd = a.isCurrent || !a.endDate ? now.getTime() : (time(a.endDate) ?? Number.NaN);
  const bEnd = b.isCurrent || !b.endDate ? now.getTime() : (time(b.endDate) ?? Number.NaN);
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  if (!Number.isFinite(start)) return a.isCurrent && b.isCurrent ? 12 : 0; // unknown dates
  if (Number.isNaN(end)) return 0;
  return Math.max(0, (end - start) / (30 * DAY));
}

/** True when the known dates prove two stints at the same employer never overlapped. */
const badDate = (a: Affiliation) =>
  (!!a.startDate && time(a.startDate) === undefined) || (!!a.endDate && time(a.endDate) === undefined);

function provablyDisjoint(a: Affiliation, b: Affiliation): boolean {
  const aStart = time(a.startDate);
  const bStart = time(b.startDate);
  const aEnd = a.isCurrent ? undefined : time(a.endDate);
  const bEnd = b.isCurrent ? undefined : time(b.endDate);
  if (aEnd !== undefined && bStart !== undefined && aEnd < bStart) return true;
  if (bEnd !== undefined && aStart !== undefined && bEnd < aStart) return true;
  if ((a.startDate && aStart === undefined) || (b.startDate && bStart === undefined)) return true; // garbage
  return false;
}

function yearRange(a: Affiliation): [number, number] | undefined {
  const st = time(a.startDate);
  const et = time(a.endDate);
  const s = st === undefined ? undefined : utcYear(st);
  const e = et === undefined ? undefined : utcYear(et);
  if (s === undefined && e === undefined) return undefined;
  return [s ?? e! - 4, e ?? s! + 4];
}

export interface EdgeInput {
  userId: string;
  people: Person[];
  affiliations: Affiliation[];
  organizations: Map<string, Organization>;
  threads: EmailThread[];
  events: CalendarEvent[];
  now?: Date;
}

export function inferEdges(input: EdgeInput): Edge[] {
  const steps = inferEdgeSteps(input);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same ties worked out a person and a company at a time: it may be put down at every `yield`. */
export function* inferEdgeSteps(input: EdgeInput): Generator<undefined, Edge[]> {
  const now = input.now ?? new Date();
  const people = input.people.filter((p) => p.isHuman && !p.hiddenAt);
  const peopleIds = new Set(people.map((p) => p.id));
  const strengthOf = new Map(people.map((p) => [p.id, p.strength ?? 0]));
  const titleOf = new Map(people.map((p) => [p.id, p.currentTitle]));
  const byPerson = new Map<string, Affiliation[]>();
  for (const a of input.affiliations) {
    if (!peopleIds.has(a.personId)) continue;
    const arr = byPerson.get(a.personId) ?? [];
    arr.push(a);
    byPerson.set(a.personId, arr);
  }
  // One student's companies, each name to the key it shares with the other names of the same company: "Clean",
  // "Clean • YC F26" and "tryclean.ai (YC F26)" are one company, so their people are colleagues
  const companyKey = companyKeyResolver(
    (function* () {
      for (const o of input.organizations.values()) yield { name: o.name, domains: o.domains };
      for (const a of input.affiliations) if (a.kind === 'employment') yield a.nameRaw;
      for (const p of people) yield p.currentOrganizationRaw;
    })(),
  );
  const orgName = (id: string | undefined) => (id ? input.organizations.get(id)?.name : undefined);
  const employerKey = (a: Pick<Affiliation, 'organizationId' | 'nameRaw'>) => {
    const org = a.organizationId ? input.organizations.get(a.organizationId) : undefined;
    return companyKey(org?.name || a.nameRaw) || org?.nameNormalized || '';
  };
  // The person row's current company stands in as an employment when no current one says the same company (none at
  // all, or one left behind under another name); with neither, the company their headline names ("Co-founder at
  // Clean")
  for (const p of people) {
    yield;
    const arr = byPerson.get(p.id) ?? [];
    const current = arr.filter((a) => a.kind === 'employment' && a.isCurrent);
    const name = p.currentOrganizationRaw || orgName(p.currentOrganizationId);
    const here = { organizationId: p.currentOrganizationId, nameRaw: name ?? '' };
    if (name && !current.some((a) => employerKey(a) === employerKey(here))) {
      arr.push({
        id: `virt-${p.id}`,
        userId: input.userId,
        personId: p.id,
        kind: 'employment',
        organizationId: p.currentOrganizationId,
        nameRaw: name,
        title: p.currentTitle,
        isCurrent: true,
        source: 'manual',
      });
    } else if (!name && !current.length && p.headline) {
      const role = roleFromHeadline(p.headline);
      if (role.org)
        arr.push({
          id: `virth-${p.id}`,
          userId: input.userId,
          personId: p.id,
          kind: 'employment',
          nameRaw: role.org,
          title: p.currentTitle ?? role.title,
          isCurrent: true,
          source: 'manual',
        });
    }
    if (p.school && !arr.some((a) => a.kind === 'education')) {
      arr.push({
        id: `virts-${p.id}`,
        userId: input.userId,
        personId: p.id,
        kind: 'education',
        nameRaw: p.school,
        isCurrent: false,
        source: 'manual',
      });
    }
    byPerson.set(p.id, arr);
  }
  const edges = new Map<string, Edge>();
  const put = (a: string, b: string, type: Edge['type'], weight: number, evidence: Edge['evidence']) => {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}|${type}`;
    const existing = edges.get(key);
    if (existing && existing.weight >= weight) return;
    edges.set(key, {
      id: key,
      userId: input.userId,
      personAId: x,
      personBId: y,
      type,
      weight: Math.min(1, weight),
      evidence,
    });
  };
  // group jobs by company (companyKey: "Stripe" and "Stripe, Inc.", "Clean" and "tryclean.ai" are one group), schools
  // by the organisation's key, else the normalized name
  const groups = new Map<string, { personId: string; aff: Affiliation }[]>();
  for (const [pid, affs] of byPerson) {
    yield;
    for (const a of affs) {
      const org = a.organizationId ? input.organizations.get(a.organizationId) : undefined;
      const norm =
        a.kind === 'employment' ? employerKey(a) : org?.nameNormalized || normalizeCompany(a.nameRaw);
      if (!norm) continue;
      // "Stealth AI Startup", "Self-employed": everyone who wrote it would be joined as colleagues, and they are not
      if (a.kind === 'employment' && isPlaceholderCompany(org?.name ?? a.nameRaw)) continue;
      const key = `${a.kind}:${norm}`;
      const arr = groups.get(key) ?? [];
      arr.push({ personId: pid, aff: a });
      groups.set(key, arr);
    }
  }
  for (const [key, members] of groups) {
    yield;
    if (members.length < 2) continue;
    const isEmployment = key.startsWith('employment:');
    const pairs = groupPairs(members, strengthOf);
    const orgs = members
      .map((m) => (m.aff.organizationId ? input.organizations.get(m.aff.organizationId) : undefined))
      .filter((o): o is Organization => !!o);
    const org = orgs.find((o) => o.sizeBucket) ?? orgs[0];
    const distinct = new Set(members.map((m) => m.personId)).size;
    // the company named once and plainly ("Clean", not "tryclean.ai (YC F26) & (JSV S26)")
    const groupName = isEmployment
      ? plainestName(
          key.slice('employment:'.length),
          members.map((m) => orgName(m.aff.organizationId) ?? m.aff.nameRaw),
        )
      : '';
    // a person with two stints at one company (a title change written as two jobs) gives a pair one relation: the
    // strongest of their stints, so the company is never named twice for the same two people
    const best = new Map<
      string,
      { a: string; b: string; type: Edge['type']; weight: number; ev: Edge['evidence'] }
    >();
    const offer = (a: string, b: string, type: Edge['type'], weight: number, ev: Edge['evidence']) => {
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      const cur = best.get(k);
      if (!cur || weight > cur.weight) best.set(k, { a, b, type, weight, ev });
    };
    for (const [A, B] of pairs) {
      if (A.personId === B.personId) continue;
      if (isEmployment) {
        const orgName = groupName || org?.name || A.aff.nameRaw;
        const sf = sizeFactor(org?.sizeBucket, orgName, distinct);
        // plan 21 §3.6: the employer's size and how the two titles relate, for the tie's confidence
        const sizeBucket = org?.sizeBucket ?? knownSizeBucket(orgName);
        const titleA = A.aff.title ?? (A.aff.isCurrent ? titleOf.get(A.personId) : undefined);
        const titleB = B.aff.title ?? (B.aff.isCurrent ? titleOf.get(B.personId) : undefined);
        const peers = seniorityFit(titleA, titleB);
        const fa = functionOf(titleA);
        const sameFunction = !!fa && fa === functionOf(titleB);
        // two founders of one company (or a founder and its CEO or CTO) almost surely know each other, whatever its
        // size; not at a very large employer, where "founder" is more often a club or a program
        const founding = !BIG_BUCKETS.has(sizeBucket ?? '') ? foundingPair(titleA, titleB) : undefined;
        const base = {
          ...(sizeBucket ? { sizeBucket } : {}),
          ...(peers ? { peers } : {}),
          ...(sameFunction ? { sameFunction } : {}),
        };
        const shape = { ...base, ...(founding ? { [founding]: true } : {}) };
        const foundingWeight = founding === 'cofounders' ? 0.85 : founding === 'leaders' ? 0.75 : 0;
        const foundingText =
          founding === 'cofounders' ? `Co-founders at ${orgName}` : `Run ${orgName} together`;
        // the same employer at different times: a slight tie (shared colleagues, the same culture), well under any
        // overlap and under a past stint with unknown dates
        const apart = () =>
          offer(A.personId, B.personId, 'co_tenure', 0.12 * sf, {
            orgName,
            apart: true,
            current: [A, B].filter((m) => m.aff.isCurrent).map((m) => m.personId),
            ...base,
            text: `Both worked at ${orgName}, at different times`,
          });
        const bothCurrent = A.aff.isCurrent && B.aff.isCurrent;
        const current = [A, B].filter((m) => m.aff.isCurrent).map((m) => m.personId);
        // A stint's span is known only with a start date and, unless it is current, an end date. Without both
        // spans we cannot say since when (or whether) two people worked side by side.
        const spanKnown = (a: Affiliation) => !!a.startDate && (a.isCurrent || !!a.endDate);
        if (bothCurrent && !(spanKnown(A.aff) && spanKnown(B.aff))) {
          // two people at a 12-person startup almost certainly know each other; at a big employer it says little. With
          // no size known, a company only these few of the student's people work at is likelier small than big
          const size = sizeClass(sizeBucket);
          const tiny = !size && distinct <= TINY_COMPANY && !INSTITUTION.test(orgName);
          const w = size === 'small' ? 0.7 : size === 'mid' ? 0.45 : tiny ? 0.45 : 0.35 * sf;
          offer(A.personId, B.personId, 'same_current_company', Math.max(w, foundingWeight), {
            orgName,
            current,
            ...shape,
            ...(tiny ? { tiny: true } : {}),
            text: founding ? foundingText : `Both currently at ${orgName}`,
          });
        } else if (!spanKnown(A.aff) || !spanKnown(B.aff)) {
          // A past stint with unknown dates: they may well have overlapped, but we cannot say when.
          if (provablyDisjoint(A.aff, B.aff)) {
            // a date that does not parse proves nothing about when they were there
            if (!badDate(A.aff) && !badDate(B.aff)) apart();
            continue;
          }
          offer(A.personId, B.personId, 'co_tenure', Math.max(0.15 * sf, foundingWeight * 0.9), {
            orgName,
            datesUnknown: true,
            current,
            ...shape,
            text: founding
              ? foundingText
              : current.length
                ? `Both have worked at ${orgName}`
                : `Both previously at ${orgName}`,
          });
        } else {
          const overlap = monthsOverlap(A.aff, B.aff, now);
          if (overlap <= 0) {
            apart();
            continue;
          }
          const starts = [time(A.aff.startDate), time(B.aff.startDate)].filter((t) => t !== undefined);
          const ends = [A.aff, B.aff].map((a) => (a.isCurrent || !a.endDate ? undefined : time(a.endDate)));
          const fromYear = starts.length ? utcYear(Math.max(...starts)) : undefined;
          const ongoing = bothCurrent;
          const endKnown = ends.filter((t) => t !== undefined);
          const toYear = ongoing ? undefined : endKnown.length ? utcYear(Math.min(...endKnown)) : undefined;
          offer(
            A.personId,
            B.personId,
            'co_tenure',
            Math.max(Math.min(1, 0.25 + 0.05 * overlap) * sf, foundingWeight),
            {
              orgName,
              overlapMonths: Math.round(overlap),
              fromYear,
              toYear,
              ongoing,
              current,
              ...shape,
              text: founding
                ? `${foundingText}${yearSpan(fromYear, toYear, ongoing)}`
                : `Worked together at ${orgName}${yearSpan(fromYear, toYear, ongoing)}`,
            },
          );
        }
      } else {
        const ra = yearRange(A.aff);
        const rb = yearRange(B.aff);
        const school = A.aff.nameRaw;
        if (ra && rb) {
          const overlap = Math.min(ra[1], rb[1]) - Math.max(ra[0], rb[0]);
          if (overlap >= 0)
            put(A.personId, B.personId, 'same_school_cohort', 0.3, {
              school,
              year: Math.max(ra[0], rb[0]),
              text: `Both at ${school} around ${Math.max(ra[0], rb[0])}`,
            });
          else if (Math.abs(ra[1] - rb[1]) <= 2)
            put(A.personId, B.personId, 'same_school_cohort', 0.15, {
              school,
              withinTwoYears: true,
              text: `Both went to ${school}, graduating within two years of each other`,
            });
        } else {
          put(A.personId, B.personId, 'same_school_cohort', 0.12, {
            school,
            text: `Both went to ${school}`,
          });
        }
      }
    }
    for (const o of best.values()) put(o.a, o.b, o.type, o.weight, o.ev);
  }
  // email co-threads
  const threadCount = new Map<string, { n: number; last?: string }>();
  for (const t of input.threads) {
    const ids = [...new Set(t.participantPersonIds.filter((id) => peopleIds.has(id)))];
    if (ids.length < 2 || ids.length > 8) continue;
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const [x, y] = ids[i]! < ids[j]! ? [ids[i]!, ids[j]!] : [ids[j]!, ids[i]!];
        const cur = threadCount.get(`${x}|${y}`) ?? { n: 0 };
        cur.n++;
        if (t.lastMessageAt && (!cur.last || t.lastMessageAt > cur.last)) cur.last = t.lastMessageAt;
        threadCount.set(`${x}|${y}`, cur);
      }
  }
  for (const [k, { n, last }] of threadCount) {
    const [x, y] = k.split('|') as [string, string];
    put(x, y, 'email_cothread', Math.min(0.8, 0.5 + 0.1 * (n - 1)), {
      threads: n,
      lastAt: last,
      text: n === 1 ? 'On the same email thread with you' : `On ${n} email threads with you`,
    });
  }
  // introductions: the introducer knows the person well enough to vouch for the student, the strongest thread edge
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const t of input.threads) {
    const intro = t.introduction;
    if (!intro) continue;
    const from = byId.get(intro.introducerId);
    if (!from) continue;
    for (const id of intro.introducedIds) {
      const to = byId.get(id);
      if (!to) continue;
      put(from.id, to.id, 'introduced_by', 0.85, {
        introducerId: from.id,
        at: intro.at,
        text: `${from.firstName} introduced you to ${to.firstName}`,
      });
    }
  }
  const eventCount = new Map<string, { n: number; last?: string }>();
  for (const e of input.events) {
    const ids = [...new Set(e.attendeePersonIds.filter((id) => peopleIds.has(id)))];
    if (ids.length < 2 || ids.length > 8) continue;
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const [x, y] = ids[i]! < ids[j]! ? [ids[i]!, ids[j]!] : [ids[j]!, ids[i]!];
        const cur = eventCount.get(`${x}|${y}`) ?? { n: 0 };
        cur.n++;
        if (e.startAt && (!cur.last || e.startAt > cur.last)) cur.last = e.startAt;
        eventCount.set(`${x}|${y}`, cur);
      }
  }
  for (const [k, { n, last }] of eventCount) {
    const [x, y] = k.split('|') as [string, string];
    put(x, y, 'meeting_coattendee', Math.min(0.9, 0.6 + 0.1 * (n - 1)), {
      events: n,
      lastAt: last,
      text: n === 1 ? 'In a meeting with you together' : `In ${n} meetings with you together`,
    });
  }
  return [...edges.values()];
}

function yearSpan(from: number | undefined, to: number | undefined, ongoing: boolean): string {
  if (from === undefined) return '';
  if (ongoing) return ` since ${from}`;
  if (to === undefined || to === from) return ` in ${from}`;
  return ` from ${from} to ${to}`;
}

type Member = { personId: string; aff: Affiliation };

/** All pairs for normal groups; for large groups, every member paired with the group's strongest connectors. */
/** Employers by headcount, for plan 21 §3.6: under 50, 51–500, or larger (undefined when unknown). */
export function sizeClass(bucket: string | undefined): 'small' | 'mid' | 'large' | undefined {
  if (!bucket) return undefined;
  if (['1-10', '2-10', '11-50'].includes(bucket)) return 'small';
  if (['51-200', '201-500'].includes(bucket)) return 'mid';
  return 'large';
}

function groupPairs(members: Member[], strengthOf: Map<string, number>): [Member, Member][] {
  const out: [Member, Member][] = [];
  if (members.length <= FULL_PAIRING_MAX) {
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) out.push([members[i]!, members[j]!]);
    return out;
  }
  const ranked = [...members].sort(
    (a, b) =>
      (strengthOf.get(b.personId) ?? 0) - (strengthOf.get(a.personId) ?? 0) ||
      (a.personId < b.personId ? -1 : 1),
  );
  const connectors = new Set<Member>();
  const seenPeople = new Set<string>();
  for (const m of ranked) {
    if (connectors.size >= CONNECTORS_PER_LARGE_GROUP) break;
    if (seenPeople.has(m.personId)) continue;
    seenPeople.add(m.personId);
    connectors.add(m);
  }
  const list = [...connectors];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) out.push([list[i]!, list[j]!]);
  for (const m of members) {
    if (connectors.has(m)) continue;
    for (const c of list) out.push([c, m]);
  }
  return out;
}

/** noisy-OR of all edges between a pair */
export function combinedPairWeights(edges: Edge[]): Map<string, { weight: number; edges: Edge[] }> {
  const out = new Map<string, { weight: number; edges: Edge[] }>();
  for (const e of edges) {
    const key = `${e.personAId}|${e.personBId}`;
    const cur = out.get(key) ?? { weight: 0, edges: [] };
    cur.edges.push(e);
    cur.weight = 1 - (1 - cur.weight) * (1 - e.weight);
    out.set(key, cur);
  }
  return out;
}
