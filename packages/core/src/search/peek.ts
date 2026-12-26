/**
 * The landing page's live search ("investors in fintech"), read without a model so an answer comes as fast as the
 * visitor types. A person is a flat set of tags (what they do, where, what kind of place it is, its field, the words
 * themselves) and a question is a list of groups: a person fits when they carry a tag of every group. It aims for
 * quick and roughly right, not exact.
 *
 * Names are never tags. The search says what kinds of people are within reach, and nobody can type a name into it to
 * learn whether someone on Orbit knows that person.
 */
import { type CompanyFact, INDUSTRY_WORDS, keysFor, kindOfOrg, orgKey, parentOf } from './companies';
import { readTitle, type TitleFamily } from './titles';

/** The longest question read; the rest is cut. */
export const PEEK_TEXT_MAX = 80;
const GROUPS_MAX = 6;
const TITLE_MAX = 60;

export interface PeekSubject {
  title?: string | null;
  company?: string | null;
  school?: string | null;
}

/** One part of a question: any of these tags will do. A trailing `*` means "starts with". */
export type PeekGroup = string[];

export interface PeekQuery {
  /** a person fits when every group has a tag they carry */
  groups: PeekGroup[];
  /** the question's own words: of two people who fit, the one whose title says them comes first */
  words: string[];
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’']/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim();

/** One form for "investor" and "investors", "company" and "companies". */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.length > 2 && /[^siu]s$/.test(w) ? w.slice(0, -1) : w;
}

const NOISE = new Set(
  'a an and any anybody anyone are as at big by can connect contact connection do does find for from get good great have help hire i im in into intro introduce is know like looking me meet my near need new of on or people person same small some someone talk that the their them there these they to top want which who whos whose with work worker working works you your alum alumni alumnus graduate grad uc university college inc'.split(
    ' ',
  ),
);

const roles = (...f: TitleFamily[]) => f.map((x) => `r:${x}`);

/** Words a student uses that the title reader does not take on their own, and kinds of place. */
const SAID: Record<string, PeekGroup> = {
  investor: ['r:investing', 'k:vc_firm'],
  vc: ['r:investing', 'k:vc_firm'],
  'venture capital': ['r:investing', 'k:vc_firm'],
  'venture capitalist': ['r:investing', 'k:vc_firm'],
  angel: roles('investing'),
  'angel investor': roles('investing'),
  'private equity': ['k:pe'],
  pe: ['k:pe'],
  'hedge fund': ['k:hedge_fund'],
  quant: ['k:hedge_fund', 'w:quant', 'w:quantitative'],
  bank: ['k:bank', 'r:banking'],
  banker: ['k:bank', 'r:banking'],
  banking: ['k:bank', 'r:banking'],
  'investment bank': ['k:bank', 'r:banking'],
  'investment banker': ['k:bank', 'r:banking'],
  'investment banking': ['k:bank', 'r:banking'],
  finance: ['r:finance', 'r:banking', 'r:investing', 'k:bank', 'k:hedge_fund', 'k:pe'],
  consulting: ['r:consulting', 'k:consulting'],
  consultant: ['r:consulting', 'k:consulting'],
  startup: ['k:startup', 'y:yc', 'r:founder'],
  'big tech': ['k:big_tech'],
  faang: ['k:big_tech'],
  tech: ['k:big_tech', 'k:startup', 'r:engineering', 'r:data_ml', 'r:product'],
  yc: ['y:yc', 'o:y combinator'],
  'y combinator': ['y:yc', 'o:y combinator'],
  nonprofit: ['k:nonprofit'],
  government: ['k:government', 'r:policy_government'],
  cofounder: roles('founder'),
  entrepreneur: roles('founder'),
  founder: roles('founder'),
  ceo: ['r:executive', 'r:founder'],
  executive: roles('executive'),
  engineer: roles('engineering', 'data_ml'),
  developer: roles('engineering'),
  designer: roles('design'),
  recruiter: roles('people_recruiting'),
  recruiting: roles('people_recruiting'),
  'hiring manager': ['l:lead', 'r:people_recruiting'],
  manager: ['l:lead', 'r:product'],
  mentor: ['l:lead', 'r:founder'],
  leader: ['l:lead'],
  marketer: roles('marketing'),
  researcher: roles('research'),
  scientist: roles('research', 'data_ml'),
  professor: roles('education_academia'),
  lawyer: roles('legal'),
  doctor: roles('healthcare'),
  student: roles('student'),
  creator: roles('creator'),
  journalist: roles('media'),
};
Object.setPrototypeOf(SAID, null);

/** The last word of a job of two or three words, and what may stand before it. */
const HEADS = new Set(
  'engineer manager designer scientist analyst recruiter lead director developer researcher associate officer marketer president architect trader writer editor counsel representative advocate strategist'.split(
    ' ',
  ),
);
const BEFORE = new Set(
  'software product data machine learning ml ai marketing project program engineering design research sales growth senior junior frontend backend front back end full stack account strategy operations business general technical talent ux ui founding chief executive vice quantitative solutions customer success staff principal community content brand security hardware mechanical electrical civil platform mobile ios android web investment portfolio financial legal policy'.split(
    ' ',
  ),
);

/** What a well-known company does, where its name does not say. The facts on file cover the rest. */
const FIELD_OF: [string, string][] = [
  [
    'fintech',
    'stripe|ramp|brex|plaid|coinbase|robinhood|chime|paypal|block|square|cash app|affirm|klarna|sofi|visa|mastercard|wise|mercury|carta|adyen|revolut|nubank|marqeta|toast|bill|betterment|wealthfront|venmo|ribbit|ribbit capital|qed investors|american express|capital one',
  ],
  [
    'ai',
    'openai|anthropic|deepmind|google deepmind|hugging face|cohere|mistral|mistral ai|scale|scale ai|perplexity|xai|midjourney|runway|databricks|anysphere|cursor|character|elevenlabs|harvey|glean|sierra|nvidia|weights and biases|together',
  ],
  ['crypto', 'coinbase|kraken|binance|opensea|chainalysis|circle|ripple|consensys|paradigm|uniswap labs'],
  [
    'devtools',
    'vercel|github|gitlab|datadog|linear|supabase|hashicorp|postman|sentry|docker|mongodb|cloudflare|confluent|replit|retool',
  ],
  [
    'health',
    'oscar health|flatiron health|ro|hims and hers|one medical|epic|cedar|kaiser permanente|unitedhealth group|cvs health|zocdoc|abridge',
  ],
  ['bio', 'genentech|moderna|pfizer|ginkgo bioworks|illumina|recursion|amgen|novartis|merck|biogen'],
  ['defense', 'anduril|palantir|shield ai|lockheed martin|northrop grumman|raytheon|saronic|epirus'],
  ['security', 'crowdstrike|palo alto networks|wiz|okta|snyk|1password|zscaler|sentinelone'],
  ['hardware', 'tesla|spacex|nvidia|boston dynamics|apple|intel|amd|qualcomm|figure|waymo|rivian'],
  ['climate', 'tesla|rivian|sunrun|climeworks|watershed|form energy|commonwealth fusion systems|chargepoint'],
  ['edtech', 'duolingo|coursera|khan academy|chegg|quizlet|udemy|handshake'],
  [
    'consumer',
    'airbnb|doordash|uber|lyft|instacart|pinterest|snap|spotify|shopify|etsy|netflix|reddit|discord|tiktok|instagram',
  ],
  [
    'enterprise',
    'salesforce|workday|servicenow|notion|atlassian|slack|hubspot|figma|airtable|asana|rippling|gusto',
  ],
];
const FIELDS: Record<string, string[]> = Object.create(null);
for (const [field, names] of FIELD_OF)
  for (const n of names.split('|')) {
    const k = orgKey(n) || n;
    FIELDS[k] = [...(FIELDS[k] ?? []), field];
  }

/** Field words that are also everyday job words ("Sales Manager" is not in enterprise software). */
const LOOSE = new Set(
  'finance insurance credit banking sales social retail learning education api infrastructure energy security space identity productivity enterprise consumer agents medical clinic biology lending ev manufacturing marketplace fraud'.split(
    ' ',
  ),
);

/** The field a word or phrase names: "payments" is fintech. */
function fieldOf(phrase: string): string | undefined {
  for (const [k, list] of Object.entries(INDUSTRY_WORDS)) if (k === phrase || list.includes(phrase)) return k;
  return undefined;
}

/** Every run of one to three words. */
function phrases(words: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++)
    for (let n = 1; n <= 3 && i + n <= words.length; n++) out.push(words.slice(i, i + n).join(' '));
  return out;
}

const LEADS = new Set(['staff_lead', 'manager', 'director_head', 'vp', 'c_level']);

/** What the search may say of someone's job: its first part, short, with no address, link or number in it. */
export function peekTitle(raw: string | null | undefined): string | undefined {
  const first = (raw ?? '').split(/\s*[|•·;\n]\s*|\s+[@–—-]\s+|\s+at\s+/)[0]!.trim();
  const t = first.replace(/\s+/g, ' ').replace(/[\s,]+$/, '');
  if (t.length < 2 || t.length > TITLE_MAX || /@|https?:|www\.|\d{5,}/i.test(t)) return undefined;
  return t;
}

const FOUNDER = /\b(?:co-?\s?)?founder\b/i;
const NEAR_FOUNDER =
  /founder['’]?s\b|\bfounder (?:associate|office|relations|success)|\bto (?:the |our )?(?:co-?)?founder/i;

/** The tags one person carries. */
export function peekTags(p: PeekSubject, fact?: CompanyFact): string[] {
  const out = new Set<string>();
  const title = p.title ?? undefined;
  const company = p.company ?? undefined;
  const read = readTitle(title, company);
  for (const f of read.families) out.add(`r:${f}`);
  // "Founder, building something new": the title reader takes the end of a line first, and misses it
  if (NEAR_FOUNDER.test(title ?? '')) out.delete('r:founder');
  else if (FOUNDER.test(title ?? '')) out.add('r:founder');
  if (read.seniority && LEADS.has(read.seniority)) out.add('l:lead');
  const key = orgKey(company);
  const parent = key ? parentOf(key) : undefined;
  if (key) out.add(`o:${key}`);
  if (parent) out.add(`o:${parent}`);
  const kind = kindOfOrg(company, fact);
  if (kind) out.add(`k:${kind}`);
  if (fact?.ycBatch) out.add('y:yc');
  for (const f of FIELDS[key] ?? []) out.add(`i:${f}`);
  for (const line of fact?.industries ?? [])
    for (const ph of phrases(plain(line).split(' '))) {
      const f = fieldOf(ph);
      if (f) out.add(`i:${f}`);
    }
  const said = [title, company].map((x) =>
    plain(x ?? '')
      .split(' ')
      .filter(Boolean),
  );
  for (const words of said)
    for (const ph of phrases(words)) {
      const f = LOOSE.has(ph) ? undefined : fieldOf(ph);
      if (f) out.add(`i:${f}`);
    }
  const school = plain(p.school ?? '')
    .split(' ')
    .filter(Boolean);
  for (const w of [...said.flat(), ...school]) if (w.length > 1 && !NOISE.has(w)) out.add(`w:${stem(w)}`);
  // "MIT", "UCLA", "NYU"
  const short = school.filter((w) => !['of', 'the', 'at', 'and'].includes(w)).map((w) => w[0]);
  if (short.length > 2) out.add(`w:${short.join('')}`);
  return [...out];
}

/** What a phrase asks for, when it is one Orbit knows. */
function known(phrase: string): PeekGroup | undefined {
  const words = phrase.split(' ');
  const one = [...words.slice(0, -1), stem(words[words.length - 1]!)].join(' ');
  const said = SAID[phrase] ?? SAID[one];
  if (said) return said;
  const field = LOOSE.has(phrase) ? undefined : fieldOf(phrase);
  if (field) return [`i:${field}`];
  if (words.length > 1) {
    const w = one.split(' ');
    if (HEADS.has(w[w.length - 1]!) && w.slice(0, -1).every((x) => BEFORE.has(x))) {
      const f = readTitle(one).families;
      if (f.length) return roles(...f);
    }
    if (words.some((w) => NOISE.has(w))) return undefined;
    // a company under another name: "jp morgan", "google deepmind"
    const key = orgKey(phrase);
    if (key && (key !== phrase || parentOf(key))) return keysFor(phrase).map((k) => `o:${k}`);
    return undefined;
  }
  const f = readTitle(one).families;
  if (f.length) return roles(...f);
  const loose = fieldOf(phrase);
  return loose ? [`i:${loose}`, `w:${one}`] : undefined;
}

/** The known word a half-typed one is on its way to: "investo" is read as "investor". */
function finishing(half: string): PeekGroup {
  if (half.length < 3) return [];
  const out = new Set<string>();
  for (const [w, g] of Object.entries(SAID)) if (w.startsWith(half)) for (const t of g) out.add(t);
  for (const k of Object.keys(INDUSTRY_WORDS)) if (k.startsWith(half)) out.add(`i:${k}`);
  return [...out];
}

/** Reads what the visitor typed so far; no groups when there is nothing in it to look for. */
export function readPeek(text: string): PeekQuery {
  const words = plain(text.slice(0, PEEK_TEXT_MAX)).split(' ').filter(Boolean);
  // a space after the last word says it is finished
  const open = !/\s$/.test(text);
  const groups: PeekGroup[] = [];
  const own: string[] = [];
  for (let i = 0; i < words.length && groups.length < GROUPS_MAX; ) {
    let took = 0;
    for (let n = Math.min(3, words.length - i); n > 0 && !took; n--) {
      const phrase = words.slice(i, i + n).join(' ');
      if (n === 1 && NOISE.has(phrase)) break;
      const g = known(phrase);
      if (!g) continue;
      groups.push(g);
      took = n;
    }
    const w = words[i]!;
    if (!took && !NOISE.has(w) && w.length > 1) {
      const last = open && i === words.length - 1;
      const g = [`w:${stem(w)}`, ...keysFor(w).map((k) => `o:${k}`)];
      groups.push([...new Set(last ? [...g, `w:${w}*`, ...finishing(w)] : g)]);
    }
    for (const x of words.slice(i, i + (took || 1))) if (!NOISE.has(x)) own.push(`w:${stem(x)}`);
    i += took || 1;
  }
  return { groups, words: [...new Set(own)] };
}

/** Whether one of a group's tags is among a person's. */
export function carries(tags: ReadonlySet<string>, group: PeekGroup): boolean {
  return group.some((g) => {
    if (!g.endsWith('*')) return tags.has(g);
    const start = g.slice(0, -1);
    for (const t of tags) if (t.startsWith(start)) return true;
    return false;
  });
}

/**
 * The same answer the server gives, over a list already in hand (the landing page's sample): everyone who fits the
 * whole question, or failing that those who fit the most of it, best first.
 */
export function peekIn<T extends { tags: ReadonlySet<string> }>(
  list: readonly T[],
  q: PeekQuery,
): { exact: boolean; hits: T[] } {
  if (!q.groups.length) return { exact: true, hits: [] };
  const scored = list
    .map((x, i) => ({
      x,
      i,
      n: q.groups.filter((g) => carries(x.tags, g)).length,
      w: q.words.filter((w) => x.tags.has(w)).length,
    }))
    .filter((s) => s.n > 0);
  const best = Math.max(0, ...scored.map((s) => s.n));
  return {
    exact: best === q.groups.length,
    hits: scored
      .filter((s) => s.n === best)
      .sort((a, b) => b.w - a.w || a.i - b.i)
      .map((s) => s.x),
  };
}
