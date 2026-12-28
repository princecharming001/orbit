// The Prep deck (docs/plan/22-prep-deck.md): everything for a call, one card at a time, in the order the call runs.
// Pure: the host gathers the rows, this decides which cards exist and what each holds. Six cards at most: the call,
// their story, where you left off, your intro, your game plan, after the call. It never invents a line: every line
// comes from a stored row, the research brief (with its source numbers) or buildPrep, and a card with nothing of its
// own to say is left out (only the call, the game plan and after the call are always there).
import { type Affiliation, type Person, zoneFromPlace } from '@orbit/core';
import type { JobChange } from './enrichment/store';
import { type PrepPlan, withArticle } from './prep';
import type { DossierView } from './research';
import { byRecency, monthYear, roleDates, stintLength } from './roleDates';

export type PrepCardKind = 'call' | 'who' | 'left_off' | 'intro' | 'questions' | 'after';

/** Cards an older deck had, and the card that holds what they said now (an old link still lands somewhere). */
export const PREP_RENAMED: Record<string, PrepCardKind> = {
  lately: 'who',
  shared: 'who',
  openers: 'questions',
  careful: 'questions',
};

export interface PrepLine {
  text: string;
  /** a small grey label before the text ("Sep 2026") */
  label?: string;
  /** the research brief's source numbers it came from */
  sources?: number[];
  /** a link the line opens (a post, their LinkedIn) */
  href?: string;
  /** a person in Orbit the line names, whose page it opens */
  personId?: string;
}

/** A short fact on the cover: what makes this person easy to talk to, or a warning. */
export interface PrepChip {
  text: string;
  tone: 'school' | 'work' | 'mutual' | 'warn';
}

export interface PrepRole {
  title?: string;
  org: string;
  orgId?: string;
  dates?: string;
  /** "2 yrs 3 mos" */
  length?: string;
  now: boolean;
  /** the student worked there too */
  mine: boolean;
}

export interface PrepMessage {
  at: string;
  /** "Oct 2" */
  day: string;
  mine: boolean;
  text: string;
  /** something that happened whose words Orbit does not have: said as a line, never as a message somebody wrote */
  note?: boolean;
}

export type PrepCard =
  | {
      kind: 'call';
      title: string;
      /** "Wednesday, Oct 7" */
      day?: string;
      /** "11:30 AM" */
      time?: string;
      minutes?: number;
      /** "in 2 days", "in 40 min", "now", "ended" */
      countdown?: string;
      /** their own clock when they live in another zone: "8:30 AM for Ethan" */
      theirTime?: string;
      join?: string;
      role?: string;
      org?: { name: string; id?: string };
      /** "1 yr 4 mos in" */
      tenure?: string;
      place?: string;
      ask: string;
      /** a few plain sentences: who they are, what the student shares with them, and where the two of them stand */
      summary?: string;
      chips: PrepChip[];
      /** read before: their LinkedIn, their company's news and team page */
      links: { label: string; href: string }[];
    }
  | {
      kind: 'who';
      title: string;
      /** the brief's one line about them */
      summary?: PrepLine;
      roles: PrepRole[];
      schools: { name: string; detail?: string; orgId?: string; mine: boolean }[];
      /** a job change Orbit saw and the brief's recent items */
      lately: PrepLine[];
      posts: PrepLine[];
      /** the brief's common ground (school and employers are marked on the path instead) */
      inCommon: PrepLine[];
      mutuals: { personId: string; name: string; phrase: string }[];
    }
  | {
      kind: 'left_off';
      title: string;
      /** oldest first, at most four, each said once */
      thread: PrepMessage[];
      /** "5 days ago": when they last wrote */
      lastHeard?: string;
      owe: string[];
      told: { label: string; text: string }[];
    }
  | {
      kind: 'intro';
      title: string;
      text?: string;
      missing?: string;
      words: number;
      /** said out loud, at about 150 words a minute */
      seconds: number;
    }
  | {
      kind: 'questions';
      title: string;
      openers: PrepLine[];
      questions: string[];
      close: string;
      avoid: PrepLine[];
    }
  | { kind: 'after'; title: string; followUps: string[]; happened: boolean };

export interface PrepDeck {
  cards: PrepCard[];
  /** the card the deck opens on: the cover, or After the call once the chat has happened */
  start: number;
  /** the research brief's sources, by number, for the [n] marks */
  sources: { n: number; url?: string; title?: string; demo?: boolean }[];
}

export interface PrepDeckInput {
  person: Pick<
    Person,
    | 'firstName'
    | 'displayName'
    | 'headline'
    | 'currentTitle'
    | 'currentOrganizationRaw'
    | 'currentOrganizationId'
    | 'location'
    | 'isAlumni'
    | 'linkedinUrl'
    | 'doNotContact'
  >;
  user: { school?: string; timezone?: string };
  plan: PrepPlan;
  now: Date;
  /** the next calendar event with them, or the one that just ended */
  event?: { startAt: string; endAt?: string; conferenceUrl?: string };
  chat?: { stage: string; completedAt?: string };
  /** their affiliations (LinkedIn's own when Orbit has read them) */
  affiliations: Affiliation[];
  /** the research brief, when there is one */
  brief?: DossierView;
  /** their latest LinkedIn posts Orbit has already read (never read for the deck) */
  posts?: { id: string; at?: string }[];
  jobChange?: JobChange;
  /** the mutuals who know them best, strongest first */
  mutuals?: { personId: string; name: string; phrase: string }[];
  /** the student's own past employers, to say what they share */
  mine?: { orgs: string[] };
  /** the messages between them, any order */
  messages?: { at: string; mine: boolean; text: string }[];
  /** everything else that happened between them, newest first (used when there are no messages) */
  timeline: { at: string; text: string }[];
  openItems: { text: string }[];
  facts: { type: string; text: string }[];
  /** "Oct 12", "today": the page's own wording for dates */
  when: (iso: string) => string;
}

const STAGES_AFTER = new Set(['completed', 'followed_up', 'nurturing']);
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const postUrl = (id: string) =>
  /^\d+$/.test(id) ? `https://www.linkedin.com/feed/update/urn:li:activity:${id}/` : undefined;

/** "in 2 days", "in 3 hrs", "in 40 min", "now", "ended" */
export function countdown(startAt: string, endAt: string | undefined, now: Date): string {
  const start = new Date(startAt).getTime();
  const end = endAt ? new Date(endAt).getTime() : start + 30 * 60_000;
  const t = now.getTime();
  if (t >= end) return 'ended';
  if (t >= start) return 'now';
  const min = Math.round((start - t) / 60_000);
  if (min < 60) return `in ${Math.max(1, min)} min`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `in ${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`;
  const days = Math.round(hrs / 24);
  return days === 1 ? 'tomorrow' : `in ${days} days`;
}

/** "5 days ago", "today", "yesterday" */
function ago(iso: string, now: Date): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

/** A message as a line in the thread: the first few sentences, without the greeting or the sign-off. */
export function messageGist(text: string): string {
  const lines = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^(hi|hey|hello|dear)\b[^.!?]{0,30},?$/i.test(l))
    .filter((l) => !/^(thanks|thank you|best|cheers|regards|sincerely)[,!.]?$/i.test(l));
  // a closing name on its own line
  if (lines.length > 1 && /^[A-Z][a-z]+$/.test(lines[lines.length - 1]!)) lines.pop();
  const flat = lines
    .join(' ')
    .replace(/^(hi|hey|hello|dear)\s+[A-Z][a-z]+[,!.]\s*/i, '')
    // a sign-off and name run into the end of one line ("Good luck. Caleb")
    .replace(/\s+(thanks|best|cheers),?\s+[A-Z][a-z]+\.?$/i, '')
    .replace(/(?<=[.!?])\s+[A-Z][a-z]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 180) return flat;
  const cut = flat.slice(0, 180);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return stop > 80 ? cut.slice(0, stop + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
}

/** "10 mos" → "10 months", "2 yrs 3 mos" → "2 years" (said, not measured). */
function spoken(length: string): string {
  const y = /(\d+) yr/.exec(length)?.[1];
  const n = Number(y ?? /(\d+) mo/.exec(length)?.[1]);
  return n === 1 ? (y ? 'a year' : 'a month') : `${n} ${y ? 'years' : 'months'}`;
}

const full = (s: string) => (/[.!?]["”]?$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** What to remember about them before the call, four sentences at most, from what the deck already holds. */
function coverSummary(x: {
  first: string;
  name: string;
  /** the research brief's line about them */
  who?: string;
  role?: string;
  org?: string;
  story?: Extract<PrepCard, { kind: 'who' }>;
  school?: string;
  headline?: string;
  /** what the call is for, from buildPrep */
  goal?: string;
  last?: { mine: boolean; text: string; ago: string };
}): string | undefined {
  const { first, story } = x;
  const out: string[] = [];
  const now = story?.roles.find((r) => r.now);
  const prev = story?.roles.find((r) => !r.now && r.org !== now?.org);
  const title = now ? now.title : x.role;
  const org = now?.org ?? x.org;
  // without research the brief's line is only their name and job, which the card already says above
  const researched = x.who && !x.who.startsWith(`${x.name},`) ? x.who : undefined;
  if (researched) out.push(researched);
  else if (org) {
    const been = now?.length && spoken(now.length);
    // "Founder's Office" and "Chief of Staff to the Founder" are jobs beside a founder, not founding
    const beside = /\bfounders?['\u2019]|\bfounders\b|\b(?:to|for|of)\s+(?:the\s+|our\s+)?(?:co-?)?founder/i;
    const founded = beside.test(title ?? '') ? null : /\b(co-?)?founder\b/i.exec(title ?? '');
    out.push(
      founded
        ? `${first} ${founded[1] ? 'co-founded' : 'founded'} ${org}${been ? ` ${been} ago` : ''}`
        : `${first} ${title ? `is ${withArticle(title)}` : 'works'} at ${org}${been ? ` and has been there ${been}` : ''}`,
    );
    if (prev) {
      const had = prev.title && !/^(self[- ]employed|freelance)$/i.test(prev.org) ? prev.title : undefined;
      out.push(`Before that: ${had ? `${had} at ` : ''}${prev.org}`);
    }
  }
  // nothing of their path yet: their own headline, when it says more than the job above
  const own = x.headline?.trim().replace(/\s+/g, ' ');
  if (!researched && !story?.roles.length && own && own.length <= 140 && !/["“”]/.test(own)) {
    const known = norm(`${title ?? ''} ${org ?? ''} at`).split(' ');
    if (
      norm(own)
        .split(' ')
        .some((w) => w.length > 2 && !known.includes(w))
    )
      out.push(`On LinkedIn, ${first} says "${own.replace(/[.\s]+$/, '')}"`);
  }
  const job = story?.roles.find((r) => r.mine);
  if (x.school) out.push(`You both went to ${x.school}`);
  else if (job) out.push(`You both worked at ${job.org}`);
  const { last } = x;
  if (last) {
    const quoted =
      !last.mine && last.text.length >= 12 && last.text.length <= 90 && !/["“”…]/.test(last.text);
    out.push(
      last.mine
        ? `You wrote last, ${last.ago}`
        : `${first} last wrote to you ${last.ago}${quoted ? `: "${last.text}"` : ''}`,
    );
  }
  const m = story?.mutuals[0];
  if (m) out.push(`You have ${m.name} in common, who ${m.phrase}`);
  // with little to go on, what the call is for says more than white space
  if (out.length < 3 && x.goal) out.push(`Your goal: ${x.goal.charAt(0).toLowerCase()}${x.goal.slice(1)}`);
  return out.slice(0, 4).map(full).join(' ') || undefined;
}

/** A timeline entry said plainly, for when the words themselves are not here. */
function plainly(text: string): string {
  const mail = /^Email (from|to) ([^:]+):\s*(?:(?:re|fwd?):\s*)*(.*)$/i.exec(text);
  if (mail) {
    const who = mail[1]!.toLowerCase() === 'from' ? `${mail[2]!.trim()} emailed you` : 'You emailed';
    return mail[3] ? `${who} about "${mail[3]}"` : who;
  }
  const li = /^LinkedIn message (from|to) ([^:]+)/i.exec(text);
  if (li)
    return li[1]!.toLowerCase() === 'from'
      ? `${li[2]!.trim()} messaged you on LinkedIn`
      : 'You messaged on LinkedIn';
  return text;
}

/** The deck for a call with this person. */
export function buildPrepDeck(x: PrepDeckInput): PrepDeck {
  const { person, plan, brief } = x;
  const first = person.firstName || person.displayName;
  const cards: PrepCard[] = [];
  const work = x.affiliations.filter((a) => a.kind === 'employment').sort(byRecency);
  const schools = x.affiliations.filter((a) => a.kind === 'education').sort(byRecency);
  const mineOrgs = new Set((x.mine?.orgs ?? []).map(norm));
  const mySchool = x.user.school ? norm(x.user.school) : undefined;
  const isMySchool = (name: string) => !!mySchool && norm(name) === mySchool;
  const current = work.find((a) => a.isCurrent);

  // 1. The call: when (and when for them), the join link, who they are in one line, the ask, the common ground
  const ev = x.event;
  const tz = x.user.timezone || undefined;
  const theirZone = zoneFromPlace(person.location);
  const fmt = (iso: string, zone: string | undefined, o: Intl.DateTimeFormatOptions) =>
    new Date(iso).toLocaleString('en-US', { ...o, timeZone: zone });
  let theirTime: string | undefined;
  if (ev && theirZone) {
    const mine = fmt(ev.startAt, tz, { hour: 'numeric', minute: '2-digit' });
    const theirs = fmt(ev.startAt, theirZone, { hour: 'numeric', minute: '2-digit' });
    if (mine !== theirs) theirTime = `${theirs} for ${first}`;
  }
  const chips: PrepChip[] = [];
  if (person.doNotContact) chips.push({ text: `You marked ${first} do not contact`, tone: 'warn' });
  const sharedSchool = schools.find((a) => isMySchool(a.nameRaw));
  if (sharedSchool || (person.isAlumni && x.user.school))
    chips.push({ text: `${sharedSchool?.nameRaw ?? x.user.school} alum`, tone: 'school' });
  for (const a of work)
    if (mineOrgs.has(norm(a.nameRaw)) && !chips.some((c) => c.text.endsWith(a.nameRaw)))
      chips.push({ text: `You both worked at ${a.nameRaw}`, tone: 'work' });
  const nMutuals = x.mutuals?.length ?? 0;
  if (nMutuals)
    chips.push({
      text: `${nMutuals} ${nMutuals === 1 ? 'mutual knows' : 'mutuals know'} them`,
      tone: 'mutual',
    });
  const org = current?.nameRaw ?? person.currentOrganizationRaw;
  const role = current?.title ?? person.currentTitle ?? (org ? undefined : person.headline);
  cards.push({
    kind: 'call',
    title: person.displayName,
    day: ev ? fmt(ev.startAt, tz, { weekday: 'long', month: 'short', day: 'numeric' }) : undefined,
    time: ev ? fmt(ev.startAt, tz, { hour: 'numeric', minute: '2-digit' }) : undefined,
    minutes: ev?.endAt
      ? Math.max(5, Math.round((new Date(ev.endAt).getTime() - new Date(ev.startAt).getTime()) / 60_000))
      : undefined,
    countdown: ev ? countdown(ev.startAt, ev.endAt, x.now) : undefined,
    theirTime,
    join: ev?.conferenceUrl,
    role,
    org: org ? { name: org, id: current?.organizationId ?? person.currentOrganizationId } : undefined,
    tenure: current?.startDate ? `${stintLength(current.startDate, undefined, x.now)} in` : undefined,
    place: person.location,
    ask: plan.ask,
    chips,
    // the homework links, as one row of small buttons (the "Open with..." line is an opener, on the game plan)
    links: plan.research
      .filter((r) => r.url)
      .map((r) => ({
        label: /linkedin/i.test(r.label)
          ? 'LinkedIn'
          : /news/i.test(r.label)
            ? 'News'
            : /careers/i.test(r.label)
              ? 'Careers'
              : 'Team page',
        href: r.url!,
      })),
  });

  // 2. Their story: the brief's one line, their path (current first, with how long), school, lately, mutuals
  const lately: PrepLine[] = [
    ...(x.jobChange?.to.company
      ? [
          {
            label: monthYear(x.jobChange.startedAt),
            text: `Moved to ${x.jobChange.to.company}${x.jobChange.to.title ? ` as ${x.jobChange.to.title}` : ''}${x.jobChange.from.company ? `, from ${x.jobChange.from.company}` : ''}.`,
          },
        ]
      : []),
    ...(brief?.recently ?? []).slice(0, 3).map((r) => ({ text: r.text, label: r.date, sources: r.sources })),
  ];
  const posts = (x.posts ?? [])
    .filter((p) => p.at)
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, 3)
    .map((p) => ({ text: `Posted ${x.when(p.at!)}`, href: postUrl(p.id) }));
  const roles: PrepRole[] = work.slice(0, 4).map((a) => ({
    title: a.title,
    org: a.nameRaw,
    orgId: a.organizationId,
    dates: roleDates(a),
    length: stintLength(a.startDate, a.isCurrent ? undefined : a.endDate, x.now),
    now: a.isCurrent,
    mine: mineOrgs.has(norm(a.nameRaw)),
  }));
  const schoolRows = schools.slice(0, 2).map((a) => ({
    name: a.nameRaw,
    detail: [a.degree, a.field].filter(Boolean).join(', ') || undefined,
    orgId: a.organizationId,
    mine: isMySchool(a.nameRaw) || (!!person.isAlumni && schools.length === 1),
  }));
  // the brief's common ground, less what the path already marks (the school, a shared employer)
  const marked = [x.user.school, ...work.filter((a) => mineOrgs.has(norm(a.nameRaw))).map((a) => a.nameRaw)]
    .filter((s): s is string => !!s)
    .map(norm);
  const inCommon = (brief?.inCommon ?? [])
    .filter((c) => !marked.some((m) => norm(c.text).includes(m)))
    .map((c) => ({ text: c.text, sources: c.sources }));
  const mutuals = (x.mutuals ?? []).slice(0, 3);
  if (brief?.who || roles.length || schoolRows.length || lately.length || posts.length || mutuals.length)
    cards.push({
      kind: 'who',
      title: `${first}'s story`,
      summary: brief?.who ? { text: brief.who } : undefined,
      roles,
      schools: schoolRows,
      lately,
      posts,
      inCommon,
      mutuals,
    });

  // 3. Where you left off: the messages themselves (each said once), when they last wrote, what you owe them
  const said = new Set<string>();
  const thread: PrepMessage[] = (x.messages ?? [])
    .filter((m) => m.text.trim())
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((m) => ({ at: m.at, day: x.when(m.at), mine: m.mine, text: messageGist(m.text) }))
    .filter((m) => {
      const key = norm(m.text);
      if (!key || said.has(key)) return false;
      said.add(key);
      return true;
    })
    .slice(-6);
  // no messages: the other things that happened, each once (three emails with one subject are one line)
  if (!thread.length) {
    const seen = new Set<string>();
    for (const t of x.timeline) {
      const text = plainly(t.text);
      // one line for each subject, whoever wrote: the newest says who
      const key = norm(text.replace(/^.*?(emailed|messaged)( you)?\b/, '$1'));
      if (seen.has(key)) continue;
      seen.add(key);
      thread.unshift({ at: t.at, day: x.when(t.at), mine: true, text, note: true });
      if (thread.length >= 3) break;
    }
  }
  const lastTheirs = (x.messages ?? []).filter((m) => !m.mine).sort((a, b) => b.at.localeCompare(a.at))[0];
  const owe = x.openItems.slice(0, 3).map((i) => i.text);
  const told = x.facts
    .filter((f) => f.type === 'advice' || f.type === 'personal')
    .slice(0, 3)
    .map((f) => ({ label: f.type === 'advice' ? 'Their advice' : 'They told you', text: f.text }));
  if (thread.length || owe.length || told.length)
    cards.push({
      kind: 'left_off',
      title: 'Where you left off',
      thread,
      lastHeard: lastTheirs ? ago(lastTheirs.at, x.now) : undefined,
      owe,
      told,
    });

  // the cover's few sentences, now that the path and the messages are known
  const cover = cards[0]!;
  // who wrote last is the newest message itself: a bare "Thanks" is no line of the thread, but it was the last word
  const newest = [...(x.messages ?? [])].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (cover.kind === 'call')
    cover.summary = coverSummary({
      first,
      name: person.displayName,
      who: brief?.who,
      role,
      org,
      headline: person.headline,
      goal: plan.goal,
      story: cards.find((c) => c.kind === 'who'),
      school: sharedSchool?.nameRaw ?? (person.isAlumni ? x.user.school : undefined),
      last: newest && { mine: newest.mine, text: messageGist(newest.text), ago: ago(newest.at, x.now) },
    });

  // 4. Your intro, with how long it takes to say
  if (plan.intro || plan.introMissing) {
    const words = plan.intro ? plan.intro.split(/\s+/).filter(Boolean).length : 0;
    cards.push({
      kind: 'intro',
      title: 'Your intro',
      text: plan.intro,
      missing: plan.introMissing,
      words,
      seconds: Math.round((words / 150) * 60),
    });
  }

  // 5. The game plan: how to open (the brief's fully supported openers, else the common ground), what to ask, what to
  // steer clear of
  const openers: PrepLine[] = (brief?.openers ?? [])
    .filter((o) => o.support !== 'partial')
    .slice(0, 2)
    .map((o) => ({ text: o.text, sources: o.sources }));
  if (!openers.length)
    for (const r of plan.research.filter((r) => !r.url))
      openers.push({ text: r.label.replace(/^Open with your /, 'Your ') });
  const avoid: PrepLine[] = brief?.carefulClaims.length
    ? brief.carefulClaims.map((c) => ({ text: c.text, sources: c.sources }))
    : (brief?.careful ?? []).map((t) => ({ text: t }));
  cards.push({
    kind: 'questions',
    title: 'Your game plan',
    openers,
    questions: plan.questions,
    close: plan.closing,
    avoid,
  });

  // 6. The last card. Before the chat: you're ready, the join link and a cheat sheet to keep open on the call.
  // After it: log it, what they offered, and who they suggested (drawn by the screen)
  const ended = !!ev?.endAt && new Date(ev.endAt).getTime() < x.now.getTime();
  const happened = !!x.chat?.completedAt || STAGES_AFTER.has(x.chat?.stage ?? '') || ended;
  cards.push({
    kind: 'after',
    title: happened ? 'After the call' : "You're ready",
    followUps: plan.followUps,
    happened,
  });

  // the chat has happened (or its time has passed): the deck opens on what to do now
  return {
    cards,
    start: happened ? cards.length - 1 : 0,
    sources: brief?.sources ?? [],
  };
}
