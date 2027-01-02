/**
 * A thin search, looked at again through friends: everyone the student's friends and fellow group members share, asked
 * of the server by plain words (POST /friends/find) and then judged by Orbit's own search engine, so the same rules
 * decide as for the student's own people. The words only have to be generous; the engine decides who fits.
 *
 * What a friend shares is thin (name, title, company, school, how well they know them), so a part of the ask it cannot
 * answer is left out and named in `notChecked`, and an ask that rests on such a part is not run at all. Nothing here is
 * stored, and every row keeps whom to ask: an intro ask goes to the friend, never to their contact.
 */
import type { FriendsFindPerson, FriendsFindRequest, User } from '@orbit/core';
import { normalizeTitle } from '@orbit/core';
import {
  buildPersonDoc,
  type CompiledSpec,
  compileSpec,
  type DocPerson,
  EVIDENCE_RANK,
  evaluateDoc,
  foldSchoolText,
  hashString,
  isLevelOnly,
  keysFor,
  lintSpec,
  orgKey,
  type PersonDoc,
  type PositionSpec,
  type QuerySpec,
  type RelationshipSpec,
  type Row,
  readTitle,
  runSpec,
  type SchoolLookup,
  type SearchContext,
  type SearchSeniority,
  type TitleFamily,
} from '@orbit/core/search';
import { db } from '../../db/schema';
import { flagOn } from '../flags';
import { findThroughFriends, friendsAvailable } from '../friends';
import { aboutMe, schoolsOf } from '../selfProfile';
import { companyFacts, schoolIndex } from './data';

export interface ThroughVia {
  friendUserId: string;
  /** the friend's or classmate's name */
  name: string;
  /** "friend", or the group's short name */
  label: string;
  /** the person's id in that owner's network: what an intro ask names */
  targetId: string;
  closeness: 1 | 2 | 3;
}

export interface ThroughRow {
  /** stable across runs: derived from the first via */
  key: string;
  name: string;
  title?: string;
  company?: string;
  school?: string;
  photoUrl?: string;
  /** built from the public slug only */
  linkedinUrl?: string;
  band: 'strong' | 'likely';
  /** the strongest words behind the match, as the engine gives them */
  evidence?: string;
  /** closest first */
  via: ThroughVia[];
}

export interface ThroughResult {
  /** best first; at most `limit` (default 25) */
  rows: ThroughRow[];
  /** how many people fit before the cut */
  total: number;
  /** how many friends and classmates were searched */
  owners: number;
  /**
   * filters of the ask that a friend's shared data cannot answer and were therefore not applied, in plain words for
   * the chat to say once, e.g. ["where they live"]. "what kind of company it is" is here when `unsure` is not 0: that
   * filter did rule out the companies Orbit knows
   */
  notChecked: string[];
  /**
   * people who fit everything else, at a company Orbit knows too little about to say whether it is the kind asked for
   * ("engineers at seed-stage startups"). Only counted: they are in neither `rows` nor `total`
   */
  unsure: number;
  /** more people had the words looked for than the server hands back at once, so `total` and `unsure` may be low */
  partial: boolean;
  /** whose search this was and what it asked, so a kept result never answers another one (see `throughOfSet`) */
  asked?: ThroughCheck;
}

/** One search by one student: the same for the same spec, whatever words it was asked in. */
export interface ThroughCheck {
  userId: string;
  hash: string;
}

const ROWS = 25;
/** The most the server hands back for one ask. */
const CANDIDATES = 400;
/** The server's limits on one list of words. */
const TERMS = 24;
const TERM_MIN = 2;
const TERM_MAX = 60;

// ---- what an ask can be asked of a friend's people ------------------------------------------------------------------

/** Anything about the student's own history with a person: a friend's contact has none. The school is not history. */
function asksHistory(rel: RelationshipSpec | undefined): boolean {
  if (!rel) return false;
  const { alumOfMySchool: _a, mySchoolLevel: _l, withGroup: _g, ...history } = rel;
  return Object.values(history).some((v) => v !== undefined && !(Array.isArray(v) && !v.length));
}

const isMust = (x: { need?: 'must' | 'nice' }) => (x.need ?? 'must') === 'must';

/** The ask without what a friend's row cannot answer, and the names of what was left out. */
function answerable(input: QuerySpec): { spec: QuerySpec; notChecked: string[] } {
  const spec = structuredClone(input);
  const left = new Set<string>();
  if (spec.places?.length) left.add('where they live');
  delete spec.places;
  // ids first: an anyOf group names positions, by their place in the list when they carry none
  const positions = (spec.positions ?? []).map((p, i): PositionSpec => ({ ...p, id: p.id ?? `p${i}` }));
  spec.positions = positions.filter((p) => {
    // "never at Stripe" can only be held against the job they have now and what their headline says
    if (p.when === 'past' || p.endedWithinYears !== undefined || (p.when === 'ever' && p.negate))
      left.add('where they used to work');
    if (p.when === 'past' || p.endedWithinYears !== undefined) return false;
    if (p.startedWithinYears !== undefined) left.add('when they started the job');
    delete p.startedWithinYears;
    return true;
  });
  const kept = new Set(spec.positions.map((p) => p.id));
  const groups = (spec.anyOf ?? []).map((g) => g.filter((id) => kept.has(id))).filter((g) => g.length);
  if (groups.length) spec.anyOf = groups;
  else delete spec.anyOf;
  spec.schools = (spec.schools ?? []).filter((s) => {
    if (s.fields?.length) left.add('what they studied');
    if (s.degree?.length) left.add('their degree');
    if (s.gradFrom !== undefined || s.gradTo !== undefined) left.add('their class year');
    delete s.fields;
    delete s.degree;
    delete s.gradFrom;
    delete s.gradTo;
    return s.names.length > 0;
  });
  // a topic that has to be absent still rules out whoever's title names it; one that only ranks does nothing here
  if (spec.keywords?.terms.length && !(spec.keywords.negate && isMust(spec.keywords))) {
    left.add('the topic');
    delete spec.keywords;
  }
  if (spec.criteria?.length) left.add('the nice to haves');
  delete spec.criteria;
  if (spec.like) left.add('who they are like');
  delete spec.like;
  delete spec.exclude;
  delete spec.refine;
  delete spec.relationship;
  return { spec, notChecked: [...left] };
}

/** What an ask says of the company besides its name: answered from what Orbit knows of companies, often nothing. */
const COMPANY_FACTS = ['kinds', 'stages', 'sizeMin', 'sizeMax', 'industries'] as const;

/**
 * The ask without those, to tell who is left open by them alone. Undefined when it has none. A part that asked nothing
 * else is gone, and so is a choice it was one side of: the right kind of company would have settled it.
 */
function withoutCompanyFacts(input: QuerySpec): QuerySpec | undefined {
  const spec = structuredClone(input);
  let some = false;
  const gone = new Set<string>();
  for (const p of spec.positions ?? []) {
    const c = p.company;
    if (!c || COMPANY_FACTS.every((k) => c[k] === undefined || (Array.isArray(c[k]) && !c[k].length)))
      continue;
    some = true;
    for (const k of COMPANY_FACTS) delete c[k];
    if (!c.names?.length && !c.yc) delete p.company;
    if (p.negate || (!p.role && !p.company)) gone.add(p.id!);
  }
  if (!some) return undefined;
  const groups = spec.anyOf ?? [];
  const open = groups.filter((g) => !g.some((id) => gone.has(id)));
  // a member of a choice that is gone is no must of its own
  for (const id of groups.flat()) if (!open.some((g) => g.includes(id))) gone.add(id);
  spec.positions = spec.positions?.filter((p) => !gone.has(p.id!));
  if (open.length) spec.anyOf = open;
  else delete spec.anyOf;
  return spec;
}

// ---- the words the server looks for ---------------------------------------------------------------------------------

/**
 * Words a title in each kind of work has, the plainest first: what core's own patterns (search/titles.ts) read as that
 * work, cut down to how those words start. The server finds a term only where a word starts ("hr" in "HRBP", never in
 * "three"), so a word written as one with another needs its own entry ("cofounder", "bizops"). Generous on purpose.
 */
export const FAMILY_STEMS: Record<TitleFamily, string[]> = {
  // "CEO" and "CTO" of a small company, and "Building Nimbus", are likely founders to the engine
  founder:
    'founder|cofounder|founding|ceo|cto|chief|building|owner|stealth|started|fundador|gründer|fondat|创始人|联合创始人|創業者|共同創業者|창업자|공동창업자'.split(
      '|',
    ),
  executive:
    'chief|president|general manager|managing director|executive|vp|svp|evp|ceo|cto|coo|cfo|cpo|cmo'.split(
      '|',
    ),
  engineering:
    'engineer|developer|software|swe|sde|programmer|coder|stack|fullstack|front|back|devops|sre|reliability|infrastructure|platform|firmware|embedded|hardware|robotics|mobile|ingeni|ingéni|entwickler'.split(
      '|',
    ),
  data_ml:
    'data|machine learning|scientist|quant|analytics|statistic|deep learning|computer vision|nlp|llm|ml|ai'.split(
      '|',
    ),
  research: 'research|scientist|phd|ph.d|postdoc|post-doc|doctoral|professor'.split('|'),
  product: 'product|program manager|pm|apm|tpm|cpo'.split('|'),
  design: 'design|ux|user research|creative director|art director|illustrator'.split('|'),
  sales:
    'sales|account exec|account manager|business development|bizdev|biz dev|partnership|revenue|gtm|go to market|go-to-market|sdr|bd|solutions consultant'.split(
      '|',
    ),
  marketing:
    'market|brand|content|communications|comms|social media|public relations|seo|demand gen|cmo|mkt'.split(
      '|',
    ),
  growth: 'growth|user acquisition|lifecycle|retention'.split('|'),
  operations:
    'operations|ops|bizops|chief of staff|project manager|program coordinator|supply chain|logistics|procurement|coo'.split(
      '|',
    ),
  finance:
    'financ|accountant|accounting|trader|trading|controller|treasury|audit|tax|cpa|fp&a|wealth|asset management|hedge fund|equity research|credit|portfolio manager|actuar|cfo|pm'.split(
      '|',
    ),
  investing:
    'invest|venture|vc|partner|principal|angel|capital|private equity|growth equity|family office|scout|gp|associate|analyst|managing director|vp'.split(
      '|',
    ),
  consulting: 'consult|engagement manager|case team|business analyst'.split('|'),
  banking: 'bank|mergers|m&a|capital markets|leveraged finance|restructuring|coverage|ecm|dcm|ib'.split('|'),
  legal: 'counsel|attorney|law|legal|paralegal|jd|llp'.split('|'),
  people_recruiting:
    'recruit|talent|sourcer|people|human resources|hr|university relations|executive search|headhunter|staffing'.split(
      '|',
    ),
  customer: 'customer|support engineer|solutions engineer|implementation|onboarding'.split('|'),
  education_academia: 'professor|lectur|teach|instructor|tutor|dean|faculty|educat|curriculum'.split('|'),
  healthcare:
    'physician|doctor|nurse|surgeon|clinic|medical|resident|pharmac|dentist|therapist|paramedic|emt|healthcare|md'.split(
      '|',
    ),
  student:
    'student|undergrad|candidate|class of|freshman|sophomore|junior|senior at|senior @|rising|incoming|estudiante|etudiant'.split(
      '|',
    ),
  creator: 'creator|youtuber|podcast|writer|author|influencer|streamer|newsletter'.split('|'),
  policy_government:
    'policy|government|legislat|congress|senat|assembly|council|mayor|diplomat|foreign service|civil servant|state department|white house|regulatory|public affairs|public sector|federal'.split(
      '|',
    ),
  media:
    'journalist|reporter|editor|producer|newsroom|broadcast|anchor|correspondent|filmmaker|photographer|videographer'.split(
      '|',
    ),
  life_sciences:
    'biotech|biolog|chemist|biochem|pharma|genomic|neuroscien|immunolog|molecular|life science|clinical research|wet lab|bioinformatic|bioengineer'.split(
      '|',
    ),
  real_estate: 'real estate|realtor|broker|property manag|leasing|acquisitions'.split('|'),
  military:
    'army|navy|air force|marine|veteran|national guard|lieutenant|sergeant|captain|officer candidate|rotc|space force|coast guard|usmc|usaf'.split(
      '|',
    ),
};

/** Words for a level asked for with no job beside it ("interns", "VPs"); a level without one cannot be looked for. */
const LEVEL_STEMS: Partial<Record<SearchSeniority, string[]>> = {
  intern: ['intern', 'summer analyst', 'summer associate', 'co-op'],
  student: ['student', 'undergrad', 'candidate', 'class of', 'freshman', 'sophomore', 'junior', 'senior'],
  senior: ['senior', 'sr'],
  manager: ['manager', 'mgr'],
  director_head: ['director', 'head'],
  vp: ['vp', 'svp', 'evp', 'vice president'],
  c_level: [
    'chief',
    'president',
    'partner',
    'managing director',
    'founder',
    'cofounder',
    'ceo',
    'cto',
    'coo',
    'cfo',
  ],
};

/** How people write what core writes out: its normal form, then the spellings found in a title as written. */
const WRITTEN: [string, string[]][] = [
  ['software engineer', ['swe', 'sde']],
  ['founder', ['cofounder']],
  ['product manager', ['pm', 'apm']],
  ['program manager', ['tpm']],
  ['vice president', ['vp', 'svp', 'evp']],
  ['managing director', ['md']],
  ['investment banking', ['ib']],
  ['venture capital', ['vc']],
  ['business development', ['bizdev', 'biz dev']],
  ['mergers acquisitions', ['m&a']],
  ['financial planning analysis', ['fp&a']],
  ['sales trading', ['s&t']],
  ['chief executive officer', ['ceo']],
  ['chief technology officer', ['cto']],
  ['chief operating officer', ['coo']],
  ['chief financial officer', ['cfo']],
  ['chief product officer', ['cpo']],
  ['chief marketing officer', ['cmo']],
  ['people', ['hr']],
  ['marketing', ['mktg']],
  ['fullstack', ['full stack', 'full-stack']],
  ['frontend', ['front end', 'front-end']],
  ['backend', ['back end', 'back-end']],
  ['ml', ['machine learning']],
  ['ai', ['artificial intelligence']],
  ['ux', ['user experience']],
];

/** What a title asked for by name needs to contain: its most telling word (all of them are needed), and short forms. */
function wordingTerms(title: string): string[] {
  const words = normalizeTitle(title).split(' ').filter(Boolean);
  const telling = words.filter((w) => !isLevelOnly(w));
  const main = [...(telling.length ? telling : words)].sort((a, b) => b.length - a.length)[0];
  if (!main) return [];
  const all = ` ${words.join(' ')} `;
  return [
    main.length > 4 ? main.replace(/s$/, '') : main,
    ...WRITTEN.filter(([said]) => all.includes(` ${said} `) || all.includes(` ${said}s `)).flatMap(
      ([, written]) => written,
    ),
  ];
}

type Position = CompiledSpec['positions'][number];

/** The words for one position's job, a list per thing asked; empty when nothing in a title can be looked for. */
function roleTerms(p: Position): string[][] {
  const role = p.spec.role;
  if (!role) return [];
  // "technical founders" are founders first; "founders, engineers" are either
  if (role.founder && !role.either) return [FAMILY_STEMS.founder];
  const work = p.families
    ? p.broad
      ? [
          ...[...p.families].map((f) => FAMILY_STEMS[f]),
          p.wordings.flatMap(wordingTerms),
          p.jobs.flatMap((j) => j.distinct),
        ]
      : // a list for each job, so that the other names of the first never crowd out the second
        [...p.jobs.map((j) => j.wordings.flatMap(wordingTerms)), p.distinct]
    : p.titleWords.map(wordingTerms);
  const all = [...(role.founder ? [FAMILY_STEMS.founder] : []), ...work].filter((l) => l.length);
  if (all.length) return all;
  // only an exact level: "director or above" is mostly titles no word gives away
  const levels = [...(p.seniorities ?? [])].map((s) => LEVEL_STEMS[s]);
  return levels.length && levels.every((l) => l) ? (levels as string[][]) : [];
}

/** Other ways a company core knows by several names is written, by its key. */
const COMPANY_WRITTEN: Record<string, string[]> = {
  'boston consulting group': ['bcg'],
  'jpmorgan chase': ['jpmorgan', 'jp morgan', 'j.p. morgan', 'j.p.morgan', 'jpmc', 'chase'],
  pwc: ['pricewaterhouse', 'price waterhouse'],
  ey: ['ernst'],
  'goldman sachs': ['goldman'],
  'bank of america': ['bofa'],
  meta: ['facebook'],
  // one letter is too short to look for
  x: ['x.com', 'twitter'],
};
Object.setPrototypeOf(COMPANY_WRITTEN, null);

function companyTerms(p: Position, ctx: SearchContext): string[][] {
  const c = p.spec.company;
  return (c?.names ?? []).map((name) => {
    const own = orgKey(name);
    const keys = new Set(keysFor(name, c?.withSubsidiaries !== false));
    if (c?.withSubsidiaries !== false)
      for (const [k, f] of ctx.facts.byKey) if (f.parentKey && f.parentKey === own) keys.add(k);
    // a two-letter subsidiary ("gs") is in half of all names
    return [name, own, ...(COMPANY_WRITTEN[own] ?? []), ...[...keys].filter((k) => k.length > 2)];
  });
}

function schoolTerms(names: string[], ctx: SearchContext): string[][] {
  return names.map((name) => {
    const canonical = ctx.schools?.lookup(name);
    if (!canonical) return [name];
    const whole = foldSchoolText(canonical);
    // "cal" is in every University of California: a short name counts only when it is not a piece of a longer one
    return [name, canonical, ...(ctx.schools?.namesOf(canonical) ?? [])].filter(
      (n) => n.trim().length > 3 || !whole.includes(foldSchoolText(n)),
    );
  });
}

/** Whether the server would find `term` in `text`: where a word starts, after anything but a letter or a digit. */
function atWordStart(text: string, term: string): boolean {
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1))
    if (!/[\p{L}\p{N}]$/u.test(text.slice(0, i))) return true;
  return false;
}

/** One list for the server: a turn each so no part of the ask is crowded out, no word another already covers. */
function oneList(lists: string[][]): string[] {
  const out: string[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++)
    for (const l of lists) {
      const t = l[i]?.toLowerCase().trim().slice(0, TERM_MAX).trim();
      if (t && t.length >= TERM_MIN && !out.includes(t)) out.push(t);
    }
  return out.filter((t) => !out.some((o) => o !== t && atWordStart(t, o))).slice(0, TERMS);
}

/**
 * The requests that bring back everyone who could fit: one, except for an ask of two different things ("founders, or
 * anyone at Stripe"), which no single pair of lists covers. Empty when there is nothing to look for.
 */
function requestsFor(compiled: CompiledSpec, ctx: SearchContext): FriendsFindRequest[] {
  const asked = (p: Position) => isMust(p.spec) && !p.spec.negate;
  const grouped = new Set((compiled.spec.anyOf ?? []).flat());
  // each clause has to hold; any of its positions makes it hold
  const clauses: Position[][] = compiled.positions
    .filter((p) => asked(p) && !grouped.has(p.spec.id!))
    .map((p) => [p]);
  for (const g of compiled.spec.anyOf ?? []) {
    const members = compiled.positions.filter((p) => g.includes(p.spec.id!));
    // "a founder, or not at a bank" can be anyone
    if (members.length && members.every((p) => !p.spec.negate)) clauses.push(members);
  }
  const shortest = (lists: string[][]) =>
    lists.filter((l) => l.length).sort((a, b) => a.length - b.length)[0] ?? [];
  const wordsOf = (c: Position[], of: (p: Position) => string[][]) => {
    const each = c.map(of);
    return each.every((l) => oneList(l).length) ? oneList(each.flat()) : [];
  };
  const company = (p: Position) => companyTerms(p, ctx);
  const titles = shortest(clauses.map((c) => wordsOf(c, roleTerms)));
  const companies = shortest(clauses.map((c) => wordsOf(c, company)));
  const schools = shortest(
    compiled.schools
      .filter((s) => isMust(s.spec) && !s.spec.negate)
      .map((s) => oneList(schoolTerms(s.spec.names, ctx))),
  );
  const request = (t: string[], c: string[], s: string[]): FriendsFindRequest => ({
    ...(t.length ? { titles: t } : {}),
    ...(c.length ? { companies: c } : {}),
    ...(s.length ? { schools: s } : {}),
    limit: CANDIDATES,
  });
  if (titles.length || companies.length || schools.length) return [request(titles, companies, schools)];
  for (const c of clauses) {
    const each = c.map((p) => [wordsOf([p], roleTerms), wordsOf([p], company)] as const);
    if (each.length <= 4 && each.every(([t, co]) => t.length || co.length))
      return each.map(([t, co]) => request(t, co, []));
  }
  return [];
}

// ---- a friend's person, as the engine reads one ---------------------------------------------------------------------

/**
 * The job in a shared title, which is often a whole headline ("CS @ Cal | Co-founder @ Nimbus"): the part that names
 * the company, else the first that says a job. The engine reads the headline itself as well.
 */
function jobIn(title: string, company: string | null): string {
  const parts = title
    .split(/\s*[|•·]\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  const key = orgKey(company);
  const at = (part: string) => /^(.+?)\s*(?:@|\bat\b)\s*(.+)$/i.exec(part);
  const here = key ? parts.find((x) => orgKey(at(x)?.[2]) === key) : undefined;
  if (here) return at(here)![1]!.trim();
  if (parts.length < 2) return title;
  const held = parts.filter((x) => !/^(?:ex|former|formerly|prev|previously|past)\b/i.test(x));
  return held.find((x) => readTitle(x, company ?? undefined).families.length) ?? held[0] ?? title;
}

/**
 * A title that is only a job ("Founder"), which the engine reads beside the company. Read again as a headline it would
 * lose the company, and a club's founder would be a founder.
 */
function plainJob(title: string, company: string | null): boolean {
  if (/[|•·@]|\bat\b/i.test(title)) return false;
  const read = readTitle(title, company ?? undefined);
  return read.club || read.families.length > 0;
}

function docOf(p: FriendsFindPerson, isSchool: SchoolLookup): PersonDoc {
  const headline = p.title ?? undefined;
  const again = headline && !plainJob(headline, p.company) ? headline : undefined;
  return { ...buildPersonDoc(docPerson(p, again), [], { isSchool }), headline };
}

function docPerson(p: FriendsFindPerson, headline: string | undefined): DocPerson {
  return {
    id: p.personId,
    displayName: p.displayName,
    headline,
    currentTitle: p.title ? jobIn(p.title, p.company) : undefined,
    currentOrganizationRaw: p.company ?? undefined,
    school: p.school ?? undefined,
    tags: [],
  };
}

const isFriend = (v: Pick<ThroughVia, 'label'>) => v.label === 'friend';

/** The words of the best-sourced check that passed: their job before their school. */
function evidenceOf(row: Row): string | undefined {
  const passed = row.checks.filter(
    (c) =>
      isMust(c) &&
      (c.answer === 'yes' || c.answer === 'likely') &&
      c.evidence &&
      c.source &&
      // what someone is not rests on no words
      !c.label.startsWith('not '),
  );
  return passed.sort((a, b) => EVIDENCE_RANK[b.source!] - EVIDENCE_RANK[a.source!])[0]?.evidence;
}

function rowOf(p: FriendsFindPerson, row: Row): ThroughRow {
  const via = p.via
    .map(
      (v): ThroughVia => ({
        friendUserId: v.friendUserId,
        name: v.name,
        label: v.label,
        targetId: v.targetId,
        closeness: v.closeness,
      }),
    )
    .sort((a, b) => b.closeness - a.closeness || Number(isFriend(b)) - Number(isFriend(a)));
  const evidence = evidenceOf(row);
  return {
    key: `${via[0]!.friendUserId}:${via[0]!.targetId}`,
    name: p.displayName,
    ...(p.title ? { title: p.title } : {}),
    ...(p.company ? { company: p.company } : {}),
    ...(p.school ? { school: p.school } : {}),
    ...(p.photoUrl ? { photoUrl: p.photoUrl } : {}),
    ...(p.linkedinSlug ? { linkedinUrl: `https://www.linkedin.com/in/${p.linkedinSlug}` } : {}),
    band: row.band as ThroughRow['band'],
    ...(evidence ? { evidence } : {}),
    via,
  };
}

const byReach = (a: ThroughRow, b: ThroughRow) =>
  Number(b.band === 'strong') - Number(a.band === 'strong') ||
  b.via[0]!.closeness - a.via[0]!.closeness ||
  Number(b.via.some(isFriend)) - Number(a.via.some(isFriend)) ||
  a.name.localeCompare(b.name);

/** The engine's context for people the student has no tie to, and the student's own schools by level. */
async function contextFor(userId: string): Promise<SearchContext> {
  const [facts, schools, me] = await Promise.all([
    companyFacts(userId),
    schoolIndex(),
    db.users.get(userId).then((u) => aboutMe({ id: userId, school: u?.school ?? '' })),
  ]);
  const canon = (names: string[]) => [...new Set(names.map((n) => schools.lookup(n) ?? n))];
  const none = { connected: false };
  return {
    facts,
    schools,
    rel: () => undefined,
    channels: { email: none, meeting: none, text: none, linkedin: none },
    mySchools: canon(schoolsOf(me)),
    mySchoolsByLevel: {
      high_school: canon(schoolsOf(me, 'high_school')),
      college: canon(schoolsOf(me, 'college')),
      graduate: canon(schoolsOf(me, 'graduate')),
    },
    now: Date.now(),
    noJudge: true,
  };
}

/**
 * The same ask, of everyone friends and fellow group members share. Undefined: this search cannot or should not look
 * through friends (no account, switched off, an ask about the student's own history, nothing to look for, or the
 * server did not answer). Empty `rows`: it looked and nobody fit. Never throws.
 */
export async function searchThrough(
  user: Pick<User, 'id'>,
  input: QuerySpec,
  opts: { signal?: AbortSignal; limit?: number } = {},
): Promise<ThroughResult | undefined> {
  try {
    if (!friendsAvailable(user) || opts.signal?.aborted) return undefined;
    // the chat's kept spec has been through lint already, and a second pass would loosen a quoted topic
    const asked = input.lint ? structuredClone(input) : lintSpec(input).spec;
    if (asksHistory(asked.relationship) || asked.refine?.onlyThese) return undefined;
    if (asked.criteria?.some(isMust)) return undefined;
    if (!(await flagOn('friendsInSearch'))) return undefined;
    const ctx = await contextFor(user.id);
    const rel = asked.relationship;
    if (rel?.alumOfMySchool) {
      // the student's own school, by its name; not known, there is nothing to hold people to
      const mine = rel.mySchoolLevel ? (ctx.mySchoolsByLevel?.[rel.mySchoolLevel] ?? []) : ctx.mySchools;
      if (!mine.length) return undefined;
      asked.schools = [...(asked.schools ?? []), { names: mine }];
    }
    const { spec, notChecked } = answerable(asked);
    const compiled = compileSpec(spec, ctx);
    const requests = requestsFor(compiled, ctx);
    if (!requests.length || opts.signal?.aborted) return undefined;
    const answers = await Promise.all(
      requests.map((q) => findThroughFriends(user, q, { signal: opts.signal })),
    );
    if (opts.signal?.aborted) return undefined;
    const people = new Map<string, FriendsFindPerson>();
    let owners = 0;
    let partial = false;
    for (const a of answers) {
      if (!a.ok) return undefined;
      owners = Math.max(owners, a.value.owners);
      partial ||= a.value.total > a.value.people.length;
      for (const p of a.value.people) if (p.via.length) people.set(p.personId, p);
    }
    const isSchool = (t: string) => ctx.schools?.lookup(t);
    const docs = [...people.values()].map((p) => docOf(p, isSchool));
    const rows = runSpec(spec, docs, ctx)
      .rows.filter((r) => r.band === 'strong' || r.band === 'likely')
      .map((r) => rowOf(people.get(r.id)!, r))
      .sort(byReach);
    const bare = withoutCompanyFacts(spec);
    const open = bare ? docs.filter((d) => evaluateDoc(d, compiled, ctx).band === 'unchecked') : [];
    const unsure =
      bare && open.length
        ? runSpec(bare, open, ctx).rows.filter((r) => r.band === 'strong' || r.band === 'likely').length
        : 0;
    if (unsure) notChecked.push('what kind of company it is');
    return {
      rows: rows.slice(0, opts.limit ?? ROWS),
      total: rows.length,
      owners,
      notChecked,
      unsure,
      partial,
      asked: throughCheck(user, input),
    };
  } catch {
    return undefined;
  }
}

// ---- kept for a follow-up -------------------------------------------------------------------------------------------

const KEPT = 30;
const kept = new Map<string, { r: ThroughResult; check?: ThroughCheck }>();

/** What `searchThrough(user, spec)` puts on its result as `asked`: give `throughOfSet` the same user and spec. */
export function throughCheck(user: Pick<User, 'id'>, spec: QuerySpec): ThroughCheck {
  return {
    userId: user.id,
    hash: hashString(JSON.stringify({ ...spec, ask: '', refine: undefined, lint: undefined })),
  };
}

/** Keep what a search found through friends, so "show them" needs no second request. In memory only. */
export function keepThrough(
  setId: string,
  r: ThroughResult,
  check: ThroughCheck | undefined = r.asked,
): void {
  kept.delete(setId);
  kept.set(setId, { r, check });
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

/**
 * What was kept for a set. Set ids start again at "rs1" with every page load and for the next student to sign in, so
 * pass `throughCheck(user, spec)`: a result kept for another student or another ask is then not given back.
 */
export function throughOfSet(setId: string, check?: ThroughCheck): ThroughResult | undefined {
  const k = kept.get(setId);
  if (!k) return undefined;
  if (check && (k.check?.userId !== check.userId || k.check.hash !== check.hash)) return undefined;
  return k.r;
}

/** Test hook. */
export function resetThroughForTests(): void {
  kept.clear();
}
