/**
 * What someone's own LinkedIn profile says that a headline does not, a few words a line: what they started, what they
 * did somewhere and how big it was, what they do outside the job, where they were before. Every line is their own
 * words or a plain fact (a job, a school) from the profile. Nothing is guessed, and a line that would fit anyone
 * ("Worked with cross-functional teams") is left out.
 */
import { looksLikeSchool, normalizeCompany, schoolShort } from '@orbit/core';

export interface ProfileJob {
  title?: string;
  company?: string;
  current?: boolean;
  start?: string;
  end?: string;
  description?: string;
}
export interface ProfileSchool {
  school?: string;
  degree?: string;
  field?: string;
  start?: string;
  end?: string;
}
/** The parts of a profile the lines are read from. */
export interface DeepProfile {
  about?: string;
  experience: ProfileJob[];
  education?: ProfileSchool[];
}

/** What the student has done, to say what the two share. */
export interface MyBackground {
  employers: string[];
  school?: string;
}

export interface ProfileLines {
  /** somewhere both have been */
  shared: string[];
  /** what few others could say */
  deep: string[];
  /** plain facts: where they were before, what they studied, how long they have been there */
  plain: string[];
}

/** A clause longer than this is a sentence: it is cut at a natural break or left out, never with "...". */
const CLAUSE_MAX = 70;
/** Two rows of a card at its narrowest: a line that needs a third is not shown. */
const LINE_MAX = 84;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A founder by their role ("CEO & Co-Founder"), not by a word further on ("Assistant @ The Fox Founder Lab"). */
const FOUNDER = /(?:^|[&,/+]\s*|\band\s+|\bceo\s+|\bco[- ]?)founder\b/i;
/** Founders list what backed or carries them as the company: nobody on a card founded these. */
const NOT_THEIRS =
  /^(?:instagram|youtube|tiktok|linkedin|x|twitter|substack|medium|y combinator|techstars|antler|entrepreneurs first|founders|500 global|neo|google|meta|amazon|microsoft|apple|various|career break)\b/i;
/** Built with this or that: true of anyone who writes software or plans. */
const GENERIC_WORK =
  /\b(?:back-?end|front-?end|full-?stack|websites?|web|dashboards?|applications?|features|scalable|responsive|python|react|html|javascript|plans|strateg\w+|articles|interfaces?|architectures?|models|automations?|pipelines|chatbot|activities|content|services)\b/i;
/** Not a founder: hired early, or in residence at someone else's. */
const NOT_FOUNDER = /\bfounder in residence|founders? (?:associate|office|fellow)|founder'?s\b/i;
/** Something few people can say. */
const FEAT =
  /\b(?:won|winner|award(?:ed)?|medal(?:ist)?|champion|published|patent|acquired|acqui-hired|exited|raised|selected|acceptance|largest|first (?:hire|ever|engineer|employee|pm)|top[ -]\d|featured|keynote)\b/i;
const MADE =
  /^(?:built|building|created|designed|developed|launched|founded|co-?founded|led|started|invented|shipped|grew|scaled|drove|hosted|organi[sz]ed|published|wrote|raised|won|taught|research(?:ed|ing)|engineered|trained|coached|ran|produced|helped|assessed|map(?:ped)?|tested|secured|partnered|mentored|pioneered|automated|reduced|increased|cut|saved|implemented|implementing|prototyped|repurposed|collected|donated|distributed|spearheaded|grown|reached|generated|earned|achieved|served|sold|played)\b/i;
/** A number that says how big it was: not a year, not part of a name. */
const SIZE =
  /(?:[$€£]\s?\d[\d,.]*\s?(?:k|m|b|mm|bn|million|billion)?\+?|\b\d[\d,.]*\s?(?:k|m|b|million|billion)?\+|\b\d[\d,.]*\s?(?:%|x\b|k\b|m\b|million|billion)|\b\d{1,3}(?:,\d{3})+|\b(?!(?:19|20)\d{2}\b)\d{2,}\s+[a-z]{3,})/i;
const VAGUE =
  /\b(?:responsible for|responsibilities|various|cross-functional|collaborat\w+|work(?:ed|ing) (?:closely )?with|assist\w*|ensur\w+|stakeholders|fast-paced|best practices|day-to-day|non-disclosure|as an? \w+|i am|i'm|we are|growth of the business|next era|next generation)\b/i;
/** Someone's health, family or age is theirs to bring up. */
const PRIVATE =
  /\b(?:caregiver|quadripleg\w*|disabilit\w*|my (?:son|daughter|wife|husband|mother|father|parents)|\d+\s?(?:yo|y\/o|years old))\b/i;
const CONTACT =
  /https?:|www\.|\w\.(?:com|ai|io|org|app|co)\b|@|\b(?:reach me|reach out|dm me|book a demo|hiring|join us|coming soon)\b|soon\.\.\./i;
/** What people do beside the career their headline tells. */
const ASIDE =
  /\b(?:host|podcast\w*|photographer|instructor|coach|captain|author|columnist|musician|singer|dj|chef|pilot|athlete|filmmaker|illustrator|firefighter|emt|referee|dancer|violinist|pianist|debater)\b/i;
const ORDINARY =
  /\b(?:member|volunteer|participant|attendee|student|scholar|ambassador|worker|cashier|barista|crew|investor)\b/i;

/** "Built …" goes on after a colon in small letters; a name ("Cisco account …") keeps its capital. */
const lower = (s: string) =>
  /^[A-Z][a-z]/.test(s) && (MADE.test(s) || /^(?:\w+(?:ed|ing)|an?|the|all|top|over|more|invite)\b/i.test(s))
    ? s[0]!.toLowerCase() + s.slice(1)
    : s;
const upper = (s: string) => (/^[a-z]/.test(s) ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Their name for a company, without what follows it ("Evallo - Tutoring Business Automation", "Zurfex, Inc."). */
const orgName = (s: string) =>
  clean(s)
    .replace(/[®™]/g, '')
    .replace(/\s+[-–|]\s+.*$/, '')
    .replace(/,?\s+(?:inc|llc|ltd|corp|gmbh)\.?$/i, '')
    .replace(/\s*\([^)]*\)$/, '')
    .trim();

const TITLES: [RegExp, string][] = [
  [/\bproduct manager\b/gi, 'PM'],
  [/\bvice president\b/gi, 'VP'],
  [/\bchief executive officer\b/gi, 'CEO'],
  [/\bchief technology officer\b/gi, 'CTO'],
];
function shortTitle(t: string): string {
  let s = clean(t)
    .split(/\s*[|(,@–—]\s*|\s-\s/)[0]!
    .trim();
  for (const [re, to] of TITLES) s = s.replace(re, to);
  return s;
}

/** Words a cut must not leave hanging. */
const HANGING =
  /\b(?:and|or|the|a|an|of|to|with|for|in|from|by|on|at|as|their|our|its|who|that|made|about|new|low-cost|based|deployed|coming|one|&)$/i;

/** The second half of a sentence says what was done as "raising $400K": on its own line it is "raised $400K". */
const PAST: Record<string, string> = Object.fromEntries(
  `raising raised, scaling scaled, growing grew, providing provided, donating donated, generating generated,
  reaching reached, serving served, partnering partnered, helping helped, saving saved, winning won, driving drove,
  increasing increased, reducing reduced, securing secured, achieving achieved, hosting hosted, selling sold,
  managing managed, training trained, teaching taught, earning earned, cutting cut, launching launched`
    .split(',')
    .map((x) => x.trim().split(/\s+/) as [string, string]),
);

/** The part of a sentence that says it, ending at a natural break. Undefined when no part is short enough. */
function trimClause(sentence: string, max: number): string | undefined {
  const s = clean(
    sentence
      .replace(/\([^)]*\)/g, ' ')
      .replace(/^[^\p{L}\p{N}$€£“"]+/u, '')
      .replace(/\p{Extended_Pictographic}/gu, ' ')
      // "Podcast Platforms: 35,000 plays": the label is not what they did
      .replace(/^[\p{L}][\p{L} &]{2,28}:\s+/u, '')
      .replace(/^(?:i(?:'ve| have| am|'m)?|we(?:'ve| have)?)\s+(?:also\s+)?/i, '')
      .replace(/\s+at (?:age )?1\d\b/i, '')
      .replace(/^(?:successfully|collectively|ultimately|personally|and|then)\s+/i, '')
      .replace(/^(?:being|was|were)\s+(?=\w+ed\b)/i, '')
      // "reaching 6,000 users and securing …": the one it opens with
      .replace(/^(\w+ing)\b(.*)$/i, (all, w: string, rest: string) => {
        const past = PAST[w.toLowerCase()];
        return past ? past + rest.replace(/\s+and \w+ing\b.*$/i, '') : all;
      }),
  )
    .replace(/\s+([,.;])/g, '$1')
    .replace(/[!;:,\s]+$/, '')
    .replace(/(?<!\b[A-Z])\.$/, '');
  if (s.length <= max) return s;
  const breaks = (re: RegExp) => [...s.matchAll(re)].map((m) => m.index!).filter((i) => i >= 18 && i <= max);
  const strong = breaks(
    /[,;:]\s|\s[—–-]\s|\s(?:by|while|using|through|via|that|which|where|ensuring|enabling|including|under|thanks|partnering|resulting|focusing|leading)\s/gi,
  );
  const weak = breaks(/\s(?:to|with|for|across|within|from|at|in|on|among)\s/gi);
  for (const i of [...strong.reverse(), ...weak.reverse()]) {
    // "$99 glasses, | lenses & exam": inside a short list
    if (/^,\s\S+(?:\s\S+)?\s(?:and|&)\s/.test(s.slice(i))) continue;
    let cut = s
      .slice(0, i)
      .replace(/[,;:\s—–-]+$/, '')
      .replace(/\s(?:based|deployed|made)$/i, '');
    // cut inside a list ("in sports, campus events, …"): only what comes before the list's second item
    const comma = cut.indexOf(', ');
    if (comma >= 18 && !/,.*\s(?:and|&)\s\S/.test(cut)) cut = cut.slice(0, comma);
    // "… in site traffic and an 18% increase": the second half lost its object
    else if (/\sand\s(?:\S+\s?){1,4}$/i.test(cut)) {
      if (!/\sand\s(?:an?|the|\d)\S*(?:\s\S+){0,3}$/i.test(cut)) continue;
      cut = cut.replace(/\sand\s(?:\S+\s?){1,4}$/i, '');
    }
    // "recognized by", "made with": the words after belong to it
    if (
      /(?:ed|made|used|known)$/i.test(cut) &&
      /^,?\s(?:by|with|for|as|to|in|at)\s/i.test(s.slice(cut.length))
    )
      continue;
    if (cut.length < 24 && !SIZE.test(cut)) continue;
    // "200+ hours of volunteer | and educational events"
    if (
      /^\s(?:and|or|&)\s/i.test(s.slice(cut.length)) &&
      !/^\sand\s(?:an?|the|\d)/i.test(s.slice(cut.length))
    )
      continue;
    // what made it worth saying must still be in it
    if (SIZE.test(s) && !SIZE.test(cut) && !FEAT.test(cut)) continue;
    if (HANGING.test(cut)) continue;
    return cut;
  }
  return undefined;
}

const STARTED = /^(?:co-?)?(?:founded|created|started|building|built)\s+(?:and \w+ed\s+)?/i;

/** The most telling thing they wrote under a job, or undefined when it is only duties. */
export function bestClause(
  description: string | undefined,
  /** how long it may be, and what a later sentence costs (what a company is comes first, its numbers after) */
  {
    max = CLAUSE_MAX,
    later = 0.2,
    founder = false,
  }: { max?: number; later?: number; founder?: boolean } = {},
): { text: string; score: number } | undefined {
  if (!description || max < 20) return undefined;
  const parts = description
    .replace(/([.!?])\s+(?=[\p{Lu}•])/gu, '$1\n')
    .split(/\n|•|;|\s\+\s|\s-\s(?=[A-Z])/)
    .map(clean)
    .filter(Boolean);
  // a long description comes cut at a length: its last sentence may be half of one
  if (description.length >= 480 && !/[.!?]$/.test(description.trim()) && parts.length > 1) parts.pop();
  // a long sentence's later halves say things of their own: "…, collectively raising $400,000+, …"
  const halves = parts.flatMap((raw, i) => [
    { raw, i, half: false },
    ...raw
      .split(/,\s+(?:and\s+)?(?=(?:\w+ly\s+)?(?:being\s+)?\w+(?:ing|ed)\b)|\s[—–]\s/)
      .slice(1)
      .filter((x) => SIZE.test(x) || FEAT.test(x))
      .map((x, k) => ({ raw: x, i: i + 1 + k, half: true })),
  ]);
  let best: { text: string; score: number } | undefined;
  halves.forEach(({ raw: said, i, half }) => {
    // its line says "Founded" already
    const raw = founder ? said.replace(STARTED, '') : said;
    if (PRIVATE.test(raw) || /:$/.test(raw)) return;
    const text = trimClause(raw, max);
    if (!text || text.length < 14 || text.split(' ').length < (SIZE.test(text) ? 2 : 3) || CONTACT.test(text))
      return;
    // a story about someone or something else, or one that needs the sentence before it
    if (
      /^(?:it|this|that|these|they|some|our|my|as|the|over|after|before|during|based|for|with|in|at|through|by|to|while|resulting|leading to|built for|building in|researched about)\b/i.test(
        founder ? text.replace(/^the /i, '') : text,
      ) ||
      /\b(?:i|we|my|our)\b/i.test(text)
    )
      return;
    // half a sentence that needs the other half ("resulting in 300 members"), or one about the company itself
    if (half && !/^(?:\w+ed|\w+(?:ew|ought|on|old|ove|ed))\b/i.test(text) && !MADE.test(text)) return;
    if (half && /^\w+ing\b/i.test(text)) return;
    if (/^[A-Z]\S*(?:\s[A-Z]\S*)?\s(?:has|have|got|was|is)\s/.test(text)) return;
    // tools or tags, not something they did
    if ((text.match(/,/g)?.length ?? 0) >= 3 && !MADE.test(text)) return;
    let score = 0;
    if (raw !== said) score += 2;
    if (SIZE.test(text)) score += 4;
    if (FEAT.test(text)) score += 4;
    if (MADE.test(text)) score += 2;
    if (VAGUE.test(text)) score -= 4;
    if (score <= 2 && GENERIC_WORK.test(text)) score -= 1.5;
    score -= i * later;
    if (!best || score > best.score) best = { text, score };
  });
  return best && best.score >= 1.5 ? best : undefined;
}

const year = (s?: string) => s?.match(/\b(?:19|20)\d{2}\b/)?.[0];
/** How long a finished job lasted, in months; 0 when the dates do not say. */
function monthsOf(j?: ProfileJob): number {
  const n = (t?: string) => {
    const m = /^(\d{4})-(\d{2})/.exec(t ?? '');
    return m ? Number(m[1]) * 12 + Number(m[2]) : undefined;
  };
  const a = n(j?.start);
  const b = n(j?.end);
  return a !== undefined && b !== undefined && b > a ? b - a : 0;
}
const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);
function monthYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}`.trim() : (year(iso) ?? iso);
}
/** One company under two names on one profile: "Confluent" and "Confluent, an IBM Company". */
const same = (a?: string, b?: string) => {
  const x = normalizeCompany(a);
  const y = normalizeCompany(b);
  if (!x || !y) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short === long || (short.length >= 5 && long.startsWith(`${short} `));
};

/** What a company does, from the sentence that says so: "NaoX uses EEG microsensors…", "Zyogen is a …". */
function whatItIs(description: string | undefined, max: number): string | undefined {
  const m =
    /^(?:[^\s.]+\s){1,3}?(?:(?:is|was) (?=an?\s)|(?=(?:uses|helps|builds|makes|turns|connects|lets|provides)\s))([^.\n]+)/.exec(
      clean(description ?? ''),
    );
  const text = m && max >= 20 ? trimClause(m[1]!, max) : undefined;
  return text && !VAGUE.test(text) && !CONTACT.test(text) && !PRIVATE.test(text) ? text : undefined;
}

/** As many of these names as one short line holds. */
const listed = (xs: string[]) => {
  const kept = [...xs];
  while (kept.length > 1 && kept.join(', ').length > 56) kept.pop();
  return kept.join(', ');
};

/** Best first, but the third thing they founded waits behind the best line of another kind. */
function varied<T extends { text: string }>(xs: T[]): T[] {
  const founded = (x: T) => /^(?:Co-f|F)ounded\b/.test(x.text);
  const at = xs.findIndex((x, i) => founded(x) && xs.slice(0, i).filter(founded).length === 2);
  const other = at < 0 ? -1 : xs.findIndex((x, i) => i > at && !founded(x));
  if (other < 0) return xs;
  const out = xs.filter((_, i) => i !== other);
  out.splice(at, 0, xs[other]!);
  return out;
}

/** The profile's lines, most telling first. `now` is the job the card already shows. */
export function profileLines(
  p: DeepProfile,
  now: { company?: string; title?: string },
  me: MyBackground = { employers: [] },
): ProfileLines {
  const out: ProfileLines = { shared: [], deep: [], plain: [] };
  const jobs = p.experience.filter(
    (j) =>
      j.company && !/^(?:self|stealth|freelance|private|none|confidential|career break)\b/i.test(j.company),
  );
  const said = new Set<string>();

  // a place both have worked, a club included
  for (const org of me.employers) {
    const there = jobs.find((j) => same(j.company, org));
    if (!there || same(there.company, now.company)) continue;
    const name = orgName(there.company!);
    if (said.has(name)) continue;
    said.add(name);
    out.shared.push(`Also at ${name}${year(there.start) ? `, ${year(there.start)}` : ''}`);
  }

  const picks: { text: string; score: number; org: string }[] = [];
  const bare: { org: string; verb: string }[] = [];
  jobs.forEach((j, i) => {
    const org = orgName(j.company!);
    const title = shortTitle(j.title ?? '');
    if (said.has(org) || PRIVATE.test(title) || PRIVATE.test(org)) return;
    const here = same(j.company, now.company);
    const recency = -i * 0.25;
    const starts = clean(j.title ?? '').split(/\s*[|@]\s*/)[0]!;
    const founder =
      FOUNDER.test(starts) && !NOT_FOUNDER.test(starts) && !NOT_THEIRS.test(org) && !looksLikeSchool(org);
    const verb = /co-?\s?founder/i.test(starts) ? 'Co-founded' : 'Founded';
    // the clause has the room its line leaves it
    const lead = here ? '' : founder ? `${verb} ${org}: ` : `At ${org}: `;
    const room = {
      max: Math.min(CLAUSE_MAX, LINE_MAX - lead.length),
      later: founder ? 0.6 : 0.2,
      founder: founder && !here,
    };
    const c = bestClause(j.description, room);
    const named = !!c && new RegExp(`(?:^|\\W)${escapeRe(org)}(?:\\W|$)`, 'i').test(c.text);
    if (founder && !here) {
      // "provided $99 glasses and an exam": what it was, without the verb
      const told = (c && !named ? c.text : (whatItIs(j.description, room.max) ?? '')).replace(
        /^(?:provided|offered) (?:an? )?/i,
        '',
      );
      const line = `${lead}${lower(told)}`;
      if (told.split(' ').length >= 2 && line.length <= LINE_MAX)
        picks.push({ text: line, score: 5 + (c?.score ?? 1) * 0.5 + recency, org });
      // the company on the card under another name is no news
      else if (!(j.current && FOUNDER.test(now.title ?? ''))) bare.push({ org, verb });
      return;
    }
    // "Founded Zyogen, a …" under the job the card shows
    if (c && !(here && /^(?:co-?)?founded\b/i.test(c.text))) {
      const line = here || named ? upper(c.text) : `${lead}${lower(c.text)}`;
      if (line.length <= LINE_MAX) {
        picks.push({ text: line, score: c.score + (here ? 0.5 : 0) + recency, org });
        return;
      }
    }
    if (title && ASIDE.test(title)) {
      const text = `${title} at ${org}`;
      if (text.length <= LINE_MAX || title.split(' ').length > 2)
        picks.push({ text: text.length <= LINE_MAX ? text : title, score: 4 + recency, org });
    }
  });
  // what they started and said nothing of: one line for all of it
  const started = bare.filter(
    (x, i) =>
      !said.has(x.org) && !picks.some((y) => y.org === x.org) && bare.findIndex((y) => y.org === x.org) === i,
  );
  if (started.length) {
    const two = started.slice(0, 2).map((x) => x.org);
    const more = started.length - two.length;
    const [a, b] = started;
    picks.push({
      text:
        b && a!.verb !== b.verb
          ? `${a!.verb} ${a!.org}, ${b.verb.toLowerCase()} ${b.org}`
          : `${a!.verb} ${two.join(more ? ', ' : ' and ')}${more ? ` +${more}` : ''}`,
      // a name says less than what they did
      score: 4,
      org: started[0]!.org,
    });
    for (const x of started.slice(1)) said.add(x.org);
  }
  // one line a place, and not three companies in a row while there is something else to say
  for (const x of varied(picks.sort((a, b) => b.score - a.score))) {
    if (said.has(x.org)) continue;
    said.add(x.org);
    out.deep.push(x.text);
  }

  // their About, when it says something with a size to it that no job did
  const about = bestClause(p.about);
  if (about && about.score >= 4 && !out.deep.some((d) => d.toLowerCase().includes(about.text.toLowerCase())))
    out.deep.push(upper(about.text));

  // ---- plain facts, for a profile that tells little ----
  const past = jobs.filter(
    (j) =>
      !j.current &&
      !same(j.company, now.company) &&
      !ORDINARY.test(j.title ?? '') &&
      !PRIVATE.test(j.title ?? ''),
  );
  const before = [...new Set(past.map((j) => orgName(j.company!)))].filter(
    (o) => !said.has(o) && !/^various$/i.test(o) && o.length <= 34 && !PRIVATE.test(o),
  );
  if (before.length) {
    const job = past.find((j) => orgName(j.company!) === before[0]);
    const title = shortTitle(job?.title ?? '');
    const years = Math.floor(monthsOf(job) / 12);
    const told =
      title && title.length <= 40
        ? `${title} at ${before[0]}${years >= 2 ? ` for ${years} years` : year(job?.end) ? ` until ${year(job?.end)}` : ''}`
        : undefined;
    // the last one with what they did there when nothing else tells much of them, then the rest by name
    if (told && (before.length === 1 || out.deep.length < 2)) {
      out.plain.push(told);
      if (before.length > 1) out.plain.push(`Before that: ${listed(before.slice(1, 4))}`);
    } else out.plain.push(`Before: ${listed(before.slice(0, 3))}`);
  }
  const school = (p.education ?? []).find((e) => e.school && !/high school|secondary/i.test(e.school));
  if (school) {
    const short = schoolShort(school.school!) || school.school!;
    const field = clean(school.field ?? '');
    if (field && field.length <= 40) out.plain.push(`Studied ${field} at ${short}`);
    else if (!me.school || schoolShort(me.school) !== short) out.plain.push(`Went to ${short}`);
  }
  const beside = jobs.find(
    (j) =>
      j.current &&
      !same(j.company, now.company) &&
      !said.has(orgName(j.company!)) &&
      !PRIVATE.test(j.title ?? '') &&
      // the company on the card under another name, or the accelerator behind it
      !(FOUNDER.test(j.title ?? '') && (FOUNDER.test(now.title ?? '') || NOT_THEIRS.test(j.company!))),
  );
  const besideTitle = shortTitle(beside?.title ?? '');
  if (beside && besideTitle && besideTitle.length <= 40)
    out.plain.push(`Also ${besideTitle} at ${orgName(beside.company!)}`);
  const here = jobs.filter((j) => same(j.company, now.company));
  const first = shortTitle(here.at(-1)?.title ?? '');
  const start = here.at(-1)?.start;
  if (here.length > 1 && first && first !== shortTitle(here[0]!.title ?? ''))
    out.plain.push(`Started there as ${first}`);
  else if (start && year(start)) out.plain.push(`There since ${monthYear(start)}`);
  return out;
}
