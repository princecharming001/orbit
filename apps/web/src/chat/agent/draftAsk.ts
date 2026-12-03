/**
 * "Draft messages to the people who fit": the one shape of ask whose answer is drafts and nothing else.
 *
 *   draft linkedin messages to people in my network who would be best to talk to land me a 2028 ib internship
 *   draft emails to alumni at Stripe
 *   write notes to the PMs I know
 *   message the 5 closest people in consulting
 *
 * The student describes people instead of naming them, so the search is only how the drafts are found: no table of
 * matches, no "closest in your network" card, no narration. This reads the sentence into the input of the
 * draft_to_matching tool (the channel they named, how many, the kind, and who: roles, fields, companies, schools),
 * with no model. The no-key router sends it there, the engine sends it there without asking the model when the
 * description was read (`confident`), and the model's own tools refuse to show a search for such an ask.
 *
 * It never claims a message to a named person ("draft a note to Priya"), to people already on the table ("draft to
 * the top 3", "each of them") or a research question ("who should I talk to for IB?").
 */
import { INDUSTRY_WORDS, type TitleFamily } from '@orbit/core/search';
import { compileSearch } from './searchCompile';

/** The channel the student named, as the drafting tools take it. */
export type AskedChannel = 'linkedin' | 'email';

/** What the sentence asked for, as the draft_to_matching input. */
export interface DraftAskInput {
  ask: string;
  channel?: AskedChannel;
  count?: number;
  /** one kind for all, only when the student named it ("follow-ups", "thank-you notes", "check-ins") */
  kind?: 'bump' | 'thank_you' | 'nurture';
  roles?: string[];
  companies?: string[];
  industries?: string[];
  schools?: string[];
  places?: string[];
  topics?: string[];
  yc?: string[];
  alumOfMySchool?: boolean;
  warmthAtLeast?: 'light' | 'warm' | 'strong' | 'close';
  criteria?: string[];
}

export interface DraftAsk {
  input: DraftAskInput;
  /**
   * The description was read into filters, all of it that matters: the drafts can be written without a model. False
   * when nothing was read, or when part of it is a judgement only a model can make (who someone is, from their name).
   */
  confident: boolean;
}

const LEAD_IN =
  /^(?:(?:hey|hi|hello|yo|ok|okay|so|orbi|orbit)[,!.]?\s+)*(?:(?:can|could|would|will)\s+(?:you|u)\s+|please\s+|pls\s+|plz\s+|help me\s+|i want (?:you )?to\s+|i need (?:you )?to\s+|i'?d like (?:you )?to\s+|go ahead and\s+|let'?s\s+|lets\s+|just\s+)*/i;

/** "draft ... to", "write ... for": a message is made, and who it is for follows "to". */
const MAKE = /^(?:draft|write|compose|make|create|send|generate|put together|whip up)\b\s*/i;

/** "message the bankers I know", "email alumni at Stripe": the people follow the verb. */
const DIRECT =
  /^(?:(linkedin|li)\s+)?(message|dm|e-?mail|ping|reach out to|contact|write to|follow up with|check in with|thank)\s+/i;

const NUMBER: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';

const numberOf = (word: string | undefined): number | undefined => {
  if (!word) return undefined;
  const n = /^\d+$/.test(word) ? Number(word) : NUMBER[word.toLowerCase()];
  return n && n >= 1 ? Math.min(10, n) : undefined;
};

/** A word of the message phrase: an article, a count, a channel, a kind, or the noun (however it was typed). */
const PHRASE_WORD = new RegExp(
  `^(?:a|an|the|some|me|my|few|couple|of|${NUM}|linkedin|li|gmail|e-?mails?|mail|dms?|direct|inmails?|` +
    'quick|short|brief|personal|personali[sz]ed|individual|separate|tailored|custom|warm|cold|new|first|intro(?:duction)?s?|' +
    'outreach|follow-?ups?|follow|up|bumps?|nudges?|thank-?yous?|thank|you|thanks|check-?ins?|check|in|reply|replies|' +
    'referral|connection|connect|requests?|mess\\w*|msgs?|notes?|drafts?|texts?|lines?|asks?|and)$',
  'i',
);

/** Words that mean several people the student describes, never one they name. */
const PEOPLE =
  /\b(people|ppl|folks|women|men|girls|guys|ladies|everyone|everybody|anyone|anybody|whoever|contacts|connections|friends|alumni|alums?|grads|graduates|classmates|students|mentors|bankers|analysts|associates|consultants|engineers|swes|developers|pms|product managers|designers|investors|vcs|angels|recruiters|founders|co-?founders|lawyers|attorneys|marketers|researchers|professors|traders|quants|interns|managers|partners|directors|vps|executives|employees|professionals|ones)\b/i;

/** People already on the table: the thread's own follow-ups read these ("draft to the top 3", "each of them"). */
const ON_THE_TABLE =
  /^(?:each of|all of|both)\b|^(?:them|those|these|those people|these people|everyone on (?:the|that|this) list|the (?:top|first|last) (?:\d+|two|three|four|five)(?: (?:people|ones|of them))?)$/i;

/** A second ask after "and": the router splits those, so the draft ask is read on its own part. */
const SECOND_ASK =
  /\b(?:and|then)\s+(?:then\s+)?(?:show|open|list|add|move|send|tell|find|remind|set|mark|note|schedule|prep)\b/i;

const CHANNEL_WORD: [RegExp, AskedChannel][] = [
  [/\b(linkedin|li|inmails?|dms?|connection (?:notes?|requests?))\b/i, 'linkedin'],
  [/\b(e-?mails?|gmail|mail)\b/i, 'email'],
];

/** "on LinkedIn", "by email" at the end of who it is for. */
const CHANNEL_TAIL = /\s+(?:on|via|over|through|by|using|in)\s+(linkedin|li|e-?mail|gmail|mail)\s*$/i;

/**
 * A field of work as students say it, and the kind of job it means. "IB" is investment banking: the people who do
 * that work, wherever they do it (an engineer at a bank is not one).
 */
const FIELDS: [RegExp, TitleFamily | 'founders'][] = [
  [/\b(ib|i-?banking|investment banking|banking|bankers?|m&a)\b/i, 'banking'],
  [/\b(consulting|consultants?|mbb)\b/i, 'consulting'],
  [/\b(pe|private equity|vc|venture capital|venture|growth equity|investing|investors?)\b/i, 'investing'],
  [/\b(product management|product|pms?|apms?|product managers?)\b/i, 'product'],
  [/\b(swe|software engineering|software|engineering|engineers?|developers?)\b/i, 'engineering'],
  [/\b(data science|machine learning|data scientists?|ml engineers?)\b/i, 'data_ml'],
  [/\b(marketing|marketers?)\b/i, 'marketing'],
  [/\b(sales|salespeople|account executives?)\b/i, 'sales'],
  [/\b(design|designers?|ux)\b/i, 'design'],
  [/\b(law|legal|lawyers?|attorneys?)\b/i, 'legal'],
  [/\b(medicine|healthcare|doctors?|physicians?)\b/i, 'healthcare'],
  [/\b(corporate finance|accounting|finance)\b/i, 'finance'],
  [/\b(recruiters?|talent (?:people|folks|teams?))\b/i, 'people_recruiting'],
  [/\b(co-?founders?|founders?)\b/i, 'founders'],
  [/\b(research|researchers?|academia|professors?)\b/i, 'research'],
  [/\b(real estate)\b/i, 'real_estate'],
  [/\b(journalism|journalists?)\b/i, 'media'],
  [/\b(policy|government)\b/i, 'policy_government'],
  [/\b(biotech|pharma)\b/i, 'life_sciences'],
];

/** "at stripe", "at Goldman Sachs or Evercore": the company after "at", however it is typed. */
function companiesAt(who: string): string[] {
  const m =
    /\bat\s+(?!my\b|the\b|a\b|an\b|least\b|all\b|work\b|home\b|school\b|some\b|any\b)([a-z0-9][\w.&'-]*(?:\s+(?!in\b|from\b|who\b|that\b|and\b|i\b|i'?m\b|on\b|via\b|by\b|for\b|to\b|or\b)[a-z0-9&][\w.&'-]*){0,2}(?:\s+or\s+[a-z0-9][\w.&'-]*)?)/i.exec(
      who,
    );
  if (!m?.[1]) return [];
  return m[1]
    .split(/\s+or\s+/i)
    .map((s) => s.trim().replace(/[.,?!'"]+$/, ''))
    .filter(Boolean)
    .map((s) => (s === s.toLowerCase() ? s.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : s));
}

/** An industry the description names ("in fintech", "climate people"), when it is one Orbit knows by that word. */
function industriesIn(who: string): string[] {
  const out: string[] = [];
  for (const key of Object.keys(INDUSTRY_WORDS)) {
    if (key === 'media' || key === 'enterprise' || key === 'consumer' || key === 'bio') continue;
    if (new RegExp(`\\b${key}\\b`, 'i').test(who)) out.push(key);
  }
  if (/\b(crypto|web3)\b/i.test(who) && !out.includes('crypto')) out.push('crypto');
  if (/\b(artificial intelligence)\b/i.test(who) && !out.includes('ai')) out.push('ai');
  return out;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** Who the drafts are for, read into filters: the common shapes of a description, never a guess beyond its words. */
function readWho(who: string): Omit<DraftAskInput, 'ask' | 'channel' | 'count' | 'kind'> {
  const out: Omit<DraftAskInput, 'ask' | 'channel' | 'count' | 'kind'> = {};
  const spec = compileSearch(who, { any: true });
  const roles: string[] = [];
  for (const p of spec?.positions ?? []) {
    if (p.negate) continue;
    if (p.role?.founder) roles.push('founders');
    roles.push(...(p.role?.families ?? []));
    if (p.company?.yc) out.yc = p.company.yc.batches ?? [];
  }
  for (const [re, family] of FIELDS) if (re.test(who)) roles.push(family);
  // "product designers" is design, "sales engineers" engineering: the noun the phrase ends on wins over its modifier
  const said = uniq(roles);
  if (said.length) out.roles = said.includes('design') ? said.filter((r) => r !== 'product') : said;
  const companies = uniq([
    ...(spec?.positions ?? []).flatMap((p) => (p.negate ? [] : (p.company?.names ?? []))),
    ...companiesAt(who),
  ]);
  if (companies.length)
    out.companies = companies.filter(
      (c, i) => companies.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i,
    );
  const schools = (spec?.schools ?? []).flatMap((s) => (s.negate ? [] : s.names));
  if (schools.length) out.schools = schools;
  // "alumni" with no school named is the student's own school: they said it
  else if (
    spec?.relationship?.alumOfMySchool ||
    /\b(alums?|alumni|classmates|my (?:school|college|university|uni|alma mater))\b/i.test(who)
  )
    out.alumOfMySchool = true;
  const places = (spec?.places ?? []).flatMap((p) => (p.negate ? [] : p.names));
  if (places.length) out.places = places;
  const industries = industriesIn(who).filter(
    // "banking" the field of work is not fintech; a role read above already says it
    (i) => !(i === 'fintech' && said.includes('banking')),
  );
  if (industries.length) out.industries = industries;
  if (spec?.criteria?.length) out.criteria = spec.criteria.map((c) => c.text);
  // "the closest" is the order (closest first, always); "people I know well" is a floor
  if (/\b(know well|close friends?|i'?m close (?:to|with))\b/i.test(who)) out.warmthAtLeast = 'strong';
  return out;
}

/**
 * Reads a draft-to-the-people-who-fit ask, or undefined when the sentence is anything else. `confident` says the
 * description was read into at least one filter: only then can it run without a model.
 */
export function readDraftAsk(raw: string): DraftAsk | undefined {
  const ask = raw.trim().replace(/\s+/g, ' ');
  if (!ask || ask.length > 400) return undefined;
  const text = ask.replace(LEAD_IN, '').replace(/[\s'"`.!?]+$/, '');
  let phrase = '';
  let who = '';
  let channel: AskedChannel | undefined;
  const make = MAKE.exec(text);
  const direct = make ? null : DIRECT.exec(text);
  if (make) {
    const rest = text.slice(make[0].length);
    const m = /^(.*?)\s*\b(?:to|for)\s+(.+)$/i.exec(rest);
    if (!m) return undefined;
    phrase = m[1]!.trim();
    who = m[2]!.trim();
    const words = phrase.split(/\s+/).filter(Boolean);
    if (words.length > 7 || !words.every((w) => PHRASE_WORD.test(w.replace(/[,]+$/, '')))) return undefined;
  } else if (direct) {
    who = text.slice(direct[0].length).trim();
    const verb = direct[2]!.toLowerCase();
    if (direct[1]) channel = 'linkedin';
    else if (/^e-?mail$/.test(verb)) channel = 'email';
    else if (verb === 'dm') channel = 'linkedin';
    phrase = /follow up/.test(verb) ? 'follow-up' : /check in/.test(verb) ? 'check-in' : verb === 'thank' ? 'thank-you' : '';
  } else return undefined;
  if (!who || SECOND_ASK.test(who) || ON_THE_TABLE.test(who)) return undefined;
  for (const [re, c] of CHANNEL_WORD) if (!channel && re.test(phrase)) channel = c;
  const tail = CHANNEL_TAIL.exec(who);
  if (tail) {
    channel ??= /^(linkedin|li)$/i.test(tail[1]!) ? 'linkedin' : 'email';
    who = who.slice(0, tail.index).trim();
  }
  // several people, described: a plural word for people, never a name
  if (!PEOPLE.test(who)) return undefined;
  // "5 messages to ...", "the 5 closest people in ...", "my top 3 contacts at ..."
  const count =
    numberOf(new RegExp(`(?:^|\\s)${NUM}(?:\\s|$)`, 'i').exec(phrase)?.[1]) ??
    numberOf(
      new RegExp(`^(?:(?:the|my|our)\\s+)?(?:(?:top|best|first|closest)\\s+)?${NUM}\\b`, 'i').exec(who)?.[1],
    );
  const kind = /follow-?ups?|\bfollow up\b|bumps?|nudges?/i.test(phrase)
    ? ('bump' as const)
    : /thank/i.test(phrase)
      ? ('thank_you' as const)
      : /check-?ins?|\bcheck in\b/i.test(phrase)
        ? ('nurture' as const)
        : undefined;
  const filters = readWho(who);
  const confident =
    !!(
      filters.roles?.length ||
      filters.companies?.length ||
      filters.industries?.length ||
      filters.schools?.length ||
      filters.alumOfMySchool ||
      filters.yc
    ) && !filters.criteria?.length;
  return {
    input: {
      ask,
      ...(channel ? { channel } : {}),
      ...(count ? { count } : {}),
      ...(kind ? { kind } : {}),
      ...filters,
    },
    confident,
  };
}
