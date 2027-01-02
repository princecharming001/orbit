/**
 * Network search without a model (plan 32 §6.9): the no-key router's reading of the common shapes of "who in my
 * network fits this", into a QuerySpec. It only claims a sentence that says it is about the student's own network
 * (YC, "in my network", "I know", alums, "I haven't talked to"); anything it cannot read stays with the other phrases.
 * The one kind of criterion produced here is who someone is ("brown girls", "Indian guys"), read from each person's name
 * when a model can read: with none, the search drops it and says so, and lists who fits the rest.
 */
import {
  INDUSTRY_WORDS,
  type PositionSpec,
  type QuerySpec,
  type SearchSeniority,
  type TitleFamily,
} from '@orbit/core/search';
import { contactIn } from './contactAsk';

/** Fields whose leaders are asked for by name: "marketing leaders" are whoever runs it, never everyone in it. */
const LED = [
  'engineering',
  'product',
  'design',
  'marketing',
  'sales',
  'growth',
  'operations',
  'recruiting',
  'talent',
  'hr',
];
/** Engineers whose job is not building the product: said by name, each is that job and no software engineer. */
const OTHER_ENGINEERS = [
  'sales',
  'solutions',
  'analytics',
  'support',
  'mechanical',
  'electrical',
  'civil',
  'chemical',
  'hardware',
];
/** Words that are a level and nothing else. */
const LEVELS: [RegExp, SearchSeniority[], string][] = [
  [/^directors?$/i, ['director_head'], 'director'],
  [/^(?:vps?|vice presidents?)$/i, ['vp'], 'VP'],
  [/^managers?$/i, ['manager'], 'manager'],
  [/^interns?$/i, ['intern'], 'intern'],
  [/^executives?$/i, ['vp', 'c_level'], 'executive'],
];
const LEVEL = '(?:directors?|vps?|vice presidents?|managers?|interns?|executives?)';
/**
 * Levels listed with no job beside them ("directors or VPs at Corvant"). "Sales directors or VPs" and "directors or VPs
 * of sales" say a job too, which this does not read.
 */
const LEVELS_LISTED = new RegExp(
  `(?:^|\\b(?:the|any|all|some|me|which|what|know|knows|are|find|show|list|see|for|with|to|my)\\s+)(${LEVEL}(?:\\s*(?:,\\s*(?:and|or)|,|&|/|\\band\\b|\\bor\\b)\\s*${LEVEL})+)(?!\\s+(?:of|in|for|,|and|or)\\b)(?=\\s|[?.!]|$)`,
  'i',
);
/** One level and nothing else in the Find people box ("managers at Corvant", "interns"). */
const ONE_LEVEL = new RegExp(
  `^(?:(?:show|list|find|get)(?: me)? )?(?:(?:all|any|the|my) )*(${LEVEL})(?=\\s+(?:at|from|in)\\s|\\s*[?.!]?$)`,
  'i',
);
/** A level said right before a job: "staff engineers", "senior designers". */
const LEVEL_BEFORE = /\b(senior|sr\.?|junior|jr\.?|staff|principal|lead|chief|entry[- ]level)\s+$/i;
function levelsIn(text: string): SearchSeniority[] {
  const listed = LEVELS_LISTED.exec(text)?.[1];
  if (!listed) return [];
  const words = listed.split(/\s*(?:,|&|\/|\band\b|\bor\b)\s*/i).filter(Boolean);
  return [...new Set(words.flatMap((w) => LEVELS.find(([re]) => re.test(w))?.[1] ?? []))];
}

/**
 * The jobs a sentence names, as the model's own search would say them. A row with `named` is one job within a kind of
 * work ("data scientists", "angels"): the title is what people are matched on, never everyone in the kind of work. The
 * others name the whole kind of work, and `whole` is the title that says so when a named job stands beside it.
 * Named jobs come first, and the words they read are used up ("ML engineers" are not engineers of every kind too).
 */
const ROLE_WORDS: [
  RegExp,
  {
    families?: TitleFamily[];
    founder?: boolean;
    named?: string;
    whole?: string;
    /** the named job is a whole kind of work at this level: said alone, it is asked for as that */
    level?: SearchSeniority;
  },
][] = [
  [/\b(co-?founders?|founders?|founding team)\b/i, { founder: true }],
  ...LED.map((f): [RegExp, { named: string }] => [
    new RegExp(`\\b(${f} leaders?)\\b`, 'i'),
    { named: `${f === 'hr' ? 'HR' : f} leader` },
  ]),
  ...OTHER_ENGINEERS.map((f): [RegExp, { named: string }] => [
    new RegExp(`\\b(${f} engineers?)\\b`, 'i'),
    { named: `${f} engineer` },
  ]),
  [
    /\b(engineering managers?|eng managers?)\b/i,
    { families: ['engineering'], named: 'engineering manager', level: 'manager' },
  ],
  [/\b(data scientists?)\b/i, { families: ['data_ml'], named: 'data scientist' }],
  [
    /\b((?:ml|machine learning) engineers?)\b/i,
    { families: ['data_ml'], named: 'machine learning engineer' },
  ],
  [/\b(ai engineers?)\b/i, { families: ['data_ml'], named: 'AI engineer' }],
  [/\b(data engineers?)\b/i, { families: ['data_ml'], named: 'data engineer' }],
  [/\b(data analysts?)\b/i, { families: ['data_ml'], named: 'data analyst' }],
  [/\b(ai researchers?)\b/i, { families: ['data_ml', 'research'], named: 'AI researcher' }],
  [
    /\b((?:ml|machine learning) researchers?)\b/i,
    { families: ['data_ml', 'research'], named: 'machine learning researcher' },
  ],
  [/\b(professors?)\b/i, { families: ['education_academia'], named: 'professor' }],
  // a degree, not a job: whoever has one or is studying for it, whatever work they do
  [/\b(phd (?:students?|candidates?))\b/i, { named: 'PhD student' }],
  [/\b(phds?)\b/i, { named: 'PhD' }],
  [/\b(angel investors?|angels?)\b/i, { families: ['investing'], named: 'angel investor' }],
  [/\b(product designers?)\b/i, { families: ['design'], named: 'product designer' }],
  [/\b(lawyers?|attorneys?)\b/i, { families: ['legal'], named: 'lawyer' }],
  [
    /\b(software (?:engineers?|developers?)|swes?|developers?|programmers?)\b/i,
    { families: ['engineering'], named: 'software engineer' },
  ],
  [
    /\b(engineers?|engineering (?:people|folks)|people in engineering)\b/i,
    { families: ['engineering'], whole: 'engineer' },
  ],
  [
    /\b(pms?|product managers?|product (?:people|folks)|people in product)\b/i,
    { families: ['product'], whole: 'product manager' },
  ],
  [/\b(designers?)\b/i, { families: ['design'], whole: 'designer' }],
  [/\b(investors?|vcs?|venture capitalists?)\b/i, { families: ['investing'], whole: 'investor' }],
  [/\b(recruiters?)\b/i, { families: ['people_recruiting'], whole: 'recruiter' }],
  [/\b(researchers?)\b/i, { families: ['research'], whole: 'researcher' }],
  [/\b(bankers?|analysts? at banks?)\b/i, { families: ['banking'], whole: 'banker' }],
  [/\b(consultants?)\b/i, { families: ['consulting'], whole: 'consultant' }],
  [/\b(legal (?:people|folks)|people in legal)\b/i, { families: ['legal'], whole: 'legal' }],
  [
    /\b(healthcare (?:people|folks|workers?|professionals?)|people in healthcare)\b/i,
    { families: ['healthcare'], whole: 'healthcare' },
  ],
  [/\b(analysts?)\b/i, { named: 'analyst' }],
  [
    /\b(marketers?|marketing (?:people|folks)|people in marketing)\b/i,
    { families: ['marketing'], whole: 'marketer' },
  ],
  [
    /\b(salespeople|sales (?:people|folks|reps?)|people in sales|account executives?)\b/i,
    { families: ['sales'], whole: 'sales' },
  ],
  [/\b(design (?:people|folks)|people in design)\b/i, { families: ['design'], whole: 'designer' }],
  [/\b(growth (?:people|folks)|people in growth)\b/i, { families: ['growth'], whole: 'growth' }],
  [
    /\b(operations (?:people|folks)|ops (?:people|folks)|people in operations)\b/i,
    { families: ['operations'], whole: 'operations' },
  ],
  [
    /\b(recruiting (?:people|folks)|people in recruiting|talent (?:people|folks))\b/i,
    { families: ['people_recruiting'], whole: 'recruiter' },
  ],
];

/**
 * Whether founders stand in a list beside another job ("founders and engineers", "engineers, founders"), which is anyone
 * in either. "Founders who are engineers" and "engineer founders" are people who are both.
 */
function foundersListed(text: string, others: RegExp[]): boolean {
  const founders = ROLE_WORDS[0]![0].exec(text);
  if (!founders) return false;
  return others.some((re) => {
    const other = re.exec(text);
    if (!other) return false;
    const [a, b] = founders.index < other.index ? [founders, other] : [other, founders];
    const between = text.slice(a.index + a[0].length, b.index);
    return /[,&/+]|\b(?:and|or|plus)\b/i.test(between) && !/\b(?:who|that|which|whose)\b/i.test(between);
  });
}

/** The job a sentence asks for. Several jobs are a list: anyone in one of them fits. */
function roleIn(text: string, box = false): NonNullable<PositionSpec['role']> {
  const role: NonNullable<PositionSpec['role']> = {};
  const hits: (typeof ROLE_WORDS)[number][1][] = [];
  const read: RegExp[] = [];
  let left = text;
  for (const [re, r] of ROLE_WORDS) {
    const at = re.exec(left);
    if (!at) continue;
    if (r.founder) role.founder = true;
    else {
      // "senior designers" are designers at that level, which the search reads from the words
      const level = LEVEL_BEFORE.exec(left.slice(0, at.index))?.[1];
      const job = r.level ? undefined : (r.named ?? r.whole);
      hits.push(level && job && r.families ? { named: `${level.toLowerCase()} ${job}` } : r);
      read.push(re);
    }
    if (r.named) left = left.replace(new RegExp(re, 'gi'), ' , ');
  }
  const listed = !!role.founder && foundersListed(text, read);
  const only = hits.length === 1 && !role.founder ? hits[0]! : undefined;
  if (only?.level) return { families: only.families, seniority: [only.level] };
  if (!hits.length && !role.founder) {
    const levels = levelsIn(text);
    if (levels.length) return { seniority: levels };
    const one = box ? ONE_LEVEL.exec(text)?.[1] : undefined;
    return one ? { titles: [LEVELS.find(([re]) => re.test(one))![2]] } : role;
  }
  const named = hits.filter((h) => h.named);
  const whole = hits.filter((h) => !h.named);
  // a whole kind of work beside a named job: only the whole one is open to everyone in it
  const families = (whole.length ? whole : named).flatMap((h) => h.families ?? []);
  const titles = [
    // founders as one of the jobs listed: the engine reads a list of titles as anyone in one of them
    ...(listed ? ['founder'] : []),
    ...named.map((h) => h.named!),
    ...(named.length || listed ? whole.map((h) => h.whole!) : []),
  ];
  if (families.length) role.families = [...new Set(families)];
  if (titles.length) role.titles = [...new Set(titles)];
  return role;
}

/** The kind of work a title stands for when it is the name of all of it ("engineer"). */
const WHOLE_TITLES = new Map(
  ROLE_WORDS.flatMap(([, r]) => (r.whole ? [[r.whole, r.families ?? []]] : [])) as [string, TitleFamily[]][],
);

/**
 * The jobs of a role as separate words, each of which means the same alone: a whole kind of work by its name
 * ("engineering"), and a named job by its title ("data scientist"), never by the kind of work it is in.
 */
export function roleWords(role: PositionSpec['role']): string[] {
  if (!role) return [];
  if (role.seniority?.length && !role.families?.length && !role.titles?.length && !role.founder)
    return LEVELS.filter(([, l]) => l.every((x) => role.seniority!.includes(x))).map(([, , said]) => said);
  const level = ROLE_WORDS.find(([, r]) => r.level && role.seniority?.includes(r.level))?.[1].named;
  return [
    ...(role.founder ? ['founders'] : []),
    ...(role.titles?.length
      ? role.titles.flatMap((t): string[] => (t === 'founder' ? [] : (WHOLE_TITLES.get(t) ?? [t])))
      : level
        ? [level]
        : (role.families ?? [])),
  ];
}

/** The sentence without the jobs it names, for a reader of the fields of work that are left in it. */
export function withoutNamedJobs(text: string): string {
  return ROLE_WORDS.reduce((t, [re, r]) => (r.named ? t.replace(new RegExp(re, 'gi'), ' , ') : t), text);
}

/**
 * Who someone is, as students say it, and the criterion each word is read as (from the person's name). "Brown" is how
 * US campuses say South Asian. Each is a guess from a name, never a fact about the person.
 */
export const WHO_WORDS: [RegExp, string][] = [
  [/\b(girls?|women|woman|ladies|lady|females?|gals?|latinas?)\b/i, 'Is a woman'],
  [/\b(guys?|men|man|males?|dudes?|boys?)\b/i, 'Is a man'],
  // Brown the university is not brown the people ("Brown alums", "who went to Brown")
  [
    /(?<!\b(?:at|from|to|attends?|attending)\s)\b(brown(?!\s+(?:university|alums?|alumni|grads?|students?))|desi|south asians?)\b/i,
    'Has a South Asian name',
  ],
  [/\bindians?\b(?!\s+(?:institute|school|university|college))/i, 'Has an Indian name'],
  [/\bkoreans?\b(?!\s+(?:institute|school|university|college|air))/i, 'Has a Korean name'],
  [/\bchinese\b(?!\s+(?:institute|school|university|college|academy))/i, 'Has a Chinese name'],
  [/\beast asians?\b/i, 'Has an East Asian name'],
  [/\b(hispanics?|latin[aoxe]s?)\b/i, 'Has a Hispanic or Latino name'],
  [/\bblack\b/i, 'Is Black'],
  [/\b(arabs?|middle eastern)\b/i, 'Has an Arab or Middle Eastern name'],
  [/\b(persians?|iranians?)\b/i, 'Has a Persian name'],
];

/** The who-someone-is criteria a sentence names, at most three ("brown girls": South Asian, then a woman). */
export function whoCriteria(text: string): string[] {
  const out: string[] = [];
  // where the name is from first, then gender, the way it is said back ("South Asian and female")
  for (const [re, c] of [...WHO_WORDS.slice(2), ...WHO_WORDS.slice(0, 2)]) if (re.test(text)) out.push(c);
  // "brown" and "Indian" in one sentence say the same thing twice
  const said = out.includes('Has an Indian name') ? out.filter((c) => c !== 'Has a South Asian name') : out;
  return said.slice(0, 3);
}

/** What a criterion read from a name says, as a student would: "Has a South Asian name" is South Asian. */
export function whoWord(criterion: string): string {
  const t = criterion.trim().replace(/\.+$/, '');
  if (/^is (?:an? (?:woman|girl)|female)$/i.test(t)) return 'female';
  if (/^is (?:an? (?:man|guy)|male)$/i.test(t)) return 'male';
  const m = /^has an? (.+) name$/i.exec(t);
  return m ? m[1]! : t.replace(/^is (?:an? )?/i, '');
}

/** "Indian and female", "Korean, male and Black": the traits of who-someone-is criteria, in a sentence. */
export function whoTraits(criteria: readonly string[]): string {
  const words = [...new Set(criteria.map(whoWord))];
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
}

/**
 * The first thing said when an ask is about who someone is (gender, where a name is from) and nothing can read names (the
 * AI is off): that it was not checked, and what is shown instead. Never a list that looks like it was checked.
 */
export function unreadWhoLine(criteria: readonly string[]): string {
  // "Works at good firms" is a judgement, not something read from a name
  const judged = criteria.filter((c) => /^works at /i.test(c)).map((c) => c.replace(/^works at /i, ''));
  if (judged.length && judged.length === criteria.length)
    return `I can't check which are ${judged[0]} right now, so this is everyone who fits the rest of your ask.`;
  criteria = criteria.filter((c) => !/^works at /i.test(c));
  const who = whoTraits(criteria);
  return `I can't tell who is ${who} from names right now, so this is everyone who fits the rest of your ask.`;
}

const NETWORK =
  /\b(in my network|my network|i know|do i know|people i know|my connections|my contacts|i'?m connected (?:with|to)|i am connected (?:with|to)|alums?|alumni|y ?c\b|y combinator|(?:went to|go to|from|at|attended) my (?:high ?school|hs|secondary school|college|university|uni|school|alma mater))\b/i;

/** "at good firms", "from top funds": a word of praise and a kind of company, read as something to check, not a name. */
const QUALITY_PLACE =
  /\b(?:at|from|with)\s+((?:(?:some|any|the|a|an)\s+)?(?:(?:really|very)\s+)?(?:good|great|top|best|reputable|well[- ]known|leading|prestigious|solid|strong|elite|respected|high[- ]quality|top[- ]tier|tier[- ](?:1|one))(?:\s+(?:vc|venture|venture capital|investment|investing|consulting|law|tech|trading|quant|pe|private equity|finance|ai))?\s+(?:firms?|companies|company|funds?|startups?|banks?|places?|shops?|vcs?))\b/i;

const BATCH =
  /\b(?:yc\s*)?([wsfx])\s?'?(\d{2})\b|\b(winter|summer|fall|spring)\s+(?:of\s+)?'?(\d{2}|\d{4})\b/gi;
const SEASON: Record<string, string> = { winter: 'W', summer: 'S', fall: 'F', spring: 'X' };

function batchesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(BATCH)) {
    if (m[1] && m[2]) out.add(`${m[1].toUpperCase()}${m[2]}`);
    else if (m[3] && m[4]) out.add(`${SEASON[m[3].toLowerCase()]}${m[4].slice(-2)}`);
  }
  return [...out];
}

/** "at Stripe", "at Google or Meta": the company names after "at" (stopping at "in", "from", "who", a comma). */
function companiesIn(text: string): string[] {
  const m =
    /\b(?:at|from|who work at|working at)\s+([A-Z0-9][\w.&' -]*?)(?=\s+(?:[Ii]n|from|who|that|and [Ii]|[Ii]|is|are|works?|has|have)\b|[,?.]|$)/.exec(
      text,
    );
  // "ex-Google founders", "former Stripe engineers"
  const ex = /\b(?:ex-|former\s+)([A-Z][\w.&]*)/.exec(text);
  if (!m?.[1]) return ex?.[1] && !/^(yc|y)$/i.test(ex[1]) ? [ex[1]] : [];
  const raw = m[1].trim();
  if (/^(my|the|a|an|yc|y combinator)\b/i.test(raw)) return [];
  return raw
    .split(/\s+or\s+|\s*,\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "in SF", "in New York", "based in London": a place after "in" that is not "in my network" or a time. */
function placesIn(text: string): string[] {
  const m =
    /\b(?:in|based in|living in|around)\s+(?!my\b|the last\b|a\b|an\b|\d)([A-Z][\w.' -]*?)(?=\s+(?:who|that|at|from|and)\b|[,?.]|$)/.exec(
      text,
    );
  const raw = m?.[1]?.trim();
  if (!raw || /^(network|years?|months?|weeks?|days?|a while)$/i.test(raw)) return [];
  return raw
    .split(/\s+or\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "Berkeley alums", "alumni of Stanford", "from Michigan" (when it names a school). */
function schoolsIn(text: string): string[] {
  // "Find Cornell alumni": the school, never the word the sentence starts with
  const asked = text.replace(
    /^\s*(?:please\s+)?(?:find|show|search|list|get|give|look)(?:\s+(?:me|for|up|all|some))*\s+/i,
    '',
  );
  const a = /\b([A-Z][\w&.' -]*?)\s+(?:alums?|alumni|grads?)\b/.exec(asked);
  if (a?.[1] && !/^(my|our|the|school)$/i.test(a[1].trim()))
    return [a[1].trim().replace(/^(?:all\s+)?/i, '')];
  const b =
    /\b(?:alums?|alumni|grads?) (?:of|from)\s+([A-Z][\w&.' -]*?)(?=\s+(?:in|at|who|that)\b|[,?.]|$)/.exec(
      text,
    );
  if (b?.[1]) return [b[1].trim()];
  // "who in my network went to Michigan" (YC is a batch, not a school)
  const c =
    /\b(?:went to|studied at|graduated from)\s+([A-Z][\w&.' -]*?)(?=\s+(?:in|at|who|that)\b|[,?.]|$)/.exec(
      text,
    );
  if (c?.[1] && !/^(y ?c|y combinator)$/i.test(c[1].trim())) return [c[1].trim()];
  // "who go to berkeley", "that attend NYU": a school they go to now, however it is typed
  const d =
    /\b(?:go|goes|going|attend|attends|attending|study at|studies at)\s+(?:to\s+)?(?!my\b|the\b|a\b|an\b|work\b|school\b|college\b)([a-z][\w&.'-]*(?:\s+(?!that\b|who\b|and\b|in\b|at\b|i\b|i'?m\b)[a-z][\w&.'-]*)?)(?=\s+(?:that|who|and|in|at|i|i'?m)\b|[,?.]|$)/i.exec(
      text,
    );
  return d?.[1] ? [d[1].trim()] : [];
}

/** Words that follow "in" or "at" and are not a place or a company: a stage, a page, a part of Orbit. */
const NOT_A_PLACE =
  /^(?:my|the|a|an|this|that|these|those|our|your|orbit|scheduling|scheduled|replied|reply|progress|pipeline|drafts?|people|contacts|today|general|total|touch|queue|outreach|completed|common|person|bulk|private|public|order|time|mind|advance|case|contact|a row|the loop|the weeds|warming|warm|identified|to|contacted|messaged|reached|reaching|outreach|responded|answered|booked|upcoming|finished|done|thanked|followed|nurturing|declined|quiet|ghosted|silent|archived)$/i;

function fieldWord(words: string): boolean {
  const w = words.toLowerCase();
  const known = (x: string) =>
    x in INDUSTRY_WORDS || Object.values(INDUSTRY_WORDS).some((list) => list.includes(x));
  return known(w) || known(w.split(' ')[0]!);
}

// "anyone at Stripe" and "who knows someone at Stripe" are the routes into Stripe, not a search
const KIND_OF_PERSON = /\b(alumni|alums|people|folks|everyone)\b/;

/**
 * A sentence that asks, on its face, for people the student knows by a kind of work or a place: "PMs at Stripe",
 * "people at Stripe", "who is at Notion", "find me a PM at Figma", "alumni", "show me people in Austin". These are
 * searches over their own people whether or not they say "I know". Anything that points at another screen (a draft,
 * a route, the map) is not one.
 */
export function peopleAskShape(text: string): boolean {
  const t = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const lower = t.toLowerCase();
  if (!lower) return false;
  if (
    /^(?:draft|write|message|email|dm|text|send|follow up|note|add|move|snooze|remind|prep|research|ask|thank|intro|introduce|connect|open|who can|who could|how)\b/.test(
      lower,
    ) ||
    /\b(routes?|paths?|intros?|introductions?|introduce|map|through|draft|message|email)\b/.test(lower)
  )
    return false;
  const target = (s: string) => {
    const m = /\s(?:at|in|from)\s+(\S+)/.exec(s);
    return !!m && !NOT_A_PLACE.test(m[1]!);
  };
  const kindWord = (s: string) => ROLE_WORDS.some(([re]) => re.test(s)) || KIND_OF_PERSON.test(s);
  // "who is at Notion", "who works at Stripe", "who at Ramp is an engineering manager"
  if (/^who(?:'s| is| are)? (?:at|from|in|working at)\s+\S/.test(lower)) return target(lower);
  if (/^who works? at\s+\S/.test(lower) || /^who at \S+ (?:is|are|works?)\b/.test(lower)) return true;
  // "find me a PM at Figma", "search for an analyst at Evercore": one person of a kind, from the student's own people
  const one = /^(?:find|search for|look for|get)(?: me)? (?:an?|the|any) /.exec(lower);
  if (one) {
    const rest = lower.slice(one[0].length);
    return kindWord(rest) && target(rest);
  }
  const rest = lower.replace(
    /^(?:(?:show|list|see|give|get|pull up|find|search for|look for)(?: me)? )?(?:(?:all|some|any|every|my|the|those|these) (?:of )?)*/,
    '',
  );
  const asked = /^(?:find|search for|look for|get)\b/.test(lower);
  // the kind of person is the whole start of the sentence ("PMs", "product managers", "people"), not a clause about one
  const head = rest.split(/\s+(?:at|in|from)\s+/)[0]!;
  if (head.split(' ').length > 3 || !kindWord(head)) return false;
  // "find engineers at Figma" and "find investors" are for new people; "find alumni" is the student's own
  if (asked) return /^(?:alumni|alums)\b/.test(rest) && (!/\s(?:at|from|in)\s+\S/.test(rest) || target(rest));
  // a kind of person with a company or a place after it
  if (/\s(?:at|from|in)\s+\S/.test(rest)) return target(rest);
  // a kind of person alone ("bankers", "recruiters", "alumni", "show me consultants")
  if (/^(?:alumni|alums)$/.test(rest)) return true;
  return ROLE_WORDS.some(([re]) => re.test(rest)) && rest.split(' ').length <= 2;
}

/** Everyday names for a field of work that are not in Orbit's industry list: after "in" they are a field, never a place. */
const WORK_FIELD =
  /^(?:consulting|venture capital|vc|private equity|pe|marketing|sales|tech|technology|law|legal|design|product|engineering|research|media|education|nonprofits?|non-profits?|government|policy|real estate|retail|fashion|sports|music|film|gaming|games|energy|climate|health|biotech|software|hardware|startups?|investing|investment banking|accounting|advertising|operations|strategy|data|academia|journalism|publishing|entertainment|manufacturing|logistics|insurance|telecom|agriculture)$/i;

/** "in austin" typed in lower case: a place the engine reads once it has a capital ("in fintech" stays a field). */
function capitalizeTargets(t: string): string {
  return t.replace(
    /\b(at|in|from)\s+([a-z][\w.&'-]*(?:\s[a-z][\w.&'-]*)?)(?=\s*[,?.]?$|\s+(?:who|that|and|or)\b)/g,
    (all, prep: string, name: string) => {
      const first = name.split(' ')[0]!;
      // a field or a kind of work after "in" ("in consulting") is not a place
      if (NOT_A_PLACE.test(first) || fieldWord(name) || WORK_FIELD.test(name)) return all;
      return `${prep} ${name.replace(/\b[a-z]/g, (c) => c.toUpperCase())}`;
    },
  );
}

/** Compiles one sentence, or undefined when it is not a network search this reader understands. */
/** The field an ask names after "in" ("works in climate", "in the fintech space"), when it is one Orbit knows. */
export function fieldIn(t: string): string | undefined {
  const m =
    /\bin\s+(?:the\s+)?([a-z][a-z-]{1,20}(?:\s[a-z-]{2,20})?)(?:\s+(?:space|industry|sector|world))?\s*\??$/i.exec(
      t,
    );
  if (!m) return undefined;
  const words = m[1]!.toLowerCase();
  const known = (w: string) =>
    w in INDUSTRY_WORDS || Object.values(INDUSTRY_WORDS).some((list) => list.includes(w));
  if (known(words)) return words;
  const first = words.split(' ')[0]!;
  return known(first) ? first : undefined;
}

/**
 * `any`: the sentence is already known to be a search for people (the Find people box), so it need not say "in my
 * network" and a company or a role alone is enough; undefined only when nothing in it could be read.
 */
export function compileSearch(text: string, opts: { any?: boolean } = {}): QuerySpec | undefined {
  const typed = text.trim().replace(/\s+/g, ' ');
  // "I haven't talked to", "who never replied to me": read first and taken out, so the rest reads as it would alone
  const contact = contactIn(typed);
  // "at good firms": a judgement about the company, not a company called Good
  const quality = QUALITY_PLACE.exec(contact?.rest ?? typed);
  const said = quality
    ? `${(contact?.rest ?? typed).slice(0, quality.index)} ${(contact?.rest ?? typed).slice(quality.index + quality[0].length)}`
        .replace(/\s+/g, ' ')
        .trim()
    : (contact?.rest ?? typed);
  // "PMs at Stripe", "people in Austin", "alumni": a search for the student's own people on its face, like the box
  const open = !!opts.any || peopleAskShape(said);
  const t = open ? capitalizeTargets(said) : said;
  const who = whoCriteria(t);
  // "Korean engineers", "women PMs at Stripe": who someone is beside a job, a school or a company is a search for people
  const kindOfPerson =
    who.length > 0 &&
    (ROLE_WORDS.some(([re]) => re.test(t)) || schoolsIn(t).length > 0 || companiesIn(t).length > 0);
  if (!open && !NETWORK.test(t) && !kindOfPerson && !contact) return undefined;
  // other screens' words: the map, prep questions, friends' reach, routes into one company
  if (!open && /\b(map|question|through (?:a |my )?friends?|routes? into|intro(?:duction)?s? to)\b/i.test(t))
    return undefined;
  // "draft a note to PMs I haven't talked to": the list is part of another request
  if (
    !open &&
    contact &&
    /^(?:please\s+)?(?:draft|write|message|email|dm|text|send|note|add|move|remind|ask|thank)\b/i.test(t)
  )
    return undefined;
  const lower = t.toLowerCase();
  // a bare batch ("W25 founders") is YC too; the case-sensitive capital keeps "s23" in prose out
  const yc = /\b(y ?c|y combinator)\b/i.test(t) || /\b[WSFX]'?\d{2}\b/.test(t);
  const role = roleIn(t, opts.any);
  // "indian guys at google": typed in lower case, a single word after "at" is the company when the sentence is about
  // who someone is and names no school
  const lowerAt =
    (who.length || open) && !schoolsIn(t).length
      ? /\bat\s+(?!my\b|the\b|a\b|an\b|work\b|home\b|school\b|least\b|all\b)([a-z][\w.&-]+)(?=\s|[,?.]|$)/i.exec(
          t,
        )?.[1]
      : undefined;
  const companies = yc ? [] : companiesIn(t).length ? companiesIn(t) : lowerAt ? [lowerAt] : [];
  const spec: QuerySpec = { ask: typed };
  const hasRole =
    !!role.founder || !!role.families?.length || !!role.titles?.length || !!role.seniority?.length;
  if (yc || hasRole || companies.length) {
    const position: PositionSpec = {};
    if (hasRole) position.role = role;
    if (yc || companies.length) {
      position.company = {};
      if (yc) {
        const batches = batchesIn(t);
        position.company.yc = batches.length ? { batches } : { any: true };
      }
      if (companies.length) position.company.names = companies;
    }
    // YC founders: they founded one, whether or not it is their job now
    if (yc && role.founder) position.when = 'ever';
    const ex = /\b(?:ex-|former\s+)([A-Z][\w.&]*)/.exec(t)?.[1];
    if (ex && hasRole && companies.includes(ex) && companies.length === 1) {
      // "ex-Google founders": a founder now, who was at Google before (two jobs, both must hold)
      delete position.company;
      spec.positions = [position, { company: { names: [ex] }, when: 'past' }];
    } else {
      if (/\b(ex-|former|used to|previously|formerly)\b/i.test(t)) position.when = 'past';
      spec.positions = [position];
    }
  }
  // "my high school", "my college", "my school": the student's own (their LinkedIn profile names them)
  const own =
    /\bmy (high ?school|hs|secondary school|college|university|uni|grad(?:uate)? school|business school|alma mater|school)\b/i.exec(
      t,
    )?.[1];
  const schools = own ? [] : schoolsIn(t);
  if (own) {
    const w = own.toLowerCase();
    spec.relationship = {
      ...spec.relationship,
      alumOfMySchool: true,
      ...(/high ?school|hs|secondary/.test(w)
        ? { mySchoolLevel: 'high_school' as const }
        : /college|university|uni/.test(w)
          ? { mySchoolLevel: 'college' as const }
          : /grad|business/.test(w)
            ? { mySchoolLevel: 'graduate' as const }
            : {}),
    };
  } else if (schools.length) spec.schools = [{ names: schools }];
  else if (
    /\b(alums?|alumni)\b/i.test(t) &&
    (open || /\b(my network|i know|my connections|my contacts)\b/i.test(t))
  )
    spec.relationship = { ...spec.relationship, alumOfMySchool: true };
  const places = placesIn(t);
  if (places.length) spec.places = [{ names: places }];
  // a field ("who do I know who works in climate", "anyone I know in fintech"): the ask's topic, which the search and
  // its ladder widen to the field's neighbours (plan 36)
  const field =
    fieldIn(t) ??
    (who.length
      ? fieldIn(
          t.replace(/\s+(?:that |who )?(?:i know|i'?m connected (?:with|to)|in my network)\s*\??$/i, ''),
        )
      : undefined);
  if (field && !places.length) spec.keywords = { terms: [field] };
  // "people in consulting": a field Orbit's industry list does not hold, read as the words the search looks for
  else if (!field && open) {
    const w = /\bin\s+(?:the\s+)?([a-z][a-z -]{1,24}?)(?:\s+(?:space|industry|sector|world))?\s*[?.]?$/i.exec(
      said,
    )?.[1];
    if (w && WORK_FIELD.test(w.trim()) && !spec.positions?.some((p) => p.role?.families?.length))
      spec.keywords = { terms: [w.trim().toLowerCase()] };
  }
  if (who.length || quality)
    spec.criteria = [...who, ...(quality ? [`Works at ${quality[1]!.toLowerCase()}`] : [])]
      .slice(0, 3)
      .map((text) => ({ text }));
  // "give me 10 ...": how many to show
  const count = /\b(?:give|show|find|get|list)\s+(?:me\s+)?(\d{1,2})\b/i.exec(t)?.[1];
  if (count && Number(count) >= 1) spec.limit = Math.min(50, Number(count));
  if (contact) spec.relationship = { ...spec.relationship, ...contact.rel };
  if (/\b(close|know well|closest)\b/.test(lower))
    spec.relationship = { ...spec.relationship, warmthAtLeast: 'strong' };
  // "who do I know at Stripe" alone is a company question (routes into it); a search needs a kind of person, YC, a
  // school, or how the student knows them
  const kind =
    who.length > 0 ||
    !!spec.keywords ||
    yc ||
    hasRole ||
    schools.length > 0 ||
    !!spec.relationship?.alumOfMySchool ||
    // in the chat, "who never replied" alone is the pipeline's question (who went quiet)
    (!!contact && (!!opts.any || contact.rel.contact !== 'no_reply'));
  if (!kind && !(open && (companies.length > 0 || places.length > 0))) return undefined;
  return spec;
}
