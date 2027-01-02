/**
 * Spec lint (plan 32 §18.13): normalize what the chat model compiled before it runs, and say what changed. The model
 * over-specifies (titles, families and a criterion all saying "founder"); lint keeps one of each and maps synonyms
 * instead of failing validation.
 */
import type { PositionSpec, QuerySpec } from './spec';
import {
  askedJobs,
  bareLevel,
  couldBeTitle,
  fieldFamily,
  genericFamilies,
  isGenericTitle,
  JOIN,
  knownWork,
  levelOfGeneric,
  onlyPeople,
  readQueryTitle,
  SENIORITIES,
  type SearchSeniority,
  saysWho,
  singularTitle,
  specialAsk,
  TITLE_FAMILIES,
  type TitleFamily,
  unknownPeople,
  WHO_ARE,
  type WorkKind,
  withoutPeopleWords,
  workKind,
} from './titles';

const FAMILY_SYNONYMS: Record<string, TitleFamily | 'founder_flag'> = {
  founder: 'founder_flag',
  vc: 'investing',
  investor: 'investing',
  swe: 'engineering',
  engineer: 'engineering',
  developer: 'engineering',
  dev: 'engineering',
  pm: 'product',
  ml: 'data_ml',
  ai: 'data_ml',
  data: 'data_ml',
  recruiting: 'people_recruiting',
  salesperson: 'sales',
  salespeople: 'sales',
  recruiter: 'people_recruiting',
  hr: 'people_recruiting',
  ib: 'banking',
  'investment banking': 'banking',
  academia: 'education_academia',
  medicine: 'healthcare',
  government: 'policy_government',
  policy: 'policy_government',
  journalism: 'media',
  biotech: 'life_sciences',
};

const SENIORITY_SYNONYMS: Record<string, SearchSeniority[] | 'founder_flag'> = {
  exec: ['vp', 'c_level'],
  executive: ['vp', 'c_level'],
  executives: ['vp', 'c_level'],
  leadership: ['director_head', 'vp', 'c_level'],
  founder: 'founder_flag',
  junior: ['entry'],
  new_grad: ['entry'],
  lead: ['staff_lead'],
  staff: ['staff_lead'],
  principal: ['staff_lead'],
  director: ['director_head'],
  head: ['director_head'],
  cxo: ['c_level'],
  c_suite: ['c_level'],
};

const STOP = new Set(
  'a an the is are was who which that at in of for to and or works working work person people someone with has have their they from currently now'.split(
    ' ',
  ),
);

const FOUNDER_TITLE = /^(?:co[-\s]?)?founders?$/i;

/** The kind of work a word is another name for ("SWE", "law", "devs"), whether it was said of one person or several. */
function synonymOf(said: string): TitleFamily | 'founder_flag' | undefined {
  const t = said.trim().toLowerCase();
  const syn = FAMILY_SYNONYMS[t] ?? FAMILY_SYNONYMS[singularTitle(t)];
  if (syn) return syn;
  // (recruiters are one job of the people team, not all of it)
  if (/^talent acquisition$/.test(t)) return undefined;
  // (a kind of work's own title is read below, with what it says of software)
  const q = readQueryTitle(t);
  return genericFamilies(q.words, q.families).length
    ? undefined
    : (fieldFamily(t) ?? fieldFamily(singularTitle(t)));
}

/** The jobs someone has to have besides founding, for "founders who are engineers" (either way round) as the one ask. */
function founderAnd(role: NonNullable<PositionSpec['role']>): string[] | undefined {
  const all = [...((role.families ?? []) as string[]), ...(role.titles ?? [])];
  const m =
    all.length === 1
      ? /^(.+?)\s+(?:who|that)\s+(?:are|is)\s+(?:also\s+)?(?:an?\s+)?(.+)$/i.exec(all[0]!.trim())
      : null;
  if (!m) return undefined;
  const [a, b] = [m[1]!, m[2]!];
  const other = FOUNDER_TITLE.test(a) ? b : FOUNDER_TITLE.test(b) ? a : undefined;
  return other && !FOUNDER_TITLE.test(other) && readQueryTitle(other).families.length ? [other] : undefined;
}

/** "YC founders", "technical founders": the search finds founders, and says which word it did not use. */
function sayFounders(said: string, p: PositionSpec, notes: string[]) {
  const t = singularTitle(said).toLowerCase();
  if (!/\bfounders?\b/.test(t) || !readQueryTitle(t).families.includes('founder')) return;
  if (/[&/,]|\band\b/.test(t)) return;
  const left = t
    .replace(/\b(?:co[- ]?)?founders?\b/g, ' ')
    .split(/\s+/)
    .filter((x) => x && !STOP.has(x))
    // (said as the company too, where it is checked)
    .filter(
      (x) => !(x === 'yc' && p.company?.yc) && !(x === 'startup' && p.company?.kinds?.includes('startup')),
    );
  if (left.length)
    notes.push(
      `"${left.join(' ')}" was left out: as a role this finds all founders${left.includes('yc') ? ' (YC is asked with company.yc)' : ''}`,
    );
}

/**
 * A job in words nobody's title is written in ("marketing wizards", "PMs who used to be engineers") is the kinds of work
 * those words name. Left as a title it would match no one.
 */
function asKnown(said: string, notes: string[]): string[] {
  if (
    synonymOf(said) ||
    bareLevel(said) ||
    (TITLE_FAMILIES as readonly string[]).includes(said) ||
    couldBeTitle(said)
  )
    return [said];
  const found = new Set(
    [said, ...said.split(/[\s,/&]+/)].flatMap((x) => {
      // (a level says nothing of the work, and "senior" alone would read as a class year)
      if (x !== said && /^(?:senior|junior|staff|principal|lead|head|chief)$/i.test(x)) return [];
      const syn = x === said ? undefined : synonymOf(x);
      return syn && syn !== 'founder_flag' ? [syn] : readQueryTitle(x).families;
    }),
  );
  // ("people" there only says people)
  if (/\b(?:people|folks)\b/i.test(said) && !/\b(?:hr|talent|recruit)/i.test(said))
    found.delete('people_recruiting');
  if (!found.size) return [said];
  // a word the kinds of work do not explain ("social media", "growth equity") is the ask: reading the others alone
  // would list people it was not about
  const words = said.split(/[\s,/&]+/).filter(Boolean);
  const same = (i: number) => {
    // (in "hedge fund" the kind of work is in the two words together, and neither is left over)
    const rest = words.filter((_, k) => k !== i);
    const without = [rest.join(' '), ...rest].flatMap((x) => [synonymOf(x), ...readQueryTitle(x).families]);
    return [...found].every((f) => without.includes(f as TitleFamily));
  };
  const left = fieldFamily(withoutPeopleWords(said)) ? [] : words.filter((x, i) => !explained(x) && same(i));
  if (!left.length) return [...found];
  const plain = withoutPeopleWords(said);
  notes.push(
    `${left.map((x) => `"${x}"`).join(', ')} names no kind of work the search knows: it looks for titles that say "${plain}"`,
  );
  return [plain];
}
/** Whether a word of an ask is one the search reads or one that only joins the others. */
const explained = (x: string) =>
  STOP.has(x.toLowerCase()) ||
  /^(?:used|be|also|were|was|been|do|does|doing|job|jobs|work|field|space|industry|senior|junior|staff|principal|lead|head|chief)$/i.test(
    x,
  ) ||
  !withoutPeopleWords(x) ||
  !!synonymOf(x) ||
  !!bareLevel(x) ||
  !!specialAsk(x) ||
  readQueryTitle(x).families.length > 0;

/** How many of them, which asks for the same people. */
const HOW_MANY =
  /^(?:(?:any|some|all(?: of)?|the|my|our|your|an?|few|several|many|more|other|both|these|every|each|(?:a )?(?:couple|lots?|bunch) of)\s+)+(?=\S)/i;
/** What is said of them after the job ("engineers I know", "recruiters who hire interns"), which no title says. */
const SAID_AFTER =
  /\s+(?:(?:i|we|who|whom|that|which|with|for (?:me|us)|(?:in|on|from) (?:my|our)|near (?:me|us|here|my|our)|nearby|(?:at|from) (?:big|large|small|top|good|great|other) (?:companies|firms|startups)|for (?:\S+ ){0,2}(?:roles?|jobs?|positions?|internships?))\b|(?:hiring|friends?)$|to\s+(?:talk|speak|chat|meet|reach|contact|connect|know|email|message|ask|hire|interview|learn|help|follow|network|work|get|see|dm|ping|write|call|add|invite|find|catch|grab|look)\b).*$/i;
/** The words of a clause that says nothing of who they are: the student knows them, or wants to talk to them. */
const ONLY_FILLER =
  /^(?:(?:i|we|me|us|who|whom|that|which|know|knows|knew|met|have|has|ve|already|should|could|can|might|may|must|would|d|want|wanna|like|need|to|be|able|talk|talking|speak|chat|meet|reach|out|contact|connect|email|message|ask|with|for|in|on|from|my|our|the|network|contacts|connections|friends?|circle|list|people|now|soon|about|up)\b[\s'’]*)+$/i;
/**
 * A job without how many were asked for and what was said after it. The clause is named in a note when it said
 * something of them. "People who work in marketing" and "PMs who used to be engineers" are read further on.
 */
function plainAsk(said: string, notes: string[]): string {
  // ("people I know in marketing" are the people in marketing)
  const t = said
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s(?:i|we) (?:already )?know (?=(?:in|who|that)\b)/i, ' ');
  const isJob = (x: string) =>
    !!x &&
    !onlyPeople(x) &&
    (knownWork(x) || !!bareLevel(x) || x.split(JOIN).every((y) => knownWork(y) || couldBeTitle(y)));
  const fewer = t.replace(HOW_MANY, '');
  const ask =
    fewer !== t && (isJob(fewer.replace(SAID_AFTER, '')) || onlyPeople(fewer.replace(SAID_AFTER, '')))
      ? fewer
      : t;
  const clause = SAID_AFTER.exec(ask);
  if (!clause) return ask;
  const head = ask.slice(0, clause.index);
  if (onlyPeople(head)) return fewer === t ? t : ask;
  if (!isJob(head)) return ask;
  // ("PMs who are designers": the second job is asked for too)
  const are = new RegExp(`^${WHO_ARE.source}(.+)$`, 'i').exec(clause[0]);
  if (are && are[1]!.split(JOIN).every((x) => knownWork(x))) return ask;
  // ("engineers I know and designers": the list goes on after the clause)
  const more = /(\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or|&)\s+)(.+)$/i.exec(clause[0]);
  const goesOn =
    more && saysWho(more[2]!.replace(SAID_AFTER, '').split(JOIN)[0]!) && /s$/i.test(more[2]!.split(' ')[0]!);
  const dropped = (goesOn ? clause[0].slice(0, more.index) : clause[0]).trim();
  if (!ONLY_FILLER.test(dropped))
    notes.push(`"${dropped}" is not something the search checks: it was left out`);
  return goesOn ? plainAsk(`${head}${more[1]}${more[2]}`, notes) : head;
}

/** Words of praise or kind that no title says and the search cannot check. Dropped, and said to be. */
const NOT_CHECKED =
  /^(?:(?:really|very|some|any|other)\s+)*(experienced|seasoned|talented|skilled|great|good|best|top|amazing|awesome|excellent|exceptional|outstanding|strong|brilliant|smart|successful|famous|interesting|cool|nice|friendly|helpful|elite|world[- ]class|high[- ]quality|startup|start-up|female|male|women|solo|repeat|serial|first[- ]time|second[- ]time|young|local|early|first|student|college)\s+(?=\S)/i;
/** Where they work, said inside the role ("engineers at startups"): that is the company's part of an ask. */
const AT_STARTUPS =
  /\s+(?:at|in|from)\s+(?:an?\s+|the\s+)?(?:early[- ]stage\s+|small\s+)?(startups?|big tech|tech companies)$/i;
/** An ask without them, and a note for each. They stay when the rest is not a job ("top talent", "local government"). */
function withoutPraise(said: string, notes: string[]): string {
  let rest = said.trim();
  const at = AT_STARTUPS.exec(rest);
  if (at && readQueryTitle(rest.slice(0, at.index)).families.length) {
    notes.push(`"${at[0].trim()}" was left out: where they work is asked with company, not the role`);
    rest = rest.slice(0, at.index);
  }
  for (let m = NOT_CHECKED.exec(rest); m; m = NOT_CHECKED.exec(rest)) {
    const next = rest.slice(m[0].length);
    const q = readQueryTitle(next);
    const job = q.families.length > 0 || !!bareLevel(next) || !!synonymOf(next);
    // ("student founders" are founders; "college students" and "early stage investors" are what they say)
    if (/^(?:student|college)$/i.test(m[1]!) && !FOUNDER_TITLE.test(next)) break;
    if (
      !job ||
      !withoutPeopleWords(next) ||
      (/^(?:start-?up|early)$/i.test(m[1]!) && /\binvestors?$/i.test(next))
    )
      break;
    notes.push(`"${m[1]!.toLowerCase()}" is not something the search checks: it was left out`);
    rest = next;
  }
  return rest;
}

export interface LintResult {
  spec: QuerySpec;
  notes: string[];
  error?: string;
}

/** Normalize a compiled spec. `router` drops criteria (no model to check them). */
export function lintSpec(input: QuerySpec, opts: { router?: boolean } = {}): LintResult {
  const notes: string[] = [];
  const spec: QuerySpec = structuredClone(input);
  spec.positions = (spec.positions ?? [])
    .map((p, i) => lintPosition(p, i, notes))
    // a role of blanks, or of levels nobody has heard of, asks for nothing: kept, it would be everyone
    .filter((p, i) => p.role || p.company || !spec.positions![i]!.role);
  if (!spec.positions.length) delete spec.positions;
  // the older words for the contact filter (a stored search, a router line)
  if (spec.relationship?.everTalked !== undefined) {
    const { everTalked, ...rel } = spec.relationship;
    spec.relationship = { ...rel, contact: rel.contact ?? (everTalked ? 'talked' : 'not_talked') };
  }

  // criteria that only restate a block
  if (spec.criteria?.length) {
    const blockWords = new Set(
      [
        ...(spec.positions ?? []).flatMap((p) => [
          ...(p.role?.titles ?? []),
          ...(p.role?.families ?? []).map((f) => f.replace(/_/g, ' ')),
          p.role?.founder ? 'founder founders co-founder cofounder startup company' : '',
          ...(p.company?.names ?? []),
          p.company?.yc ? 'yc y combinator ycombinator batch' : '',
          ...(p.company?.yc?.batches ?? []),
          ...(p.company?.industries ?? []),
          ...(p.company?.kinds ?? []).map((k) => k.replace(/_/g, ' ')),
        ]),
        ...(spec.schools ?? []).flatMap((s) => [
          ...s.names,
          ...(s.fields ?? []),
          'school',
          'went',
          'studied',
          'student',
          'students',
        ]),
        ...(spec.places ?? []).flatMap((p) => [...p.names, 'based', 'lives', 'located', 'living']),
        ...(spec.keywords?.terms ?? []),
      ]
        .join(' ')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean),
    );
    const kept = spec.criteria.filter((c) => {
      const words = c.text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w && !STOP.has(w));
      const restates =
        words.length > 0 && words.every((w) => blockWords.has(w) || blockWords.has(w.replace(/s$/, '')));
      if (restates) notes.push(`dropped "${c.text}": the filters already check it`);
      return !restates;
    });
    if (kept.length > 3) notes.push(`kept the first 3 of ${kept.length} judgment checks`);
    spec.criteria = kept.slice(0, 3);
    if (opts.router && spec.criteria.length) {
      notes.push('judgment checks need the AI, which is off right now');
      spec.criteria = [];
    }
    if (!spec.criteria.length) delete spec.criteria;
  }

  // a keyword must alongside a structured must narrows twice; keep it as a ranking hint unless quoted
  if (spec.keywords?.terms.length && (spec.keywords.need ?? 'must') === 'must') {
    const otherMust =
      (spec.positions ?? []).some((p) => (p.need ?? 'must') === 'must') ||
      (spec.schools ?? []).some((s) => (s.need ?? 'must') === 'must') ||
      (spec.places ?? []).some((p) => (p.need ?? 'must') === 'must');
    const quoted = spec.keywords.terms.some((t) => /^".+"$/.test(t.trim()));
    if (otherMust && !quoted) {
      spec.keywords = { ...spec.keywords, need: 'nice' };
      notes.push('topic words rank the results instead of filtering them');
    }
    spec.keywords.terms = spec.keywords.terms.map((t) => t.replace(/^"|"$/g, ''));
  }

  // anyOf needs ids
  if (spec.anyOf?.length && spec.positions) for (const [i, p] of spec.positions.entries()) p.id ??= `p${i}`;
  if (spec.limit !== undefined) spec.limit = Math.max(1, Math.min(50, Math.round(spec.limit)));
  for (const s of spec.schools ?? [])
    if (s.gradFrom && !s.gradTo && /class of/i.test(spec.ask)) s.gradTo = s.gradFrom;

  const hasAny =
    !!spec.positions?.length ||
    !!spec.schools?.length ||
    !!spec.places?.length ||
    !!spec.keywords?.terms.length ||
    !!spec.criteria?.length ||
    !!spec.like ||
    !!spec.relationship ||
    !!spec.refine;
  spec.lint = notes;
  return hasAny ? { spec, notes } : { spec, notes, error: 'empty' };
}

function lintPosition(p: PositionSpec, i: number, notes: string[]): PositionSpec {
  const out: PositionSpec = structuredClone(p);
  if (out.role) {
    const fams = new Set<TitleFamily>();
    if (out.role.families)
      out.role.families = (out.role.families as string[]).map((t) => plainAsk(t, notes)) as TitleFamily[];
    if (out.role.titles) out.role.titles = out.role.titles.map((t) => plainAsk(t, notes));
    // "people in marketing" is marketing, whether it was given as a kind of work or as a title
    const both = founderAnd(out.role);
    if (both) {
      out.role.founder = true;
      out.role.families = both as TitleFamily[];
      delete out.role.titles;
    }
    const jobs = (said: string[]) =>
      said
        .filter((t) => t.trim())
        .flatMap((t) => askedJobs(withoutPraise(t, notes)))
        .map((t) => withoutPraise(t, notes));
    if (out.role.families)
      out.role.families = jobs(out.role.families as string[]).flatMap((t) =>
        asKnown(t, notes),
      ) as TitleFamily[];
    if (out.role.titles) {
      // the kinds of work a title only names stand with the others, each asked for whole
      const said = jobs(out.role.titles).map((t) => ({ t, known: asKnown(t, notes) }));
      const kinds = said.flatMap((x) => (x.known.length === 1 && x.known[0] === x.t ? [] : x.known));
      out.role.titles = said.filter((x) => x.known[0] === x.t).map((x) => x.t);
      if (kinds.length) {
        out.role.families = [...new Set([...(out.role.families ?? []), ...kinds])] as TitleFamily[];
        if (out.role.titles.length) out.role.broad = true;
      }
    }
    for (const t of [...((out.role.families ?? []) as string[]), ...(out.role.titles ?? [])])
      sayFounders(t, p, notes);
    const given = [...(out.role.titles ?? [])];
    const listed = out.role.families?.length ?? 0;
    for (const t of [...((out.role.families ?? []) as string[]), ...given])
      if (unknownPeople(t)) notes.push(`"${t}" is not a job or a kind of work the search knows`);
    let named = false;
    /** the jobs asked for that are a whole kind of work at a level ("senior engineers"), and how many others */
    const levelled: { said: string; families: TitleFamily[]; seniorities: SearchSeniority[] }[] = [];
    let unlevelled = 0;
    const atLevel = (said: string) => {
      const q = readQueryTitle(said);
      const level = genericFamilies(q.words, q.families).length ? undefined : levelOfGeneric(said);
      if (level) levelled.push({ said: singularTitle(said), ...level });
      return !!level;
    };
    // the asks that are everyone in engineering, and whether they said software. A job with a name of its own beside
    // them ("mechanical engineers") is judged by its own words
    const wholeEngineers: string[] = [];
    const software = (f: string) => /\b(?:software|developers?|devs?|programmers?|swes?|sdes?)\b/i.test(f);
    const sayEngineers = (f: string) => {
      const q = readQueryTitle(f);
      if (
        FAMILY_SYNONYMS[singularTitle(f).toLowerCase()] === 'engineering' ||
        genericFamilies(q.words, q.families).includes('engineering') ||
        // ("software people": the field's own name, given as a title)
        fieldFamily(f) === 'engineering'
      )
        wholeEngineers.push(f);
    };
    // the kind of work's own name beside a title that says software is only where the title belongs
    const titled = given.some(software);
    for (const f of [...((out.role.families ?? []) as string[]), ...given])
      if (!(titled && f === 'engineering')) sayEngineers(f);
    // one kind of investing or consulting, when every ask for that work names it. The kind of work's own key beside a
    // title only says where the title belongs
    const kinds = new Map<TitleFamily, Set<WorkKind | undefined>>();
    for (const f of [...((out.role.families ?? []) as string[]), ...given]) {
      if (given.length && (TITLE_FAMILIES as readonly string[]).includes(f)) continue;
      const q = readQueryTitle(f);
      const k = workKind(f);
      const syn = synonymOf(f);
      const work =
        k?.[1] ??
        [syn, ...genericFamilies(q.words, q.families)].find((x) => x === 'investing' || x === 'consulting');
      if (work) kinds.set(work, (kinds.get(work) ?? new Set()).add(k?.[0]));
    }
    const only = [...kinds.values()]
      .flatMap((s) => (s.size === 1 ? [...s] : []))
      .filter((k) => !!k) as WorkKind[];
    if (only.length) out.role.kinds = only;
    const sens = new Set<SearchSeniority>();
    /** "engineering leaders" stay a job of their own, which the search reads (the CTO is one) */
    const leaders = (t: string) => !!levelOfGeneric(t)?.leaders;
    for (const f of (out.role.families ?? []) as string[]) {
      const k = singularTitle(f).toLowerCase().replace(/\s+/g, '_');
      if ((TITLE_FAMILIES as readonly string[]).includes(k)) {
        if (k === 'founder') out.role.founder = true;
        else fams.add(k as TitleFamily);
        unlevelled++;
        continue;
      }
      const syn = synonymOf(f);
      if (!syn && !leaders(f) && atLevel(f)) continue;
      unlevelled++;
      if (syn === 'founder_flag') out.role.founder = true;
      else if (syn) fams.add(syn);
      else {
        // a job in words. The name of a whole kind of work ("product managers") is that work; any other is one job
        // within it ("data scientists", "machine learning engineers") and stays a title to match on, never everyone in
        // every kind of work the title touches
        const q = readQueryTitle(f);
        const whole = genericFamilies(q.words, q.families);
        if (q.families.includes('founder')) out.role.founder = true;
        else if (whole.length) for (const x of whole) fams.add(x);
        else {
          (out.role.titles ??= []).push(singularTitle(f));
          named = true;
        }
      }
    }
    // the same words given as titles ("senior engineer", "VP of engineering", "salespeople") mean the same people. A kind
    // of work beside them is the one the title is in; one of another kind is a job of its own
    const before = levelled.length;
    let founderTitle = false;
    if (given.length) {
      const plain: string[] = [];
      for (const t of given) {
        const syn = synonymOf(t);
        if (syn === 'founder_flag' || readQueryTitle(t).families.includes('founder')) founderTitle = true;
        else if (
          syn &&
          !(readQueryTitle(t).families.includes(syn) && isGenericTitle(readQueryTitle(t).words, [syn]))
        ) {
          fams.add(syn);
          named = true;
          unlevelled++;
        } else if (!syn && !leaders(t) && atLevel(t)) continue;
        else plain.push(t);
      }
      if (levelled.length > before) {
        const own = new Set(levelled.slice(before).flatMap((l) => l.families));
        // (`broad`: lint has said already that the kind of work beside the titles was asked for whole)
        if (!p.role?.broad && !named && [...fams].every((f) => own.has(f))) unlevelled = 0;
        unlevelled += plain.length;
      }
      out.role.titles = (out.role.titles ?? []).filter((t) => plain.includes(t) || !given.includes(t));
    }
    // founders in the list have no level: one said already ("either") is a list still
    if (p.role?.either) unlevelled++;
    if (levelled.length) {
      const levels = new Set(levelled.map((l) => l.seniorities.join()));
      if (!unlevelled && levels.size === 1) {
        for (const l of levelled) for (const f of l.families) fams.add(f);
        for (const x of levelled[0]!.seniorities) sens.add(x);
        wholeEngineers.push(...levelled.filter((l) => l.families.includes('engineering')).map((l) => l.said));
      } else {
        // one level holds for the whole list, so beside other jobs each keeps its own as a title
        for (const l of levelled) (out.role.titles ??= []).push(l.said);
        // a kind of work no title is in was asked for whole. One that a title is in only says where the title belongs
        const inTitles = new Set(out.role.titles!.flatMap((t) => readQueryTitle(t).families));
        if (before || [...fams].some((f) => !inTitles.has(f))) named = true;
      }
    }
    if (wholeEngineers.length && wholeEngineers.every(software)) out.role.software = true;
    if (founderTitle) out.role.founder = true;
    // a list of jobs is OR: "founders, engineers, data scientists" is anyone in one of them, never someone in all
    const others = fams.size || out.role.titles?.some((t) => !FOUNDER_TITLE.test(t.trim()));
    if (out.role.founder && others && (listed > 1 || founderTitle)) out.role.either = true;
    if (named && fams.size) out.role.broad = true;
    for (const s of (out.role.seniority ?? []) as string[]) {
      const k = s.toLowerCase().replace(/[\s-]+/g, '_');
      if ((SENIORITIES as readonly string[]).includes(k)) sens.add(k as SearchSeniority);
      else {
        const syn = SENIORITY_SYNONYMS[k];
        if (syn === 'founder_flag') out.role.founder = true;
        else if (syn) for (const x of syn) sens.add(x);
        else if (k) notes.push(`"${s}" is not a level the search knows`);
      }
    }
    if (out.role.seniorityAtLeast) {
      const k = (out.role.seniorityAtLeast as string).toLowerCase().replace(/[\s-]+/g, '_');
      const syn = SENIORITY_SYNONYMS[k];
      out.role.seniorityAtLeast = (SENIORITIES as readonly string[]).includes(k)
        ? (k as SearchSeniority)
        : Array.isArray(syn)
          ? syn[0]
          : undefined;
    }
    // "founder" said three ways is one check
    if (out.role.founder) {
      fams.delete('founder' as TitleFamily);
      out.role.titles = (out.role.titles ?? []).filter((t) => !FOUNDER_TITLE.test(t.trim()));
      if (sens.has('c_level') && sens.size === 1) sens.clear();
    }
    // a title the families already cover adds nothing
    out.role.titles = (out.role.titles ?? []).filter((t) => {
      const q = readQueryTitle(t);
      const covered = q.families.length > 0 && q.families.every((f) => fams.has(f)) && !q.seniority;
      // "recruiter" names the whole kind of work: folded into it, and the ask is for everyone in it. "lawyer" is one
      // job in legal work (a paralegal is not one): kept as the title asked for
      const kept = !covered || /\s/.test(t.trim()) || !isGenericTitle(q.words, fams);
      if (!kept) out.role!.broad = true;
      return kept;
    });
    out.role.families = fams.size ? [...fams] : undefined;
    out.role.seniority = sens.size ? [...sens] : undefined;
    if (!out.role.titles?.length) delete out.role.titles;
    for (const k of Object.keys(out.role) as (keyof typeof out.role)[])
      if (out.role[k] === undefined) delete out.role[k];
    if (!Object.keys(out.role).length) delete out.role;
  }
  if (out.company) {
    if (out.company.yc && !out.company.yc.any && !out.company.yc.batches?.length) out.company.yc.any = true;
    if (out.company.names) out.company.names = out.company.names.filter((n) => n.trim());
    if (out.company.names && !out.company.names.length) delete out.company.names;
  }
  // "YC founders" means founded a YC company at any point
  if (out.role?.founder && out.company?.yc && !p.when) {
    out.when = 'ever';
    notes.push('counted founders of YC companies whether or not they still run them');
  }
  if (!out.role && !out.company) notes.push(`position ${i + 1} had nothing to check`);
  return out;
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [FAMILY_SYNONYMS, SENIORITY_SYNONYMS]) Object.setPrototypeOf(table, null);
