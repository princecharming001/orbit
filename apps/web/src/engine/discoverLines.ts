/**
 * What a Discover card says about someone: three bullets of a few words each, four when the first is how the two know
 * each other, never a sentence ("6 messages since March", "Co-founded Tiny Robotics: sold 400 kits", "Ex-Roblox,
 * Amazon"). Each is a fact about this one person, read from the account, from their LinkedIn profile
 * (engine/profileLines) or from their headline; a detail that is not on record is left out, never filled in.
 *
 * A link that would fit thousands of people is no link: living in the same city is not said, nor working at the same
 * big company (core isSmallCompany). What is true of anyone the search turns up (a company on the list, a count of
 * mutuals) comes last, and only when there is room.
 */
import { looksLikeSchool, normalizeCompany, schoolShort, shortDay, type WhyReason } from '@orbit/core';
import type { DiscoverCard } from './discoverFeed';
import { profileLines } from './profileLines';
import { realHow } from './realHow';

const LINES_MAX = 3;
/** A line longer than this is a sentence: it is left out rather than cut short. */
const LINE_CHARS = 60;
/** What they did somewhere, in their own words, takes two rows of a card at most (engine/profileLines). */
const PROFILE_CHARS = 84;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface HeadlineFacts {
  /** employers the headline says they were at before */
  before: string[];
  /** what and where they studied, as they write it ("EECS at UC Berkeley", "Berkeley Haas") */
  study?: { text: string; field: boolean; mine: boolean };
  /** the rest of what they say about themselves, without the job the card already shows */
  also: string[];
}

const BEFORE = /^(?:prev(?:iously)?|former(?:ly)?|ex)\b\.?[\s:@-]*(?:at\s+)?(.+)$/i;
/** A job at a school, or one that has a school's word in it. */
const JOB =
  /\b(?:recruit|relations|program|lecturer|professor|instructor|teacher|teaching|faculty|research|dean\b|coach|advisor|adviser|director|manager|engineer\b|fellow\b|board\b)/i;
/** A year of study, not a subject: "Senior at UC Berkeley". */
const YEAR =
  /^(?:(?:rising|incoming)\s+)?(?:freshman|sophomore|junior|senior|undergrad(?:uate)?|student|1st|2nd|3rd|4th)(?:\s+year)?$/i;
/** Words that say nothing about what someone does. */
const FLUFF =
  /\b(passionate|enthusiast|lover|aspiring|seeking|looking for|open to|opinions|views|bay area|always learning|incoming)\b/i;

/** A LinkedIn headline read into facts ("MTS @ Anthropic | Prev @ Glean, Meta | EECS @ UC Berkeley"). */
export function headlineFacts(
  headline: string | undefined,
  known: { company?: string; title?: string; school?: string } = {},
): HeadlineFacts {
  const out: HeadlineFacts = { before: [], also: [] };
  const company = normalizeCompany(known.company);
  const short = known.school ? schoolShort(known.school) : '';
  const mine = (s: string) => !!short && new RegExp(`\\b${escapeRe(short)}\\b`, 'i').test(s);
  // "University Recruiter at Anthropic" and "University Lecturer" are jobs, not schools
  const isSchool = (s: string) => (mine(s) || looksLikeSchool(s)) && !JOB.test(s);
  const bare = new Set(
    [short, `UC ${short}`, `${short} University`, `University of ${short}`, known.school ?? ''].map(key),
  );
  const study = (raw: string, field: boolean) => {
    // "Cornell alum", "Berkeley '24"
    const text = clean(
      raw
        .replace(/\s*\b(?:alum(?:na|nus|ni)?|grad(?:uate)?|student)\b\.?/gi, '')
        .replace(/\s*[’'‘]\d{2}\b/g, ''),
    );
    // the student's own school and nothing else: the reason that says it says more
    if (!text || (!field && bare.has(key(text)))) return;
    if (!out.study || (field && !out.study.field)) out.study = { text, field, mine: mine(text) };
  };
  /** "EECS @ UC Berkeley": what they studied and where. Undefined when it is not a school. */
  const readStudy = (s: string): boolean => {
    // "Professor at Stanford" works there: it is what they do, not what they studied
    if (JOB.test(s)) return false;
    const [what, at] = s.split(/\s*@\s*|\s+at\s+/i);
    if (at && isSchool(at)) {
      if (what && !YEAR.test(clean(what)) && !FLUFF.test(what) && what.split(' ').length <= 6)
        study(`${clean(what)} at ${clean(at)}`, true);
      else study(clean(at), false);
      return true;
    }
    // "Georgia Tech alum" says it is a school, whatever its name
    if (!at && (isSchool(s) || /\balum(?:na|nus|ni)?$/i.test(s))) {
      study(clean(s), false);
      return true;
    }
    return false;
  };
  for (const raw of (headline ?? '').split(/\s*[•|·]\s*/)) {
    const seg = clean(raw).replace(/[.]$/, '');
    if (!seg) continue;
    const before = BEFORE.exec(seg)?.[1];
    if (before) {
      for (const part of before.split(/\s*(?:,|\/|&|\band\b)\s*/)) {
        const org = clean(part.replace(/^@\s*/, ''));
        if (!org || readStudy(org)) continue;
        // an employer, not a phrase, and not where they are now
        const name = org.split(/\s*@\s*/).at(-1)!;
        if (name.split(' ').length > 4 || normalizeCompany(name) === company) continue;
        if (!out.before.includes(name)) out.before.push(name);
      }
      continue;
    }
    if (readStudy(seg)) continue;
    const at = seg.split(/\s*@\s*|\s+at\s+/i);
    // the job the card shows
    if (company && at.length > 1 && normalizeCompany(at.at(-1)) === company) continue;
    if (company && normalizeCompany(seg) === company) continue;
    if (known.title && (key(seg) === key(known.title) || key(seg).startsWith(`${key(known.title)} at `)))
      continue;
    if (FLUFF.test(seg) || seg.length < 4 || seg.length > 64) continue;
    // "building" on its own says nothing
    if (/^[a-z]+$/.test(seg)) continue;
    out.also.push(seg);
  }
  return out;
}

/** Words any headline has. A phrase made only of these says nothing of this one person ("Founder, Builder & Leader"). */
const GENERIC = new Set(
  `a an and at for in of on the to with building builder founder co cofounder leader leadership leading product growth
  gtm go market operations ops business digital experience strategy strategic marketing sales software engineer
  engineering developer development design designer data tech technology manager management director head lead
  senior junior staff intern consultant analyst associate specialist professional student innovation solutions ai ml pm
  swe apm cs entrepreneur creator writer speaker investor advisor mentor problem solver driven results team teams`.split(
    /\s+/,
  ),
);
const says = (t: string) =>
  (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).some((w) => w.length > 1 && !GENERIC.has(w));

/** A line that sells instead of telling, a web address, or a tool on its own. */
const SLOGAN =
  /^(?:building|making|turning|helping|disrupting|follow|we|i|my|your|monetize|grow|let'?s)\b|\S@\S|\.(?:com|ai|io|co|org)\b|^\S+$/i;
/** A company's name without what follows it: "Aetos, Inc.". */
const orgWords = (s?: string | null) => (s ?? '').split(/\s*[,(|]\s*/)[0] ?? '';

/** "Zara Fischer, Priya Hassan +2": two names and how many more. */
const names = (xs: string[], total = xs.length) => {
  const two = xs.slice(0, 2);
  const more = total - two.length;
  return `${two.join(more > 0 ? ', ' : ' and ')}${more > 0 ? ` +${more}` : ''}`;
};

const COUNT: Record<string, number> = {
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/** What passed between them, with its number or its day. */
function historyLine(w: WhyReason): string | undefined {
  const talk = /^You have written to each other (\w+) times.*? since ([A-Z][a-z]+(?: \d{4})?)/.exec(w.text);
  if (talk) {
    const n = COUNT[talk[1]!] ?? Number(talk[1]);
    const waiting = /the last was their reply/.test(w.text);
    if (n) return `${n} messages since ${talk[2]}${waiting ? ', your turn' : ''}`;
  }
  const met = /^Connected with you on LinkedIn since ([A-Z][a-z]+) (\d{4}), though you have not/.exec(w.text);
  if (met) return `Connected ${met[1]!.slice(0, 3)} ${met[2]}, never messaged`;
  return w.short?.replace(/, waiting on you$/, ', your turn');
}

/** A new job in a few words: "Joined Ramp from Plaid in October". */
function moveLine(w: WhyReason): string | undefined {
  const t = clean(w.text)
    .replace(/: a good moment to .*$/i, '')
    .replace(/\.$/, '');
  const moved = /^Moved (?:from (.+?) )?to (.+?) (in [A-Z]\w+(?: \d{4})?|this month|\d+ .+? ago)\b/.exec(t);
  if (moved && !w.short?.includes('switch'))
    return `Joined ${moved[2]}${moved[1] ? ` from ${moved[1]}` : ''} ${moved[3]}`;
  const up = /^Was promoted to (.+?) (?:at .+? )?(in [A-Z]\w+(?: \d{4})?|this month|\d+ .+? ago)\b/.exec(t);
  if (up) return `Promoted to ${up[1]} ${up[2]}`;
  const began = /^Started .*?(in [A-Z]\w+(?: \d{4})?|this month|\d+ .+? ago)$/.exec(t);
  if (began) return `New role ${began[1]}`;
  return w.short;
}

/** The school they share: "Berkeley '23, two years ahead". */
function schoolLine(w: WhyReason, school?: string): string | undefined {
  const apart = /(\w+ years? (?:ahead|behind))\b/.exec(w.text)?.[1];
  const major = /same (?:school and )?major as you/.test(w.text) ? 'same major' : undefined;
  const base = w.short || (school ? `${schoolShort(school)} alum` : undefined);
  const more = apart ?? major;
  return base && more ? `${base.replace(/ alum, '/, " '")}, ${more}` : base;
}

/** The card's lines, most telling first, `max` at most. One with little on record says what there is. */
export function discoverLines(card: DiscoverCard, now = new Date(), max = LINES_MAX): string[] {
  const found = card.kind === 'found';
  const company = found ? card.entry.company : card.person.currentOrganizationRaw;
  const title = found ? card.role : card.person.currentTitle;
  const school = card.mySchool;
  const facts = headlineFacts(found ? card.entry.headline : card.person.headline, { company, title, school });
  /** what their LinkedIn profile says, when Orbit has read it */
  const own = card.profile && profileLines(card.profile, { company, title }, card.me);
  const lines: string[] = [];
  /** kept for the end: true of many people, said only to fill a card that has little else */
  const last: string[] = [];
  const add = (t: string | undefined, to = lines, longest = LINE_CHARS) => {
    const s = t && clean(t).replace(/\.$/, '');
    if (!s || s.length > longest || lines.includes(s) || last.includes(s)) return;
    if (/^Ex-/.test(s) && lines.some((l) => /^Ex-/.test(l))) return;
    to.push(s);
  };

  // who the student has at a company small enough for them to know each other
  if (found) {
    const there = [...(card.colleague ? [card.colleague.name ?? card.colleague.firstName] : [])];
    const total = there.length + (card.crew?.count ?? 0);
    there.push(...(card.crew?.names ?? []));
    if (there.length) add(`${names(there, total)} ${total === 1 ? 'works' : 'work'} there too`);
  }

  // their own degree or college says the school with more to it than "alum"
  const studied = facts.study?.mine;
  const classLine = card.why.some((w) => w.kind === 'school' && / \(/.test(w.text));
  const alum = () => {
    if (!studied && !classLine && school) add(`${schoolShort(school)} alum`, own ? last : lines);
  };
  for (const w of card.why) {
    switch (w.kind) {
      case 'warm_path': {
        const how = /^(.+?), who (.+), could introduce you\.?$/.exec(w.text);
        const real = realHow(how?.[2]);
        if (how && real) add(`${how[1]} ${real}`);
        break;
      }
      case 'mutuals': {
        const both = (w.people ?? []).map((p) => p.name);
        if (!both.length) {
          const n = Number(/(\d+)\s+mutual/.exec(w.text)?.[1]);
          if (n) add(`${n} mutual${n === 1 ? '' : 's'}`, last);
          break;
        }
        const total = Math.max(both.length, Number(/^Knows (\d+) people/.exec(w.text)?.[1] ?? 0));
        if (!w.more) add(`Knows ${names(both, total)}`);
        else if (realHow(w.more)) add(realHow(w.more));
        break;
      }
      case 'like':
        // only the one that names who it is like
        if (/who replied to you/.test(w.text)) add(w.short);
        break;
      case 'goal': {
        if (/^Went to /.test(w.text)) alum();
        const since = / since ([A-Z][a-z]+ \d{4})/.exec(w.text)?.[1];
        if (company && since && !card.why.some((x) => x.kind === 'role_change'))
          add(`There since ${since}`, own ? last : lines);
        if (/one of your top target companies/i.test(w.text)) add('Top target company', last);
        else if (/on your target list/i.test(w.text)) add('Target company', last);
        else if (/industries on your list/.test(w.text))
          add(
            w.short ||
              `In ${/, in (.+?), one of the industries/.exec(w.text)?.[1] ?? 'an industry you want'}`,
            last,
          );
        else if (/kind of role you|role you want/.test(w.text) && !/^Went to /.test(w.text))
          add('In the role you want', last);
        break;
      }
      case 'school':
        if (classLine || !studied) add(schoolLine(w, school));
        break;
      case 'history': {
        if (!/already know each other a little/.test(w.text)) {
          add(historyLine(w));
          break;
        }
        // "a little" says nothing: the days on record do
        if (found) break;
        const p = card.person;
        if (p.lastInteractionAt) add(`Last in touch ${shortDay(p.lastInteractionAt, now)}`);
        else if (p.linkedinConnectedOn) add(`Connected ${shortDay(p.linkedinConnectedOn, now)}`);
        break;
      }
      case 'role_change':
        add(moveLine(w));
        break;
      case 'past_employer':
        add(w.short);
        break;
      // the city is on the card, and the rest would fit anyone
      default:
        break;
    }
  }

  if (own) {
    // how the two know each other leads, then where both have been and what few others could say
    const [lead, ...others] = lines.splice(0);
    add(lead);
    // "Also worked at Tesla" and "Also at Tesla, 2022" are one fact
    for (const x of own.shared)
      if (![lead, ...others].some((l) => l && key(l).includes(key(x.replace(/^Also at |, \d{4}$/g, '')))))
        add(x);
    for (const x of own.deep) add(x, lines, PROFILE_CHARS);
    const strong = lines.length;
    const said = (t: string) =>
      (key(t).match(/\w{4,}/g) ?? []).some((w) => !GENERIC.has(w) && lines.some((l) => key(l).includes(w)));
    for (const x of others) add(x);
    if (!found)
      for (const x of card.points)
        if (x.kind !== 'does' && !/^(?:overlaps with|previously at|studied) /i.test(x.text) && !said(x.text))
          if (says(x.text)) add(x.text);
    if (facts.study && !(studied && classLine) && facts.study.field && !said(facts.study.text))
      add(facts.study.text);
    // how long they have been there says the least of the profile's facts, and a slogan is not one
    const since = own.plain.filter((x) => /^There since /.test(x));
    for (const x of own.plain) if (!since.includes(x)) add(x, lines, PROFILE_CHARS);
    if (facts.before.length && !own.plain.some((x) => !since.includes(x)))
      add(`Ex-${facts.before.slice(0, 3).join(', ')}`);
    const now = key(orgWords(company));
    for (const x of facts.also)
      if (
        says(x) &&
        !said(x) &&
        !SLOGAN.test(x) &&
        !(now && key(x).includes(now)) &&
        !(title && key(title).includes(key(x)))
      )
        add(x);
    for (const x of since) add(x);
    // still short: how they put what they do comes before what is true of anyone the search turned up
    if (lines.length < max)
      for (const x of facts.also)
        if (
          x.split(' ').length > 2 &&
          !/\S@\S|\.(?:com|ai|io|co|org)\b/i.test(x) &&
          !(now && key(x).includes(now))
        )
          if (!said(x)) add(x);
    return [...lines, ...last].slice(0, Math.max(max, Math.min(max + (lead ? 1 : 0), strong)));
  }

  // ---- what they say about themselves, after the strongest reason ----
  const rest = lines.splice(1);
  if (facts.study && !(studied && classLine))
    add(facts.study.field ? facts.study.text : `${facts.study.text} alum`);
  if (facts.before.length) add(`Ex-${facts.before.slice(0, 3).join(', ')}`);
  for (const r of rest) add(r);
  const about = facts.also.find((a) => says(a) && !(title && key(title).includes(key(a))));
  add(about);
  if (!found)
    for (const p of card.points) {
      if (about && key(p.text).includes(key(about))) continue;
      // "Overlaps with your experience" does not say what overlaps
      if (/^overlaps with your experience/i.test(p.text)) continue;
      // the job is on the card already, and "3 years in the role" is not why to meet them
      if (p.kind === 'does') continue;
      const ex = /^Previously at (.+)$/.exec(p.text)?.[1];
      if (ex) add(`Ex-${ex.replace(/ and /g, ', ')}`);
      else if (/^Studied /.test(p.text)) {
        if (!facts.study && !/recruit/i.test(p.text)) add(p.text.replace(/^Studied /, ''));
      } else if (p.kind !== 'timing' || !lines.some((l) => /^(?:Joined|Promoted|New role)/.test(l)))
        if (says(p.text)) add(p.text);
    }
  return [...lines, ...last].slice(0, max);
}

/** "46m views" is "46M views", as money and counts are written. */
const units = (s: string) =>
  s.replace(/(\d)([km])(?=\+|\b)/g, (_, d: string, u: string) => d + u.toUpperCase());

/** The ways to say one line, the fullest first: "At Ditto: 46m views generated" is "46M views generated at Ditto". */
function sayings(line: string): string[] {
  // a bracket that never closes was cut from something longer
  const t = units(clean(line.replace(/\s*\([^)]*$/, '')));
  const did = /^At ([^:]+): (.+)$/.exec(t);
  if (did) {
    const what = did[2]![0]!.toUpperCase() + did[2]!.slice(1);
    return /\bat\b/i.test(what) || key(what).includes(key(did[1]!)) ? [what] : [`${what} at ${did[1]}`, what];
  }
  const founded = /^((?:Co-f|F)ounded [^:]+): .+$/.exec(t);
  if (founded) return [t, founded[1]!];
  const job = /^(.+ at .+?) (?:until \d{4}|for \d+ years)$/.exec(t);
  return job ? [t, job[1]!] : [t];
}

/** How much a line says about this one person: what is true of many, or only a date, comes last. */
function weight(line: string, deep: Set<string>, through?: string): number {
  if (/your turn$/.test(line)) return 100;
  // the card asks someone for an intro: how that person knows them is what to go by
  if (through && line.startsWith(through)) return 90;
  if (deep.has(line)) return 80;
  if (/^(?:Joined|Promoted|New role)\b/.test(line)) return 75;
  if (/^\d+ mutuals?$|^There since /.test(line)) return 5;
  // a company or role the student wants is a better reason than the day they last spoke
  if (/^(?:Top t|T)arget company$|^In the role you want$/.test(line)) return 12;
  if (/^(?:Last in touch|Connected) /.test(line)) return 10;
  if (/^Before(?: that)?: |^Started there as /.test(line)) return 15;
  if (/ alum$/.test(line)) return 20;
  return 60;
}

/** A line this telling is worth a second row; a weaker one is only used when it fits. */
const TELLING = 40;

/**
 * The one thing a Discover card says about someone, in `room` characters: the most telling of its lines, said whole
 * or in its shorter form, never cut. Undefined when nothing is on record.
 */
export function discoverFact(card: DiscoverCard, room = LINE_CHARS, now = new Date()): string | undefined {
  const found = card.kind === 'found';
  const deep = new Set(
    card.profile
      ? profileLines(
          card.profile,
          {
            company: found ? card.entry.company : card.person.currentOrganizationRaw,
            title: found ? card.role : card.person.currentTitle,
          },
          card.me,
        ).deep.map((x) => clean(x).replace(/\.$/, ''))
      : [],
  );
  const through =
    card.action !== 'intro' ? undefined : found ? card.colleague?.firstName : card.introducer?.firstName;
  const ranked = discoverLines(card, now, 8)
    .map((line) => ({ says: sayings(line), w: weight(line, deep, through) }))
    .sort((a, b) => b.w - a.w);
  const fits = (max: number, least: number) => {
    for (const r of ranked) {
      const s = r.w >= least ? r.says.find((x) => x.length <= max) : undefined;
      if (s) return s;
    }
    return undefined;
  };
  return fits(room, TELLING) ?? fits(LINE_CHARS, TELLING) ?? fits(LINE_CHARS, 0);
}
