/**
 * What a Discover card says about someone: up to four lines, each a fact about this one person with its specifics (who
 * could introduce them and when the student last spoke to that friend, where they were before, what they studied, what
 * passed between them). Every line is read from the account or from the person's own LinkedIn headline; a detail that
 * is not on record is left out, never filled in. What is true of anyone the search turns up (a role, a company on the
 * list, a count of mutuals) comes last, and only when there is room.
 */
import { looksLikeSchool, normalizeCompany, schoolShort, shortDay, type WhyReason } from '@orbit/core';
import type { DiscoverCard } from './discoverFeed';

const LINES_MAX = 4;
const FILL_TO = 3;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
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

const target = (text: string): string | undefined =>
  /one of your top target companies/i.test(text)
    ? 'one of your top targets'
    : /on your target list/i.test(text)
      ? 'on your target list'
      : undefined;

/** People both know, led by the tie on record: "Zara works with Elena at Figma (since 2026). Also knows Priya Hassan". */
function mutualLine(w: WhyReason): string {
  const names = (w.people ?? []).map((p) => p.name);
  const total = Math.max(names.length, Number(/^Knows (\d+) people/.exec(w.text)?.[1] ?? 0));
  if (w.more) {
    const tie = w.more.replace(/\.$/, '');
    const others = names.filter((n) => !tie.startsWith(`${n.split(' ')[0]} `));
    const left = total - 1;
    if (left <= 0 || !others.length) return tie;
    return `${tie}. Also knows ${others[0]}${left > 1 ? ` and ${left - 1} more you know` : ''}`;
  }
  if (!names.length) return clean(w.text);
  const left = total - 2;
  return `Knows ${left > 0 ? `${names.slice(0, 2).join(', ')} and ${left} more` : list(names)}, whom you know well`;
}

/** A reason's full sentence as a line: school names as people say them, no advice tacked on, no full stop. */
function sentenceLine(w: WhyReason, school?: string): string {
  let t = clean(w.text)
    .replace(/: a good moment to .*$/i, '')
    .replace(/one of your top target companies/i, 'one of your top targets')
    .replace(/^You already know each other/, 'You know each other')
    .replace(/ is your warmest way in and could introduce you/, ' could introduce you')
    .replace(
      /^Connected with you on LinkedIn since (\w+ \d{4}), though you have not written to each other/,
      'Connected on LinkedIn since $1, never messaged',
    )
    .replace(/^Based in (.+), one of the places you want to work/, 'In $1, where you want to work')
    .replace(/^Based in (.+), where/, 'In $1, where');
  if (school) t = t.split(school).join(schoolShort(school));
  return t.replace(/\.$/, '');
}

/**
 * The card's lines, most telling first. `max` lines at most; a card with little on record says what there is rather
 * than being padded with what is true of everyone.
 */
export function discoverLines(card: DiscoverCard, now = new Date(), max = LINES_MAX): string[] {
  const found = card.kind === 'found';
  const company = found ? card.entry.company : card.person.currentOrganizationRaw;
  const school = card.mySchool;
  const facts = headlineFacts(found ? card.entry.headline : card.person.headline, {
    company,
    title: found ? card.role : card.person.currentTitle,
    school,
  });
  const lines: string[] = [];
  /** kept for the end: true of many people, said only to fill a card that has little else */
  const last: string[] = [];
  const add = (t: string | undefined, to = lines) => {
    const s = t && clean(t).replace(/\.$/, '');
    if (!s || lines.includes(s) || last.includes(s)) return;
    if (/^Previously at /.test(s) && lines.some((l) => /^Previously at /.test(l))) return;
    to.push(s);
  };

  // ---- the way in ----
  if (found && card.colleague) {
    const c = card.colleague;
    const spoke = c.lastAt ? shortDay(c.lastAt, now) : '';
    // the same employer is all that is known: it does not say the two know each other
    add(
      `${c.name ?? c.firstName}, whom you know well, is at ${company ?? 'their company'} too${spoke ? `. You were last in touch ${spoke}` : ''}`,
    );
  } else if (!found && card.action === 'intro' && !card.why.some((w) => w.kind === 'warm_path'))
    add(`${card.introducer?.displayName ?? 'A friend'} could introduce you`);

  const studied = facts.study?.mine;
  // their class or degree is on record: that line says the school, with the specifics
  const classLine = card.why.some((w) => w.kind === 'school' && / \(/.test(w.text));
  for (const w of card.why) {
    if (w.kind === 'thin' || w.kind === 'search' || w.kind === 'industry') continue;
    if (w.kind === 'colleague' && found && card.colleague) continue;
    if (w.kind === 'like') {
      // only the one that names who it is like
      if (/who replied to you/.test(w.text)) add(sentenceLine(w));
      continue;
    }
    if (w.kind === 'city') {
      add(sentenceLine(w), last);
      continue;
    }
    if (w.kind === 'mutuals' && !w.people?.length && /mutual connection/.test(w.text)) {
      const n = Number(/(\d+)\s+mutual/.exec(w.text)?.[1]);
      if (n) last.unshift(`${n} LinkedIn connection${n === 1 ? '' : 's'} in common with you`);
      continue;
    }
    if (w.kind === 'mutuals') {
      add(mutualLine(w));
      continue;
    }
    if (w.kind === 'goal') {
      const alum = /^Went to /.test(w.text);
      const on = target(w.text);
      const since = / since ([A-Z][a-z]+ \d{4})/.exec(w.text)?.[1];
      if (alum && !studied && !classLine)
        add(
          `Went to ${school ? schoolShort(school) : 'your school'} like you${company ? `, now at ${company}` : ''}${on ? `, ${on}` : ''}`,
        );
      else if (company && since && !card.why.some((x) => x.kind === 'role_change'))
        add(`At ${company} since ${since}${on ? `, ${on}` : ''}`);
      else if (company && on) add(`${company} is ${on}`, last);
      continue;
    }
    if (w.kind === 'school' && studied && !classLine) continue;
    if (w.kind === 'history' && /from what Orbit has on record/.test(w.text) && !found) {
      // nothing dated is behind that sentence: say what is on record instead
      const p = card.person;
      const met = p.linkedinConnectedOn ? shortDay(p.linkedinConnectedOn, now) : '';
      const spoke = p.lastInteractionAt ? shortDay(p.lastInteractionAt, now) : '';
      if (met && spoke && met !== spoke) add(`Connected on LinkedIn ${met}, last in touch ${spoke}`);
      else if (spoke) add(`Last in touch ${spoke}`);
      else if (met) add(`Connected on LinkedIn ${met}`);
      continue;
    }
    add(sentenceLine(w, school));
  }

  // ---- what they say about themselves ----
  const own: string[] = [];
  if (facts.study && !(studied && classLine))
    own.push(
      facts.study.mine
        ? `${facts.study.field ? 'Studied' : 'Went to'} ${facts.study.text}, your school too`
        : `${facts.study.field ? 'Studied' : 'Went to'} ${facts.study.text}`,
    );
  if (facts.before.length) own.push(`Previously at ${list(facts.before.slice(0, 3))}`);
  if (facts.also.length) own.push(`Also on their profile: ${facts.also.slice(0, 2).join(', ')}`);
  // after the strongest reason, before the rest of them
  const rest = lines.splice(1);
  for (const o of own) add(o);
  for (const r of rest) add(r);
  if (!found)
    for (const p of card.points) {
      if (p.kind === 'does' && company && p.text.toLowerCase().includes(company.toLowerCase())) continue;
      // the headline is already read above, in full
      if (facts.also.length && facts.also.some((a) => key(p.text).includes(key(a)))) continue;
      if (/^Studied /.test(p.text) && (facts.study || /recruit/i.test(p.text))) continue;
      // "Overlaps with your experience" says nothing of what overlaps
      if (/^overlaps with your experience/i.test(p.text)) continue;
      if (/ in the role, since /.test(p.text) && lines.some((l) => /^At .+ since /.test(l))) continue;
      add(p.text);
    }
  // ---- who else the student has there ----
  if (found && card.crew && company) {
    const { count, names } = card.crew;
    const more = count - names.length;
    add(
      card.colleague
        ? `Also there: ${more > 0 ? `${names.join(', ')} and ${more} more` : list(names)}, from your network`
        : more > 0
          ? `${count} people in your network are at ${company}, including ${list(names)}`
          : `${list(names)} from your network ${count === 1 ? 'is' : 'are'} at ${company} too`,
    );
  }
  if (found && card.local && lines.length < FILL_TO)
    add(`${card.local.name}, whom you know well, is in ${card.local.city} too`);
  // the general ones fill a card up to three lines, never past that
  return [...lines.slice(0, max), ...last.slice(0, Math.max(0, Math.min(max, FILL_TO) - lines.length))];
}
