import { looksLikeSchool } from '../resume/schools';
import { remembered } from '../util/memo';

const HONORIFICS = new Set(['dr', 'mr', 'mrs', 'ms', 'mx', 'prof', 'professor', 'sir']);
const CREDENTIALS = new Set([
  'phd',
  'mba',
  'cfa',
  'cpa',
  'md',
  'jd',
  'pmp',
  'msc',
  'bsc',
  'ba',
  'bs',
  'ms',
  'mfa',
  'esq',
  'pe',
  'rn',
  'mph',
  'cfp',
  'frm',
  'caia',
  'dds',
  'dvm',
]);
/** Two-letter credentials that are also surnames when written in title case (Ma, Pe). */
const isCredentialToken = (t: string, k: string) =>
  CREDENTIALS.has(k) && !(k.length <= 2 && /^\p{Lu}\p{Ll}+$/u.test(t));
const LEGAL_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'plc',
  'gmbh',
  'llp',
  'lp',
  'sa',
  'ag',
  'pbc',
]);

/**
 * Latin letters that are not a base letter plus a mark, so NFKD leaves them alone: ø is not o + a mark, nor ł l, nor
 * ß ss. Their plain forms are any-ascii's (entity/translit.ts), so "Søren", "Łukasz" and "Straße" fold like
 * "Soren", "Lukasz" and "Strasse".
 */
const LATIN_LETTERS: Record<string, string> = {
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'Ae',
  œ: 'oe',
  Œ: 'Oe',
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'Th',
  ı: 'i',
  ħ: 'h',
  Ħ: 'H',
  ŧ: 't',
  Ŧ: 'T',
  ŀ: 'l',
  Ŀ: 'L',
  ĸ: 'q',
  ŋ: 'ng',
  Ŋ: 'Ng',
  ſ: 's',
};

/** Letters without their accents ("José Núñez" → "Jose Nunez", "Søren Łukasz" → "Soren Lukasz"); case is kept. */
export function stripDiacritics(s: string): string {
  // plain letters, which is nearly every name: nothing to take away
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[øØłŁßẞæÆœŒđĐðÐþÞıħĦŧŦŀĿĸŋŊſ]/g, (c) => LATIN_LETTERS[c] ?? c);
}

export function normalizeEmail(raw: string): string {
  let e = raw.trim().toLowerCase();
  const m = e.match(/<([^>]+)>/);
  if (m?.[1]) e = m[1].trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') {
    local = local.split('+')[0]!.replace(/\./g, '');
  }
  return `${local}@${domain}`;
}

export function emailDomain(email: string): string {
  const e = normalizeEmail(email);
  return e.slice(e.lastIndexOf('@') + 1);
}

export function emailLocalPart(email: string): string {
  const e = normalizeEmail(email);
  return e.slice(0, e.lastIndexOf('@'));
}

export interface NameParts {
  first: string;
  last: string;
  full: string;
  /** lowercase "first last" without diacritics or apostrophes; the matching key */
  normalized: string;
}

const GENERATIONAL = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
/** Surname particles ("de la Cruz", "van der Berg"): part of the surname, not a name of their own. */
export const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'de',
  'da',
  'del',
  'della',
  'der',
  'den',
  'di',
  'du',
  'la',
  'le',
  'van',
  'von',
  'ter',
  'bin',
  'binti',
  'al',
  'st',
]);

const tokenKey = (t: string) => stripDiacritics(t).toLowerCase().replace(/[.,]/g, '');

/** A comma part like "Jr.", "PhD", "MBA, CFA" or "she/her" carries no name. */
function isTagPart(part: string): boolean {
  const toks = part.split(/\s+/).filter(Boolean);
  return (
    toks.length > 0 &&
    toks.every((t) => {
      const k = tokenKey(t);
      return !k || GENERATIONAL.has(k) || isCredentialToken(t, k) || HONORIFICS.has(k);
    })
  );
}

function capitalizeToken(t: string, isFirst: boolean): string {
  const lower = t.toLowerCase();
  if (!isFirst && NAME_PARTICLES.has(lower)) return lower;
  return lower.replace(/(^|[-'’])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
}

/** Fix the case of names typed all-lowercase or all-uppercase; mixed case ("McKinsey", "DeShawn") is kept. */
function fixCase(tokens: string[], offset = 0): string[] {
  const letters = tokens.join('');
  const allUpper = letters === letters.toUpperCase() && letters !== letters.toLowerCase();
  return tokens.map((t, i) => {
    if (t === t.toLowerCase() && t !== t.toUpperCase()) return capitalizeToken(t, i + offset === 0);
    if (allUpper && t.length > 1) return capitalizeToken(t, i + offset === 0);
    return t;
  });
}

function cleanTokens(s: string): string[] {
  return s
    .split(/\s+/)
    .map((t) => t.replace(/^['‘’]+|['‘’]+$/g, '').replace(/[.,]+$/g, ''))
    .filter((t) => {
      const k = tokenKey(t);
      return (
        !!k && !HONORIFICS.has(k) && !isCredentialToken(t, k) && !GENERATIONAL.has(k) && /\p{L}/u.test(t)
      );
    });
}

function partsFromTokens(tokens: string[]): NameParts {
  const fixed = fixCase(tokens);
  const first = fixed[0] ?? '';
  let lastStart = fixed.length - 1;
  // keep particles with the surname: "Ana de la Cruz" -> last "de la Cruz"
  while (lastStart > 1 && NAME_PARTICLES.has(fixed[lastStart - 1]!.toLowerCase())) lastStart--;
  const last = fixed.length > 1 ? fixed.slice(lastStart).join(' ') : '';
  const full = fixed.join(' ');
  return { first, last, full, normalized: nameKey(first, last) };
}

/** The matching key for a name: lowercase, no diacritics, no apostrophes. */
export function nameKey(first: string, last: string): string {
  return stripDiacritics([first, last].filter(Boolean).join(' ')).toLowerCase().replace(/['‘’]/g, '');
}

function cleanRaw(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu, ' ')
    .replace(/["“”]/g, '')
    .replace(/\s[|•·/].*$/, '')
    .replace(/[|•·].*$/, '')
    .replace(/\s+[-–—]\s+.*$/, '') // "Priya Patel - Figma"
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a display name from any source (email header, CSV, calendar). Strips honorifics, credentials,
 * generational suffixes, pronouns, emoji and " - Company" / ", Company" tails; flips "Last, First";
 * keeps diacritics in the display parts (only `normalized` drops them).
 */
export function parseName(raw: string | undefined | null): NameParts {
  if (!raw) return { first: '', last: '', full: '', normalized: '' };
  const s = cleanRaw(raw);
  const parts = s
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p && !isTagPart(p));
  let tokens: string[];
  if (parts.length >= 2) {
    const head = cleanTokens(parts[0]!);
    const tail = cleanTokens(parts[1]!);
    const headIsSurname =
      head.length === 1 ||
      (head.length > 1 && head.slice(0, -1).every((t) => NAME_PARTICLES.has(t.toLowerCase())));
    // "Patel, Priya" -> "Priya Patel"; "Priya Patel, Figma" -> "Priya Patel" (the tail is not a name part)
    tokens = headIsSurname && tail.length >= 1 && tail.length <= 2 ? [...tail, ...head] : head;
  } else tokens = cleanTokens(parts[0] ?? '');
  return partsFromTokens(tokens);
}

/** Build name parts from separate first/last fields (LinkedIn CSV), cleaning each field on its own. */
export function nameFromParts(firstRaw: string | undefined, lastRaw: string | undefined): NameParts {
  const f = (firstRaw ?? '').trim();
  const l = (lastRaw ?? '').trim();
  if (!l) return parseName(f);
  if (!f) return parseName(l);
  const clean = (x: string) => {
    const parts = cleanRaw(x)
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p && !isTagPart(p));
    return cleanTokens(parts[0] ?? '');
  };
  const ft = clean(f);
  const lt = clean(l);
  if (!lt.length) return partsFromTokens(ft);
  if (!ft.length) return partsFromTokens(lt);
  const fixedFirst = fixCase(ft);
  const fixedLast = fixCase(lt, ft.length);
  const first = fixedFirst[0]!;
  const last = fixedLast.join(' ');
  return { first, last, full: [...fixedFirst, ...fixedLast].join(' '), normalized: nameKey(first, last) };
}

/**
 * A readable placeholder name from an email address when no name was given: "tom.wu@x" -> "Tom Wu",
 * "erodriguez@x" -> "erodriguez" (kept as is; it is replaced as soon as a real name arrives).
 */
export function nameFromEmailLocal(email: string): string {
  const local = email.slice(0, Math.max(0, email.lastIndexOf('@'))) || email;
  const parts = local
    .replace(/\+.*$/, '')
    .split(/[._-]+/)
    .filter((t) => /^\p{L}{2,}$/u.test(t));
  if (parts.length >= 2 && parts.length <= 3) return fixCase(parts.map((p) => p.toLowerCase())).join(' ');
  return local;
}

/**
 * Nickname -> formal name, one direction only, for nicknames that almost always mean that one name.
 * Distinct given names (John/Jonathan, Liam/William, Stephen/Steven) are not merged here.
 */
const NICKNAMES: Record<string, string> = {
  bill: 'william',
  billy: 'william',
  will: 'william',
  willy: 'william',
  bob: 'robert',
  bobby: 'robert',
  rob: 'robert',
  robbie: 'robert',
  bert: 'robert',
  mike: 'michael',
  mikey: 'michael',
  mick: 'michael',
  jim: 'james',
  jimmy: 'james',
  dave: 'david',
  davey: 'david',
  dan: 'daniel',
  danny: 'daniel',
  matt: 'matthew',
  matty: 'matthew',
  topher: 'christopher',
  tom: 'thomas',
  tommy: 'thomas',
  joe: 'joseph',
  joey: 'joseph',
  jon: 'jonathan',
  johnny: 'john',
  nick: 'nicholas',
  nicky: 'nicholas',
  tony: 'anthony',
  ben: 'benjamin',
  benny: 'benjamin',
  andy: 'andrew',
  drew: 'andrew',
  ed: 'edward',
  eddie: 'edward',
  steve: 'steven',
  ken: 'kenneth',
  kenny: 'kenneth',
  josh: 'joshua',
  zach: 'zachary',
  zack: 'zachary',
  jeff: 'jeffrey',
  charlie: 'charles',
  chuck: 'charles',
  greg: 'gregory',
  jake: 'jacob',
  rick: 'richard',
  ricky: 'richard',
  rich: 'richard',
  tim: 'timothy',
  timmy: 'timothy',
  ron: 'ronald',
  don: 'donald',
  larry: 'lawrence',
  liz: 'elizabeth',
  lizzie: 'elizabeth',
  beth: 'elizabeth',
  betty: 'elizabeth',
  kate: 'katherine',
  katie: 'katherine',
  kathy: 'katherine',
  jen: 'jennifer',
  jenny: 'jennifer',
  jess: 'jessica',
  jessie: 'jessica',
  maggie: 'margaret',
  meg: 'margaret',
  peggy: 'margaret',
  sue: 'susan',
  susie: 'susan',
  abby: 'abigail',
  becky: 'rebecca',
  becca: 'rebecca',
  vicky: 'victoria',
  tori: 'victoria',
  mandy: 'amanda',
  patty: 'patricia',
};

/**
 * Short forms that are shared by several formal names (Alex: Alexander or Alexandra) or are often given
 * names in their own right. They count as a weaker name match and never auto-merge on their own.
 */
const AMBIGUOUS_NICKNAMES: Record<string, string[]> = {
  alex: ['alexander', 'alexandra', 'alexis'],
  sam: ['samuel', 'samantha'],
  chris: ['christopher', 'christine', 'christina'],
  pat: ['patrick', 'patricia'],
  jamie: ['james'],
  nat: ['natalie', 'nathan', 'nathaniel'],
  nate: ['nathan', 'nathaniel'],
  ted: ['edward', 'theodore'],
  sasha: ['alexander', 'alexandra'],
  liam: ['william'],
  john: ['jonathan'],
  gail: ['abigail'],
  eliza: ['elizabeth'],
  max: ['maxwell', 'maximilian'],
  kat: ['katherine', 'kathryn'],
  lexi: ['alexandra', 'alexis'],
  frankie: ['frank', 'francis', 'francesca'],
};

export function canonicalFirstName(first: string): string {
  const f = stripDiacritics(first).toLowerCase();
  return NICKNAMES[f] ?? f;
}

/**
 * How two given names relate: 'same' (identical after diacritics), 'nickname' (a safe one-way nickname),
 * 'ambiguous' (a shared short form such as Alex/Alexandra), or 'different'.
 */
export function firstNameRelation(a: string, b: string): 'same' | 'nickname' | 'ambiguous' | 'different' {
  const x = stripDiacritics(a).toLowerCase();
  const y = stripDiacritics(b).toLowerCase();
  if (!x || !y) return 'different';
  if (x === y) return 'same';
  if (canonicalFirstName(x) === canonicalFirstName(y)) return 'nickname';
  const amb = (s: string, t: string) =>
    (AMBIGUOUS_NICKNAMES[s] ?? []).some((n) => n === t || n === canonicalFirstName(t));
  if (amb(x, y) || amb(y, x)) return 'ambiguous';
  return 'different';
}

export function normalizeLinkedInUrl(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  let s = raw.trim();
  if (!s) return undefined;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return undefined;
    const m = u.pathname.match(/\/in\/([^/?#]+)/i);
    if (!m?.[1]) return undefined;
    const raw = decodeURIComponent(m[1]).replace(/\/+$/, '');
    // a public name ("jane-doe") reads the same in any case; a member id ("ACoAA...") only in its own: lowercased,
    // LinkedIn answers "This page doesn't exist"
    const slug = isLinkedInMemberId(raw) ? raw : raw.toLowerCase();
    return `https://www.linkedin.com/in/${slug}`;
  } catch {
    return undefined;
  }
}

/** A LinkedIn member id as Unipile and LinkedIn's own links carry it ("ACoAA..."), case and all. */
export function isLinkedInMemberId(s: string | undefined | null): boolean {
  return !!s && /^ACoAA[A-Za-z0-9_-]{20,}$/.test(s);
}

/** The profile's key for matching: the slug in lower case, member ids included (stored keys are lower case). */
export function linkedInSlug(url: string | undefined | null): string | undefined {
  const n = normalizeLinkedInUrl(url);
  return n ? n.slice(n.lastIndexOf('/') + 1).toLowerCase() : undefined;
}

/**
 * The link to open someone's LinkedIn profile. A link stored before member ids kept their case points at the
 * lowercased id, which LinkedIn does not know: with the person's member id at hand, the link uses it as it is. With
 * no link, a member id alone still makes one.
 */
export function linkedInProfileUrl(
  url: string | undefined | null,
  memberId?: string | undefined | null,
): string | undefined {
  const n = normalizeLinkedInUrl(url);
  const id = isLinkedInMemberId(memberId) ? memberId! : undefined;
  if (!n) return id ? `https://www.linkedin.com/in/${id}` : url || undefined;
  const slug = n.slice(n.lastIndexOf('/') + 1);
  if (id && slug.toLowerCase() === id.toLowerCase()) return `https://www.linkedin.com/in/${id}`;
  return n;
}

/** Trailing words that do not distinguish one employer from another ("McKinsey & Company", "Blackstone Group"). */
const GENERIC_ORG_TAIL = new Set([
  '&',
  'and',
  'company',
  'co',
  'group',
  'consulting',
  'partners',
  'holdings',
]);
/** Well-known short forms and spellings, keyed by the normalized form, mapped to one canonical key. */
const ORG_ALIASES: Record<string, string> = {
  bcg: 'boston consulting group',
  'boston consulting group': 'boston consulting group',
  jpmorgan: 'jpmorgan chase',
  'jp morgan': 'jpmorgan chase',
  'j p morgan': 'jpmorgan chase',
  'jpmorgan chase': 'jpmorgan chase',
  'jp morgan chase': 'jpmorgan chase',
  'j p morgan chase': 'jpmorgan chase',
  jpmc: 'jpmorgan chase',
  chase: 'jpmorgan chase',
  pwc: 'pwc',
  pricewaterhousecoopers: 'pwc',
  'price waterhouse coopers': 'pwc',
  'pricewaterhouse coopers': 'pwc',
  ey: 'ey',
  'ernst & young': 'ey',
  'ernst and young': 'ey',
  aws: 'amazon web services',
  'amazon web services': 'amazon web services',
  gs: 'goldman sachs',
  goldman: 'goldman sachs',
  'goldman sachs': 'goldman sachs',
  facebook: 'meta',
  'meta platforms': 'meta',
  meta: 'meta',
  bofa: 'bank of america',
  'bank of america merrill lynch': 'bank of america',
  'bank of america': 'bank of america',
  citi: 'citi',
  citigroup: 'citi',
  citibank: 'citi',
  'morgan stanley': 'morgan stanley',
};

const PLACEHOLDER_COMPANY =
  /\bstealth\b|^(?:a |an |my |the )?(?:new |early[- ]stage |ai |tech )*(?:startup|start-up|company|venture|project|business)s?$|^(?:various|multiple|several|many)\b|^(?:self[- ]?employed|freelanc\w*|independent(?: consultant| contractor)?|confidential|undisclosed|private|n\/?a|none|tbd|tba|unemployed|open to work|career break|sabbatical|student|retired)$/i;

/**
 * What people write where a company's name would go when they are not naming one: "Stealth AI Startup", "Various
 * Companies", "Self-employed". Two people who both wrote it do not work at the same place, so it never joins them.
 */
export function isPlaceholderCompany(raw: string | undefined | null): boolean {
  const t = (raw ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return !!t && PLACEHOLDER_COMPANY.test(t);
}

/**
 * Accelerators and programs a founder writes beside the company's name ("Clean • YC F26", "Acme | Techstars"). They
 * say who backed the company, not which company it is.
 */
const PROGRAMS =
  'y\\s*combinator|ycombinator|yc|techstars|500\\s*(?:startups|global)|antler|entrepreneur\\s*first|ef|south\\s*park\\s*commons|spc|pear\\s*vc|pearx|a16z\\s*(?:speedrun|css|crypto(?:\\s*startup\\s*school)?)|speedrun|hf0|neo(?:\\s*scholars?)?|on\\s*deck|odf|z\\s*fellows|thiel\\s*fellow(?:s|ship)?|alchemist(?:\\s*accelerator)?|plug\\s*and\\s*play|mass\\s*challenge|seedcamp|founders\\s*inc|buildspace|startx|skydeck|launch\\s*accelerator';
/** A batch: "F26", "S'25", "Winter 2024". */
const SEASON = "(?:[wsfx]|winter|summer|fall|spring|autumn)\\s*'?\\s*\\d{2}(?:\\d{2})?";
/** A batch alone or after a program's short name: "F26", "YC W24", "JSV S26". */
const BATCH_SEGMENT = new RegExp(`^(?:[a-z0-9]{2,8}\\s*[-']?\\s*)?${SEASON}$`);
const PROGRAM_SEGMENT = new RegExp(
  `^(?:(?:backed\\s+by|part\\s+of|alum(?:ni)?\\s+of|via|in)\\s+)?(?:${PROGRAMS})(?:\\s*[-']?\\s*${SEASON})?(?:[\\s-]+(?:backed|batch|cohort|alum(?:ni)?|company|startup|founders?))?$`,
);
/** "Stanford StartX Accelerator", "Fall cohort": a short segment that names a program by what it is. */
const PROGRAM_WORDS =
  /^(?:[a-z0-9&.' -]{0,40}\s)?(?:accelerator|incubator|fellowship|cohort|batch)(?:\s[a-z0-9' -]{0,20})?$/;
/** "Clean YC F26", "Clean Y Combinator S25": a well-known program, and its batch, written straight after the name. */
const BARE_PROGRAM_TAIL = new RegExp(
  `\\s+(?:y\\s*combinator|ycombinator|yc|techstars)(?:\\s*[-']?\\s*${SEASON})?(?:[\\s-]+backed)?$`,
);
/** Where a name's segments part: a bar or a dot, or a dash with spaces round it ("Clean - YC F26", not "Coca-Cola"). */
const SEGMENT_BREAK = /\s*[•|·]\s*|\s+[-–—]\s+/g;

const isProgramSegment = (seg: string) => {
  const t = seg
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[.,!]+$/, '')
    .trim();
  return !t || BATCH_SEGMENT.test(t) || PROGRAM_SEGMENT.test(t) || PROGRAM_WORDS.test(t);
};

/** Top-level domains a company's own site ends in: a name that is only "tryclean.ai" or "notion.so" is that company. */
const COMPANY_TLDS = new Set(
  (
    'com ai io co so app dev xyz tech inc org net us me gg vc fm tv sh ly to cc health bio finance fund capital ' +
    'ventures studio design build run cloud systems works team world life energy games money one page site space ' +
    'store tools network global agency solutions software digital media club live pro biz info eu uk de fr in ca au ' +
    'sg nl se ch es it jp kr il br mx nz ie be dk no fi pl pt at cz id my ph hk tw ae za ng ke bot markets exchange ' +
    'care academy school education events legal law tax cash credit bank insure auto homes city nyc london berlin ' +
    'paris tokyo miami boston'
  ).split(' '),
);
/** Second levels some countries put before their code ("acme.co.uk"). */
const SECOND_LEVELS = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ltd', 'plc']);
/** The prefix a startup's site takes when its plain name was taken ("tryclean.ai" for Clean). */
const SITE_PREFIX = /^(try|get|use|join|with|hey)([a-z0-9][a-z0-9-]{2,})$/;
/** Names too plain to join two companies on, whatever else says so. */
const UNJOINABLE = new Set([
  'ai',
  'app',
  'apps',
  'lab',
  'labs',
  'hq',
  'team',
  'group',
  'company',
  'studio',
  'studios',
  'capital',
  'ventures',
  'partners',
  'health',
  'data',
  'tech',
  'cloud',
  'the',
  'one',
  'inc',
  'co',
]);

/** The company's own site, when the whole text is one: "tryclean.ai", "www.notion.so", "acme.co.uk". */
function bareDomain(s: string): { domain: string; stem: string; suffix: string } | undefined {
  const m = /^(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})\/?$/.exec(s.trim());
  if (!m) return undefined;
  const labels = m[1]!.split('.');
  const tld = labels[labels.length - 1]!;
  if (!COMPANY_TLDS.has(tld)) return undefined;
  const twoLevel = labels.length >= 3 && tld.length === 2 && SECOND_LEVELS.has(labels[labels.length - 2]!);
  const at = labels.length - (twoLevel ? 3 : 2);
  const stem = labels[at];
  if (!stem) return undefined;
  const suffix = labels.slice(at + 1).join('.');
  return { domain: `${stem}.${suffix}`, stem, suffix };
}

/** Accelerator and batch segments after a bar, a dot or a spaced dash, cut off from the end, the rest as written. */
function dropProgramSegments(s: string): string {
  for (;;) {
    const breaks = [...s.matchAll(SEGMENT_BREAK)];
    const last = breaks[breaks.length - 1];
    if (!last || last.index === 0) return s;
    if (!isProgramSegment(s.slice(last.index + last[0].length))) return s;
    s = s.slice(0, last.index);
  }
}

/** What a headline says after a bar and a company never does: a degree, a student, a role. */
const HEADLINE_SEGMENT =
  /\b(?:mba|m\.?s\.?|m\.?eng|m\.?e\.?t|b\.?s\.?|b\.?a\.?|ph\.?d|candidate|student|alum(?:nus|ni|na)?|intern|engineer|manager|founder|investor|ex-[a-z]+)\b/i;

/**
 * People write their LinkedIn headline where the company goes: "Amazon | MBA Candidate At UC Berkeley Haas", "Amazon |
 * Stanford MS MS&E | UC Berkeley M.E.T". When what follows the first bar is a school, a degree or a role, the company
 * is what stands before it, so every one of them is Amazon. "Acme | Stripe" may be two companies and is left as
 * written, and so is a name that starts with a bar.
 */
function cutAtBar(s: string): string {
  const at = s.indexOf('|');
  if (at <= 0) return s;
  const first = s.slice(0, at).trim();
  if (!first) return s;
  const rest = s
    .slice(at + 1)
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean);
  return rest.some((seg) => looksLikeSchool(seg) || HEADLINE_SEGMENT.test(seg)) ? first : s;
}

/**
 * The name with what does not name the company taken away, case kept: brackets ("(YC F26)"), accelerator segments
 * after a bar or a dot ("Clean • YC F26"), a program and batch at the end ("Clean YC W24"), and a joiner those leave
 * dangling ("tryclean.ai &"). What remains may be a bare domain.
 */
function companyCore(raw: string): string {
  let s = dropProgramSegments(
    cutAtBar(
      raw
        .normalize('NFC')
        .replace(/\([^)]*(?:\)|$)|\[[^\]]*(?:\]|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    ),
  );
  const lower = s.toLowerCase().replace(/[‘’]/g, "'");
  const tail = BARE_PROGRAM_TAIL.exec(lower);
  if (tail && tail.index > 0 && lower.length === s.length) s = s.slice(0, tail.index);
  return s.replace(/^(?:[\s&,/]|and\s)+|(?:[\s&,/]|\sand)+$/gi, '').trim();
}

/**
 * A company's name as people should read it in a route or a list: "Clean • YC F26" reads "Clean", "tryclean.ai (YC
 * F26) & (JSV S26)" reads "tryclean.ai". The name as given when nothing would be left.
 */
export function companyDisplayName(raw: string | undefined | null): string {
  if (!raw) return '';
  return companyCore(raw) || raw.trim();
}

export interface CompanyIdentity {
  /** the key every name of one company shares (normalizeCompany) */
  key: string;
  /** the company's own site, when the whole name is one ("tryclean.ai") */
  domain?: string;
  /**
   * A site's name without its try/get/use/join/with/hey prefix ("tryclean.ai" gives "clean"). Only the student's own
   * companies can say it is the same company (companyKeyResolver), never this name on its own.
   */
  unprefixed?: string;
  /** the key without a last word "ai" ("Character AI" gives "character"), again only among the student's companies */
  withoutAi?: string;
}

/** The key of a name already cleaned of brackets and programs: legal suffixes, articles, generic tails, aliases. */
function companyKeyOf(text: string): string {
  let s = stripDiacritics(text)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ');
  s = s
    .replace(/\band\b/g, '&')
    .replace(/[^a-z0-9&\s]/g, ' ')
    .replace(/\s*&\s*/g, ' & ');
  const tokens = s.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && LEGAL_SUFFIXES.has(tokens[tokens.length - 1]!)) tokens.pop();
  if (tokens[0] === 'the' && tokens.length > 1) tokens.shift();
  const legal = tokens.join(' ');
  // own keys only: a company called Constructor must not find Object.prototype.constructor (a function)
  const alias = (k: string) => (Object.hasOwn(ORG_ALIASES, k) ? ORG_ALIASES[k] : undefined);
  const whole = alias(legal);
  if (whole) return whole;
  while (
    tokens.length > 1 &&
    (GENERIC_ORG_TAIL.has(tokens[tokens.length - 1]!) || LEGAL_SUFFIXES.has(tokens[tokens.length - 1]!))
  )
    tokens.pop();
  const core = tokens.join(' ');
  return alias(core) ?? (core.replace(/[\s&]/g, '') ? core : legal);
}

/**
 * What identifies a company in a name (normalizeCompany's key, and what may join it to another name). Brackets,
 * accelerator and batch segments and dangling joiners never count; a bare domain is the company named by its stem
 * ("clean.so" is Clean). A site's try/get/use prefix and a last word "AI" are offered, never applied: only the
 * student's own list of companies can say "tryclean.ai" is their Clean (companyKeyResolver).
 */
export function companyIdentity(raw: string | undefined | null): CompanyIdentity {
  return raw ? { ...identityOf(raw) } : { key: '' };
}

const identityOf = remembered((raw: string): CompanyIdentity => {
  const core = stripDiacritics(companyCore(raw)).toLowerCase();
  const site = bareDomain(core.replace(/(?:[\s,]+(?:inc|llc|ltd|corp|co|gmbh|pbc|plc)\.?)+$/, ''));
  if (site) {
    // a one- or two-letter stem names nothing on its own: "x.ai" is xAI, not X
    const stem = site.stem.length <= 2 ? `${site.stem}${site.suffix.replace(/\./g, '')}` : site.stem;
    const key = companyKeyOf(stem.replace(/-/g, ' '));
    const pre = SITE_PREFIX.exec(site.stem);
    const unprefixed = pre ? companyKeyOf(pre[2]!.replace(/-/g, ' ')) : undefined;
    return { key, domain: site.domain, ...(unprefixed && unprefixed !== key ? { unprefixed } : {}) };
  }
  const key = companyKeyOf(core) || companyKeyOf(raw);
  const ai = / ai$/.exec(key);
  return { key, ...(ai && ai.index > 0 ? { withoutAi: key.slice(0, ai.index) } : {}) };
});

/**
 * The key every name of one company shares: lower case, no accents, legal suffixes, articles and generic tails ("&
 * Company", "Group") dropped, well-known aliases joined (BCG, J.P. Morgan), brackets, accelerator segments and batches
 * dropped ("Clean • YC F26", "Clean (YC W24)" and "Clean YC F26" are all "clean"), and a bare domain read as its stem
 * ("clean.so" is "clean"). It reads one name alone: "tryclean.ai" stays "tryclean" (companyKeyResolver joins it to the
 * student's Clean).
 */
export function normalizeCompany(raw: string | undefined | null): string {
  return raw ? identityOf(raw).key : '';
}

const joinable = (k: string) => k.length >= 3 && !UNJOINABLE.has(k) && !isPlaceholderCompany(k);

/**
 * The other keys a name may share with one of the student's companies, in the order to try them: a site's name without
 * its try/get/use prefix ("tryclean.ai" gives "clean"), then the name without a last word "AI". Names too plain to join
 * on ("Labs", "Stealth") are left out. Only use one when the student has a company by that key and none by the name's
 * own key (companyKeyResolver, and the server's upsertOrganization).
 */
export function companyKeyAlternatives(id: CompanyIdentity): string[] {
  return [id.unprefixed, id.withoutAi].filter((k): k is string => !!k && joinable(k));
}

/** A company's name, with the sites its organisation is known by when there are any. */
export type CompanyNameInput =
  | string
  | { name: string | undefined | null; domains?: readonly string[] }
  | undefined
  | null;

/**
 * One student's companies: each name to the key it shares with the other names of the same company. On top of
 * normalizeCompany, a site's name with a try/get/use/join/with/hey prefix ("tryclean.ai") is the company the rest of
 * it names when the student has one by that name ("Clean") and none by the whole stem ("Tryclean"); a name ending in
 * "AI" is the company without it when the student has that one; a site an organisation lists among its domains is
 * that organisation. Placeholders ("Stealth") and names too plain ("Labs") never join, and "google.com" is always
 * Google.
 */
export function companyKeyResolver(
  names: Iterable<CompanyNameInput>,
): (raw: string | undefined | null) => string {
  const all = new Set<string>();
  const plain = new Set<string>();
  const bySite = new Map<string, string>();
  const ids = new Map<string, CompanyIdentity>();
  const identity = (raw: string) => {
    let id = ids.get(raw);
    if (!id) ids.set(raw, (id = companyIdentity(raw)));
    return id;
  };
  for (const n of names) {
    const name = typeof n === 'string' ? n : n?.name;
    if (!name) continue;
    const id = identity(name);
    if (!id.key) continue;
    all.add(id.key);
    if (!id.domain) plain.add(id.key);
    if (n && typeof n === 'object')
      for (const d of n.domains ?? []) {
        const site = bareDomain(d.toLowerCase());
        if (site && !bySite.has(site.domain)) bySite.set(site.domain, id.key);
      }
  }
  const canonical = (id: CompanyIdentity): string => {
    if (!id.key) return '';
    const listed = id.domain ? bySite.get(id.domain) : undefined;
    if (listed) return listed;
    for (const alt of companyKeyAlternatives(id)) {
      // a site's own name wins over its unprefixed one when the student has a company by it ("Tryclean")
      if (alt === id.unprefixed && plain.has(id.key)) continue;
      if (all.has(alt)) return alt;
    }
    return id.key;
  };
  const out = new Map<string, string>();
  return (raw) => {
    if (!raw) return '';
    let k = out.get(raw);
    if (k === undefined) out.set(raw, (k = canonical(identity(raw))));
    return k;
  };
}

type NamedOrg = { name: string; domains?: readonly string[] };
const resolverByOrgs = new WeakMap<
  object,
  { size: number; resolve: (raw: string | undefined | null) => string }
>();
/**
 * companyKeyResolver over an organisation table, made once per table and again when it grows (the Map, the routes
 * and the lists all ask for it, often per person).
 */
export function orgKeyResolver(
  orgs: ReadonlyMap<string, NamedOrg> | readonly NamedOrg[],
): (raw: string | undefined | null) => string {
  const size = Array.isArray(orgs) ? orgs.length : (orgs as ReadonlyMap<string, NamedOrg>).size;
  const hit = resolverByOrgs.get(orgs);
  if (hit && hit.size === size) return hit.resolve;
  const resolve = companyKeyResolver(
    Array.isArray(orgs) ? orgs : (orgs as ReadonlyMap<string, NamedOrg>).values(),
  );
  resolverByOrgs.set(orgs, { size, resolve });
  return resolve;
}

export function initials(name: string): string {
  const p = parseName(name);
  const a = p.first[0] ?? '';
  const b = p.last[0] ?? '';
  return (a + b).toUpperCase() || '?';
}

export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function hueFromId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [LATIN_LETTERS, NICKNAMES, AMBIGUOUS_NICKNAMES, ORG_ALIASES])
  Object.setPrototypeOf(table, null);
