/**
 * No dead ends (plan 36): when a network search finds nobody who fits, the free rungs of the ladder run here, on the
 * same people the search read, so the answer always shows someone and says honestly what tier they are.
 *   near       people who fit the kind of person asked for and miss, or may miss, exactly one other part of the ask
 *   related    people the student knows whose words or company name the field or a neighbour of it
 *   former     the same ask with past jobs (someone who used to work there)
 *   intro      a warm intro path into a named company (Village, or the demo graph)
 *   connector  the people the student knows best who are likeliest to know someone there (said as a guess)
 * The paid rungs (find_people, the web) are the chat model's next step, never run from here.
 */
import type { ContactFilter, Organization, Person, User } from '@orbit/core';
import { withoutRetiredTies } from '@orbit/core';
import {
  type CompanyKind,
  checkRelationship,
  fieldFamily,
  INDUSTRY_WORDS,
  industryTerms,
  type QuerySpec,
  type RelationshipSpec,
  type RoleSpec,
  type Row,
  runSpec,
  type TitleFamily,
} from '@orbit/core/search';
import { allCompanies } from '../../db/rows';
import { db } from '../../db/schema';
import { reachCompany } from '../graph';
import { warmIntrosFor } from '../warmIntros';
import type { SearchWorld } from './docs';
import { notAllRead, onlyIdsOfSet, rowView, type SearchSet, worldOfSet } from './index';
import { asksWork, familyWords, hasLevel, nounsOf, PEOPLE_WORDS, roleWords } from './nouns';

export type LadderTier = 'near' | 'related' | 'former' | 'intro' | 'connector';

export interface LadderRow {
  personId: string;
  name: string;
  title?: string;
  company?: string;
  tier: LadderTier;
  /** why they are here, in plain words; never that they match */
  why: string;
  warmth: string;
  /** for an intro: who they lead to */
  via?: string;
}

export interface LadderRung {
  tier: LadderTier;
  /** the section heading on the card */
  label: string;
  rows: LadderRow[];
  /** the near tier in words: who they are, all of them counted, and the one thing that does not fit */
  said?: { who: string; gap: string };
}

export interface Ladder {
  /** what the ask was about, in the student's words ("climate", "Stripe") */
  topic: string;
  rungs: LadderRung[];
  /** someone misses one thing, or is in rung 1 or 2, and so nearly fits; otherwise only people who could introduce the student */
  nearFit: boolean;
  /** which part of the ask nobody fits, counted one requirement at a time ("Nobody you know went to Berkeley. 11 are at Stripe.") */
  missed?: string;
}

export const RUNG_LABELS: Record<LadderTier, string> = {
  near: 'Fits all but one thing',
  related: 'Related field',
  former: 'Used to work there',
  intro: 'Can introduce you',
  connector: 'Could know someone',
};

/** Words next to an industry that its own word list leaves out ("climate" also reaches utilities and ESG). */
const NEIGHBOURS: Record<string, string[]> = {
  climate: [
    'renewables',
    'renewable energy',
    'wind',
    'grid',
    'utilities',
    'utility',
    'electric vehicles',
    'electrification',
    'decarbonization',
    'esg',
    'environmental',
    'cleantech',
    'hydrogen',
    'nuclear',
    'geothermal',
    'emissions',
    'net zero',
    'power',
    'energy storage',
    'agtech',
  ],
  fintech: ['investment banking', 'trading', 'wealth', 'asset management', 'markets'],
  ai: ['data science', 'data scientist', 'research scientist', 'deep learning', 'machine learning engineer'],
  health: ['biotech', 'pharma', 'hospital', 'clinical', 'public health'],
  bio: ['healthcare', 'pharma', 'chemistry', 'lab'],
  crypto: ['payments', 'trading', 'fintech'],
  hardware: ['mechanical', 'electrical engineering', 'embedded'],
};

/** Every word a field ask reaches: its own words, the industry's list, then the neighbours. */
export function relatedTerms(words: readonly string[]): string[] {
  const out = new Set(industryTerms(words));
  for (const raw of words) {
    const w = raw.toLowerCase().trim();
    for (const [k, list] of Object.entries(INDUSTRY_WORDS))
      if (k === w || list.includes(w)) for (const t of NEIGHBOURS[k] ?? []) out.add(t);
  }
  return [...out].filter((t) => t.length >= 2);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (text: string | undefined, w: string) =>
  !!text && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

const distinct = (words: string[]) => [...new Set(words.map((w) => w.trim()).filter(Boolean))];

/** The field an ask names: its industries and topics. Never a word of a criterion, which is a sentence, not a field. */
function fieldWords(spec: QuerySpec): string[] {
  const out: string[] = [];
  for (const p of spec.positions ?? []) if (!p.negate) out.push(...(p.company?.industries ?? []));
  out.push(...(spec.keywords && !spec.keywords.negate ? spec.keywords.terms : []));
  return distinct(out);
}

/** The words of a criterion that name an industry ("works in climate"); "company", "says" and "stage" name none. */
function criterionFields(spec: QuerySpec): string[] {
  return distinct(
    (spec.criteria ?? [])
      .flatMap((c) => c.text.toLowerCase().split(/[^a-z0-9]+/))
      .filter(
        (w) => w.length > 3 && Object.entries(INDUSTRY_WORDS).some(([k, l]) => k === w || l.includes(w)),
      ),
  );
}

function companyNames(spec: QuerySpec): string[] {
  return (spec.positions ?? []).filter((p) => !p.negate).flatMap((p) => p.company?.names ?? []);
}

/** What the ask is about ("climate", "SpaceX", "founders") and the people it is after ("people at SpaceX"). */
function subjectOf(spec: QuerySpec): { topic: string; who: string } {
  const field = fieldWords(spec)[0];
  if (field) return { topic: field, who: `people in ${field}` };
  const company = companyNames(spec)[0];
  if (company) return { topic: company, who: `people at ${company}` };
  const school = spec.schools?.[0]?.names[0];
  if (school) return { topic: school, who: `people from ${school}` };
  const role = spec.positions?.[0]?.role;
  if (asksWork(role)) {
    const titles = role.titles ?? [];
    const families = [...(role.founder ? (['founder'] as const) : []), ...(role.families ?? [])];
    const [family, another] = families;
    // one kind of work and nothing beside it is a field
    if (family && !another && !titles.length && !hasLevel(role)) {
      const topic = familyWords(family);
      return { topic, who: PEOPLE_WORDS.has(family) ? topic : `people in ${topic}` };
    }
    // a level, and every job of a list, are part of who they are: "engineering managers", "founders or engineers"
    const people = nounsOf(role)?.people;
    const one = titles.length === 1 && !role.broad && !hasLevel(role) ? titles[0] : undefined;
    return {
      topic: (people && one) ?? people?.replace(/^people in /, '') ?? spec.ask,
      who: people ?? fitting(spec),
    };
  }
  const place = spec.places?.[0]?.names[0];
  if (place) return { topic: place, who: `people in ${place}` };
  return { topic: spec.ask, who: 'people who fit' };
}

/** The thing the ask is about, for the card and the reply. */
export const topicOf = (spec: QuerySpec): string => subjectOf(spec).topic;

/** The people the ask is after, as a sentence says them: "people in recruiting", "founders", "people at SpaceX". */
export const peopleOf = (spec: QuerySpec): string => subjectOf(spec).who;

/** An ask about what someone does or where (not only about the tie): the ladder has something to look for. */
export function hasSubject(spec: QuerySpec): boolean {
  return !!(
    spec.positions?.some((p) => !p.negate) ||
    spec.schools?.some((s) => !s.negate) ||
    spec.places?.some((p) => !p.negate) ||
    (spec.keywords && !spec.keywords.negate) ||
    spec.criteria?.length
  );
}

const FIELD_SAYS: [keyof SearchWorld['docs'][number]['text'], string][] = [
  ['headline', 'Headline mentions'],
  ['title', 'Title mentions'],
  ['org', 'Works at a company named for'],
  ['summary', 'Profile mentions'],
  ['topics', 'Profile mentions'],
  ['jobs', 'A past job mentions'],
  ['tags', 'You tagged them'],
  ['notes', 'Your notes mention'],
];

const RELATED_MAX = 8;
/** People the next tiers show in all, so the card stays short. */
export const LADDER_ROWS = 8;

/** The contact filter of an ask, which every rung that lists people as answers keeps. */
function contactPart(spec: QuerySpec): RelationshipSpec | undefined {
  const { contact, withGroup } = spec.relationship ?? {};
  return contact ? { contact, ...(withGroup ? { withGroup } : {}) } : undefined;
}

/** Rung 1: people whose own words, or their company's industry, name the field or a neighbour of it. */
function related(
  world: SearchWorld,
  spec: QuerySpec,
  orgs: Map<string, Organization>,
  skip: Set<string>,
  words = distinct([...fieldWords(spec), ...criterionFields(spec)]),
): LadderRow[] {
  if (!words.length) return [];
  // longer phrases first, so "clean energy" is said rather than "energy"
  const terms = relatedTerms(words).sort((a, b) => b.length - a.length);
  const out: (LadderRow & { score: number })[] = [];
  const contact = contactPart(spec);
  for (const d of world.docs) {
    if (skip.has(d.id)) continue;
    const p = world.people.get(d.id);
    if (!p) continue;
    if (contact && checkRelationship(d.id, contact, world.ctx).some((c) => c.answer === 'no')) continue;
    let why: string | undefined;
    let score = 0;
    const industry = p.currentOrganizationId ? orgs.get(p.currentOrganizationId)?.industry : undefined;
    const ind = terms.find((t) => wordIn(industry, t));
    if (ind) {
      why = `Works at ${p.currentOrganizationRaw ?? 'a company'}, which is in ${industry}`;
      score = 3;
    }
    for (const [field, says] of FIELD_SAYS) {
      const t = terms.find((x) => wordIn(d.text[field], x));
      if (!t) continue;
      score += field === 'headline' || field === 'title' ? 2 : 1;
      why ??= `${says} ${t}`;
    }
    if (!why) continue;
    const rel = world.ctx.rel(d.id);
    out.push({
      personId: d.id,
      name: p.displayName,
      title: p.currentTitle,
      company: p.currentOrganizationRaw,
      tier: 'related',
      why,
      warmth: rel?.band ?? 'faint',
      score: score + (p.strength ?? 0),
    });
  }
  return out
    .sort((a, b) => b.score - a.score)
    .slice(0, RELATED_MAX)
    .map(({ score: _s, ...r }) => r);
}

/** Rung 2: the same ask with past jobs, for an ask about a company, a kind of company or an industry. */
function former(world: SearchWorld, set: SearchSet, skip: Set<string>): LadderRow[] {
  const spec = set.spec;
  const current = (spec.positions ?? []).filter(
    (p) =>
      !p.negate &&
      (p.when ?? 'current') === 'current' &&
      (p.company?.names?.length || p.company?.kinds?.length || p.company?.industries?.length),
  );
  if (!current.length) return [];
  const past = structuredClone(spec);
  for (const p of past.positions ?? []) if (!p.negate && (p.when ?? 'current') === 'current') p.when = 'past';
  // the past job is the loosened part; "I haven't talked to" still holds
  const contact = contactPart(spec);
  if (contact) past.relationship = contact;
  else delete past.relationship;
  const r = runSpec(past, world.docs, world.ctx, { judged: set.judged });
  return r.rows
    .filter((x) => (x.band === 'strong' || x.band === 'likely') && !skip.has(x.id))
    .slice(0, 5)
    .map((x) => {
      const v = rowView(x, world.people, world);
      return {
        personId: v.personId,
        name: v.name,
        title: v.title,
        company: v.company,
        tier: 'former' as const,
        why: v.evidence ? `Before: ${v.evidence}` : 'Used to work there',
        warmth: v.warmth,
      };
    });
}

/** Rung 3a: warm intro paths into a named company, through someone the student knows. */
async function intros(
  user: Pick<User, 'id'>,
  world: SearchWorld,
  spec: QuerySpec,
  skip: Set<string>,
  now: Date,
  signal?: AbortSignal,
): Promise<LadderRow[]> {
  const company = companyNames(spec)[0];
  if (!company) return [];
  const out: LadderRow[] = [];
  const add = (p: Person | undefined, why: string, via?: string) => {
    if (!p || skip.has(p.id) || out.some((r) => r.personId === p.id)) return;
    out.push({
      personId: p.id,
      name: p.displayName,
      title: p.currentTitle,
      company: p.currentOrganizationRaw,
      tier: 'intro',
      why,
      warmth: world.ctx.rel(p.id)?.band ?? 'faint',
      via,
    });
  };
  const paths = await warmIntrosFor(user, { company }, { signal, limit: 4 }).catch(() => []);
  for (const w of paths) {
    const p = w.introducer.personId ? world.people.get(w.introducer.personId) : undefined;
    add(p, `A ${w.warmthWord.toLowerCase()} path into ${company}: ${w.hops.join(' > ')}`, company);
  }
  if (out.length < 4) {
    const reach = await reachCompany(user.id, company, now).catch(() => undefined);
    for (const t of reach?.twoHop ?? []) {
      const first = t.path.hops[0]?.toId;
      add(
        first ? world.people.get(first) : undefined,
        `Knows ${t.target.displayName}, who is at ${company}`,
        t.target.displayName,
      );
    }
  }
  return out.slice(0, 4);
}

/** The kinds of work that meet people across fields, and why each is a good person to ask. */
const BROAD: [RegExp, string][] = [
  [/\b(consult|engagement manager|case team)/i, 'consultants work with clients across industries'],
  [/\b(invest|venture|vc\b|principal|partner at)/i, 'investors meet founders across fields'],
  [/\b(banker|banking|m&a|analyst, (?:ib|m&a))/i, 'bankers cover companies across sectors'],
  [/\b(recruit|talent|university relations)/i, 'recruiters know people across teams and companies'],
  [/\b(professor|lecturer|faculty|researcher)/i, 'academics know people across labs and programs'],
  [/\b(founder|ceo|chief of staff)/i, 'founders and operators meet people across the ecosystem'],
  [/\b(business development|partnerships|community)/i, 'their job is meeting people'],
];

const BAND_WORD: Record<string, string> = {
  close: 'You are close',
  strong: 'You know them well',
  warm: 'You know them',
  light: 'You know them a little',
  faint: 'You know them slightly',
};

const CONNECTORS = 3;

/** Rung 3b: the people the student knows best who are likeliest to know someone, said as a guess. */
async function connectors(
  userId: string,
  world: SearchWorld,
  skip: Set<string>,
  max = CONNECTORS,
  about?: string,
): Promise<LadderRow[]> {
  const edges = await db.edges
    .where('userId')
    .equals(userId)
    .toArray()
    .then(withoutRetiredTies)
    .catch(() => []);
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.personAId, (degree.get(e.personAId) ?? 0) + 1);
    degree.set(e.personBId, (degree.get(e.personBId) ?? 0) + 1);
  }
  const scored: (LadderRow & { score: number })[] = [];
  for (const p of world.people.values()) {
    if (skip.has(p.id)) continue;
    const band = world.ctx.rel(p.id)?.band ?? 'faint';
    const tie = p.strength || (p.tieScore ?? 0) / 100;
    const words = `${p.currentTitle ?? ''} ${p.headline ?? ''}`;
    const broad = BROAD.find(([re]) => re.test(words));
    const deg = degree.get(p.id) ?? 0;
    const score =
      tie * (1 + (broad ? 0.6 : 0) + (p.isAlumni ? 0.25 : 0) + Math.min(deg, 12) / 24) +
      (band === 'faint' ? -1 : 0);
    const reasons = [BAND_WORD[band] ?? 'You know them'];
    if (broad) reasons.push(broad[1]);
    else if (deg >= 6) reasons.push(`they connect to ${deg} people in your network`);
    else if (p.isAlumni) reasons.push('they went to your school');
    // the reason is about the ask: why this person might know the one the student is after
    const why = reasons.join('; ');
    scored.push({
      personId: p.id,
      name: p.displayName,
      title: p.currentTitle,
      company: p.currentOrganizationRaw,
      tier: 'connector',
      why: about ? `${why}, so they may know ${about}` : why,
      warmth: band,
      score,
    });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ score: _s, ...r }) => r);
}

// ---------- what could not be matched (CH-09) ----------

/** One thing an ask requires, as a search of its own, and how it reads after "you know": "is at Stripe". */
interface AskPart {
  /** after "Nobody you know ..." and, for a count, after "3 ..." */
  one: string;
  many: string;
  sub: QuerySpec;
  /** no natural words for it ("partner level founders"): counted, and never worded as less than was asked */
  unsaid?: boolean;
}

const orList = (xs: readonly string[]) => xs.join(' or ');
/** A place as it is written: "new york" typed in lower case is New York, "sf" is SF. */
export const placeName = (n: string) =>
  n !== n.toLowerCase()
    ? n
    : n.length <= 3
      ? n.toUpperCase()
      : n.replace(/(?<![\p{L}'’])\p{L}+/gu, (w) =>
          /^(the|of|and|area)$/.test(w) ? w : w[0]!.toUpperCase() + w.slice(1),
        );
/** The places an ask holds people to, as it says them: "New York or Boston". */
export const placesOf = (spec: QuerySpec): string =>
  orList(asked(spec.places).flatMap((p) => p.names.map(placeName)));
/** Whom an ask no noun covers is after: the student's own words, whole. */
const fitting = (spec: QuerySpec) => `people who fit "${spec.ask}"`;

/** A kind of company, one and several. */
const KIND_SAYS: Record<CompanyKind, [string, string]> = {
  big_tech: ['a big tech company', 'big tech companies'],
  startup: ['a startup', 'startups'],
  bank: ['a bank', 'banks'],
  vc_firm: ['a VC firm', 'VC firms'],
  consulting: ['a consulting firm', 'consulting firms'],
  pe: ['a private equity firm', 'private equity firms'],
  hedge_fund: ['a hedge fund', 'hedge funds'],
  university: ['a university', 'universities'],
  nonprofit: ['a nonprofit', 'nonprofits'],
  government: ['a government body', 'government bodies'],
  student_org: ['a student organization', 'student organizations'],
};

const asked = <T extends { negate?: boolean; need?: 'must' | 'nice' }>(xs: readonly T[] | undefined): T[] =>
  (xs ?? []).filter((x) => !x.negate && (x.need ?? 'must') === 'must');
const mustCriteria = (spec: QuerySpec) => (spec.criteria ?? []).filter((c) => (c.need ?? 'must') === 'must');

const companyWords = (spec: QuerySpec) =>
  asked(spec.positions).flatMap((p) => [
    ...(p.company?.names ?? []),
    ...(p.company?.kinds ?? []).map((k) => KIND_SAYS[k][1]),
    ...(p.company?.yc ? ['YC companies'] : []),
  ]);

/** Where the people of an ask are, as words after a noun: " at startups from Berkeley in New York". */
function whereOf(spec: QuerySpec): string {
  const at = companyWords(spec);
  const industries = asked(spec.positions).flatMap((p) => p.company?.industries ?? []);
  const schools = asked(spec.schools).flatMap((s) => s.names);
  const places = placesOf(spec);
  return [
    at.length && ` at ${orList(at)}`,
    industries.length && ` in ${orList(industries)}`,
    schools.length && ` from ${orList(schools)}`,
    places && ` in ${places}`,
  ]
    .filter(Boolean)
    .join('');
}

/** The people of an ask with every part that can be said: "data scientists in New York", "engineers at startups". */
function groupOf(spec: QuerySpec, n = 2): string {
  const role = asked(spec.positions).find((p) => p.role)?.role;
  return `${roleWords(role)[n === 1 ? 'one' : 'many']}${whereOf(spec)}`;
}

/** Whether `groupOf` says the whole ask: nothing in it (a year, a criterion, the tie) is left unsaid. */
function saysAll(spec: QuerySpec): boolean {
  const has = (v: unknown) => v !== undefined && !(Array.isArray(v) && !v.length);
  const only = (o: object | undefined, keys: string[]) =>
    Object.entries(o ?? {}).every(([k, v]) => keys.includes(k) || !has(v));
  const positions = spec.positions ?? [];
  return (
    positions.length <= 1 &&
    positions.every(
      (p) =>
        only(p, ['id', 'role', 'company', 'when', 'need']) &&
        (p.need ?? 'must') === 'must' &&
        p.when !== 'past' &&
        only(p.role, [
          'titles',
          'families',
          'founder',
          'either',
          'broad',
          'exceptTitles',
          'software',
          'seniority',
        ]) &&
        (!asksWork(p.role) || !!nounsOf(p.role)) &&
        only(p.company, ['names', 'kinds', 'industries', 'withSubsidiaries']),
    ) &&
    (spec.schools ?? []).every((s) => only(s, ['names'])) &&
    (spec.places ?? []).every((p) => only(p, ['names'])) &&
    !spec.keywords?.terms.length &&
    !spec.criteria?.length &&
    !spec.anyOf?.length &&
    !Object.values(spec.relationship ?? {}).some(has)
  );
}

/** The people of an ask when words can say all of it ("data scientists in New York"); undefined when some is unsaid. */
export const exactlyOf = (spec: QuerySpec): string | undefined => (saysAll(spec) ? groupOf(spec) : undefined);

/** Who is nearest to an ask nobody fits, in one clause: "3 data scientists you know, none in New York". */
export function widerOf(l: Ladder | undefined): string | undefined {
  const r = l?.rungs.find((x) => x.tier === 'near' || x.tier === 'related' || x.tier === 'former');
  if (!r) return undefined;
  if (r.said) return `${r.said.who} you know${r.said.gap}`;
  const n = r.rows.length;
  const who = `${n} ${n === 1 ? 'person' : 'people'} you know`;
  return r.tier === 'former' ? `${who} who used to work there` : `${who} in a related field`;
}

/** How many separate things the ask holds people to. */
function askedParts(spec: QuerySpec): number {
  const positions = asked(spec.positions);
  return (
    positions.filter((p) => p.role).length +
    positions.filter((p) => p.company).length +
    asked(spec.schools).length +
    asked(spec.places).length +
    (spec.keywords?.terms.length ? 1 : 0) +
    mustCriteria(spec).length
  );
}

/** Whom the ask is after, for the next step: the whole of it when it has several parts ("data scientists in New York"). */
export function wantedOf(spec: QuerySpec): string {
  // a job or a level no noun says is never dropped from what to look for
  const unsaid = asked(spec.positions).some((p) => asksWork(p.role) && !nounsOf(p.role));
  if (criterionOnly(spec) || unsaid) return fitting(spec);
  return askedParts(spec) > 1 && (spec.positions?.length || spec.schools?.length)
    ? groupOf(spec)
    : peopleOf(spec);
}

/**
 * What the model is told when nobody fits and nobody is close. About the whole ask: never "knows no data scientist"
 * when only data scientists in New York are missing.
 */
export function nobodyKnown(spec: QuerySpec, unread?: Unread): string {
  if (unread)
    return unread === 'down'
      ? 'Nobody could be checked for that right now: say so, never that nobody fits.'
      : 'Nobody was found, and not everyone could be checked for that yet: say so, never that nobody fits.';
  const unsaid = partsOf(spec).some((p) => p.unsaid);
  if (!unsaid && askedParts(spec) <= 1 && !mustCriteria(spec).length)
    return `The student knows no ${peopleOf(spec)}, and nobody close to that.`;
  if (saysAll(spec)) return `The student knows no ${groupOf(spec)}, and nobody close to that.`;
  return criterionOnly(spec)
    ? `Nobody the student knows clearly fits "${spec.ask}".`
    : 'The student knows nobody who fits the whole ask, and nobody close to that.';
}

/** "Nobody you know is a data scientist in New York. These are the data scientists you know, elsewhere." */
export function widenedLine(spec: QuerySpec, missed: string, n: number, unplaced: number): string {
  const role = asked(spec.positions).find((p) => p.role)?.role;
  const is = role && nounsOf(role)?.is;
  const where = whereOf(spec);
  const head = saysAll(spec) && is ? `Nobody you know ${is}${where}.` : missed;
  const { places: _p, ...rest } = spec;
  const who = `These are the ${groupOf(rest)} you know`;
  if (unplaced >= n) return `${head} ${who}; I can't tell where they live.`;
  return `${head} ${who}, elsewhere${unplaced ? " or in a city I can't see" : ''}.`;
}

/** People could not be read against a must-have: nobody at all right now, or only some of them so far. */
export type Unread = ReturnType<typeof notAllRead>;

/** What is said then in place of "nobody": nobody was found, which is not the same as nobody fits. */
export const unreadSaid = (unread: NonNullable<Unread>): string =>
  unread === 'down' ? "I can't check that right now." : 'I could not check everyone for that yet.';

// ---------- criteria, which are the student's words and never a topic ----------

/** Verbs a criterion opens with, so it reads on after "Nobody I can see". */
const VERB =
  /^(?:is|has|was|says|works|worked|lives|lived|studies|studied|hires|went|plays|played|speaks|invests|invested|builds|built|runs|ran|leads|led|mentions|posts|wants|knows|grew|started|founded|comes|raised|teaches|likes)\b/;
const COMPANY_IS = /^(?:the |their |current )?company (is|has|was) /;
const criterionText = (text: string) =>
  text
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());

/** After "I can't tell": "which are at seed stage", "which of them this is true of: ...". */
function whichOf(text: string): string {
  const t = criterionText(text);
  const verb = (v: string) => ({ is: 'are', has: 'have', was: 'were' })[v] ?? v;
  const company = COMPANY_IS.exec(t);
  if (company) return `which ${verb(company[1]!)} ${t.slice(company[0].length)}`;
  const own = /^(is|has|was) /.exec(t);
  if (own) return `which ${verb(own[1]!)} ${t.slice(own[0].length)}`;
  return VERB.test(t) ? `who ${t}` : `who this is true of: ${t}`;
}

/** The same about one person: "if the company is at seed stage", "if this person is hiring". */
function ifOf(text: string): string {
  const t = criterionText(text);
  if (COMPANY_IS.test(t)) return `if the ${t.replace(/^(?:the |their |current )/, '')}`;
  return VERB.test(t) ? `if this person ${t}` : `if this is true: ${t}`;
}

const criterionOnly = (spec: QuerySpec) => mustCriteria(spec).length > 0 && !partsOf(spec).length;

/** An ask that is only a criterion, in the student's words: "Nobody I can see says they are hiring right now." */
function missedCriterion(spec: QuerySpec): string {
  const all = mustCriteria(spec);
  const t = criterionText(all[0]!.text);
  if (all.length === 1 && COMPANY_IS.test(t))
    return `Nobody I can see is at a company that ${t.replace(/^(?:the |their |current )?company /, '')}.`;
  return all.length === 1 && VERB.test(t) ? `Nobody I can see ${t}.` : `Nobody I can see fits "${spec.ask}".`;
}

// ---------- the nearest people: everything fits but one thing ----------

const NEAR_MAX = 5;

/** One part of an ask that can be let go of, and how its absence is said of one person and of all of them. */
interface Gap {
  without: QuerySpec;
  /** the part, after "none" or "not": "in New York", "at startups" */
  part?: string;
  criterion?: string;
  why: (p: Person | undefined, unknown: boolean) => string;
}

/** A role that still says what someone does once its level is let go of. */
const worksWithoutLevel = (r: RoleSpec) => !!(r.titles?.length || r.families?.length || r.founder);

const LEVEL_IN_TITLE =
  /^(?:(?:senior|junior|head|vp|vice president|director|chief) (?:of )?)?(.+?)(?: (?:manager|lead|leader|director|head|vp|executive|associate|analyst|intern|principal|partner))?$/i;
/** The kind of work a title puts a level on ("banking manager", "VP of finance"); undefined for a job of its own. */
function fieldOfLevel(title: string): TitleFamily | undefined {
  const field = LEVEL_IN_TITLE.exec(title.trim())?.[1];
  return field && field !== title.trim() ? fieldFamily(field) : undefined;
}
/** A role of such titles and nothing else, as its kinds of work at any level. */
function anyLevelOf(r: RoleSpec): RoleSpec | undefined {
  if (hasLevel(r) || r.founder || r.families?.length || !r.titles?.length) return undefined;
  const fields = r.titles.map(fieldOfLevel);
  return fields.every((f): f is TitleFamily => !!f) ? { families: [...new Set(fields)] } : undefined;
}

function gapsOf(spec: QuerySpec): Gap[] {
  const out: Gap[] = [];
  const role = asked(spec.positions).some((p) => p.role);
  const edit = (f: (s: QuerySpec) => void) => {
    const s = structuredClone(spec);
    f(s);
    return s;
  };
  if (partsOf(spec).length)
    for (const [i, c] of (spec.criteria ?? []).entries())
      if ((c.need ?? 'must') === 'must')
        out.push({
          // kept in its place as a nice to have: what was read of the others is filed under their number
          without: edit((s) => {
            s.criteria![i]!.need = 'nice';
          }),
          criterion: c.text,
          why: (_p, unknown) =>
            unknown ? `I can't tell ${ifOf(c.text)}` : `Does not fit this part: ${criterionText(c.text)}`,
        });
  if (asked(spec.schools).some((s) => s.gradFrom !== undefined || s.gradTo !== undefined))
    out.push({
      without: edit((s) => {
        for (const x of s.schools ?? []) {
          delete x.gradFrom;
          delete x.gradTo;
        }
      }),
      part: 'in that class year',
      why: (_p, unknown) => (unknown ? "I can't tell when they graduated" : 'Graduated in another year'),
    });
  if (!role) return out;
  if (asked(spec.positions).some((p) => p.startedWithinYears || p.endedWithinYears))
    out.push({
      without: edit((s) => {
        for (const p of s.positions ?? []) {
          delete p.startedWithinYears;
          delete p.endedWithinYears;
        }
      }),
      part: 'in that time',
      why: (_p, unknown) => (unknown ? "I can't tell when they started" : 'Not in that time'),
    });
  // the same work at another level is closer than the same level somewhere else
  if (
    asked(spec.positions).some(
      (p) => p.role && ((hasLevel(p.role) && worksWithoutLevel(p.role)) || anyLevelOf(p.role)),
    )
  )
    out.push({
      without: edit((s) => {
        for (const p of asked(s.positions)) {
          const any = p.role && anyLevelOf(p.role);
          if (any) p.role = any;
          else if (p.role && worksWithoutLevel(p.role)) {
            delete p.role.seniority;
            delete p.role.seniorityAtLeast;
          }
        }
      }),
      part: 'at that level',
      why: (_p, unknown) => (unknown ? "I can't tell what level they are" : 'Not at that level'),
    });
  const places = placesOf(spec);
  if (places)
    out.push({
      without: edit((s) => {
        s.places = (s.places ?? []).filter((p) => p.negate || p.need === 'nice');
      }),
      part: `in ${places}`,
      why: (p, unknown) => placeGap(p, places, unknown),
    });
  const companies = companyWords(spec);
  if (companies.length) {
    const at = orList(companies);
    out.push({
      without: edit((s) => {
        for (const p of asked(s.positions)) if (p.role) delete p.company;
        s.positions = s.positions!.filter((p) => p.role || p.negate);
      }),
      part: `at ${at}`,
      why: (p, unknown) => {
        const org = p?.currentOrganizationRaw;
        if (unknown) return `I can't tell if they are at ${at}`;
        return org ? `At ${org}, not at ${at}` : `Not at ${at}`;
      },
    });
  }
  const schools = asked(spec.schools).flatMap((s) => s.names);
  if (schools.length)
    out.push({
      without: edit((s) => {
        s.schools = (s.schools ?? []).filter((x) => x.negate || x.need === 'nice');
      }),
      part: `from ${orList(schools)}`,
      why: (p, unknown) => {
        if (unknown) return `I can't tell if they went to ${orList(schools)}`;
        return p?.school ? `Went to ${p.school}, not ${orList(schools)}` : `Did not go to ${orList(schools)}`;
      },
    });
  return out;
}

/** The one thing off about someone listed without the city: where they live instead. */
export function placeGap(p: Person | undefined, place: string, unknown = !p?.location): string {
  if (unknown) return "I can't tell where they live";
  return p?.location ? `Lives in ${p.location}, not ${place}` : `Not in ${place}`;
}

interface Near {
  rows: LadderRow[];
  said: { who: string; gap: string };
  /** the part nobody is sure to meet is a criterion */
  unsure: boolean;
  label?: string;
}

/**
 * The closest people: who fits all but one thing, else who does the work asked for and misses a part Orbit can look
 * up, whatever a criterion says of them ("engineers at seed stage startups": the engineers, at companies that are not).
 */
function closest(world: SearchWorld, set: SearchSet, skip: ReadonlySet<string>): Near | undefined {
  const one = near(world, set, skip, set.spec);
  if (one || !mustCriteria(set.spec).length || criterionOnly(set.spec)) return one;
  const loose = structuredClone(set.spec);
  for (const c of loose.criteria ?? []) c.need = 'nice';
  const two = near(world, set, skip, loose);
  return two && { ...two, label: 'Closest to what you asked' };
}

/** The people who fit but for exactly one part of the ask, each with that one thing in words. */
function near(
  world: SearchWorld,
  set: SearchSet,
  skip: ReadonlySet<string>,
  spec: QuerySpec,
): Near | undefined {
  // still possible after the search: nothing said no, something is unknown
  const open = new Set(set.result.rows.map((r) => r.id));
  const seen = new Set(skip);
  const rows: LadderRow[] = [];
  let said: Near['said'] | undefined;
  let unsure = false;
  for (const g of gapsOf(spec)) {
    // a job or a school that was read was read with the part let go of here; a criterion is the same question
    const judged = g.criterion
      ? set.judged
      : new Map(
          [...set.judged].map(([id, a]) => [id, new Map([...a].filter(([k]) => k.startsWith('criterion:')))]),
        );
    const r = runSpec(g.without, world.docs, world.ctx, { judged, onlyIds: onlyIdsOfSet(set.id) });
    const fits = (x: Row) =>
      (x.band === 'strong' || x.band === 'likely') &&
      !seen.has(x.id) &&
      !x.checks.some((c) => c.need === 'must' && c.unread);
    const all = r.rows.filter(fits);
    const maybe = all.filter((x) => open.has(x.id));
    const rest = all.filter((x) => !open.has(x.id));
    if (!all.length) continue;
    for (const x of all) seen.add(x.id);
    if (!said) {
      const list = g.criterion && maybe.length ? maybe : all;
      unsure = !!g.criterion && maybe.length > 0;
      const n = list.length;
      said = {
        who: `${n} ${groupOf(g.without, n)}`,
        gap: g.criterion
          ? unsure
            ? n === 1
              ? `; I can't tell ${ifOf(g.criterion)}`
              : `; I can't tell ${whichOf(g.criterion)}`
            : `, but not the rest of it`
          : maybe.length
            ? `, ${n === 1 ? 'not' : 'none'} that I can see ${g.part}`
            : `, ${n === 1 ? 'not' : 'none'} ${g.part}`,
      };
    }
    for (const x of [...maybe, ...rest]) {
      if (rows.length >= NEAR_MAX) break;
      const p = world.people.get(x.id);
      rows.push({
        personId: x.id,
        name: x.name,
        title: p?.currentTitle,
        company: p?.currentOrganizationRaw,
        tier: 'near',
        why: g.why(p, open.has(x.id)),
        warmth: world.ctx.rel(x.id)?.band ?? 'faint',
      });
    }
  }
  return said && { rows, said, unsure };
}

/** Each requirement of the ask on its own, so each can be counted: the company, the kind of work, the school, the place. */
export function partsOf(spec: QuerySpec): AskPart[] {
  const parts: AskPart[] = [];
  const base = { ask: spec.ask };
  for (const p of (spec.positions ?? []).filter((x) => !x.negate)) {
    const past = p.when === 'past';
    const company = p.company;
    const role = p.role;
    // founders and nothing beside it: at a level, or one of several jobs, they are worded with the rest
    const founder = !!role?.founder && !hasLevel(role) && !role.titles?.length && !role.families?.length;
    if (company?.yc) {
      parts.push({
        one: founder ? 'is a YC founder' : 'is at a YC company',
        many: founder ? 'are YC founders' : 'are at YC companies',
        sub: { ...base, positions: [{ ...p, role: founder ? role : undefined }] },
      });
    } else if (founder) {
      parts.push({
        one: 'is a founder',
        many: 'are founders',
        sub: { ...base, positions: [{ role, when: p.when }] },
      });
    }
    if (company?.names?.length) {
      const where = orList(company.names);
      parts.push({
        one: past ? `used to work at ${where}` : `is at ${where}`,
        many: past ? `used to work at ${where}` : `are at ${where}`,
        sub: { ...base, positions: [{ company: { names: company.names }, when: p.when }] },
      });
    }
    if (company?.kinds?.length) {
      const where = orList(company.kinds.map((k) => KIND_SAYS[k][0]));
      const many = orList(company.kinds.map((k) => KIND_SAYS[k][1]));
      parts.push({
        one: past ? `used to work at ${where}` : `is at ${where}`,
        many: past ? `used to work at ${many}` : `are at ${many}`,
        sub: { ...base, positions: [{ company: { kinds: company.kinds }, when: p.when }] },
      });
    }
    if (asksWork(role) && !founder) {
      const noun = nounsOf(role);
      const at = hasLevel(role) ? ' at that level' : '';
      parts.push({
        one: noun?.is ?? `does that job${at}`,
        many: noun?.are ?? `do that job${at}`,
        sub: { ...base, positions: [{ role, when: p.when }] },
        ...(noun ? {} : { unsaid: true }),
      });
    }
  }
  for (const s of (spec.schools ?? []).filter((x) => !x.negate)) {
    const where = orList(s.names);
    parts.push({
      one: `went to ${where}`,
      many: `went to ${where}`,
      sub: { ...base, schools: [{ names: s.names }] },
    });
  }
  for (const pl of (spec.places ?? []).filter((x) => !x.negate)) {
    const where = orList(pl.names.map(placeName));
    parts.push({
      one: `is in ${where}`,
      many: `are in ${where}`,
      sub: { ...base, places: [{ names: pl.names }] },
    });
  }
  if (spec.keywords && !spec.keywords.negate && spec.keywords.terms.length) {
    const what = orList(spec.keywords.terms.slice(0, 2));
    parts.push({
      one: `works in ${what}`,
      many: `work in ${what}`,
      sub: { ...base, keywords: { terms: spec.keywords.terms } },
    });
  }
  const quiet = spec.relationship?.quietForDays;
  if (quiet) {
    const span = quiet >= 365 ? 'a year' : quiet >= 60 ? `${Math.round(quiet / 30)} months` : `${quiet} days`;
    parts.push({
      one: `has been out of touch for ${span}`,
      many: `have been out of touch for ${span}`,
      sub: { ...base, relationship: { quietForDays: quiet } },
    });
  }
  const contact = contactPart(spec);
  if (contact) {
    const [one, many] = CONTACT_SAYS[contact.contact!];
    parts.push({ one, many, sub: { ...base, relationship: contact } });
  }
  return parts;
}

/** The contact filter after "Nobody you know ..." and after a count. */
const CONTACT_SAYS: Record<ContactFilter, [string, string]> = {
  not_talked: ['is someone you haven’t talked to', 'are people you haven’t talked to'],
  not_contacted: ['is someone you haven’t messaged', 'are people you haven’t messaged'],
  talked: ['is someone you’ve talked to', 'are people you’ve talked to'],
  contacted: ['is someone you’ve messaged', 'are people you’ve messaged'],
  no_reply: ['is waiting on your message', 'have not replied to you'],
};

/** Who the ask is after, as a person to know: "a YC founder", "someone at Stripe", "someone who went to Berkeley". */
export function aboutOf(spec: QuerySpec): string | undefined {
  const first = partsOf(spec).find((p) => !p.unsaid)?.one;
  if (!first || /out of touch|you(?:’ve|\shaven’t)|your message/.test(first)) return undefined;
  if (/^is an? /.test(first)) return first.replace(/^is /, '');
  if (/^is /.test(first)) return `someone ${first.replace(/^is /, '')}`;
  return `someone who ${first}`;
}

/**
 * Which part of an ask nobody you know fits, in plain words: "Nobody you know went to Berkeley. 11 are at Stripe, and
 * 3 are in San Francisco." Counted on the same people the search read, one requirement at a time. Undefined when there
 * is nothing to say (a single requirement that people do meet, or an ask with no parts to count).
 */
export function explainMiss(set: SearchSet, world: SearchWorld): string | undefined {
  const parts = partsOf(set.spec);
  // a widened set holds the widened ask's answers, and it was widened because nobody was left to read for this one
  const unread = set.relaxed ? undefined : notAllRead(set);
  if (!parts.length) {
    if (unread) return unreadSaid(unread);
    return mustCriteria(set.spec).length ? missedCriterion(set.spec) : undefined;
  }
  const counted = parts.map((p) => {
    const r = runSpec(p.sub, world.docs, world.ctx, { judged: set.judged });
    return { ...p, n: r.counts.strong + r.counts.likely };
  });
  const none = counted.filter((p) => p.n === 0);
  const some = counted.filter((p) => p.n > 0 && !p.unsaid);
  const countLine = (list: typeof counted) =>
    list.map((p) => `${p.n} ${p.n === 1 ? p.one : p.many}`).join(', ');
  if (none.some((p) => p.unsaid))
    return `Nobody you know fits ${counted.length > 1 ? 'all of ' : ''}that.${some.length ? ` ${countLine(some)}.` : ''}`;
  if (none.length) {
    const said =
      none.length === 1
        ? none[0]!.one
        : `${none
            .slice(0, -1)
            .map((p) => p.one)
            .join(', ')} or ${none.at(-1)!.one}`;
    const head = `Nobody you know ${said}.`;
    return some.length ? `${head} ${countLine(some)}.` : head;
  }
  if (unread) return unreadSaid(unread);
  if (!some.length) return 'Nobody you know fits all of that.';
  if (some.length === 1) return `Nobody you know fits that, though ${countLine(some)}.`;
  // "none is both" only when these are all there is to the ask: with more to it, someone can be both
  const none2 = saysAll(set.spec) ? `, but none is ${some.length === 2 ? 'both' : `all ${some.length}`}` : '';
  return `Nobody you know fits all of it. ${countLine(some)}${none2}.`;
}

/** Words of a criterion that say nothing about a field. */
const STOP = new Set('works work working with have from that they into about people'.split(' '));

/**
 * The people a draft may go to when nobody fits: a related field, then who used to work there. Every word of a
 * criterion counts here, and where they live does not, as it always has for drafts. Left out: someone nobody has read
 * against a must-have criterion.
 */
export async function nearestToWrite(set: SearchSet): Promise<LadderRung[]> {
  const world = worldOfSet(set.id);
  if (!world || !hasSubject(set.spec)) return [];
  const orgs = new Map((await allCompanies().catch(() => [])).map((o) => [o.id, o]));
  const words = distinct([
    ...fieldWords(set.spec),
    ...(set.spec.criteria ?? [])
      .flatMap((c) => c.text.toLowerCase().split(/[^a-z0-9]+/))
      .filter((w) => w.length > 3 && !STOP.has(w)),
  ]);
  const close = related(world, set.spec, orgs, new Set(), words);
  const before = former(world, set, new Set(close.map((r) => r.personId)));
  const mustRead = mustCriteria(set.spec).length > 0;
  const mayWrite = (r: LadderRow) => !mustRead || set.judgedIds.has(r.personId);
  const rungs: LadderRung[] = [
    { tier: 'related', label: RUNG_LABELS.related, rows: close.filter(mayWrite) },
    {
      tier: 'former',
      label: RUNG_LABELS.former,
      rows: before.slice(0, LADDER_ROWS - close.length).filter(mayWrite),
    },
  ];
  return rungs.filter((r) => r.rows.length);
}

/**
 * The free rungs for a kept set whose answer had nobody who fits. Empty only when the student has nobody in Orbit at
 * all, or the ask was only about the tie ("people I have not talked to in a year").
 */
export async function climbLadder(
  user: Pick<User, 'id'>,
  set: SearchSet,
  opts: { now?: Date; signal?: AbortSignal } = {},
): Promise<Ladder> {
  const topic = topicOf(set.spec);
  const world = worldOfSet(set.id);
  if (!world || !hasSubject(set.spec)) return { topic, rungs: [], nearFit: false };
  const orgs = new Map((await allCompanies().catch(() => [])).map((o) => [o.id, o]));
  const shown = new Set<string>();
  const rungs: LadderRung[] = [];
  const push = (tier: LadderTier, rows: LadderRow[], said?: LadderRung['said'], label?: string) => {
    if (!rows.length) return;
    for (const r of rows) shown.add(r.personId);
    rungs.push({ tier, label: label ?? RUNG_LABELS[tier], rows, ...(said ? { said } : {}) });
  };
  // who used to work there says more than "not there now", so those people keep their own tier
  const before = former(world, set, shown);
  const close = closest(world, set, new Set(before.map((r) => r.personId)));
  if (close) push('near', close.rows, close.said, close.label);
  push('related', related(world, set.spec, orgs, new Set([...shown, ...before.map((r) => r.personId)])));
  push('former', before);
  push('intro', await intros(user, world, set.spec, shown, opts.now ?? new Date(), opts.signal));
  const nearFit = rungs.some((r) => r.tier === 'near' || r.tier === 'related' || r.tier === 'former');
  const listed = rungs.reduce((n, r) => n + r.rows.length, 0);
  // someone to ask is always worth a line; fewer when the rungs above already show people
  if (listed < 6)
    push('connector', await connectors(user.id, world, shown, listed ? 2 : CONNECTORS, aboutOf(set.spec)));
  // a card the student reads at a glance: the best tiers first, LADDER_ROWS people in all
  let room = LADDER_ROWS;
  const kept = rungs
    .map((r) => {
      const rows = r.rows.slice(0, Math.max(0, room));
      room -= rows.length;
      return { ...r, rows };
    })
    .filter((r) => r.rows.length);
  // everything Orbit can look up fits someone: what is missing is only what nobody could tell
  const missed =
    close?.unsure && !notAllRead(set)
      ? 'Nobody you know fits all of it for certain.'
      : explainMiss(set, world);
  return { topic, rungs: kept, nearFit, missed };
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [NEIGHBOURS, BAND_WORD, KIND_SAYS]) Object.setPrototypeOf(table, null);
