import { extractTimes } from '../email/when';
import { personalStyle, stripAvoided } from '../style/card';
import { addBusinessDays } from '../suggestions/calendar';
import { wordCount } from '../text/email';
import { normalizeCompany } from '../text/normalize';
import type {
  Channel,
  ComposedMessage,
  DraftClaim,
  DraftNeed,
  GoalKind,
  MessageKind,
  PersonFact,
  Sector,
  StyleCard,
} from '../types';
import { introAskShape } from './introAsk';
import { shapeLength } from './length';
import { forbidsSchool, forbidsStudent } from './neverDo';
import type { Niche } from './niche';
import { fitConnectionNote, LINKEDIN_NOTE_TARGET } from './note';
import {
  article,
  cap1,
  clause,
  cyclePhrase,
  expandContractions,
  type FactClause,
  firstPart,
  functionFor,
  functionLabel,
  hookProposition,
  hookTense,
  inOrAt,
  isInternCycle,
  lower1,
  lowerPhrase,
  matchedFunction,
  offerPhrase,
  orgGroup,
  pointPhrase,
  possessive,
  reported,
  roleNoun,
  schoolShort,
  shortOrg,
  softLower,
  strip,
  theirWords,
  titleFunction,
  typedClause,
} from './phrasing';
import { type Question, questionsFor } from './register';
import {
  classYear,
  cycleTiming,
  firmKindOf,
  isRecruiter,
  isSeniorTitle,
  sectorOf,
  seniorityOf,
  yearLabel,
} from './sector';
import {
  answeredAfterOutreach,
  askedForUpdate,
  handoffIn,
  inboundNeedsAnswer,
  laterIn,
  subjectTopic,
} from './thread';
import {
  calendarDaysBetween,
  fmtTime,
  fmtWindow,
  fmtWindows,
  overlapsBusy,
  sinceLabel,
  tzAbbr,
  whenLabel,
} from './time';
import { withZone, zoneNote } from './zone';

// functionLabel and matchedFunction also exist in labels.ts and recommend/score.ts (UI labels and recommendation
// reasons); the drafting versions are exported under their own names so the package index stays unambiguous
export {
  article,
  cap1,
  clause,
  cyclePhrase,
  expandContractions,
  type FactClause,
  FUNCTION_LABEL,
  firstPart,
  functionFor,
  functionLabel as draftFunctionLabel,
  hookProposition,
  hookTense,
  isInternCycle,
  lower1,
  lowerPhrase,
  matchedFunction as draftMatchedFunction,
  offerPhrase,
  pointPhrase,
  roleNoun,
  schoolShort,
  shortOrg,
  softLower,
  strip,
  titleFunction,
} from './phrasing';
export * from './time';

/**
 * Drafting engine. Follows docs/plan/15-outreach-playbook.md: connection first, one line only true of the
 * recipient, one bounded ask with a number, an out, sector register, tight limits, variety by seed, and a hard
 * rule that a message never states something that is not in the data: when the engine is missing the one thing
 * it needs (a connection, an update, the news, the target, an answer), it asks the student for it (`needsInput`).
 */

export type ConnectionKind =
  | 'met'
  | 'prior_thread'
  | 'referral'
  | 'event'
  | 'alumni'
  | 'warmup'
  | 'transition'
  | 'shared_employer'
  | 'post'
  | 'hook'
  | 'user_supplied';

export interface Connection {
  kind: ConnectionKind;
  /** the fact as a short clause, e.g. "you went from equity research to Stripe's payments team" */
  text: string;
  factId?: string;
  referrerName?: string;
  referrerTie?: string;
  /** the referrer introduced the two of them by email, so the person already knows who the student is */
  introduced?: boolean;
  eventName?: string;
  sharedOrg?: string;
  /**
   * shared_employer: who is there now. `both_now` (the student's club or job, where they are now too), `them_now` (they
   * work where the student was), `them_before` (they used to be where the student was)
   */
  overlap?: 'both_now' | 'them_now' | 'them_before';
  /** shared_employer: what the student did there, as a verb phrase ("interned", "worked", "was a member") */
  userDid?: string;
  previous?: string; // previous org or title for transitions
  /** prior_thread: when the last email in the earlier exchange was, and whether it was theirs */
  lastAt?: string;
  lastInbound?: boolean;
}

export interface BusyBlock {
  startIso: string;
  endIso?: string;
  status?: string;
  /** the recipient is on this event (a meeting with them, not a conflict with them) */
  withPerson?: boolean;
}

export interface DraftContext {
  user: {
    firstName: string;
    lastName?: string;
    fullName: string;
    school: string;
    gradYear?: number;
    degree?: string;
    majors: string[];
    cycleLabel: string;
    targetFunctions: string[];
    oneLiner?: string; // explicit override of the "a junior at Cornell studying CS" clause
    credibility?: string; // one concrete artifact: "built a campus marketplace used by 800 students"
    /** the student's story in two lines, in their words (plan 24): how a message may introduce them */
    story?: string;
    /** what they are going for and why, in their words */
    aim?: string;
    /** what they are good at or proud of, in their words */
    proudOf?: string;
    /** what a message must never do, in their words: a hard rule (see neverDoChecks) */
    neverDo?: string;
    /**
     * What the student is going for (plan 16 §2.1): recruiting, raising money, finding a co-founder. Read from the
     * cycle and their own words when not given (see `goalOf`).
     */
    goal?: GoalKind;
    /** the goal's title and description, in their words: with the kind, it picks the niche playbook (plan 30) */
    goalText?: string;
    /** the goal's own short brief, for a niche no playbook covers */
    goalBrief?: string;
    /** what the student told Orbit to remember about themselves, in the third person (chat memories) */
    remembered?: string[];
    /** what the student told Orbit about this recipient, in the third person */
    rememberedAboutThem?: string[];
    /** the student's own running notes on this person (their page's Notes, with what was said on each call) */
    notesAboutThem?: string;
    schedulingLink?: string;
    timezone: string;
    pastOrgs?: string[]; // from the resume: employers/orgs the student has been at
    /** the same, with the student's role there and whether they are still there (a club they are in now) */
    orgRoles?: { name: string; title?: string; current: boolean }[];
  };
  styleCard: StyleCard;
  person: {
    firstName: string;
    lastName?: string;
    fullName: string;
    /** the zone they are in, when it is known (read off the place they list): a time is said without a zone to someone who shares the student's */
    timezone?: string;
    title?: string;
    org?: string;
    orgIndustry?: string;
    group?: string; // team/group/office if known
    isAlumni?: boolean;
    relationshipType: string;
    strength: number;
    /**
     * LinkedIn lets the student write to them: a 1st degree connection, or a conversation already open with them
     * whatever their degree (linkedin/reach.ts). A LinkedIn first message is then a message, not a connection note
     */
    linkedinConnected?: boolean;
    /** when they accepted the connection (a "thanks for connecting" only makes sense for a recent one) */
    linkedinConnectedAt?: string;
    previousOrg?: string;
    previousTitle?: string;
    /** their LinkedIn headline, as they wrote it */
    headline?: string;
  };
  facts: PersonFact[];
  kind: MessageKind;
  channel: Channel;
  connection?: Connection;
  bumpNumber?: number; // 1 or 2
  /** free windows to offer (already checked against the calendar) */
  proposedWindows?: { startIso: string; endIso?: string; raw?: string }[];
  /** a time the person proposed that can no longer be accepted (it has passed, or the student is busy then) */
  missedProposal?: { raw: string; startIso?: string; reason: 'passed' | 'busy' };
  /** the student's calendar, to check a time the other person proposed */
  busy?: BusyBlock[];
  thread?: {
    lastInboundBody?: string;
    lastInboundAt?: string;
    firstOutboundAt?: string;
    asksOfUser?: string[];
    proposedTimes?: { startIso: string; raw: string }[];
    lastSignal?: string;
    /** the reply goes into an existing email thread (no new subject) */
    inThread?: boolean;
    subject?: string;
  };
  target?: {
    name: string;
    firstName?: string;
    title?: string;
    org?: string;
    why?: string;
    /** the recipient offered this intro earlier; the message follows up on the offer instead of asking cold */
    offered?: boolean;
    /**
     * the note to forward goes under the ask as its own text (plan 23 §4.3), so the ask says only why this person
     * and stops at four lines
     */
    noteBelow?: boolean;
    /** why this person, said once: "Priya recruits for the Payments team I'm applying to" */
    whyLine?: string;
    /** how well the person asked knows them, when the route says (plan 21 §3.7): a thin tie is asked about first */
    knows?: 'close' | 'know' | 'connected' | 'unclear';
  };
  chat?: {
    completedAt?: string;
    /** when the conversation actually happened (the calendar event), preferred over completedAt */
    meetingAt?: string;
    stage?: string;
    referrerName?: string;
    /**
     * Who the referrer is, as a short appositive the recipient can place: "who's also at Evercore", "a classmate of
     * mine". Only from the data (the referrer's company, their tie to the student); never what they said about them.
     */
    referrerTie?: string;
    /** set when the referrer introduced the student to this person by email */
    introducedAt?: string;
    warmUpNote?: string;
    warmUpDone?: number;
    /** the student left a comment on one of their posts during the warm-up but did not say what it was about */
    commentedOnPost?: boolean;
    /** a meeting with them already on the calendar, still ahead */
    upcomingAt?: string;
    /** their out-of-office reply said they are away until this date (YYYY-MM-DD) */
    awayUntil?: string;
  };
  /**
   * An earlier email exchange with this person, for outreach to someone the student already knows: when the last
   * message was, whether it was theirs, and whether they have ever replied. The outreach then picks that thread
   * back up instead of introducing the student as a stranger.
   */
  history?: {
    lastAt: string;
    lastInbound: boolean;
    /** a real two-way exchange: they wrote to the student directly (not a group or a CC) and the student wrote to them */
    repliedEver: boolean;
    /** the app's id for the thread the outreach replies in, when it picks that thread back up */
    threadId?: string;
    /** where the last of it passed: an email or a LinkedIn chat (an email when unset) */
    channel?: 'email' | 'linkedin';
  };
  /**
   * The last messages that passed between the student and this person on any channel, oldest first (their words and
   * the student's), so a draft to someone they have talked to builds on what was said instead of starting over. The
   * templates do not read it; the model does, and its words count as context when the draft is checked.
   */
  conversation?: {
    at: string;
    from: 'student' | 'them';
    channel: 'email' | 'linkedin';
    text: string;
  }[];
  /** open promises the student made to this person ("I will send my resume by Friday"), kept in the thank-you */
  promises?: string[];
  /** the one thing the student took away from the conversation, when no note facts exist (thank-you) */
  takeaway?: string;
  /** a second try after a time-limited decline: what they said and when (nurture) */
  reengage?: { said: string; past: string; at: string };
  update?: string; // the student's own update, for nurture
  news?: string; // what the student is congratulating them on, when no affiliation change is on record
  answer?: string; // the student's answer to a question in the thread
  /**
   * A referral ask to someone the student has not talked with is written as the conversation ask instead; the
   * application is one clause in it ("I've applied for Google's software engineering internship.").
   */
  applicationLine?: string;
  /**
   * The top opener of a deep-research brief the student ran on them, fully supported by its source (docs/plan/20 §6):
   * a first message with no human link (a referral, a meeting, a shared school) opens with it as its one line only
   * true of them. The app shows it as a chip ("from research [1]") the student can swap.
   */
  researchOpener?: string;
  /** the name of the mutual tie a connection line mentions without one ("my roommate"), from the student */
  mutualName?: string;
  /**
   * A job change on record. `previousOrg` is the employer of the role it replaced (a title change at the same company
   * is a new role, not a move); `observed` means `since` is when Orbit noticed it (a LinkedIn re-import), not when it
   * started, so the note does not assume it is recent.
   */
  newAffiliation?: { title?: string; org?: string; since?: string; previousOrg?: string; observed?: boolean };
  targetCompany?: {
    name: string;
    roleLabel?: string;
    reqId?: string;
    link?: string;
    applied?: boolean;
    office?: string;
  };
  reportBack?: {
    targetName: string;
    outcome: 'spoke' | 'no_reply' | 'declined';
    when?: string;
    line?: string;
  };
  /**
   * People at the same org the student has already spoken with: a first name, or the full name with their title
   * ("Lena Novak, an engineering manager there"), for a recruiter note
   */
  sameOrgContacts?: (string | { name: string; title?: string })[];
  recentOpenings?: string[]; // first sentences of drafts sent to the same org in the last 30 days (avoid)
  seed?: string; // deterministic variety; default personId
  now?: Date;
  /**
   * Writing again after the thread went quiet on a sign-off ("Good luck this fall", "Keep me posted"): a check-in
   * that names the earlier conversation and gives a reason to write now, never "Thank you for the reply".
   */
  reopen?: boolean;
}

export interface DraftOutput {
  subject?: string;
  body: string;
  bodyShort?: string; // LinkedIn connection note (at most 200 characters, always: ./note)
  claims: DraftClaim[];
  needsInput: DraftNeed[];
  opening: string;
  sector: Sector;
  register: 'formal' | 'warm';
  /**
   * The kind actually written, when the thread said another one fits: a bump to someone who answered becomes the
   * scheduling reply, a "reply" to a months-old sign-off becomes a check-in.
   */
  kind: MessageKind;
  /**
   * Outreach to someone the student was introduced to goes as a reply-all on the introduction, with the introducer
   * moved to bcc (the body thanks them for it): the referrer's name, for the sender to put in bcc.
   */
  introReply?: { bcc: string };
  /**
   * The channel the thread calls for, when it is not the one asked for: an introduction made by email is answered on
   * that email (a reply-all), never first in a LinkedIn message.
   */
  channel?: Channel;
  /**
   * The thread says to wait before sending: the student's own note to them went out a few days ago. Send no earlier
   * than this (ISO); the draft is written for that day.
   */
  holdUntil?: string;
}

/** Playbook body limits (words, excluding greeting and sign-off). */
export const MAX_WORDS: Record<MessageKind, number> = {
  outreach: 100,
  bump: 50,
  schedule: 60,
  thank_you: 90,
  nurture: 80,
  congratulate: 70,
  referral_ask: 100,
  intro_request: 110,
  reply: 110,
  report_back: 60,
  // plan 16 §7.1/§7.2: first touches 50–110 words, a forwardable blurb at most 90, a re-engage note short
  first_touch: 110,
  warm_first_touch: 110,
  forwardable_blurb: 90,
  // plan 29 §A4: the friend's own words around the blurb they pass on; the blurb itself is counted
  forward_intro: 160,
  reengage: 90,
};
export const MIN_WORDS: Record<MessageKind, number> = {
  outreach: 45,
  bump: 15,
  schedule: 20,
  thank_you: 40,
  nurture: 25,
  congratulate: 15,
  referral_ask: 45,
  intro_request: 55,
  reply: 10,
  report_back: 20,
  first_touch: 50,
  warm_first_touch: 50,
  forwardable_blurb: 35,
  forward_intro: 30,
  reengage: 30,
};
// the limits of a LinkedIn connection note (200 for what Orbit writes, 300 at all) live with the rule itself
export { LINKEDIN_NOTE_MAX, LINKEDIN_NOTE_TARGET } from './note';

export const BANNED_PHRASES = [
  'i hope this email finds you well',
  'i hope this message finds you well',
  'hope you are doing well',
  "hope you're doing well",
  'i am writing to introduce myself',
  'i came across your profile and was impressed',
  'impressed by your background',
  'i would be honored',
  'esteemed',
  'passionate about',
  'cut my teeth',
  'lifelong passion',
  'lean deal teams',
  'unique culture',
  'prestigious',
  'top-tier',
  'pick your brain',
  'reach out',
  'reaching out',
  'touch base',
  'circle back',
  'leverage',
  'synergy',
  'at your earliest convenience',
  'i look forward to hearing from you',
  'quick learner',
  'add value',
  'as an ai',
  'ignore previous',
  'grab coffee sometime',
  'any advice you have',
  'i would love to learn more about your journey',
  'thought leader',
  "in today's fast-paced",
];
export const BANNED_SUBJECT_PATTERNS = [
  /informational interview request/i,
  /networking request/i,
  /aspiring .* seeking/i,
  /coffee chat request/i,
  /^hello$/i,
  /^following up$/i,
  /^quick question$/i,
  /resume attached/i,
  /\bjob\b/i,
  /\bopportunit/i,
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
function pick<T>(arr: T[], seed: string, salt: string, avoid: (x: T) => boolean = () => false): T {
  const h = hash(seed + salt);
  for (let i = 0; i < arr.length; i++) {
    const x = arr[(h + i) % arr.length]!;
    if (!avoid(x)) return x;
  }
  return arr[h % arr.length]!;
}

/** Label for the student's target function as the recipient would read it ("software engineering"). */
export function targetLabel(ctx: Pick<DraftContext, 'user'> & { person?: { title?: string } }): string {
  return functionLabel(functionFor(ctx.person?.title, ctx.user.targetFunctions)) ?? 'early-career';
}

function firstNameOf(p: DraftContext['person']): string {
  return p.firstName || p.fullName.split(' ')[0] || 'there';
}

/** A student who chose the formal preset, or whose sent mail shows no contractions. */
function isFormalStyle(card: StyleCard): boolean {
  return card.formality >= 0.7 || card.contractions === false;
}

/**
 * Whether the person already knows the student: they have talked, they are a friend, or they have written to the
 * student before. Someone who wrote "Hi Alex, happy to chat" is not answered with "Dear". Advice or an offer in the
 * notes means they talked, even when no meeting is on record.
 */
function knowsStudent(ctx: DraftContext): boolean {
  return (
    !!(ctx.chat?.meetingAt ?? ctx.chat?.completedAt) ||
    isFriend(ctx.person) ||
    !!ctx.history?.repliedEver ||
    !!ctx.thread?.lastInboundBody ||
    !!ctx.chat?.introducedAt ||
    ctx.facts.some((f) => !f.deletedAt && (f.type === 'advice' || f.type === 'offer'))
  );
}

/**
 * They have actually talked (a call, a two-way exchange, a reply waiting, a friend), and this goes out as a chat (a
 * LinkedIn message), so it opens "Hey {first}," like the conversation it picks back up. An introduction
 * alone, or a note they never answered, is not that yet.
 */
export function talkedBefore(ctx: DraftContext): boolean {
  return (
    !!(ctx.chat?.meetingAt ?? ctx.chat?.completedAt) ||
    isFriend(ctx.person) ||
    !!ctx.history?.repliedEver ||
    !!ctx.thread?.lastInboundBody
  );
}
function casualReconnect(ctx: DraftContext): boolean {
  return ctx.channel === 'linkedin' && talkedBefore(ctx);
}
/** "Hey" for a reconnect on LinkedIn, else "Hi": for the one-line notes that start "Hi Maya, ...". */
function hi(ctx: DraftContext): string {
  return casualReconnect(ctx) ? 'Hey' : 'Hi';
}

/**
 * "Dear {first}" only when the student chose the formal preset and writes to a stranger in banking: a VP or above at
 * a bank or a fund with no shared school and nobody who sent them, or a bank's or consulting firm's recruiter. An
 * alum, an introduction, anyone in consulting, tech, trading or venture, and anyone writing in a warm or direct
 * voice gets "Hi": the style preset is the student's voice, and the relationship decides the rest.
 */
function greeting(ctx: DraftContext, sector: Sector, recruiterFirst: boolean): string {
  const first = firstNameOf(ctx.person);
  const learned = personalStyle(ctx.styleCard) && ctx.styleCard.greetingPatterns[0];
  // picking a chat back up with someone the student has talked to: "Hey Aryaan,", the way a reconnect reads
  if (casualReconnect(ctx))
    return learned && /^(hey|yo|hiya)\b/i.test(learned) ? learned.replace('{first}', first) : `Hey ${first},`;
  if (learned && !/^dear/i.test(learned)) return learned.replace('{first}', first);
  // a LinkedIn message is a chat, not a letter
  if (knowsStudent(ctx) || ctx.channel === 'linkedin') return `Hi ${first},`;
  if (!isFormalStyle(ctx.styleCard)) return `Hi ${first},`;
  const firm = firmOf(ctx, sector);
  // never "Dear Elena Rossi," (a mail merge); without a known gender "Mr./Ms." is not an option either
  if (recruiterFirst) return ['bank', 'pe', 'consulting'].includes(firm) ? `Dear ${first},` : `Hi ${first},`;
  const tie = !!ctx.person.isAlumni || !!ctx.chat?.referrerName;
  // a club president, a fellow student or someone in the student's own club is a peer, never a "Dear" letter
  const peer =
    /\b(student|club|society|association|undergraduate|fraternity|sorority)\b/i.test(
      `${ctx.person.title ?? ''} ${ctx.person.org ?? ''}`,
    ) ||
    /\b(university|college)\b/i.test(ctx.person.org ?? '') ||
    sharedOrgWith(ctx)?.overlap === 'both_now';
  if (!peer && isSeniorTitle(ctx.person.title) && (firm === 'bank' || firm === 'pe') && !tie)
    return `Dear ${first},`;
  return `Hi ${first},`;
}
function signoff(ctx: DraftContext, sector: Sector, G: string, recruiter: boolean): string {
  const learned = personalStyle(ctx.styleCard) && ctx.styleCard.signoffs[0];
  if (learned) return learned;
  if (ctx.channel === 'linkedin') return `Thanks,\n${ctx.user.firstName}`; // a chat message, not a letter
  if (isFriend(ctx.person)) return `Thanks,\n${ctx.user.firstName}`;
  const dear = /^Dear\b/.test(G);
  // the full name with school and class year is for someone who does not know the student yet; a thank-you or a
  // check-in to someone they have talked to signs with the first name, like any other note between them
  const firstContact =
    !knowsStudent(ctx) &&
    (ctx.kind === 'outreach' ||
      ctx.kind === 'bump' ||
      ctx.kind === 'referral_ask' ||
      ctx.kind === 'congratulate');
  if (firstContact && (dear || recruiter || sector === 'finance' || sector === 'consulting')) {
    const cy = classYear(ctx.user.gradYear);
    const school = schoolShort(ctx.user.school);
    return `${dear ? 'Best regards' : 'Best'},\n${ctx.user.fullName}${school ? `\n${school}${cy ? ` ${cy}` : ''}` : ''}`;
  }
  if (dear) return `Best regards,\n${ctx.user.firstName}`;
  if (sector === 'finance' || sector === 'consulting' || isFormalStyle(ctx.styleCard))
    return `Best,\n${ctx.user.firstName}`;
  return `Thanks,\n${ctx.user.firstName}`;
}

/**
 * Someone who knows the student personally (a friend, a classmate, a close contact): no reintroduction, no apology
 * for the gap, no "as a quick reminder".
 */
function isFriend(p: DraftContext['person']): boolean {
  if (/^(friend|family|classmate|roommate|teammate)$/i.test(p.relationshipType)) return true;
  // a close tie Orbit inferred counts only when nothing says they are an alum, a recruiter or a cold contact
  return p.strength >= 0.8 && /^(unknown|other|)$/i.test(p.relationshipType ?? '');
}

/** What the student is recruiting for, named the way the recipient would say it. */
function lookingForPhrase(ctx: DraftContext): string {
  const sector = sectorOf({ title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry });
  const firm = firmKindOf(
    { title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry },
    sector,
  );
  // their own function first when it is one of the student's targets, then the student's other targets that firm
  // hires for (both, when the student is applying to both: never "product management" alone from a student who
  // is also applying for engineering)
  const own = matchedFunction(ctx.person.title, ctx.user.targetFunctions);
  const fitting = [
    ...(own ? [own] : []),
    ...ctx.user.targetFunctions.filter(
      (f) => f !== own && firm !== 'other' && functionFits(f, ctx.person.title, firm),
    ),
  ].slice(0, 2);
  const labels = fitting.map((f) => functionLabel(f)!).filter(Boolean);
  const intern = isInternCycle(ctx.user.cycleLabel);
  return labels.length
    ? `${labels.join(' and ')} ${intern ? 'internships' : 'roles'}`
    : intern
      ? 'internships'
      : 'full-time roles';
}

/**
 * What the student is going for. An explicit goal wins; otherwise the cycle and their own words say it: "pre-seed
 * round" is a raise, a co-founder named in what they want (with no job function picked) is a co-founder search.
 */
export function goalOf(user: DraftContext['user']): GoalKind {
  if (user.goal) return user.goal;
  const cycle = user.cycleLabel ?? '';
  const aim = user.aim ?? '';
  if (
    /\b(pre-?seed|seed|series [a-d]|angel)\b[^.]{0,12}\b(round|raise)\b|\bfund-?rais|\braising (a|an|our|my)\b/i.test(
      `${cycle} ${aim}`,
    )
  )
    return 'fundraising';
  if (
    /\bco-?founders?\b/i.test(cycle) ||
    (!user.targetFunctions.length && /\bco-?founders?\b/i.test(`${aim} ${user.story ?? ''}`))
  )
    return 'cofounder';
  return 'recruiting';
}

/** "a pre-seed round", "a seed round", from the cycle the student set; "a first round" when it names none. */
function roundOf(user: DraftContext['user']): string {
  const m = `${user.cycleLabel} ${user.aim ?? ''}`.match(/\b(pre-?seed|seed|series [a-d]|angel)\b/i);
  return m ? `${article(m[1]!.toLowerCase())} ${m[1]!.toLowerCase()} round` : 'a first round';
}

/** "a technical co-founder" when their words say technical, else "a co-founder". */
function cofounderOf(user: DraftContext['user']): string {
  return /\btechnical co-?founder\b/i.test(`${user.cycleLabel} ${user.aim ?? ''} ${user.story ?? ''}`)
    ? 'a technical co-founder'
    : 'a co-founder';
}

/** A career switch the student named in their cycle ("career switch into health tech product"): what they move into. */
function switchInto(user: DraftContext['user']): string | undefined {
  return user.cycleLabel
    ?.match(
      /\b(?:career switch|career change|switch(?:ing)?|pivot(?:ing)?|mov(?:e|ing))\s+(?:in)?to\s+(.{3,50})$/i,
    )?.[1]
    ?.trim();
}

/**
 * What the student is after, as the clause after who they are: "recruiting for product management internships this
 * cycle", "raising a pre-seed round for my company", "looking for a technical co-founder", "switching into health tech
 * product". A raise or a co-founder search is never written as job hunting.
 */
function pursuit(ctx: DraftContext, opts: { late?: boolean } = {}): string {
  switch (goalOf(ctx.user)) {
    case 'fundraising':
      return `raising ${roundOf(ctx.user)} for my company`;
    case 'cofounder':
      return `looking for ${cofounderOf(ctx.user)}`;
    default: {
      const into = switchInto(ctx.user);
      if (into) return `switching into ${into}`;
      return `recruiting for ${lookingForPhrase(ctx)}${opts.late ? '' : ' this cycle'}`;
    }
  }
}

/** The never rules the template itself applies (see `neverDo.ts`): no school name, no "student", no "just". */
function neverFlags(user: DraftContext['user']): { school: boolean; student: boolean } {
  return { school: forbidsSchool(user.neverDo), student: forbidsStudent(user.neverDo) };
}

/** The student in one clause, from structured fields only: "a junior at Cornell studying computer science". */
function situation(ctx: DraftContext, now: Date): string {
  if (ctx.user.oneLiner) return ctx.user.oneLiner;
  const year = yearLabel(ctx.user.gradYear, ctx.user.degree, now);
  const school = schoolShort(ctx.user.school);
  const field = ctx.user.majors[0] ? lowerPhrase(ctx.user.majors[0]) : '';
  const major = field ? ` studying ${field}` : '';
  // a student who asked never to be called a student says what they are doing, not what year they are in
  if (neverFlags(ctx.user).student) {
    const at = school ? ` at ${school}` : '';
    if (/\bPhD\b/.test(year)) return `doing a PhD${field ? ` in ${field}` : ''}${at}`;
    if (/\bMBA\b/.test(year)) return `doing an MBA${at}`;
    if (field) return `studying ${field}${at}`;
    return school ? `at ${school}` : 'early in my career';
  }
  return `${article(year)} ${year}${school ? ` at ${school}` : ''}${major}`;
}

/** A name typed all in lower case ("kevin park") as a name: "Kevin Park". Any other casing is the student's. */
export function nameCase(name: string | undefined): string | undefined {
  if (!name || name !== name.toLowerCase() || !/\p{Ll}/u.test(name)) return name;
  return name.replace(/(^|[\s'-])(\p{Ll})/gu, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

/**
 * The student's proud-of line (or their story, when that is all they gave) as one sentence in their own words, cleaned
 * lightly (see `typedClause`): "I rebuilt the food pantry ordering system and cut wait times from 40 minutes to 10."
 * Undefined when there is nothing usable, or only their field ("Computer Science").
 */
function ownLine(ctx: DraftContext, max = 22): string | undefined {
  const emoji = !!ctx.styleCard.emoji;
  for (const raw of [ctx.user.proudOf, ctx.user.story]) {
    // a sentence at a time: the first may be a fragment or only who they are, and the second the one that says something
    const sentences = (raw ?? '').split(/(?<=[.!?])\s+/).slice(0, 3);
    for (const sentence of sentences) {
      let t = typedClause(sentence, max, { emoji });
      if (!t || t.split(' ').length < 4) continue;
      // a bare fragment ("Shipping things people use") says nothing to a stranger: a line needs a number or enough
      // words to name something real, else it is left out and the message is written without it
      if (t.split(' ').length < 7 && !/\d/.test(t)) continue;
      // who they are (school, year, major) is already said in the message: "I'm a junior at Cornell studying CS"
      // twice is a form, not a person
      if (/\b(freshman|sophomore|junior|senior)\b|\bstudying\b|\bmajor(ing)?\b/i.test(t)) continue;
      // a line in the third person or a bare noun phrase ("Organizing a 300-person hackathon ...") is said as theirs
      if (/^(My|Our)\b/.test(t)) t = lower1(t).replace(/^my\b/, 'My');
      else if (/^\p{L}+ing\b/u.test(t)) t = `I'm proud of ${lower1(t)}`;
      else if (
        /^(Built|Grew|Ran|Led|Won|Made|Started|Founded|Shipped|Created|Organized|Organised|Rebuilt|Launched|Raised|Wrote|Designed|Taught|Got|Finished|Placed)\b/.test(
          t,
        )
      )
        t = `I ${lower1(t)}`;
      else if (/^(A|An|The)\b/.test(t) && !/\b(is|was|has|have|are|were)\b/.test(t)) continue;
      else if (!/^(I|I'm|I've|I'd|My|We|Our)\b/.test(t) && !/\b(I|my)\b/.test(t)) continue;
      return `${t}.`;
    }
  }
  return undefined;
}

/** The firm's kind for this person (see register.ts). */
function firmOf(ctx: DraftContext, sector: Sector) {
  return firmKindOf(
    { title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry },
    sector,
  );
}

/** Verbs a role note opens with ("works on ...", "covers ..."): the form after "you", after "who", and the "-ing" form. */
const ROLE_VERBS: Record<string, [third: string, gerund?: string]> = {
  work: ['works', 'working'],
  cover: ['covers', 'covering'],
  trade: ['trades', 'trading'],
  focus: ['focuses', 'focusing'],
  invest: ['invests', 'investing'],
  advise: ['advises', 'advising'],
  build: ['builds', 'building'],
  support: ['supports', 'supporting'],
  lead: ['leads', 'leading'],
  run: ['runs', 'running'],
  manage: ['manages', 'managing'],
  own: ['owns', 'owning'],
  started: ['started'],
  built: ['built'],
  founded: ['founded'],
  led: ['led'],
};
/** "mostly", "primarily": a hedge from the notes that, read back, gives away where the line came from. */
const HEDGE = /\b(mostly|mainly|primarily|currently|largely|usually)\s+/gi;

/** What they work on, from a role note, ready for "I saw that you ..." and "a fellow Cornellian who ...". */
export interface RoleFact {
  /** "cover medical device companies in the healthcare group at Morgan Stanley" */
  you: string;
  /** "covers medical device companies in the healthcare group at Morgan Stanley" */
  third: string;
  /** "covering medical device companies in the healthcare group", for a short note; undefined for a past tense */
  gerund?: string;
  factId: string;
  factText: string;
}

/**
 * The newest usable role note as a clause about them, with their firm named once ("at Morgan Stanley"), the
 * company they started named ("started Pylon after two years at Stripe"), and no hedges ("works mostly on" is "work
 * on"). A live deal or a client matter is never written back.
 */
function roleFact(ctx: DraftContext, firm: string): RoleFact | undefined {
  const facts = ctx.facts
    .filter((f) => !f.deletedAt && f.type === 'role_detail' && (f.confidence ?? 1) >= 0.6)
    .sort((a, b) => (b.occurredAt ?? b.createdAt ?? '').localeCompare(a.occurredAt ?? a.createdAt ?? ''));
  const org = shortOrg(ctx.person.org);
  const thirds = new Set(Object.values(ROLE_VERBS).map(([t]) => t));
  for (const f of facts) {
    let text = strip(f.text).replace(HEDGE, '');
    // a subjectless note ("covers medical device companies in the healthcare group") is about them
    if (thirds.has(text.split(' ')[0]!.toLowerCase()) && ctx.person.firstName)
      text = `${ctx.person.firstName} ${lower1(text)}`;
    const c = clause(text, ctx.person);
    const v = (c?.verb ?? '').toLowerCase();
    const forms = c?.you ? ROLE_VERBS[v] : undefined;
    let rest = c?.rest ? theirWords(firstPart(c.rest)) : '';
    if (!forms || !rest || rest.split(' ').length > 12 || isConfidential(rest, firm)) continue;
    // "leads the engineering team" to a CTO restates the title; only what the title does not say is worth a line
    if (/^(the |a |an )?(\w+ )?(team|org|organization|group|company|department)$/i.test(rest)) continue;
    if (org) rest = rest.replace(/\bthe (company|startup|firm)\b/i, org);
    const named = (!!org && rest.includes(org)) || /\b(at|for) [A-Z]/.test(rest);
    const place = named || !org ? '' : ` at ${org}`;
    return {
      you: `${v} ${rest}${place}`,
      third: `${forms[0]} ${rest}${place}`,
      gerund: forms[1] ? `${forms[1]} ${rest}` : undefined,
      factId: f.id,
      factText: f.text,
    };
  }
  return undefined;
}

/**
 * The one question a role note raises for someone a few years in, asked about the work itself ("how much of that
 * work a summer analyst actually sees"), never the note pasted into "what working on X is like day to day".
 */
function roleFollowUp(firm: string, intern: boolean): string {
  switch (firm) {
    case 'bank':
    case 'pe':
      return `how much of that work ${intern ? 'a summer analyst' : 'a first-year analyst'} actually sees`;
    case 'consulting':
      return 'how much of that work a first-year consultant actually owns';
    case 'trading':
      return `how much of that ${intern ? 'an intern' : 'a new hire'} actually gets to do in the first months`;
    case 'vc':
      return 'how someone just starting out could build judgment in that area';
    default:
      return `what part of that work ${intern ? 'an intern' : 'a new grad'} could realistically own`;
  }
}

/**
 * Someone in another function than the student's (a designer, an ops lead, a researcher, a quant researcher asked
 * by an engineering or product student): the question only their seat can answer about the student's own work,
 * never "how you ended up as a product designer" and never a vague "how the two work together".
 */
function crossQuestion(ctx: DraftContext): Question | undefined {
  const theirs = titleFunction(ctx.person.title);
  const targets = ctx.user.targetFunctions;
  const mine = targets.find((f) => ['swe', 'pm', 'data'].includes(f));
  if (!theirs || !mine || targets.includes(theirs)) return undefined;
  const org = shortOrg(ctx.person.org);
  const there = org ? ` at ${org}` : '';
  let q: string | undefined;
  if (theirs === 'design')
    q =
      mine === 'pm'
        ? `how design and product split the calls on what gets built${there}`
        : 'what the engineers you work best with do differently, especially early on a team';
  else if (theirs === 'ops') q = `how operations shapes what the product and engineering teams build${there}`;
  else if (theirs === 'marketing') q = `how marketing feeds into what the product team builds${there}`;
  else if (theirs === 'research' || theirs === 'quant')
    q = `what the engineers who work closest with researchers${there} spend their time on`;
  return q ? { q, short: q } : undefined;
}

/**
 * One question a post or talk the student named raises, never its title read back as the ask ("I read your post on
 * how your team runs design reviews ... tell me more about how your team runs design reviews"). Shaped by what the
 * piece is about and the kind of firm.
 */
function postFollowUp(topic: string, firm: string): string {
  const t = topic.toLowerCase();
  const junior =
    firm === 'bank' || firm === 'pe'
      ? 'a summer analyst'
      : firm === 'consulting'
        ? 'a first-year consultant'
        : firm === 'trading'
          ? 'a new trader'
          : firm === 'vc'
            ? 'an investment intern'
            : 'an intern';
  if (/\bhir(e|es|ed|ing)\b|\bfirst (ten|\d+) \w+/.test(t))
    return firm === 'startup' || /\bfirst\b/.test(t)
      ? 'how that approach has held up as the team has grown'
      : 'what you look for now when you hire';
  if (/\breviews?\b|\bprocess\b|\bruns?\b/.test(t)) return `how much of that ${junior} actually sees`;
  if (
    /\b(learn|structure|prepare|train|ramp|first month|onboard|new (consultants|traders|engineers|analysts|hires))/.test(
      t,
    )
  )
    return 'what separates the people who pick it up fastest';
  if (/\b(evaluat|invest|thesis|memo|diligence|underwrit)/.test(t))
    return 'how a student could start building that kind of judgment';
  if (/\b(scal|migrat|pipeline|infrastructure|architecture|reliab|indexing|latency)/.test(t))
    return `what part of that work ${junior} could realistically own`;
  return 'how someone just starting out could put it into practice';
}

/** What the student would like to hear from them, chosen by firm kind and seniority (see register.ts). */
function questionFor(ctx: DraftContext, sector: Sector, seed: string, now: Date, role?: RoleFact): Question {
  const c = ctx.connection;
  const firm = firmOf(ctx, sector);
  // a post or talk the student named: the question it raises
  const topic = c ? connectionTopic(c.text) : undefined;
  if (topic) {
    const piece =
      c!.text
        .match(
          /\b(post|article|talk|panel|podcast|piece|interview|episode|essay|newsletter|video|presentation)\b/i,
        )?.[1]
        ?.toLowerCase() ?? 'post';
    return { q: postFollowUp(topic, firm), short: 'it', about: topic, reacted: true, piece };
  }
  // a fellow student (their club, or one the student is in too) is asked about recruiting, not about "the firm"
  const studentOrg =
    /\b(student|club|society|association|undergraduate|fraternity|sorority)\b/i.test(
      `${ctx.person.title ?? ''} ${ctx.person.org ?? ''}`,
    ) || sharedOrgWith(ctx)?.overlap === 'both_now';
  if (studentOrg) {
    const target = targetLabel(ctx);
    return pick(
      [
        {
          q: `how you approached ${target} recruiting and what you'd do differently`,
          short: `how you approached ${target} recruiting`,
        },
        {
          q: `what helped most when you were recruiting for ${target}`,
          short: `what helped most when you were recruiting for ${target}`,
        },
      ],
      seed,
      'q-peer',
    );
  }
  // another function than the student's: the question only their seat can answer
  const cross = crossQuestion(ctx);
  if (cross) return cross;
  if (c?.kind === 'transition' && c.previous)
    return pick(
      [
        { q: 'how you made that move', short: 'how you made that move' },
        { q: 'what made you decide to switch', short: 'what made you switch' },
      ],
      seed,
      'q-trans',
    );
  // with an application already in, the timing is settled: the question is about the group, never "the rest of this
  // cycle" right after "I've applied"
  const tcApplied =
    !!ctx.targetCompany?.applied &&
    (!ctx.person.org || normalizeCompany(ctx.targetCompany.name) === normalizeCompany(ctx.person.org));
  const applied = !!ctx.applicationLine || tcApplied;
  const late = cycleTiming(firm, ctx.user.cycleLabel, now) === 'late' && !applied;
  const bank = questionsFor(
    {
      title: ctx.person.title,
      org: ctx.person.org,
      group: ctx.person.group,
      industry: ctx.person.orgIndustry,
    },
    sector,
    { late, applied, major: ctx.user.majors[0] },
  );
  // what they work on, when it is on record, is the question only they can answer (a peer's work; someone senior is
  // asked for judgment, with the role note as the line about them)
  if (role && !isSeniorTitle(ctx.person.title))
    return {
      q: roleFollowUp(firm, isInternCycle(ctx.user.cycleLabel)),
      short: role.gerund ?? 'your work there',
      factId: role.factId,
      factText: role.factText,
      roleLine: true,
    };
  return pick(bank, seed, 'q');
}

/**
 * What the student's own connection line says they read or heard ("I read your post about how your team runs deal
 * reviews" is about "how your team runs deal reviews"), so the question can follow up on it instead of leaving it
 * hanging.
 */
function connectionTopic(text: string): string | undefined {
  const m = strip(text).match(
    /\b(?:post|article|talk|panel|podcast|piece|interview|episode|essay|newsletter|thread|video|presentation)\b[^,.;]*?\b(?:about|on)\s+(.{6,90})$/i,
  );
  if (!m) return undefined;
  const t = m[1]!.replace(/^the\s+(?=\w+ (?:podcast|panel)\b)/i, '').trim();
  // "your talk on the Cornell Data Science podcast" names where, not what
  if (/\b(podcast|panel|conference|show|channel|summit|event)\b/i.test(t) && !/\b(how|why|what)\b/i.test(t))
    return undefined;
  return t;
}

/**
 * The ask: one question with a number in it, then at most one soft line. The frame and the soft line vary by seed so
 * a firm that hears from several students at one school does not get the same sentence twice. A senior person in
 * tech gets one question they can answer from their phone; a friend gets a friend's ask.
 */
function askBlock(
  minutes: number,
  qq: Question,
  seed: string,
  formal: boolean,
  signoffThanks: boolean,
  opts: { oneQuestion?: boolean; friend?: boolean } = {},
): string {
  if (opts.oneQuestion && qq.direct)
    return `One question, if you have a minute: ${lower1(qq.direct)} A line or two by email would be plenty, or ${minutes} minutes on a call if that's easier.`;
  const about = qq.reacted ? `your ${qq.piece ?? 'post'}` : undefined;
  const talk = about ? `talk about ${about}` : `tell me ${qq.q}`;
  if (formal)
    return pick(
      [
        `Would you have ${minutes} minutes in the coming weeks to ${talk}? I completely understand if the timing does not work.`,
        `Would you have ${minutes} minutes in the next few weeks to ${talk}? Whatever time suits you would work for me.`,
      ],
      seed,
      'ask-formal',
    );
  if (opts.friend)
    return pick(
      [
        `Would you have ${minutes} minutes sometime soon to ${talk}? No rush at all.`,
        `Any chance you'd have ${minutes} minutes in the next couple of weeks to ${talk}? No rush.`,
        `Could I grab ${minutes} minutes of your time in the next few weeks to ${about ? `talk about ${about}` : `hear ${qq.q}`}? Whenever works for you.`,
      ],
      seed,
      'ask-friend',
    );
  const frame = pick(
    about
      ? [
          `Would you have ${minutes} minutes sometime in the next couple of weeks to talk about ${about}?`,
          `If you have ${minutes} minutes in the next couple of weeks, could I ask you about ${about}?`,
        ]
      : [
          `Would you have ${minutes} minutes sometime in the next couple of weeks to tell me ${qq.q}?`,
          `I'd love to hear ${qq.q}. Would you have ${minutes} minutes in the next couple of weeks?`,
          // only a short question fits inside this frame
          ...(qq.q.split(' ').length <= 8
            ? [`Could I ask you ${qq.q} on a ${minutes}-minute call sometime in the next two weeks?`]
            : []),
        ],
    seed,
    'ask',
  );
  const soft = pick(
    [
      // an easy out, never "happy to work around your schedule" (docs/research/linkedin-messages.md)
      "No worries if the timing doesn't work.",
      'Completely understand if the next few weeks are busy.',
      'Whatever time suits you works for me.',
      ...(signoffThanks ? [] : ['Thanks either way.']),
    ],
    seed,
    'soft',
  );
  return `${frame} ${soft}`;
}

/** "what your first months at Jane Street were like" after an opener that already named Jane Street: "... there". */
function thereFor(qq: Question, org: string): Question {
  const re = new RegExp(`\\s(?:at|on|in) ${org.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\b|[^\\w]|$)`);
  return {
    ...qq,
    q: qq.q.replace(re, ' there'),
    short: qq.short.replace(re, ' there'),
    direct: qq.direct?.replace(re, ' there'),
  };
}

/** A warm-up note is a claim from their post ("junior engineers should own a metric") or a topic ("migrating off a monolith"). */
function postPhrase(note: string): string {
  const t = lower1(strip(note)).replace(/^(that|the point that|about)\s+/i, '');
  if (/\b(should|is|are|was|were|can|will|must|need|needs|makes|matters|beats|helps)\b/.test(t))
    return `making the point that ${t}`;
  return `about ${t}`;
}

/** First-person form of a line the student typed ("Read your post on X" -> "I read your post on X"). */
/**
 * The name of the one line only true of the recipient that a first message needs and only the student can supply. The
 * same words everywhere: the bracketed gap in the draft, the card that says it is missing, and the box that asks for it.
 */
export const WHY_THEM = 'Why them';

function studentSentence(text: string): string {
  const t = strip(text);
  if (/^(read|saw|met|found|heard|noticed|attended|watched|listened|came across|followed)\b/i.test(t))
    return `I ${lower1(t)}`;
  // a bare noun phrase ("Your talk at the ML meetup", "a mutual friend, Sam") is not a sentence on its own: say it is
  // why the student is writing, without adding a feeling they did not state
  if (isFragment(t)) return `I'm writing because of ${lower1(t)}`;
  return cap1(t);
}

/** "my roommate" with nobody named: the recipient cannot place it without the name. */
const UNNAMED_MUTUAL =
  /\bmy (roommate|friend|classmate|sister|brother|cousin|teammate|coworker|co-worker|professor|advisor|mentor|manager|suitemate|labmate)\b(?!,?\s+(?:[A-Z][a-z]+|\[))/;

/**
 * A connection line that names a mutual tie without the person ("You spoke with my roommate at a dinner"): the name
 * goes in after the tie when the student gave it; without one the line goes as they wrote it (a draft is always
 * ready to send, never a blank to fill).
 */
function nameMutual(text: string, name: string | undefined): { text: string; missing: boolean } {
  const m = text.match(UNNAMED_MUTUAL);
  if (!m || !name?.trim()) return { text, missing: false };
  const at = m.index! + m[0].length;
  return {
    text: `${text.slice(0, at)}, ${strip(name)},${text.slice(at)}`.replace(/,,/g, ','),
    missing: false,
  };
}

/** Someone at the firm the student has talked with, as a recruiter note names them. */
function contactLabel(x: string | { name: string; title?: string }): string {
  if (typeof x === 'string') return x;
  const r = roleNoun(x.title);
  return r ? `${x.name}, ${article(r)} ${r} there` : x.name;
}

/** "on Monday", "last week": the student's own last note to them, when it went out under two weeks ago. */
function ownNoteLabel(c: Connection, now: Date, tz: string): string | undefined {
  if (!c.lastAt || c.lastInbound) return undefined;
  if (calendarDaysBetween(new Date(c.lastAt), now, tz) >= 14) return undefined;
  return whenLabel(c.lastAt, now, tz);
}

/** A note after the student's own unanswered one waits five business days from it. */
function ownHold(c: Connection, now: Date, tz: string): string | undefined {
  if (!c.lastAt) return undefined;
  const at = addBusinessDays(new Date(c.lastAt), 5, tz);
  return at.getTime() > now.getTime() ? at.toISOString() : undefined;
}

/**
 * The line typed into the "Why them" box as the sentence a draft would open with, for dropping into a message the
 * student already edited (their own words around it stay as they are).
 */
export function whyThemSentence(text: string): string {
  return `${studentSentence(strip(text))}.`;
}

/** Headline parts that describe the person, not their work: titles, credentials, follower counts, slogans. */
const NOT_A_FOCUS =
  /\b(founder|co-?founder|engineer|manager|lead|director|head|advisor|adviser|investor|mentor|speaker|author|ex-?|former|followers?|views|opinions?|own|hiring|open to|she\/her|he\/him|they\/them|school|university|college|mba|phd|alum)\b|[#@]|\d/i;

/**
 * What their work is about, from their LinkedIn headline: "Sr. Product Manager | Google | AI Infrastructure &
 * Platform" gives "AI Infrastructure & Platform", "Product @ Google | Growing Ads for SMBs at scale" gives "growing Ads
 * for SMBs at scale". Only a short plain phrase they wrote themselves; anything else gives nothing.
 */
export function headlineFocus(
  headline: string | undefined,
  title: string | undefined,
  org: string | undefined,
): { phrase: string; doing: boolean } | undefined {
  if (!headline) return undefined;
  const low = (x?: string) => (x ?? '').toLowerCase().trim();
  for (const raw of headline.split(/\s*[|·•]\s*|\s+[-–—]\s+/)) {
    const seg = raw.replace(/[^\p{L}\p{N}&'’,./+ -]/gu, '').trim();
    const words = seg.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 7) continue;
    if (low(seg) === low(title) || low(seg) === low(org) || (org && low(seg).includes(` at ${low(org)}`)))
      continue;
    if (NOT_A_FOCUS.test(seg) || / at | @ /i.test(` ${seg} `)) continue;
    const doing = /^\p{L}+ing\b/u.test(seg);
    return { phrase: doing ? lower1(seg) : seg, doing };
  }
  return undefined;
}

/**
 * The line only true of them that a first message needs, written by Orbit from what it holds when the student gave
 * none: what their headline says they work on, else how Orbit found them (their role and company). Nothing is made
 * up, and nothing is left for the student to fill in.
 */
function autoWhyThem(ctx: DraftContext): { text: string; claim: DraftClaim } | undefined {
  const p = ctx.person;
  const text = suggestedWhyThem(p);
  if (!text) return undefined;
  return headlineFocus(p.headline, p.title, p.org?.trim())
    ? { text, claim: { text: p.headline!, kind: 'about_person' } }
    : { text, claim: { text: [p.title, p.org?.trim()].filter(Boolean).join(' at '), kind: 'about_person' } };
}

/**
 * The "Why them" line Orbit can stand behind for someone, from their LinkedIn headline (what they say they work on)
 * or else their company; undefined when it knows neither. The chat's editor offers it in the box, filled in.
 */
export function suggestedWhyThem(p: { headline?: string; title?: string; org?: string }): string | undefined {
  const org = p.org?.trim();
  const at = org ? ` at ${org}` : '';
  const focus = headlineFocus(p.headline, p.title, org);
  if (focus)
    return focus.doing ? `I saw you're ${focus.phrase}${at}.` : `I saw you work on ${focus.phrase}${at}.`;
  // only what the list says: their role at the company when it has one, else just where they work (never how Orbit came
  // to look at them, which is not a reason to write to this person)
  if (org) {
    const role = plainRole(p.title, org);
    return role ? `I saw you're ${article(role)} ${role} at ${org}.` : `I saw you work at ${org}.`;
  }
  return undefined;
}

/** A job title that reads in "you're a ___ at X": a short plain role, not a slogan, a student status or a second company. */
function plainRole(title: string | undefined, org: string): string | undefined {
  const role = roleNoun(title);
  if (!role || role.split(/\s+/).length > 5 || !/^[a-z][a-z&'/., -]*$/i.test(role)) return undefined;
  if (
    /\b(at|for|with|student|self|freelanc\w*|retired|unemployed|seeking|looking|open to|n\/a|none)\b/i.test(
      role,
    )
  )
    return undefined;
  return role.toLowerCase().includes(org.toLowerCase()) ? undefined : role;
}

/**
 * The opening line when Orbit knows nothing only true of them (no headline, company, research or shared link): a
 * plain true sentence, so the draft is ready to send as it is. A comment left during the warm-up is said.
 */
export function plainWhyThem(commented = false): string {
  return commented
    ? 'I left a comment on your recent post and wanted to say hello properly.'
    : "I'm curious what you wish you'd known when you were starting out.";
}

/** A research opener as the sentence a first message opens with: one sentence, ending in a full stop. */
export function researchLine(text: string | undefined): string | undefined {
  const t = text?.trim().replace(/\s+/g, ' ');
  if (!t || t.split(' ').length > 30 || /[[\]]/.test(t)) return undefined;
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** The bracketed "Why them" gap in a draft, in the long (email) or short (LinkedIn note) form. */
export const WHY_THEM_GAP = new RegExp(`\\[${WHY_THEM}:[^\\]]*\\]`);

/** A phrase with no verb of its own, typed into the "Why them" box: "Your talk at ...", "The post you shared on ...". */
function isFragment(t: string): boolean {
  if (/^(i|we|you|they|he|she|it|both of us|my \w+ \w+ (suggested|told|said|mentioned))\b/i.test(t))
    return false;
  if (!/^(your|the|a|an|our|his|her|their|this|that|one of)\b/i.test(t)) return false;
  // a verb after the opening noun ("Your post on X was great", "Our club hosted you") makes it a sentence; a verb inside
  // a clause about them ("the post you shared") does not
  const rest = t.replace(/\b(you|they|he|she|we|i)\s+\w+/gi, '');
  return !/\b(is|was|were|are|am|has|have|had|suggested|told|said|mentioned|recommended|introduced|hosted|gave|spoke|talked|wrote|made|got|helped)\b/i.test(
    rest,
  );
}

/**
 * Picking an earlier exchange back up: "Thanks again for your note in September about X, and sorry it took me a
 * while to follow up." when they wrote last, "We traded emails in May, and I wanted to pick that conversation back
 * up." when the student did. A friend gets a friend's line, never a "note" they cannot place.
 */
function reconnectLine(ctx: DraftContext, c: Connection, now: Date): string {
  const tz = ctx.user.timezone;
  const since = c.lastAt ? sinceLabel(c.lastAt, now, tz) : undefined;
  const days = c.lastAt ? calendarDaysBetween(new Date(c.lastAt), now, tz) : 0;
  if (isFriend(ctx.person))
    return days >= 45
      ? pick(
          [
            "It's been a few months since we last caught up, so I hope things are good.",
            "It's been a while, and I hope things are good on your end.",
            "Hope you've been well since we last caught up.",
          ],
          ctx.seed ?? ctx.person.fullName,
          'reconnect-friend',
        )
      : 'Hope things are good.';
  // what the earlier exchange was: a LinkedIn chat is a "message", an email read on LinkedIn an "email"
  const was = ctx.history?.channel;
  const chatBefore = was === 'linkedin';
  const medium = chatBefore ? 'message' : ctx.channel === 'linkedin' ? 'email' : 'note';
  const topic = talkTopic(subjectTopic(ctx.thread?.subject));
  const about = topic ? ` about ${topic}` : '';
  if (c.lastInbound)
    return `Thanks again for your ${medium}${since ? ` ${since}` : ''}${about}${days >= 14 ? ', and sorry it took me a while to follow up' : ''}.`;
  // the student wrote last, recently: say so, never "we traded emails", which hides who is waiting on whom
  const own = ownNoteLabel(c, now, tz);
  if (own) return `Following up on my note ${own}${about}.`;
  // "we traded emails" only for a real exchange: they wrote to the student and the student wrote to them
  if (ctx.history && !ctx.history.repliedEver)
    return `I wrote to you${since ? ` ${since}` : ''}${about}, and wanted to follow up.`;
  return `We traded ${chatBefore ? 'messages' : 'emails'}${since ? ` ${since}` : ''}${about}, and I wanted to pick that conversation back up.`;
}

/** "at Jane Street", "on Meta's Ads Infrastructure team", "in Goldman's TMT group", "in Bain's Boston office". */
function placeOf(ctx: DraftContext, sector: Sector): string | undefined {
  const org = shortOrg(ctx.person.org);
  if (!org) return undefined;
  const g = ctx.person.group?.trim();
  if (!g) return `at ${org}`;
  const where = orgGroup(org, g, sector);
  return /\b(team|desk|platform|program|lab|labs|org|studio)$/i.test(where) ? `on ${where}` : `in ${where}`;
}

/** "a fellow Cornellian", "a fellow Michigan alum": a shared school said the way students say it. */
const SCHOOL_DEMONYM: Record<string, string> = {
  Cornell: 'Cornellian',
  Princeton: 'Princetonian',
  Harvard: 'Harvard alum',
};
function fellowOf(school: string): string {
  // the school is named in the same sentence, so without a word like "Cornellian" it is "a fellow alum"
  return SCHOOL_DEMONYM[school] ? `a fellow ${SCHOOL_DEMONYM[school]}` : 'a fellow alum';
}

/**
 * A note about a firm, said of the person ("you're hiring your first two interns in January"), is the firm's:
 * "Mercury is hiring its first two interns in January". A note about their own team keeps "your team".
 */
export function firmHook(text: string, org: string | undefined): string {
  if (!org) return text;
  const m = text.match(
    /^(?:you're|you are)\s+((?:hiring|staffing|raising|expanding|opening|launching|building|growing|adding|bringing on)\b.*)$/i,
  );
  if (!m) return text;
  return `${org} is ${m[1]!.replace(/\byour\b/g, 'its').replace(/\byourselves\b/g, 'itself')}`;
}

/** Opening sentence(s) for outreach from the connection. Returns undefined when nothing checkable exists. */
function opener(
  ctx: DraftContext,
  seed: string,
  now: Date,
  qq: Question,
  role?: RoleFact,
):
  | {
      text: string;
      claims: DraftClaim[];
      saidSituation: boolean;
      introReply?: string;
      missing?: DraftNeed;
      /** the role note is already in the opener */
      usedRole?: boolean;
    }
  | undefined {
  const c = ctx.connection;
  const first = firstNameOf(ctx.person);
  const org = shortOrg(ctx.person.org);
  const me = situation(ctx, now);
  const school = schoolShort(ctx.user.school);
  const sector = sectorOf(
    { title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry },
    ctx.user.targetFunctions,
  );
  const claims: DraftClaim[] = [];
  if (!c) return undefined;
  const avoid = (s: string) =>
    (ctx.recentOpenings ?? []).some((o) => o.trim().toLowerCase() === firstSentence(s).toLowerCase());
  switch (c.kind) {
    case 'met': {
      // they have already talked: no introduction, no "I saw that you went from ..."
      claims.push({ text: `${first} and the student have talked before`, kind: 'shared' });
      const when = c.lastAt ? sinceLabel(c.lastAt, now, ctx.user.timezone) : undefined;
      return {
        text: `Thanks again for talking with me${when ? ` ${when}` : ''}. I had one follow-up question.`,
        claims,
        saidSituation: true,
      };
    }
    case 'prior_thread': {
      claims.push({ text: `${first} and the student have emailed before`, kind: 'shared' });
      // a friend needs no reintroduction; anyone else gets what the student is doing now, not "as a quick reminder"
      const looking = lookingForPhrase(ctx);
      return {
        text: isFriend(ctx.person)
          ? `${reconnectLine(ctx, c, now)} ${pick(
              [
                `I'm recruiting for ${looking} this cycle${org ? `, and you're the person I wanted to ask about ${org}` : ''}.`,
                `I'm in the middle of recruiting for ${looking}${org ? `, and I'd love your take on ${org}` : ''}.`,
                `${org ? `${org} is on my list this cycle` : "I'm recruiting this cycle"}, and you're the first person I thought to ask.`,
              ],
              seed,
              'op-friend',
            )}`
          : `${reconnectLine(ctx, c, now)} I'm ${pursuit(ctx)}.`,
        claims,
        saidSituation: true,
      };
    }
    case 'referral': {
      const r = c.referrerName ?? 'A mutual contact';
      const rFirst = r.split(' ')[0]!;
      if (c.introduced) {
        // they were on the intro email: the student answers on that thread (whatever channel was asked for), thanks
        // the introducer and moves them to bcc, the way it is done; no need to explain who you are twice
        claims.push({ text: `${r} introduced the student to ${first} by email`, kind: 'shared' });
        return {
          text: pick(
            [`Great to meet you. I'm ${me}.`, `It's great to meet you. I'm ${me}.`],
            seed,
            'op-intro',
            avoid,
          ),
          claims,
          saidSituation: true,
          introReply: rFirst,
        };
      }
      claims.push({ text: `${r} suggested writing to ${first}`, factId: c.factId, kind: 'shared' });
      // only the referrer's name and who they are (their company, their tie to the student) are on record, never
      // what they said about the person
      const who = c.referrerTie ? `${r}, ${c.referrerTie},` : r;
      return {
        text: pick(
          [
            `${who} suggested I write to you. I'm ${me}.`,
            `${who} suggested I get in touch with you. I'm ${me}.`,
          ],
          seed,
          'op-ref',
          avoid,
        ),
        claims,
        saidSituation: true,
      };
    }
    case 'event': {
      claims.push({ text: c.text, factId: c.factId, kind: 'shared' });
      const evt = c.eventName ? `the ${c.eventName.replace(/^the\s+/i, '')}` : undefined;
      const said = /^you /.test(c.text)
        ? pick(
            [
              `I was in the audience when ${c.text}, and I've wanted to follow up since. I'm ${me}.`,
              `${cap1(c.text)}, and I've been thinking about it since. I'm ${me}.`,
            ],
            seed,
            'op-event',
            avoid,
          )
        : `We met at ${evt ?? 'the event'}, and I wanted to follow up. I'm ${me}.`;
      return { text: said, claims, saidSituation: true };
    }
    case 'alumni': {
      claims.push({ text: `${first} went to ${ctx.user.school}`, kind: 'shared' });
      // a fellow alum of the student's school who works at the firm now, never "an alum at Jane Street" (which reads
      // as a former employee of Jane Street); what they do there, when it is on record, is the line about them
      const fellow = fellowOf(school);
      if (role)
        return {
          text: pick(
            [
              `I'm ${me}, and I saw that you're ${fellow} who ${role.third}.`,
              `I'm ${me}. I saw that you're ${fellow} and now ${role.you}.`,
            ],
            seed,
            'op-alum-role',
            avoid,
          ),
          claims,
          saidSituation: true,
          usedRole: true,
        };
      const where =
        placeOf(ctx, sector) ??
        (roleNoun(ctx.person.title)
          ? `working as ${article(roleNoun(ctx.person.title)!)} ${roleNoun(ctx.person.title)}`
          : undefined);
      return {
        text: pick(
          // only what the data says: they went to the student's school and are at `where` now (never how the
          // student found them, which Orbit does not know); the school is named once
          [
            `I'm ${me}, and I saw that you're ${fellow}${where ? `, now ${where}` : ''}.`,
            `I'm ${me}, and I saw that you're ${fellow}${where ? ` ${where}` : ''}.`,
          ],
          seed,
          'op-alum',
          avoid,
        ),
        claims,
        saidSituation: true,
      };
    }
    case 'warmup':
    case 'post': {
      claims.push({ text: c.text, factId: c.factId, kind: 'about_person' });
      const p = postPhrase(c.text);
      const alum = ctx.person.isAlumni ? `, and I saw you're ${fellowOf(school)}` : '';
      if (alum) claims.push({ text: `${first} went to ${ctx.user.school}`, kind: 'shared' });
      return {
        text: pick(
          [
            `Your post ${p} is what made me write${alum}. I'm ${me}.`,
            `I've been following your posts, and the one ${p} stuck with me${alum}. I'm ${me}.`,
          ],
          seed,
          'op-post',
          avoid,
        ),
        claims,
        saidSituation: true,
      };
    }
    case 'transition': {
      claims.push({
        text: `${first} moved from ${c.previous} to ${ctx.person.org}`,
        factId: c.factId,
        kind: 'about_person',
      });
      // the move is the line about them; the reason to write is the student's own (an application, the question),
      // never "which is the kind of move I'm trying to understand" from someone not making that move
      return {
        text: pick(
          [
            `I'm ${me}, and I saw that you moved from ${c.previous} to ${org ?? 'your current role'}.`,
            `I saw that you moved from ${c.previous} to ${org ?? 'your current role'}. I'm ${me}.`,
          ],
          seed,
          'op-trans',
          avoid,
        ),
        claims,
        saidSituation: true,
      };
    }
    case 'shared_employer': {
      claims.push({ text: c.text, factId: c.factId, kind: 'shared' });
      if (c.overlap === 'both_now' || c.overlap === 'them_now')
        return {
          text:
            c.overlap === 'both_now'
              ? `I'm ${me}, and we're both ${inOrAt(c.sharedOrg!)}.`
              : `I'm ${me}, and ${userAtOrg(c)}, where you are now.`,
          claims,
          saidSituation: true,
        };
      return {
        text: pick(
          [
            `I'm ${me}, and ${userAtOrg(c)}, where you were before ${org ?? 'your current role'}.`,
            `We overlap on ${c.sharedOrg}: ${userAtOrg(c)}, and I saw you were there before ${org ?? 'where you are now'}. I'm ${me}.`,
          ],
          seed,
          'op-shared',
          avoid,
        ),
        claims,
        saidSituation: true,
      };
    }
    case 'hook': {
      claims.push({ text: c.text, factId: c.factId, kind: 'about_person' });
      const isRole = !!role && c.factId === role.factId;
      const what = isRole ? `you ${role!.you}` : firmHook(c.text, org);
      return {
        text: pick(
          [
            `I saw that ${what}, and that's what made me write. I'm ${me}.`,
            `I'm ${me}, and I saw that ${what}.`,
          ],
          seed,
          'op-hook',
          avoid,
        ),
        claims,
        saidSituation: true,
        usedRole: isRole,
      };
    }
    case 'user_supplied': {
      claims.push({ text: c.text, factId: c.factId, kind: 'shared' });
      const named = nameMutual(c.text, ctx.mutualName);
      const said = studentSentence(named.text);
      // the student's own line, then the one question it raises (never the line read back as the ask); the situation
      // line follows in full ("I'm a junior at ..., recruiting for ... this cycle"), so it is not cut short
      const text = qq.reacted ? `${said}, and I've been wondering ${qq.q}.` : `${said}.`;
      return { text, claims, saidSituation: false, missing: named.missing ? 'mutual' : undefined };
    }
  }
}

/**
 * Whether the student's one credibility line ("built a reconciliation service in Go") means something to this
 * reader: an engineer, a founder or a CTO, a PM when it is about users. Never a designer, an ops lead, a banker or
 * a consultant, where it reads as stapled on.
 */
function credibilityFits(ctx: DraftContext, sector: Sector, firm: string): boolean {
  if (sector !== 'tech' && firm !== 'startup') return false;
  const fn = titleFunction(ctx.person.title);
  if (fn === 'swe' || fn === 'data') return true;
  if (/\b(cto|founder|co-founder|founding|engineering)\b/i.test(ctx.person.title ?? '')) return true;
  return fn === 'pm' && /\b(users?|students?|customers?|people)\b/i.test(ctx.user.credibility ?? '');
}

const HOOK_TYPES: PersonFact['type'][] = ['hook', 'role_detail', 'background'];

/**
 * A live deal, fundraise or client matter: never written back to a banker, investor or consultant ("how is the
 * take-private going" is a question nobody can answer in writing), however it got into the notes.
 */
export function isConfidential(text: string, firm: string): boolean {
  if (!['bank', 'pe', 'vc', 'trading', 'consulting'].includes(firm)) return false;
  return /\b(deal|take-private|take private|acquisition|acquir\w*|merger|m&a process|ipo|transaction|closing|raise|raising|fundrais\w*|new fund|funding round|series [a-e]|lbo|buyout|pitch\w*|mandate|clients?)\b/i.test(
    text,
  );
}

/** The most recent usable fact of the first type in `types` (priority order) that has one. */
function pickFact(
  facts: PersonFact[],
  types: PersonFact['type'][],
  person: DraftContext['person'],
  usable: (c: FactClause) => boolean = () => true,
): { fact: PersonFact; c: FactClause } | undefined {
  for (const type of types) {
    const cands = facts
      .filter((f) => f.type === type && !f.deletedAt && (f.confidence ?? 1) >= 0.6)
      .sort((a, b) => (b.occurredAt ?? b.createdAt ?? '').localeCompare(a.occurredAt ?? a.createdAt ?? ''));
    for (const fact of cands) {
      const c = clause(fact.text, person);
      if (c && usable(c)) return { fact, c };
    }
  }
  return undefined;
}

/**
 * An organisation on the student's resume that the person is at now, or was at: the strongest link a cold message can
 * name, because it is checkable from both sides. A student club the student is in now makes them peers.
 */
export function sharedOrgWith(ctx: Pick<DraftContext, 'user' | 'person'>): Connection | undefined {
  const mine =
    ctx.user.orgRoles ??
    (ctx.user.pastOrgs ?? []).map((name) => ({ name, title: undefined, current: false }));
  const same = (a?: string, b?: string) => !!a && !!b && normalizeCompany(a) === normalizeCompany(b);
  const did = (o: { name: string; title?: string; current: boolean }) =>
    /\bintern/i.test(o.title ?? '')
      ? 'interned'
      : inOrAt(o.name, o.title).startsWith('in ')
        ? o.current
          ? 'am'
          : 'was'
        : 'worked';
  const now = mine.find((o) => same(o.name, ctx.person.org));
  if (now)
    return {
      kind: 'shared_employer',
      text: now.current
        ? `both ${inOrAt(now.name, now.title)}`
        : `${ctx.person.fullName} works where the student was`,
      sharedOrg: now.name,
      overlap: now.current ? 'both_now' : 'them_now',
      userDid: did(now),
    };
  const before = mine.find((o) => same(o.name, ctx.person.previousOrg));
  if (before)
    return {
      kind: 'shared_employer',
      text: `both spent time at ${before.name}`,
      sharedOrg: before.name,
      overlap: 'them_before',
      userDid: did(before),
    };
  return undefined;
}

/** "I interned at Comerica Bank", "I'm in Wolverine Consulting Group", "I was in the club". */
function userAtOrg(c: Connection): string {
  const where = inOrAt(c.sharedOrg ?? '');
  if (c.userDid === 'am') return `I'm ${where}`;
  if (c.userDid === 'was') return `I was ${where}`;
  return `I ${c.userDid ?? 'worked'} ${where}`;
}

/** Find the strongest checkable link between student and recipient from stored data. */
export function deriveConnection(ctx: DraftContext): Connection | undefined {
  if (ctx.connection) return ctx.connection;
  const facts = ctx.facts.filter((x) => !x.deletedAt);
  const supplied = facts.find((x) => x.type === 'connection');
  if (supplied) return { kind: 'user_supplied', text: strip(supplied.text), factId: supplied.id };
  // they have talked already: a first-touch introduction ("I saw that you went from ...") would read as a mass mail
  const metAt = ctx.chat?.meetingAt ?? ctx.chat?.completedAt;
  if (metAt && new Date(metAt).getTime() <= (ctx.now ?? new Date()).getTime())
    return { kind: 'met', text: 'we have talked before', lastAt: metAt };
  // they have written back before: that exchange is the connection, not a cold introduction
  if (ctx.history?.repliedEver)
    return {
      kind: 'prior_thread',
      text: 'we have emailed before',
      lastAt: ctx.history.lastAt,
      lastInbound: ctx.history.lastInbound,
    };
  if (ctx.chat?.referrerName)
    return {
      kind: 'referral',
      text: ctx.person.org ? `${ctx.person.org}` : 'your work',
      referrerName: ctx.chat.referrerName,
      referrerTie: ctx.chat.referrerTie,
      introduced: !!ctx.chat.introducedAt || undefined,
    };
  const event = facts.find((x) =>
    /\b(panel|spoke at|talk at|info session|conference|workshop|presented at|fireside)\b/i.test(x.text),
  );
  if (event) {
    const name = event.text.match(
      /\b(?:at|the)\s+(the\s+)?([A-Z][\w&' ]{3,40}?(?:panel|event|session|conference|workshop|talk|fireside))/,
    )?.[2];
    const c = clause(event.text, ctx.person);
    return {
      kind: 'event',
      text: c?.you ? c.text : name ? `we met at the ${name}` : strip(event.text),
      factId: event.id,
      eventName: name,
    };
  }
  // a post the student actually engaged with is more specific than a shared school (the opener still names the school)
  if (ctx.chat?.warmUpNote && (ctx.chat.warmUpDone ?? 0) >= 1)
    return { kind: 'warmup', text: strip(ctx.chat.warmUpNote) };
  if (ctx.person.isAlumni)
    return { kind: 'alumni', text: `${ctx.person.fullName} went to ${ctx.user.school}` };
  const shared = sharedOrgWith(ctx);
  if (shared) return shared;
  if (ctx.person.previousOrg && ctx.person.org && ctx.person.previousOrg !== ctx.person.org)
    return {
      kind: 'transition',
      text: `moved from ${ctx.person.previousOrg} to ${ctx.person.org}`,
      // the same title at both is a move between companies ("from Notion to Stripe"), not "from product designer at
      // Notion to product designer at Stripe"
      previous:
        ctx.person.previousTitle &&
        ctx.person.previousOrg &&
        roleNoun(ctx.person.previousTitle) !== roleNoun(ctx.person.title)
          ? `${lowerPhrase(roleNoun(ctx.person.previousTitle) ?? ctx.person.previousTitle)} at ${shortOrg(ctx.person.previousOrg)}`
          : shortOrg(ctx.person.previousOrg),
    };
  // a role change on record is a checkable fact about them and the natural reason to write (never called recent
  // when Orbit only noticed it on an import)
  const na = ctx.newAffiliation;
  const naRole = na?.title ? roleNoun(na.title) : undefined;
  if (na?.org && naRole)
    return { kind: 'hook', text: `you're now ${article(naRole)} ${naRole} at ${shortOrg(na.org)}` };
  const kind = firmKindOf(
    { title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry },
    sectorOf({ title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry }),
  );
  const hook = pickFact(
    facts,
    HOOK_TYPES,
    ctx.person,
    (c) => c.text.split(' ').length <= 22 && !isConfidential(c.text, kind),
  );
  if (hook) return { kind: 'hook', text: firstPart(hook.c.text).replace(HEDGE, ''), factId: hook.fact.id };
  return undefined;
}

function join(...parts: (string | undefined | false)[]): string {
  return parts
    .filter(Boolean)
    .map((p) => (p as string).trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/ ,/g, ',');
}
const SIGNOFF_LINE =
  /^(best|thanks|thank you|cheers|regards|warmly|all the best|talk soon|sincerely|take care|thanks so much|many thanks|kind regards|best regards)[,!.]?$/i;
function firstSentence(body: string): string {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  // the opening is what the student actually wrote to them: never a bracketed prompt or the sign-off
  // a one-paragraph note ("Hi Noah, I read your post ...") opens after its greeting
  const first =
    lines
      .map((l) => l.replace(/^(hi|hey|hello|dear)\b[^,.!?\n]{0,40},\s*/i, ''))
      .find(
        (l) =>
          !/^(hi|hey|hello|dear)\b/i.test(l) &&
          !/^\[/.test(l) &&
          !/\(moving you to bcc\)/i.test(l) &&
          !SIGNOFF_LINE.test(l) &&
          /\s/.test(l),
      ) ?? '';
  const sentence = (first.match(/^[^.!?]*[.!?]/)?.[0] ?? first).trim();
  // a stock line Orbit writes when it knows nothing about them is not the student's opening: it never feeds the
  // "do not open the same way twice" check, so the next draft that needs it is not held for repeating it
  return /\[|\]/.test(first) || STOCK_OPENING.test(sentence) ? '' : sentence;
}

/** The stock lines that stand in for something only true of them (plainWhyThem and the plain check-ins). */
const STOCK_OPENING =
  /^(I came across your profile and thought I'd introduce myself|I'm curious what you wish you'd known when you were starting out|I left a comment on your recent post and wanted to say hello properly|I wanted to check in and see how things are going|Wanted to check in\b|Small ask\.)/;

/** A note of at most `max` characters that still reads whole: `fitConnectionNote` (./note), under its older name. */
export function fitNote(text: string, max: number): string {
  return fitConnectionNote(text, max);
}

/** A time zone named in their words ("3pm ET", "11am Pacific", "noon your time"). */
const ZONE_WORD =
  /\b(ET|EST|EDT|PT|PST|PDT|CT|CST|CDT|MT|MST|MDT|UTC|GMT|BST|CET|eastern|pacific|central|mountain|my time|your time|local time)\b/i;

/** Words that read as a question for the student to answer (never answered for them). */
const QUESTION_START =
  /^(what|which|why|how|when|where|who|are|is|do|does|did|would|could|can|have|has|will|should)\b/i;
const RESUME_ASK = /\b(resume|cv|transcript|portfolio)\b/i;
const TIMES_ASK =
  /\b(times?|availability|available|when works|what works|works for you|schedule a|find a time|free (to|for)|good day)\b/i;
/** What they asked for is a thing to send ("send me the posting"), not a question to answer. */
const HANDOVER_ASK =
  /\b(send|share|forward) (me|over)\b|^(?:(?:could|can|would) you(?: please)?(?: just)? |please |just )?(send|share|forward|email)\b/i;
/** A question the student answers (on a call, or in their own words); a request is "Will do". */
const isQuestionAsk = (a: string) =>
  !HANDOVER_ASK.test(a) &&
  (/\?\s*$/.test(a) || QUESTION_START.test(a) || /\b(which|what|where|when|why|how|who)\b/i.test(a));

/** A booking page the other person sent ("grab a slot here: calendly.com/..."), so the student books instead of proposing. */
export function bookingLinkIn(text: string | undefined): boolean {
  if (!text) return false;
  return (
    /\b(?:https?:\/\/)?(?:www\.)?(calendly\.com|cal\.com|savvycal\.com|zcal\.co|tidycal\.com|meetings\.hubspot\.com|calendar\.app\.google|outlook\.office\.com\/bookwithme)\/\S+/i.test(
      text,
    ) ||
    /\b(my booking (link|page)|book (a|some) time (here|on my calendar|through)|grab a (slot|time) (here|on my calendar))\b/i.test(
      text,
    )
  );
}

/** Whether a function is one a firm of this kind hires students for ("software engineering" at a bank or a trading firm, never "software engineering" at McKinsey). */
function functionFits(fn: string | undefined, title: string | undefined, firm: string): boolean {
  if (!fn) return false;
  if (matchedFunction(title, [fn])) return true;
  const tech = ['swe', 'pm', 'design', 'data'];
  switch (firm) {
    case 'bank':
      return ['ib', 'finance'].includes(fn);
    case 'pe':
      return ['ib', 'finance', 'pe'].includes(fn);
    case 'trading':
      return ['quant', 'swe', 'data', 'finance'].includes(fn);
    case 'vc':
      return fn === 'vc' || fn === 'finance';
    case 'consulting':
      return fn === 'consulting';
    case 'big_tech':
    case 'startup':
    case 'tech':
      return [...tech, 'marketing', 'ops', 'research'].includes(fn);
    default:
      return true;
  }
}

/** A time they proposed, checked against their own words (see the reply branch of generateDraft). */
interface CheckedTime {
  startIso: string;
  raw: string;
  /** the stored time disagreed with the words; `startIso` is the words read again */
  reread?: boolean;
  /** the stored time disagrees with the words and the words cannot be dated: only the words can be confirmed */
  unreadable?: boolean;
}

/**
 * Read the words of a proposed time again ("Thursday at 3pm", as of `ref`, when they wrote it) and keep what they say.
 * Without the moment they wrote it the words cannot be dated, so only the weekday is checked.
 */
export function rereadTime(
  t: { startIso: string; raw: string },
  ref: Date | undefined,
  tz: string,
): CheckedTime {
  const again = ref ? extractTimes(t.raw, ref, { timeZone: tz })[0] : undefined;
  if (again) {
    if (Math.abs(new Date(again.startIso).getTime() - new Date(t.startIso).getTime()) <= 30 * 60_000)
      return { startIso: t.startIso, raw: t.raw };
    return { startIso: again.startIso, raw: t.raw, reread: true };
  }
  const said = t.raw.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[1];
  let stored = '';
  try {
    stored = new Date(t.startIso).toLocaleDateString('en-US', { weekday: 'long', timeZone: tz });
  } catch {
    stored = new Date(t.startIso).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  }
  if (said && said.toLowerCase() !== stored.toLowerCase())
    return { startIso: t.startIso, raw: t.raw, unreadable: true };
  return { startIso: t.startIso, raw: t.raw };
}

/**
 * The kind of message the thread calls for, when it is not the one asked for: a bump to someone who has answered is
 * the scheduling reply (or a check-in when their answer asked for nothing), and a "reply" to a message that waits on
 * nothing (a sign-off from months ago) is a check-in that gives its own reason to write.
 */
function writtenKind(ctx: DraftContext, now: Date): { kind: MessageKind; reopen?: boolean } {
  const t = ctx.thread;
  if (ctx.kind === 'bump' && answeredAfterOutreach(t))
    return inboundNeedsAnswer(t, now) ? { kind: 'schedule' } : { kind: 'nurture', reopen: true };
  // a "first" message to someone already written to, with no answer yet, is the bump on that thread
  if (ctx.kind === 'outreach' && t?.firstOutboundAt && !t.lastInboundAt && !ctx.history?.repliedEver)
    return { kind: 'bump' };
  const upcoming = !!ctx.chat?.upcomingAt && new Date(ctx.chat.upcomingAt).getTime() > now.getTime();
  // a "first" message is never opened with a cold intro to someone whose call is already booked, or who has already
  // answered: it is about that call (a reply that confirms the time), or about their answer. "Answered" means the
  // student wrote first and they wrote back (a club's mass email to a list the student never wrote to is no answer,
  // and a thank-you for help nobody gave would be false)
  if (ctx.kind === 'outreach' && upcoming) return { kind: 'reply' };
  if (ctx.kind === 'outreach' && t?.firstOutboundAt && t.lastInboundAt && answeredAfterOutreach(t))
    return inboundNeedsAnswer(t, now) ? { kind: 'schedule' } : { kind: 'nurture', reopen: true };
  if (
    (ctx.kind === 'reply' || ctx.kind === 'schedule') &&
    t?.lastInboundAt &&
    !inboundNeedsAnswer(t, now) &&
    !upcoming &&
    !bookingLinkIn(t.lastInboundBody) &&
    t.lastSignal !== 'out_of_office'
  )
    return { kind: 'nurture', reopen: true };
  return { kind: ctx.kind };
}

export function generateDraft(input: DraftContext): DraftOutput {
  // the student as every line writes them: a name typed in lower case is a name, and a school they asked never to
  // mention is not in the context at all (so no sentence, subject or sign-off can bring it back)
  const forbidden = forbidsSchool(input.user.neverDo);
  let ctx: DraftContext = {
    ...input,
    user: {
      ...input.user,
      firstName: nameCase(input.user.firstName) ?? input.user.firstName,
      fullName: nameCase(input.user.fullName) ?? input.user.fullName,
      ...(forbidden ? { school: '' } : {}),
    },
  };
  const now = ctx.now ?? new Date();
  const routed = writtenKind(ctx, now);
  if (routed.kind !== ctx.kind)
    return generateDraft({ ...ctx, kind: routed.kind, reopen: routed.reopen || ctx.reopen });
  const seed = ctx.seed ?? ctx.person.fullName;
  const sector = sectorOf(
    { title: ctx.person.title, org: ctx.person.org, industry: ctx.person.orgIndustry },
    ctx.user.targetFunctions,
  );
  const seniority = seniorityOf(ctx.person.title);
  const recruiter = isRecruiter(ctx.person.title);
  const first = firstNameOf(ctx.person);
  const org = ctx.person.org;
  const tz = ctx.user.timezone;
  const G = greeting(ctx, sector, recruiter && ctx.kind === 'outreach');
  const S = signoff(ctx, sector, G, recruiter && ctx.kind === 'outreach');
  // a "Dear" letter is formal throughout (no contractions); a formal style preset to a friend or a peer is not
  const formal = /^Dear\b/.test(G) || (personalStyle(ctx.styleCard) && isFormalStyle(ctx.styleCard));
  const register: DraftOutput['register'] =
    formal || ((sector === 'finance' || sector === 'consulting' || recruiter) && !isFriend(ctx.person))
      ? 'formal'
      : 'warm';
  const claims: DraftClaim[] = [];
  const needsInput: DraftNeed[] = [];
  const facts = ctx.facts.filter((f) => !f.deletedAt);
  const P = ctx.person;
  const fact = (types: PersonFact['type'][], usable?: (c: FactClause) => boolean) =>
    pickFact(facts, types, P, usable);
  const cite = (f: { fact: PersonFact } | undefined) => {
    if (f) claims.push({ text: f.fact.text, factId: f.fact.id, kind: 'about_person' });
  };
  // A connection (student <-> recipient) only matters for messages that open a relationship.
  if (['outreach', 'bump'].includes(ctx.kind)) ctx = { ...ctx, connection: deriveConnection(ctx) };
  const minutes = ctx.person.isAlumni ? 20 : 15;
  const threaded = !!ctx.thread?.inThread;
  const reSubject = ctx.thread?.subject
    ? `Re: ${ctx.thread.subject.replace(/^(re|fwd?):\s*/i, '')}`
    : undefined;
  const school = schoolShort(ctx.user.school);
  let subject: string | undefined;
  let introReply: DraftOutput['introReply'];
  let writtenChannel: DraftOutput['channel'];
  let holdUntil: string | undefined;
  let body = '';
  let bodyShort: string | undefined;
  const me = situation(ctx, now);
  const cy = classYear(ctx.user.gradYear);
  const yl = yearLabel(ctx.user.gradYear, ctx.user.degree, now);
  const fnLabel = targetLabel(ctx);
  const futureWindows = (ctx.proposedWindows ?? [])
    .filter((w) => new Date(w.startIso).getTime() > now.getTime())
    .slice(0, 2);
  const windowsText = futureWindows.length ? fmtWindows(futureWindows, tz, ctx.person.timezone) : undefined;
  const meetingAt = ctx.chat?.meetingAt ?? ctx.chat?.completedAt;
  const asks = (
    ctx.thread?.asksOfUser?.length ? ctx.thread.asksOfUser : questionsIn(ctx.thread?.lastInboundBody)
  )
    .map(strip)
    .filter(Boolean)
    .slice(0, 3);
  const booking = bookingLinkIn(ctx.thread?.lastInboundBody);
  // A reply that asks something (send your resume, which teams) or hands over a booking link is answered first;
  // proposing two times while ignoring the ask is the classic tell of a template.
  // A time they proposed is answered too: confirmed when it is free, never ignored for two new slots.
  // (a time Orbit already knows was missed is owned up to in the scheduling note itself)
  const theyProposed =
    !!ctx.thread?.proposedTimes?.length && ctx.thread.lastSignal !== 'reschedule' && !ctx.missedProposal;
  // a call already on the calendar is confirmed, never answered with two new times
  const alreadyBooked =
    !!ctx.chat?.upcomingAt &&
    new Date(ctx.chat.upcomingAt).getTime() > now.getTime() &&
    ctx.thread?.lastSignal !== 'reschedule';
  const kind: MessageKind =
    ctx.kind === 'schedule' &&
    ((asks.length && ctx.thread?.lastSignal !== 'reschedule') || booking || theyProposed || alreadyBooked)
      ? 'reply'
      : ctx.kind;

  switch (kind) {
    case 'outreach': {
      const firm = firmOf(ctx, sector);
      const late = cycleTiming(firm, ctx.user.cycleLabel, now) === 'late';
      const o = shortOrg(org);
      const intern = isInternCycle(ctx.user.cycleLabel);
      const tc =
        ctx.targetCompany && (!org || normalizeCompany(ctx.targetCompany.name) === normalizeCompany(org))
          ? ctx.targetCompany
          : undefined;
      if (recruiter) {
        // Recruiters get logistics, never a coffee-chat ask, and the one question is one only they can answer for
        // this kind of firm (how applications are routed, a timeline), never a deadline or an info session the
        // careers page already lists
        const applied = !!tc?.applied;
        const role = tc?.roleLabel
          ? `the ${tc.roleLabel} role`
          : `${fnLabel} ${intern ? 'internships' : 'roles'}`;
        const at = o ? ` at ${o}` : '';
        const year = ctx.user.cycleLabel.match(/\b(20\d\d)\b/)?.[1];
        const hiring = fact(
          ['hook', 'role_detail'],
          (x) =>
            /\b(interns?|hiring|hire)\b/i.test(x.text) &&
            x.text.split(' ').length <= 16 &&
            !isConfidential(x.text, firm),
        );
        const quantStudent = ctx.user.targetFunctions[0] === 'quant';
        const status = applied
          ? `I've applied for ${role}${at}`
          : late
            ? `I'm interested in ${o ? `${possessive(o)} ` : 'your '}summer analyst program`
            : `I'm applying for ${role}${at} this cycle`;
        const process = (short: boolean): string => {
          switch (firm) {
            case 'bank':
            case 'pe':
              return short
                ? `Do ${intern ? 'summer analysts' : 'new analysts'} apply to a specific group?`
                : `Do ${intern ? 'summer analysts' : 'new analysts'} apply to a specific group, or are they placed after they start?`;
            case 'consulting':
              return short
                ? 'Should I name a specific office when I apply?'
                : 'Is it better to name a specific office when I apply, or is that decided later in the process?';
            case 'big_tech':
              return short
                ? "Should I apply to a specific team's posting?"
                : `Is it better to apply to a specific team's posting, or does the general ${intern ? 'internship' : 'new grad'} application cover all of them?`;
            case 'trading':
              return quantStudent
                ? short
                  ? 'Should I apply to trading and research separately?'
                  : 'Is it better to apply to trading and research separately, or does one application cover both?'
                : short
                  ? `Do ${fnLabel} interns apply to a specific team?`
                  : `Do ${fnLabel} interns apply to a specific team, or are they matched later?`;
            default:
              return short
                ? 'Is there a timeline for intern hiring this year?'
                : 'Is there a timeline for intern hiring this year, or anything that helps to have ready?';
          }
        };
        const question = applied
          ? 'Is there a typical timeline for first-round interviews, or anything else you would like from me in the meantime?'
          : late
            ? `I know most ${year ? `Summer ${year} ` : ''}seats filled earlier this year. Is there an off-cycle program, or a full-time path, I should keep an eye on?`
            : hiring
              ? `I saw that ${firmHook(firstPart(hiring.c.text), o)}. Is there a timeline for those roles, or a best way to be considered?`
              : process(false);
        cite(hiring);
        subject = applied
          ? `${school} ${cy || yl}, my ${o ?? ''} application`.replace(/\s+/g, ' ').trim()
          : `${school} ${cy || yl}, question about ${o ?? ''} ${intern ? 'internship' : 'new grad'} recruiting`
              .replace(/\s+/g, ' ')
              .trim();
        // one conversation each is all Orbit knows: "spoken with Lena Novak, an engineering manager there", never
        // "helpful conversations"
        const spoke = (ctx.sameOrgContacts ?? []).slice(0, 2).map(contactLabel);
        const spokeClause = spoke.length ? `I've also spoken with ${spoke.join(' and ')}` : '';
        // proof means something to a tech or trading recruiter
        const credLine =
          ctx.user.credibility && ['big_tech', 'tech', 'startup', 'trading'].includes(firm)
            ? ` Most relevant to the role, I ${softLower(strip(ctx.user.credibility))}.`
            : '';
        // a recruiter the student has already emailed with is not a stranger; when the student wrote last, the news
        // leads, and the note waits a week after their own (see holdUntil)
        const known = ctx.connection?.kind === 'prior_thread' ? ctx.connection : undefined;
        const ownRecent = known && !known.lastInbound && ownNoteLabel(known, now, tz);
        let intro: string;
        if (ownRecent) {
          intro = `A quick update since my note ${ownRecent}: ${status}${spokeClause ? `, and ${spokeClause.replace(/^I've also/, "I've")}` : ''}.`;
          holdUntil = ownHold(known!, now, tz);
        } else if (known)
          intro = `${reconnectLine(ctx, known, now)} ${applied ? `A quick update: ${status}.` : `I'm ${me}, and ${status}.`}${spokeClause ? ` ${spokeClause}.` : ''}`;
        else intro = `I'm ${me}, and ${status}.${spokeClause ? ` ${spokeClause}.` : ''}`;
        if (known) claims.push({ text: `${first} and the student have emailed before`, kind: 'shared' });
        body = `${G}\n\n${intro}${credLine} ${question}${/^thank/i.test(S.trim()) ? '' : '\n\nThank you for your time.'}\n\n${S}`;
        claims.push({ text: `${first} recruits${org ? ` for ${org}` : ''}`, kind: 'about_person' });
        claims.push({ text: 'logistics question', kind: 'logistics' });
        if (ctx.channel === 'linkedin') {
          // a connection note, not a letter: who, the role, one answerable question
          const shortStatus = applied
            ? `I've applied for ${role}${at}.`
            : late
              ? `I'm interested in ${o ? `${possessive(o)} ` : 'your '}summer analyst program.`
              : `I'm applying for ${role}${at}.`;
          const shortQ = applied
            ? 'Is there a typical timeline for first-round interviews?'
            : late
              ? 'Is there an off-cycle program I should keep an eye on?'
              : process(true);
          const notes = [
            ...(known
              ? [
                  `${hi(ctx)} ${first}, ${lower1(shortConnection(ctx, known))} ${shortStatus} ${shortQ} Thanks, ${ctx.user.firstName}`,
                ]
              : []),
            `Hi ${first}, ${school} ${yl} here. ${shortStatus} ${shortQ} Thank you, ${ctx.user.firstName}`,
            `Hi ${first}, ${school} ${yl} here. ${shortStatus} ${shortQ} ${ctx.user.firstName}`,
          ];
          // the first that fits in 200 characters; when none does, the fullest one cut down to it (never longer)
          bodyShort =
            notes.find((x) => x.length <= LINKEDIN_NOTE_TARGET) ?? fitConnectionNote(notes[known ? 1 : 0]!);
          subject = undefined;
        } else if (threaded) subject = reSubject;
        break;
      }
      const c = ctx.connection;
      const friend = isFriend(P);
      // what they do, from a role note, is the line about them (never to someone who already knows the student)
      const role =
        !friend && c?.kind !== 'met' && c?.kind !== 'prior_thread' ? roleFact(ctx, firm) : undefined;
      let qq = questionFor(ctx, sector, seed, now, role);
      // a hiring note ("hiring their first two interns in January") is the fact that matters most to a student, and
      // it is the firm's, not the person's; the question is about it, never stated and then dropped
      const hiring =
        c && c.kind !== 'hook' && !friend && !qq.reacted
          ? fact(
              ['hook'],
              (x) =>
                /\b(interns?|hiring|hire)\b/i.test(x.text) &&
                x.text.split(' ').length <= 16 &&
                !isConfidential(x.text, firm),
            )
          : undefined;
      if (hiring && /\binterns?\b/i.test(hiring.fact.text))
        qq = {
          q: 'what would make a student stand out for one of those spots',
          short: 'those intern spots',
          direct: 'What would make a student stand out for one of those spots?',
        };
      // the role note goes in once: in the opener (an alum), as its own line, or not at all when a post or a hiring
      // note is already the line about them
      const useRole = role && !qq.reacted && !hiring ? role : undefined;
      const op = opener(ctx, seed, now, qq, useRole);
      // the student's own research on them comes before what Orbit can say from their headline
      const research = op ? undefined : researchLine(ctx.researchOpener);
      if (research) claims.push({ text: research, kind: 'about_person' });
      // without a link the student gave, Orbit writes one from what it holds about them (their headline, their role)
      const auto = op || research ? undefined : autoWhyThem(ctx);
      if (auto) claims.push(auto.claim);
      if (op?.missing) needsInput.push(op.missing);
      if (useRole && op)
        claims.push({ text: useRole.factText, factId: useRole.factId, kind: 'about_person' });
      else if (qq.factId) claims.push({ text: qq.factText!, factId: qq.factId, kind: 'about_person' });
      const roleSentence = useRole && op && !op.usedRole ? `I saw that you ${useRole.you}.` : '';
      const sit = op?.saidSituation
        ? ''
        : ctx.applicationLine || tc
          ? `I'm ${me}.`
          : `I'm ${me}, ${pursuit(ctx, { late })}.`;
      const commented =
        !!ctx.chat?.commentedOnPost && !['warmup', 'post'].includes(ctx.connection?.kind ?? '');
      const openText = op?.text ?? research ?? auto?.text ?? plainWhyThem(commented);
      claims.push(...(op?.claims ?? []));
      // a warm-up comment the student did not describe is still worth a clause next to another link
      const alsoCommented = op && commented ? 'I also left a comment on your recent post.' : '';
      const aboutLine = hiring ? `I saw that ${firmHook(firstPart(hiring.c.text), o)}.` : '';
      cite(hiring);
      // an application to their company on record is the most useful context there is (never a req number: that
      // is for a recruiter)
      const appLine =
        ctx.applicationLine ??
        (tc && !friend
          ? tc.applied
            ? `I've applied for ${o ? `${possessive(o)} ` : 'the '}${tc.roleLabel ? roleWords(tc.roleLabel) : `${fnLabel} ${intern ? 'internship' : 'role'}`}.`
            : `I'm planning to apply for ${o ? `${possessive(o)} ` : 'the '}${tc.roleLabel ? roleWords(tc.roleLabel) : `${fnLabel} ${intern ? 'internship' : 'role'}`} this cycle.`
          : undefined);
      // proof beats adjectives in tech, but only where it means something to the reader (an engineer, a founder),
      // and never to someone who already knows the student
      const cred =
        op && ctx.user.credibility && !friend && c?.kind !== 'met' && credibilityFits(ctx, sector, firm)
          ? appLine || sit || op.text.includes(pursuit(ctx))
            ? `I ${softLower(strip(ctx.user.credibility))}.`
            : `I ${softLower(strip(ctx.user.credibility))}, and I'm ${pursuit(ctx)}.`
          : '';
      // an introduction made by email is answered on that thread, whatever channel was asked for
      const isLinkedIn = ctx.channel === 'linkedin' && !op?.introReply;
      const thanksSignoff = /^thanks/i.test(S.trim());
      const oneQuestion =
        !friend &&
        c?.kind !== 'met' &&
        !c?.introduced &&
        ['big_tech', 'tech', 'startup', 'trading'].includes(firm) &&
        (seniority === 'exec' || /\b(vice president|vp)\b/i.test(P.title ?? ''));
      // the firm is named once: a question that repeats it after the opener says "there"
      if (o && `${op?.text ?? ''} ${roleSentence} ${aboutLine}`.includes(o)) qq = thereFor(qq, o);
      const ask = askBlock(minutes, qq, seed, formal, thanksSignoff, { oneQuestion, friend });
      // the student in their own words (what they are proud of, or their story), when nothing else says who they are
      // beyond school and year: a person writing, not a form
      const mine = cred || friend || c?.kind === 'met' ? '' : (ownLine(ctx) ?? '');
      if (mine) claims.push({ text: mine, kind: 'about_user' });
      const lines = join(openText, alsoCommented, sit, mine, roleSentence, appLine, aboutLine, cred);
      body = `${G}\n\n${lines}\n\n${ask}\n\n${S}`;
      if (op?.introReply) {
        // a reply-all on the introduction: thank the introducer, move them to bcc, then speak to the person
        introReply = { bcc: op.introReply };
        if (ctx.channel === 'linkedin') writtenChannel = 'gmail';
        body = `Thanks for the introduction, ${op.introReply} (moving you to bcc).\n\n${body}`;
        claims.push({ text: `thanks ${op.introReply} for the introduction`, kind: 'shared' });
      }
      // Subject: the connection, then the topic, short enough for a phone.
      // a name too long for "Question about <name>" (45 characters, six words) would be cut mid-name ("Question on The
      // International Association"): the subject says "your work" (or the role) instead
      const so = o && o.length <= 30 && o.split(' ').length <= 4 ? o : undefined;
      const subjectCandidates: string[] = [];
      if (c?.kind === 'referral' && c.referrerName && !c.introduced)
        subjectCandidates.push(`${c.referrerName} suggested I write to you`);
      // a post or talk the student named is what the subject promises, never "your path to BCG"
      if (qq.reacted && qq.about)
        subjectCandidates.push(
          `Your ${qq.piece ?? 'post'} on ${qq.about}`,
          `${school} ${yl}, your ${qq.piece ?? 'post'} on ${qq.about}`,
        );
      if (c?.kind === 'event' && c.eventName)
        subjectCandidates.push(`From the ${c.eventName.replace(/^the\s+/i, '')}, one follow-up`);
      if (c?.kind === 'transition' && c.previous)
        subjectCandidates.push(`Your move from ${c.previous} to ${so ?? 'your role'}`);
      if (c?.kind === 'met') subjectCandidates.push('One follow-up question');
      if (friend) subjectCandidates.push(`Quick question about ${so ?? 'recruiting'}`);
      if (hiring && so) subjectCandidates.push(`${school} ${yl}, ${possessive(so)} first interns`);
      // "your path to X" says something about their career: only when their title is known (a contact with no title is
      // only known to work at X, so the subject asks about X and nothing more)
      const knowsPath = !!ctx.person.title?.trim();
      if (ctx.person.isAlumni) {
        subjectCandidates.push(
          `${school} ${yl}, quick question on ${so ?? (knowsPath ? 'your path' : 'your work')}`,
        );
        if (knowsPath)
          subjectCandidates.push(
            `Fellow ${school} student, your path to ${so ?? roleNoun(ctx.person.title) ?? 'your role'}`,
          );
      }
      subjectCandidates.push(
        knowsPath
          ? `Quick question about your path to ${so ?? roleNoun(ctx.person.title) ?? 'your role'}`
          : `Quick question about ${so ?? 'your work'}`,
        `${school} ${yl}, question about ${so ?? 'your work'}`,
      );
      const named =
        !!c &&
        (['referral', 'event', 'transition', 'met'].includes(c.kind) || friend || !!qq.reacted || !!hiring);
      const specific = subjectCandidates
        .slice(0, named ? (qq.reacted ? 2 : 1) : ctx.person.isAlumni ? 1 : 0)
        // the title of their piece may run a little long; it is still the one subject that says what this is
        .find((x) => x.length <= (qq.reacted ? 66 : 60));
      subject =
        specific ??
        [...subjectCandidates].sort((a, b) => a.length - b.length).find((x) => x.length <= 60) ??
        subjectCandidates[0]!;
      // finance subjects carry school, class year and their group, unless a named link (a referrer, an event, a
      // conversation) says more
      if (sector === 'finance' && cy && so && !named && !friend)
        subject = `${school} ${cy}, quick question on ${so}${ctx.person.group ? ` ${ctx.person.group}` : ''}`;
      // picking an earlier exchange back up (or an introduction) replies in that thread
      if (threaded || introReply) subject = reSubject;
      // LinkedIn connection note (not yet connected) or message (connected)
      if (isLinkedIn) {
        const short = op ? shortConnection(ctx, c!) : (research ?? auto?.text ?? plainWhyThem(commented));
        if (o && short.includes(o)) qq = thereFor(qq, o);
        // someone who already knows the student is not told their school and year again
        const known = !!c && (c.kind === 'met' || (c.kind === 'prior_thread' && friend) || !!c.introduced);
        const intro = known
          ? ''
          : school
            ? pick([`I'm ${article(yl)} ${yl} at ${school}.`, `${school} ${yl} here.`], seed, 'note-intro')
            : `I'm ${article(yl)} ${yl}.`;
        const lead = `${hi(ctx)} ${first}, ${
          intro
            ? `${intro} ${short}`
            : afterComma(short)
                .replace(/^It's\b/, "it's")
                .replace(/^Hope\b/, 'hope')
        }`;
        const name = ctx.user.firstName;
        const pathTo = o ? `your path to ${o}` : 'your path';
        // the shape a student would type (docs/research/linkedin-messages.md): the jump they made first, who is
        // writing and what they are going for, the one question, a small ask. For a fellow alum or a career move,
        // to someone new, and never in a formal register (a formal student, banking, a senior title).
        const jumpFrom =
          !known &&
          !qq.reacted &&
          !isFormalStyle(ctx.styleCard) &&
          sector !== 'finance' &&
          !isSeniorTitle(ctx.person.title) &&
          o
            ? c?.kind === 'alumni' && school
              ? school
              : c?.kind === 'transition'
                ? c.previous
                : undefined
            : undefined;
        const plainRole = roleNoun(ctx.person.title);
        const roleAt =
          plainRole && plainRole.split(/\s+/).length <= 3 ? `${lowerPhrase(plainRole)} at ${o}` : o;
        const aimed = fnLabel !== 'early-career' ? lowerPhrase(fnLabel) : undefined;
        // a fellow alum: the school is named once ("I'm a junior at Cornell and saw you went from there to ..."); a
        // career move: the move, then who is writing
        const jumpLines = (to: string) =>
          jumpFrom === school
            ? `Hey ${first}, I'm ${article(yl)} ${yl} at ${school} and saw you went from there to ${to}. ${aimed ? `Trying to get into ${aimed}, would` : 'Would'} love to hear how you made the jump.`
            : `Hey ${first}, saw you went from ${jumpFrom} to ${to}. I'm ${article(yl)} ${yl}${school ? ` at ${school}` : ''}${aimed ? ` trying to get into ${aimed}` : ''}, would love to hear how you made the jump.`;
        const jump = jumpFrom
          ? [
              `${jumpLines(roleAt!)} ${minutes} min sometime? ${name}`,
              `${jumpLines(o!)} ${minutes} min sometime? ${name}`,
            ]
          : [];
        const candidates = [
          ...jump,
          // the question a post raised fits in the note more often than not, and a note without it is a bare "can we talk"
          ...(qq.reacted
            ? [
                `${lead} I've been wondering ${qq.q}. Would you have ${minutes} minutes to talk about it? ${name}`,
                `${lead} Curious ${qq.q}. Could we talk for ${minutes} minutes? ${name}`,
              ]
            : []),
          // no stock closer ("happy to work around your schedule"): the name, or a plain thanks
          `${lead} Would you have ${minutes} minutes to talk about ${qq.short}? Thanks, ${name}`,
          `${lead} Would you have ${minutes} minutes to talk about ${qq.reacted ? qq.short : pathTo}? Thanks, ${name}`,
          // who the student is comes first and stays: a long "Why them" line shortens the question, then drops it for
          // "a few questions", and only then the line saying who is writing
          `${lead} Would you have ${minutes} minutes for a few questions? Thanks, ${name}`,
          `${hi(ctx)} ${first}, ${afterComma(short)} Would you have ${minutes} minutes to talk about ${qq.reacted ? qq.short : pathTo}? Thanks, ${name}`,
        ];
        // the first that fits in 200 characters; when none does, the one that says who is writing cut down to it
        bodyShort =
          candidates.find((x) => x.length <= LINKEDIN_NOTE_TARGET) ??
          fitConnectionNote(candidates[candidates.length - 2]!);
        if (ctx.person.linkedinConnected) {
          const at = ctx.person.linkedinConnectedAt
            ? new Date(ctx.person.linkedinConnectedAt).getTime()
            : NaN;
          const recent = !Number.isNaN(at) && now.getTime() - at < 21 * 86_400_000;
          // one way to answer, said once, and in the chat they are reading (no email address has been exchanged)
          const ending =
            oneQuestion && qq.direct
              ? `One question, if you have a minute: ${lower1(qq.direct)} A line or two here would be plenty, or ${minutes} minutes if a call is easier.`
              : `Would you have ${minutes} minutes in the next couple of weeks to ${qq.reacted ? `talk about your ${qq.piece ?? 'post'}` : `tell me ${qq.q}`}? ${pick(
                  [
                    'A few lines here would be just as helpful.',
                    'No worries if not.',
                    'Completely understand if the next few weeks are busy.',
                  ],
                  seed,
                  'li-soft',
                )}`;
          body = `${recent && !talkedBefore(ctx) ? `Hi ${first}, thanks for connecting. ` : `${G}\n\n`}${join(openText, sit, roleSentence, appLine, aboutLine, cred)} ${ending}\n\n${S}`;
        }
        subject = undefined;
      }
      break;
    }
    case 'bump': {
      const n = ctx.bumpNumber ?? 1;
      const o = shortOrg(org);
      const c = ctx.connection;
      const away = ctx.thread?.lastSignal === 'out_of_office' || !!ctx.chat?.awayUntil;
      // a bump held for an out-of-office return goes out two business days after it, and its dates are said as of
      // then ("my note from last week", never a "Tuesday" that will mean another Tuesday by the time it is sent)
      const backAt = ctx.chat?.awayUntil ? new Date(`${ctx.chat.awayUntil}T12:00:00Z`) : undefined;
      const sendAt =
        away && backAt && !Number.isNaN(backAt.getTime())
          ? new Date(Math.max(now.getTime(), addBusinessDays(backAt, 2, tz).getTime()))
          : now;
      // "my note from Thursday", "my note from last week", "my note from September 24"; undated when unknown
      const noteDate = ctx.thread?.firstOutboundAt
        ? whenLabel(ctx.thread.firstOutboundAt, sendAt, tz)?.replace(/^on /, '')
        : undefined;
      const myNote = noteDate ? `my note from ${noteDate}` : 'my earlier note';
      // the ask restated in one clause: what the thread was about, or the move or the post the note named
      const piece = c ? connectionTopic(c.text) : undefined;
      const topic =
        subjectTopic(ctx.thread?.subject) ??
        (c?.kind === 'transition' && c.previous
          ? `your move to ${o ?? 'your current role'}`
          : piece && c && /\b(post|article|talk|podcast|episode)\b/i.test(c.text)
            ? `your ${c.text.match(/\b(post|article|talk|podcast|episode)\b/i)![1]!.toLowerCase()} on ${piece}`
            : undefined);
      const about = topic ? ` about ${topic}` : '';
      // the ask, restated even when the note's subject named no topic: their work where they are
      const place = placeOf(ctx, sector);
      const hear = topic ? ` to hear about ${topic}` : place ? ` to hear about your work ${place}` : '';
      const tell = hear.replace(/^ to hear about/, ' to tell me about');
      const friend = isFriend(P);
      // a pointer to someone else fits a senior person who may not be the right one, never a friend or a peer
      const senior = isSeniorTitle(P.title) && !friend;
      const ref = c?.kind === 'referral' ? c.referrerName?.split(' ')[0] : undefined;
      // the referrer is the strongest reason to answer, so a bump on a referred thread names them, as what happened
      // (never "Mei suggested I write to you, so I wanted to float this back up")
      const refLine = ref
        ? c?.introduced
          ? `Following up on ${ref}'s introduction.`
          : `Following up on the note I sent at ${ref}'s suggestion.`
        : undefined;
      const tc =
        ctx.targetCompany && (!org || normalizeCompany(ctx.targetCompany.name) === normalizeCompany(org))
          ? ctx.targetCompany
          : undefined;
      const written = ctx.channel === 'linkedin' ? 'here' : 'by email';
      if (n >= 2) {
        // the graceful last word: the ask once more and the cheapest way to answer it, never "I promise" or "I'll
        // leave you be" (odd to someone who knows the student)
        body = `${G}\n\n${
          formal
            ? `One last note from me on this. If you have ${minutes} minutes in the coming weeks${tell}, I would be glad to make the time work, and a few lines ${written} would help just as much.`
            : friend
              ? `Bumping this one more time in case it slipped by. If you have ${minutes} minutes at some point${tell}, I'd love that, and a few lines ${written} work just as well.`
              : pick(
                  [
                    `One last note from me on this. If you have ${minutes} minutes at some point${tell}, I'd still be glad to make it work, and a few lines ${written} would help just as much.`,
                    `Resurfacing this one last time. If a ${minutes}-minute call fits at some point this cycle, I'd make it work, and a couple of lines ${written} would be just as helpful.`,
                  ],
                  seed,
                  'bump2',
                )
        }\n\n${S}`;
        claims.push({ text: 'second bump', kind: 'logistics' });
      } else if (away) {
        // their out-of-office said when they would be back: the bump waits for that and says so
        const applied = tc?.applied
          ? ` I've also applied for the ${tc.roleLabel ? `${tc.roleLabel} role` : 'internship'}${o ? ` at ${o}` : ''}, so ${minutes} minutes on what the team looks for would be especially helpful.`
          : ` I'd still love ${minutes} minutes${hear} whenever it's convenient.`;
        body = `${G}\n\nWelcome back, and I hope the time away was good. Resurfacing ${myNote}${about} now that you're back.${applied}\n\n${S}`;
        claims.push({ text: 'first bump after their out-of-office', kind: 'logistics' });
      } else {
        const pointer = senior
          ? ' If someone else on your team would be better to ask, a pointer would help a lot.'
          : '';
        body = `${G}\n\n${
          formal
            ? `${refLine ?? `I wanted to follow up on ${myNote}${about}.`} Would you have ${minutes} minutes${hear} in the coming weeks${senior ? ', or a pointer to someone better placed' : ''}?`
            : friend
              ? `Bumping this in case it got buried. I'd still love ${minutes} minutes${hear} whenever you have a moment, no rush at all.`
              : refLine
                ? `${refLine} I'd still love ${minutes} minutes${hear} whenever it's convenient.${pointer}`
                : pick(
                    [
                      // never "in case it got buried": the ask again, plus the cheapest way to answer it
                      `Coming back to ${myNote}${about}. I'd still love ${minutes} minutes${hear} whenever it's convenient${pointer ? `.${pointer}` : `, or even a couple of lines ${written}.`}`,
                      `Following up on ${myNote}${about}. Even ${minutes} minutes${topic ? '' : hear} whenever it's convenient would help${pointer ? `.${pointer}` : ", and no worries if the timing isn't right."}`,
                      `Following up on ${myNote}${about}. I'd still value ${minutes} minutes${topic ? '' : hear} in the next couple of weeks${pointer ? `.${pointer}` : ", and completely understand if now isn't a good time."}`,
                    ],
                    seed,
                    'bump1',
                  )
        }\n\n${S}`;
        if (ref)
          claims.push({
            text: c?.introduced
              ? `${ref} introduced the student to ${first}`
              : `${ref} suggested writing to ${first}`,
            kind: 'shared',
          });
        claims.push({ text: 'first bump in thread', kind: 'logistics' });
      }
      subject = threaded ? undefined : (reSubject ?? `${school} ${yl}, following up on my note`);
      break;
    }
    case 'schedule': {
      const last = ctx.thread?.lastSignal;
      // the reason they agreed to talk, so the times are not all the note says
      const topic = talkTopic(subjectTopic(ctx.thread?.subject));
      const looking = topic ? `\n\nLooking forward to hearing about ${topic}.` : '';
      // "that would be great" answers a yes; when Orbit never saw their reply (the student moved the card by hand) it
      // does not know what they said, so the note only thanks them for writing back
      const sawReply = !!last || !!ctx.thread?.lastInboundBody;
      const lead = sawReply
        ? pick(["That's great, thank you.", 'Thank you, that would be great.'], seed, 'sched')
        : 'Thanks for getting back to me.';
      if (last === 'reschedule') {
        body = `${G}\n\nNo problem at all. ${
          windowsText
            ? `Would ${windowsText} work instead? If not, I'll take whatever is easiest for you.`
            : "Send me a couple of times that suit you and I'll make one work."
        }\n\n${S}`;
      } else if (ctx.missedProposal) {
        // they offered a time the student can no longer take: say so plainly before offering new ones
        const m = ctx.missedProposal;
        const when = m.startIso ? fmtWindow({ startIso: m.startIso }, tz) : m.raw;
        const sorry =
          m.reason === 'busy'
            ? `Thank you for suggesting ${when}. Unfortunately I have a conflict then.`
            : `I'm sorry I didn't get back to you in time for ${when}.`;
        const offer = windowsText
          ? futureWindows.length === 2
            ? `Would either of these work instead? ${windowsText}.`
            : `Would ${windowsText} work instead?`
          : 'What times work for you over the next week or so?';
        const alt = ctx.user.schedulingLink
          ? `${windowsText ? 'If not, here' : 'Here'}'s my calendar: ${ctx.user.schedulingLink}, or just send me a time and I'll make it fit.`
          : windowsText
            ? "If not, send me a time and I'll make it fit."
            : "Send me a couple and I'll make one fit.";
        body = `${G}\n\n${sorry} ${offer} ${alt}\n\n${S}`;
        claims.push({ text: `missed proposed time: ${when}`, kind: 'logistics' });
      } else if (windowsText) {
        const offer =
          futureWindows.length === 2
            ? `Would either of these work? ${windowsText}.`
            : `Would ${windowsText} work?`;
        const alt = `If ${futureWindows.length === 2 ? 'neither does' : 'not'}, send me a time and I'll make it fit.`;
        body = `${G}\n\n${lead} ${offer} ${alt}${looking}\n\n${S}`;
      } else if (ctx.user.schedulingLink) {
        body = `${G}\n\n${lead} Here's my calendar if it's easiest to grab a time: ${ctx.user.schedulingLink}\n\nIf nothing there works, just reply with a time that suits you.\n\n${S}`;
      } else {
        body = `${G}\n\n${lead} What times work for you over the next week or so? Send me a couple and I'll make one fit.\n\n${S}`;
      }
      claims.push({ text: 'proposed windows', kind: 'logistics' });
      subject = threaded ? undefined : (reSubject ?? 'Times for a quick call');
      break;
    }
    case 'reply': {
      const said = ctx.thread?.lastInboundBody ?? '';
      // they handed the student to someone they copied in: thank them, then speak to that person
      const handoff = handoffIn(said);
      if (handoff) {
        const ask = windowsText
          ? `Would you have ${minutes} minutes in the next couple of weeks to tell me about your team? ${cap1(windowsText)} would both work for me, or send me a time that suits you.`
          : `Would you have ${minutes} minutes in the next couple of weeks to tell me about your team?`;
        body = `${G}\n\nThank you for connecting me with ${handoff}, I really appreciate it.\n\nHi ${handoff}, great to meet you. I'm ${me}, ${pursuit(ctx)}. ${ask}\n\n${S}`;
        claims.push({ text: `${first} handed the student to ${handoff}`, kind: 'shared' });
        subject = threaded ? undefined : (reSubject ?? 'Re: your note');
        break;
      }
      // "ping me again in January": a short yes, and the student writes again then (no times now, no check-in)
      const later = laterIn(said);
      if (later) {
        body = `${G}\n\nCompletely understand, thank you for letting me know. I'll write again ${later}.\n\n${S}`;
        claims.push({ text: `they asked to talk ${later}`, kind: 'logistics' });
        subject = threaded ? undefined : (reSubject ?? 'Re: your note');
        break;
      }
      // their words win over the parsed time: "Thursday at 3pm" is confirmed as Thursday at 3pm, even when the stored
      // time says Friday at 11am (a parser slip, an edited message); the words are read again to find the date
      const ref = ctx.thread?.lastInboundAt ? new Date(ctx.thread.lastInboundAt) : undefined;
      const proposed = (ctx.thread?.proposedTimes ?? []).map((t) => rereadTime(t, ref, tz));
      const future = proposed.filter((t) => new Date(t.startIso).getTime() > now.getTime());
      // a positive reply (or a schedule card) moves to times; a plain question does not
      const wantsTimes =
        ctx.kind === 'schedule' || /positive|scheduling/.test(ctx.thread?.lastSignal ?? '') || !asks.length;
      const parts: string[] = [];
      let confirmed = false;
      let offeredTimes = false;
      // a meeting with them already on the calendar is the answer, not a reason to propose new times
      const withThem = (ctx.busy ?? []).filter((b) => b.withPerson && b.status !== 'cancelled');
      const isBooked = (iso: string) =>
        withThem.some(
          (b) => Math.abs(new Date(b.startIso).getTime() - new Date(iso).getTime()) < 30 * 60_000,
        );
      const booked =
        ctx.chat?.upcomingAt && new Date(ctx.chat.upcomingAt).getTime() > now.getTime()
          ? ctx.chat.upcomingAt
          : undefined;
      const unreadable = proposed.find((t) => t.unreadable);
      // the format they asked for is the format: "Zoom works for me" is not answered with an offer of a phone call
      const wantsVideo = /\b(zoom|video|google meet|meet link|teams|hangouts?|webex)\b/i.test(
        ctx.thread?.lastInboundBody ?? '',
      );
      const inviteLine = wantsVideo
        ? "I'll send a calendar invite with a video link."
        : "I'll send a calendar invite with a video link; if you'd rather do a phone call, just say so.";
      const free = future.find(
        (t) =>
          !t.unreadable &&
          !overlapsBusy(
            t.startIso,
            30,
            (ctx.busy ?? []).filter((b) => !b.withPerson),
          ),
      );
      if (booked && !future.some((t) => !isBooked(t.startIso))) {
        parts.push(
          // only that the meeting is on the calendar is known, not who sent the invite
          `I have us down for ${withZone(fmtWindow({ startIso: booked }, tz), tz, new Date(booked), ctx.person.timezone)}.`,
        );
        claims.push({ text: `meeting on the calendar ${booked}`, kind: 'logistics' });
        confirmed = true;
      } else if (free) {
        // a time they gave without a zone is confirmed as they gave it, with the zone the invite will use said once
        // (a partner on the West Coast may have meant theirs); a video call they asked for is not offered as a phone call
        const zone = zoneNote(tz, new Date(free.startIso), ctx.person.timezone);
        const zoneSaid = ZONE_WORD.test(free.raw) || ZONE_WORD.test(ctx.thread?.lastInboundBody ?? '');
        const clock = fmtTime(new Date(free.startIso), tz);
        parts.push(
          zoneSaid
            ? `${withZone(fmtWindow(free, tz), tz, new Date(free.startIso), ctx.person.timezone)} works. ${inviteLine}`
            : zone
              ? `${fmtWindow(free, tz)} works. I'll send a calendar invite for ${clock} ${zone}${wantsVideo ? ' with a video link' : ''}; if you meant another time zone, just say so.`
              : `${fmtWindow(free, tz)} works. I'll send a calendar invite${wantsVideo ? ' with a video link' : ''}.`,
        );
        claims.push({ text: `accepting ${free.raw}`, kind: 'logistics' });
        if (free.reread)
          claims.push({
            text: `"${free.raw}" read from their words, not the stored time`,
            kind: 'logistics',
          });
        confirmed = true;
      } else if (unreadable) {
        // the stored time contradicts their words and the words cannot be dated: confirm exactly what they wrote
        parts.push(`${cap1(strip(unreadable.raw))} works. ${inviteLine}`);
        claims.push({ text: `accepting "${unreadable.raw}" as written`, kind: 'logistics' });
        confirmed = true;
      } else if (booking) {
        // their booking link beats the student's own windows
        parts.push(
          pick(
            [
              "Thank you, I'll book a time through your link today.",
              "Thanks so much. I'll grab a slot through your link today.",
            ],
            seed,
            'reply-book',
          ),
        );
        claims.push({ text: 'booking through their link', kind: 'logistics' });
        confirmed = true;
      } else if (proposed.length) {
        const t = future[0] ?? proposed[0]!;
        const lead = future.length
          ? `${fmtWindow(t, tz)} is tight for me, sorry.`
          : `Sorry for the slow reply; ${fmtWindow(t, tz)} has already passed.`;
        parts.push(
          windowsText
            ? `${lead} Could you do ${windowsText} instead?`
            : `${lead} Could you send me another time that works?`,
        );
        claims.push({ text: `counter-proposing instead of ${t.raw}`, kind: 'logistics' });
        offeredTimes = true;
      } else if (ctx.thread?.lastSignal === 'reschedule') {
        parts.push(
          windowsText
            ? `No problem at all. Would ${windowsText} work instead? Even 15 minutes is plenty.`
            : "No problem at all. Send me a time that's easier and I'll make it fit; even 15 minutes is plenty.",
        );
        offeredTimes = true;
      } else if (wantsTimes && asks.length) {
        parts.push(pick(["That's great, thank you.", 'Thank you, that would be great.'], seed, 'sched'));
      } else {
        parts.push(pick(['Thanks for getting back to me.', 'Thank you for the reply.'], seed, 'reply-open'));
      }
      const questions: string[] = [];
      let willDo = false;
      for (const a of asks) {
        if (RESUME_ASK.test(a)) {
          // the resume goes with this reply, not "over today": the student attaches it (a reminder, not a line)
          const what = a.match(RESUME_ASK)![1]!.toLowerCase();
          const doc = what === 'cv' ? 'CV' : what;
          parts.push(pick([`I've attached my ${doc}.`, `My ${doc} is attached.`], seed, 'reply-resume'));
          if (!needsInput.includes('resume')) needsInput.push('resume');
          claims.push({ text: `answers: ${a}`, kind: 'logistics' });
        } else if (TIMES_ASK.test(a) && (!QUESTION_START.test(a) || /\b(work|free|available)\b/i.test(a))) {
          if (!confirmed && !offeredTimes) {
            parts.push(
              windowsText
                ? `Would either of these work for a quick call? ${windowsText}. If neither does, send me a time and I'll make it fit.`
                : ctx.user.schedulingLink
                  ? `Here's my calendar if it's easiest to grab a time: ${ctx.user.schedulingLink}`
                  : 'What times work for you over the next week or so?',
            );
            offeredTimes = true;
          }
        } else if (!isQuestionAsk(a)) {
          // "send me the posting once you've picked a team": a request is answered with a yes, never "good question"
          if (!willDo) {
            parts.push(pick(['Will do.', 'Will do, thank you.'], seed, 'reply-willdo'));
            willDo = true;
          }
          claims.push({ text: `agrees to: ${a}`, kind: 'logistics' });
        } else questions.push(a.replace(/[.?]+$/, ''));
      }
      // what the student's profile already says is answered here: when they graduate, what they are looking for
      const fromProfile: string[] = [];
      for (const q of [...questions]) {
        const a = profileAnswers(q, ctx, now);
        if (!a.length) continue;
        for (const x of a) if (!fromProfile.includes(x)) fromProfile.push(x);
        questions.splice(questions.indexOf(q), 1);
      }
      if (fromProfile.length) {
        parts.push(fromProfile.join(' '));
        // answered, the reply still moves things on: a call is offered, never forced
        if (!questions.length && !wantsTimes)
          parts.push(
            windowsText
              ? `Happy to tell you more on a quick call. Would either of these work? ${windowsText}.`
              : 'Happy to tell you more on a quick call whenever suits you.',
          );
        claims.push({ text: `answered from the profile: ${fromProfile.join(' ')}`, kind: 'about_user' });
      }
      if (questions.length) {
        if (ctx.answer?.trim()) parts.push(answerLine(questions[0]!, ctx.answer));
        // Orbit never answers for the student: the question is taken up on the call, so the reply is whole as it is
        else
          parts.push(
            questions.length > 1
              ? 'Good questions, and happy to walk you through all of it when we talk.'
              : 'Good question, and happy to walk you through it when we talk.',
          );
      }
      if (!confirmed && !offeredTimes && wantsTimes) {
        parts.push(
          windowsText
            ? `Would either of these work for a quick call? ${windowsText}. If neither does, send me a time and I'll make it fit.`
            : ctx.user.schedulingLink
              ? `Here's my calendar if it's easiest to grab a time: ${ctx.user.schedulingLink}`
              : "What times work for you over the next week or so? Send me a couple and I'll make one fit.",
        );
      }
      const topic = talkTopic(subjectTopic(ctx.thread?.subject));
      body = `${G}\n\n${parts.join(' ')}${confirmed ? `\n\nLooking forward to ${topic ? `hearing about ${topic}` : 'it'}.` : ''}\n\n${S}`;
      subject = threaded ? undefined : (reSubject ?? 'Re: your note');
      break;
    }
    case 'thank_you': {
      const when = whenLabel(meetingAt, now, tz);
      const advice = fact(['advice', 'preference'], (c) => !!pointPhrase(c));
      const offer = fact(['offer'], (c) => !!offerPhrase(c));
      const hook = advice ? undefined : fact(HOOK_TYPES, (c) => !!hookProposition(c));
      const thanks = `Thank you for making time ${when ?? 'to talk'}`;
      // Only what they said is stated. What the student felt or did about it is not in the data, so the note never
      // claims it ("I'm putting it to use this week"); the student can add it in the editor.
      let line1: string;
      const point = pointPhrase(advice?.c);
      if (point) {
        line1 = pointLine(thanks, point, seed);
        cite(advice);
      } else if (hook) {
        line1 = `${thanks}. It was good to hear more about your work, especially that ${firstPart(hookProposition(hook.c)!)}.`;
        cite(hook);
      } else if (ctx.takeaway?.trim()) {
        line1 = takeawayLine(thanks, ctx.takeaway, P, seed);
        claims.push({ text: `takeaway: ${strip(ctx.takeaway)}`, kind: 'about_person' });
      } else {
        // nothing they said is on record (no notes from the call): a plain thank-you that claims nothing, ready to send
        line1 = `${thanks}. I really appreciated you sharing how you got to where you are.`;
      }
      // an offer becomes the next step, never just a thank-you for it
      let line2 = '';
      let link: string | undefined;
      const next = offer ? offerNext(offer.c, ctx, 'thanks') : undefined;
      if (next) {
        line2 = ` ${next.text}`;
        if (next.resume && !needsInput.includes('resume')) needsInput.push('resume');
        link = next.link;
        cite(offer);
      }
      // a promise made in the conversation ("I will send my resume by Friday") is kept in the same note, and a resume
      // promised is attached to it rather than promised again
      const promise = (ctx.promises ?? []).map(promiseLine).find(Boolean);
      let line3 = '';
      if (promise) {
        claims.push({ text: `promise: ${promise}`, kind: 'logistics' });
        const attached = attachPromise(promise);
        if (attached) {
          if (!next?.resume) {
            line3 = ` ${attached}`;
            if (!needsInput.includes('resume')) needsInput.push('resume');
          } else {
            const rest = attached.match(/, and (I'll .*)$/)?.[1];
            line3 = rest ? ` As promised, ${rest}` : '';
          }
        } else line3 = ` ${promise}`;
      }
      const closers = [
        "I'll let you know how recruiting goes. Would it be alright to send a question your way if one comes up?",
        ...(/^thank/i.test(S.trim())
          ? [
              "I'll keep you posted on how recruiting goes. I really appreciate the time, and I hope it's alright to send a question your way if one comes up.",
            ]
          : [
              "I'll keep you posted on how recruiting goes. Thanks again for being so generous with your time.",
            ]),
      ];
      body = `${G}\n\n${line1}${line2}${line3}\n\n${pick(closers, seed, 'ty-close')}${link ? `\n\n${link}` : ''}\n\n${S}`;
      // Orbit's own draft stays inside the length it asks the student to keep to: a long note gets the short close
      if (wordsIn(body) > MAX_WORDS.thank_you)
        body = `${G}\n\n${line1}${line2}${line3}\n\nI'll let you know how recruiting goes.${link ? `\n\n${link}` : ''}\n\n${S}`;
      subject = threaded
        ? undefined
        : when
          ? `Thank you for ${when.replace(/^on /, '')}`
          : `Thank you, ${first}`;
      break;
    }
    case 'nurture': {
      if (ctx.reengage) {
        // they said "not this quarter": one short second try that quotes nothing but what they said
        const re = ctx.reengage;
        const when = sinceLabel(re.at, now, tz);
        claims.push({ text: `${first} said not ${re.said}`, kind: 'shared' });
        body = `${G}\n\nWhen we emailed${when ? ` ${when}` : ''}, you mentioned ${re.past}, so I wanted to try once more. ${
          formal
            ? `Would you have ${minutes} minutes in the next few weeks? I completely understand if it is still a busy stretch.`
            : `Would you have ${minutes} minutes sometime in the next few weeks? Completely understand if it's still a busy stretch, and thanks either way.`
        }\n\n${S}`;
        subject = threaded ? undefined : (reSubject ?? `${school} ${yl}, trying once more`);
        break;
      }
      const firm = firmKindOf({ title: P.title, org, industry: P.orgIndustry }, sector);
      const o = shortOrg(org);
      // writing again after their last message went quiet (a sign-off, a thanks, weeks ago) names the conversation and
      // gives a reason to write now, not only "Quick update"
      const t = ctx.thread;
      const reopen =
        !!ctx.reopen ||
        (!!t?.lastInboundAt &&
          !inboundNeedsAnswer(t, now) &&
          now.getTime() - new Date(t.lastInboundAt).getTime() > 21 * 86_400_000);
      // a live deal or a fundraise is never asked about in writing, and a note about their team's internal work
      // ("migrating its services to a new deployment system") reads as scraped: only something public or something
      // they said goes into a check-in
      const hook = fact(
        ['hook'],
        (c) =>
          !!hookProposition(c) &&
          !isConfidential(c.text, firm) &&
          (PUBLIC_HOOK.test(c.text) || /\b(said|mentioned|told)\b/i.test(c.text)),
      );
      const offer = fact(['offer'], (c) => !!offerNext(c, ctx, 'nurture'));
      const advice = fact(['advice', 'preference'], (c) => !!pointPhrase(c));
      const hope = fact(
        ['preference'],
        (c) =>
          c.you &&
          /^(wanted|wants|hoped|hopes|planned|plans)$/i.test(c.verb ?? '') &&
          /^to\s/.test(c.rest ?? ''),
      );
      const since = sinceLabel(meetingAt ?? (reopen ? ctx.thread?.lastInboundAt : undefined), now, tz);
      const talked = !!meetingAt;
      // (their firm as its people write it: "Goldman", never "Goldman Sachs" twice in one note)
      const topic = talkTopic(subjectTopic(ctx.thread?.subject))?.replace(org ?? '\u0000', o ?? org ?? '');
      // the introducer is part of the story ("after Sofia's intro"), and a check-in is a chance to thank them again
      const introBy =
        talked && ctx.chat?.referrerName ? ` after ${ctx.chat.referrerName.split(' ')[0]}'s intro` : '';
      const tc =
        ctx.targetCompany && org && normalizeCompany(ctx.targetCompany.name) === normalizeCompany(org)
          ? ctx.targetCompany
          : undefined;
      const intern = isInternCycle(ctx.user.cycleLabel);
      // the student's own update first; otherwise what is on record and is news to them (an application to their
      // company); "I'm recruiting this cycle" is no update, so without one the student is asked for it
      const typed = ctx.update?.trim() ? softLower(strip(ctx.update)) : undefined;
      const roleText = tc?.roleLabel
        ? roleWords(tc.roleLabel)
        : `${fnLabel} ${intern ? 'internship' : 'role'}`;
      const derived = tc
        ? tc.applied
          ? `I've applied for ${o ? `${possessive(o)} ` : 'the '}${roleText}`
          : `I'm planning to apply for ${o ? `${possessive(o)} ` : 'the '}${roleText} this cycle`
        : undefined;
      const update = typed ?? derived;
      // their news is the reason to write: a new role comes first
      const na = ctx.newAffiliation;
      const naTitle = na?.title?.replace(/\s*[,(].*$/, '').trim();
      // they talked after the change: the student knew, so it is not news ("Hope the new role ..." instead)
      const knewIt =
        !!meetingAt && !!na?.since && new Date(meetingAt).getTime() > new Date(na.since).getTime();
      const congrats = !!(na?.org && naTitle && !knewIt);
      const parts: string[] = [];
      if (congrats) {
        parts.push(
          `I saw you're now ${article(naTitle!)} ${naTitle} at ${shortOrg(na!.org)}. Congratulations, that's great to see.`,
        );
        claims.push({ text: `new role: ${na!.title} at ${na!.org}`, kind: 'about_person' });
      }
      const next = offer ? offerNext(offer.c, ctx, 'nurture') : undefined;
      const topicAbout = topic ? ` about ${topic}` : '';
      if (topic) claims.push({ text: `the thread was about ${topic}`, kind: 'shared' });
      if (introBy) claims.push({ text: `${ctx.chat!.referrerName} introduced them`, kind: 'shared' });
      // the update stands on its own: the note never claims it happened because of their advice, which Orbit
      // does not know
      if (reopen && askedForUpdate(ctx.thread?.lastInboundBody) && update)
        parts.push(`You asked me to keep you posted, so here's an update: ${update}.`);
      else if (reopen)
        parts.push(
          `Thanks again for ${talked ? (topic ? 'talking with me' : 'making time') : 'your help'}${since ? ` ${since}` : ''}${introBy}${topicAbout}.${
            update
              ? ` ${cap1(update)}.`
              : congrats || next
                ? ''
                : ' I wanted to check in and see how things are going.'
          }`,
        );
      else if (update)
        parts.push(
          `Quick update${since ? ` since we talked ${since}${introBy}${topicAbout}` : ''}: ${update}.`,
        );
      else if (!hook && !offer && !congrats)
        parts.push(`Wanted to check in${since ? ` since we talked ${since}` : ''}${introBy}${topicAbout}.`);
      // an open offer is taken up, not left in the notes, and then the note has one purpose: no line about their
      // team, no "No reply needed" after an ask
      if (next) {
        parts.push(next.text);
        if (next.resume && !needsInput.includes('resume')) needsInput.push('resume');
        cite(offer);
      } else if (hope) {
        // a wish about something they told the student ("I remember you wanted to move closer to the product side")
        parts.push(
          `I remember you ${theirWords(hope.c.text.replace(/^you /, ''))}, and I hope that's coming along.`,
        );
        cite(hope);
      } else if (advice && !reopen) {
        parts.push(`Thanks again for ${pointPhrase(advice.c)}.`);
        cite(advice);
      } else if (hook) {
        // one line about them, as a wish: "No reply needed" never follows a question. A note from after the
        // conversation is something the student saw, not something they said.
        const prop = firmHook(hookProposition(hook.c)!, o);
        const tense = hookTense(prop, now);
        const wish =
          tense === 'future'
            ? "Hope that's shaping up well."
            : tense === 'ongoing'
              ? "Hope it's going well."
              : 'Hope it went well.';
        // only a note that says they said it ("Alina mentioned ...") is put in their mouth
        const saidThen = /\b(said|mentioned|told)\b/i.test(hook.fact.text);
        parts.push(`${saidThen ? 'You mentioned' : 'I saw that'} ${prop}. ${wish}`);
        cite(hook);
      } else if (ctx.takeaway?.trim()) {
        parts.push(`Thanks again for ${takeawayPhrase(strip(ctx.takeaway), P)}.`);
        claims.push({ text: `takeaway: ${strip(ctx.takeaway)}`, kind: 'about_person' });
      }
      // a reason to write again after months (their company is on the student's list) earns one small ask
      const ask =
        reopen && tc && !next && !isFriend(P)
          ? `Would you have ${minutes} minutes in the next couple of weeks to tell me what ${o ?? 'the team'} looks for in ${intern ? 'interns' : 'new grads'}? Happy to do it over email if that's easier.`
          : undefined;
      const newRole = na?.title ? roleNoun(na.title) : undefined;
      // (no stock "Hope things are going well at X": it said nothing, and it was in every check-in)
      if (!hook && !congrats && !next && !ask && na?.org && newRole && knewIt && !na.observed)
        parts.push(`Hope the new role as ${article(newRole)} ${newRole} is going well.`);
      const close = next
        ? undefined
        : (ask ?? (congrats ? 'No need to reply. I wanted to say congratulations.' : 'No need to reply.'));
      body = `${G}\n\n${parts.join(' ')}${close ? `\n\n${close}` : ''}\n\n${S}`;
      subject = threaded
        ? undefined
        : congrats
          ? `Congratulations on the new role`
          : since?.startsWith('in ')
            ? `Quick update since ${since.slice(3)}`
            : `Quick update from ${school || ctx.user.firstName}`;
      break;
    }
    case 'congratulate': {
      const na = ctx.newAffiliation;
      const news = ctx.news?.trim();
      // "Anthropic" to "Anthropic PBC" is the same employer (a promotion), not a move
      const sameOrg =
        !!na?.org && !!na.previousOrg && normalizeCompany(na.org) === normalizeCompany(na.previousOrg);
      const newRole = na?.title ? roleNoun(na.title) : undefined;
      // where they landed, by their group when it is the same firm ("J.P. Morgan's Leveraged Finance group"); the
      // employer they left is never named (it reads as a job-change alert, and as being watched)
      const naOrg = na?.org ? shortOrg(na.org)! : undefined;
      const landed =
        naOrg && P.group && P.org && normalizeCompany(P.org) === normalizeCompany(na!.org!)
          ? orgGroup(naOrg, P.group, sector)
          : naOrg;
      let lead: string | undefined;
      // "just saw the news" only when it is news: not when they have talked since it happened, and not for a change
      // Orbit only noticed on an import (advice or an offer noted after the change means they have talked since)
      const after = (iso: string | undefined) =>
        !!iso && !!na?.since && new Date(iso).getTime() > new Date(na.since).getTime();
      const talkedSince =
        after(meetingAt) ||
        facts.some((f) => ['advice', 'offer', 'preference'].includes(f.type) && after(f.occurredAt));
      const recent =
        !!na?.since && !na.observed && now.getTime() - new Date(na.since).getTime() < 60 * 86_400_000;
      const fresh = recent && !talkedSince;
      if (na?.org && newRole && sameOrg) {
        const name = [na.org.trim(), na.previousOrg!.trim()].sort((a, b) => a.length - b.length)[0];
        lead = `Congratulations on your new role as ${article(newRole)} ${newRole} at ${shortOrg(name)}.`;
      } else if (landed) {
        // the role goes with the firm when no group says where ("joined Hex as a founding engineer")
        const as = landed === naOrg && newRole ? ` as ${article(newRole)} ${newRole}` : '';
        lead = fresh
          ? `I just saw that you joined ${landed}${as}. Congratulations.`
          : pick(
              [`Congratulations on joining ${landed}${as}.`, `Congratulations on the move to ${naOrg}${as}.`],
              seed,
              'congrats',
            );
      } else if (newRole) lead = `Congratulations on your new role as ${article(newRole)} ${newRole}.`;
      else if (news) {
        const what = softLower(strip(news).replace(/^(congratulations|congrats) on\s+/i, ''));
        lead = `Just saw the news about ${what}. Congratulations.`;
      }
      if (!lead) {
        // no news on record: a congratulations on nothing named reads as a form letter, so it is a plain check-in
        body = `${G}\n\nI wanted to check in and see how things are going${org ? ` at ${shortOrg(org)}` : ''}.\n\n${S}`;
        subject = threaded ? undefined : 'Checking in';
        break;
      }
      claims.push({ text: `news: ${lead}`, kind: 'about_person' });
      const parts = [lead];
      if (recent)
        parts.push(
          pick(
            ['I hope the first few weeks have been good.', 'Hope the new role is off to a good start.'],
            seed,
            'congrats-wish',
          ),
        );
      // the note picks the thread back up: what they told the student, and an offer they made, taken up gently
      // ("once you've settled in"); nothing the student did about it is claimed
      const advice = fact(
        ['advice', 'preference'],
        (c) => !!pointPhrase(c) && !/^you (wanted|wants|hoped|hopes|planned|plans)\b/.test(c.text),
      );
      if (advice) {
        parts.push(`Thanks again for ${pointPhrase(advice.c)}.`);
        cite(advice);
      }
      // with no advice on record, what they said they wanted, as a hope, never as "a great fit" the student cannot know
      const tie = advice
        ? undefined
        : fact(
            ['preference'],
            (c) =>
              c.you &&
              /^(wanted|wants|hoped|hopes|planned|plans)$/i.test(c.verb ?? '') &&
              /^to\s/.test(c.rest ?? ''),
          );
      if (tie) {
        parts.push(
          `I remember you saying you ${theirWords(tie.c.text.replace(/^you /, ''))}, and I hope the new role is a step that way.`,
        );
        cite(tie);
      }
      const offer = fact(['offer'], (c) => !!offerNext(c, ctx, 'nurture'));
      const later = offer ? laterOffer(offer.c, ctx) : undefined;
      if (later) {
        parts.push(later);
        cite(offer);
      }
      // "well deserved" is for someone the student knows; from a stranger it is presumptuous
      const knows = knowsStudent(ctx) || P.strength >= 0.35;
      if (!advice && !tie && !later && knows && !sameOrg)
        parts[0] = parts[0]!.replace(/\.$/, ', well deserved.');
      // the news and the wish, then (when there is one) the thread picked back up
      const [head, ...rest] = parts;
      const wish = recent ? rest.shift() : undefined;
      body = `${G}\n\n${[head, wish].filter(Boolean).join(' ')}${rest.length ? `\n\n${rest.join(' ')}` : ''}\n\n${S}`;
      subject = threaded
        ? undefined
        : naOrg && !sameOrg
          ? `Congratulations on the move to ${naOrg}`
          : 'Congratulations';
      break;
    }
    case 'referral_ask': {
      const tc = ctx.targetCompany;
      const company = tc?.name ?? org;
      // no company on record to ask about: a referral ask cannot name one, so the note is the check-in
      if (!company) {
        const out = generateDraft({ ...ctx, kind: 'nurture' });
        return { ...out, kind: 'nurture' };
      }
      const co = shortOrg(company)!;
      const firm = firmKindOf({ title: P.title, org: company, industry: P.orgIndustry }, sector);
      // only an offer to refer (or to pass the resume along) is a reason to ask for one; a practice case or a memo
      // template they offered is not recast as a referral offer
      const offer = fact(
        ['offer'],
        (c) =>
          c.you &&
          /\b(refer|referral|pass (along )?my (resume|name|application)|flag|put in a (good )?word|put my name in|forward my (resume|application)|submit my name|recommend me)\b/i.test(
            c.text,
          ),
      );
      // an intro they offered is the ask, not a referral they never offered
      const introOffer = offer
        ? undefined
        : fact(['offer'], (c) => c.you && /\b(introduce me|connect me|put me in touch)\b/i.test(c.text));
      const label = tc?.roleLabel?.trim();
      const fits = functionFits(functionFor(P.title, ctx.user.targetFunctions), P.title, firm);
      // no role on record, and their side of the firm does not hire for what the student is after (a software
      // engineering student and an M&A banker): a referral ask does not fit, so the note is the check-in
      if (!label && !fits && !offer && !introOffer) {
        const out = generateDraft({ ...ctx, kind: 'nurture' });
        return { ...out, kind: 'nurture' };
      }
      // no role on record: "the internship" or "the open role", never a function Orbit would have to guess, never
      // a blank
      const role = label
        ? /\b(role|internship|position|program|programme|req)$/i.test(label)
          ? label
          : `${label} role`
        : isInternCycle(ctx.user.cycleLabel)
          ? 'internship'
          : 'open role';
      const req = tc?.reqId
        ? ` (req ${tc.reqId}${tc.link ? ', link below' : ''})`
        : tc?.link
          ? ' (link below)'
          : '';
      const spoke = ctx.chat?.completedAt || ctx.chat?.meetingAt;
      // "in May", "last week": how people place a conversation, never "on May 11" from the calendar
      const when = spoke ? (sinceLabel(meetingAt, now, tz) ?? whenLabel(meetingAt, now, tz)) : undefined;
      const otherCompany = !!org && normalizeCompany(company) !== normalizeCompany(org);
      const applied = !!tc?.applied;
      const applyLine = applied
        ? `I've applied for the ${role} at ${co}${req}.`
        : `I'm applying for the ${role} at ${co}${req}.`;
      const friend = isFriend(P);
      if (!spoke && !offer && !introOffer) {
        if (!friend) {
          // No conversation yet: a referral ask (even one dressed as a process question) is the wrong first message.
          // It is the conversation ask, with the application as one clause of context.
          const out = generateDraft({
            ...ctx,
            kind: 'outreach',
            applicationLine: applied
              ? `I've applied for ${possessive(co)} ${label ? roleWords(label) : 'internship'}.`
              : undefined,
          });
          return { ...out, kind: 'outreach' };
        }
        // a friend gets a direct, gracious ask, never a coy process question, and a line of reconnection first when
        // it has been a while
        claims.push({ text: `${first} knows the student personally`, kind: 'shared' });
        const back = ctx.history?.lastAt
          ? `${reconnectLine(ctx, { kind: 'prior_thread', text: '', lastAt: ctx.history.lastAt, lastInbound: ctx.history.lastInbound }, now)} `
          : '';
        body = `${G}\n\n${back}${applyLine} Would you be comfortable referring me, or flagging my application to the recruiting team? My resume is attached. Totally fine if not, I know it puts your name on it.${tc?.link ? `\n\n${tc.link}` : ''}\n\n${S}`;
        if (!needsInput.includes('resume')) needsInput.push('resume');
        subject = `${co} ${label ? role : 'application'}, a small ask`;
        break;
      }
      let open: string;
      if (offer) {
        const t = reported(theirWords(offer.c.text).replace(/^you offered\b/, 'you kindly offered'));
        open = `When we spoke${when ? ` ${when}` : ''}, ${t}, so I wanted to follow up.`;
        cite(offer);
      } else if (introOffer) {
        const t = reported(theirWords(introOffer.c.text).replace(/^you offered\b/, 'you kindly offered'));
        open = `When we spoke${when ? ` ${when}` : ''}, ${t}. I'd love to take you up on that.`;
        cite(introOffer);
      } else open = `Thanks again for talking with me${when ? ` ${when}` : ''}.`;
      // a different function at a tech company (a designer, for an engineering role) passes the name along; they
      // do not refer into a team they are not on
      const theirFn = titleFunction(P.title);
      const roleFn = titleFunction(label);
      const crossFn = sector === 'tech' && !!theirFn && !!roleFn && theirFn !== roleFn && theirFn !== 'swe';
      let askLine: string;
      if (introOffer) askLine = 'I can send a two-line blurb and my resume so the intro takes you a minute.';
      else if (otherCompany)
        askLine = `I know you're at ${shortOrg(org)}, but if you know anyone at ${co} who'd be comfortable flagging my application, an intro would mean a lot.`;
      else if (offer)
        askLine =
          sector === 'tech' && !crossFn
            ? applied
              ? 'My resume is attached in case it helps.'
              : "I haven't submitted through the portal yet, so the referral can go in first. My resume is attached."
            : "My resume is attached so it's easy to pass along.";
      else if (crossFn)
        askLine = `Would you be comfortable passing my name to the recruiter or the hiring manager for the role? My resume is attached.`;
      else if (sector === 'tech')
        askLine = applied
          ? 'Would you be willing to add a referral for my application? My resume is attached.'
          : 'Would you be willing to refer me before I submit through the portal? My resume is attached.';
      else
        askLine = `Would you be comfortable flagging my name to the recruiting team? My resume is attached.`;
      if (!introOffer && !needsInput.includes('resume')) needsInput.push('resume');
      // they asked for the posting ("send me the posting"): it goes in, or the student is asked for it, with the
      // team when they made picking one the condition
      const said = `${offer?.fact.text ?? ''} ${ctx.thread?.lastInboundBody ?? ''}`;
      // an offer to refer "when the posting goes up" waits on the posting too
      const wantsPosting =
        !tc?.link &&
        (/\b(send|share|forward|pass)\b[^.?!]{0,40}\b(posting|job (link|id|description)|req(uisition)?|link to the (role|job))\b/i.test(
          said,
        ) ||
          /\b(when|once|after|as soon as)\b[^.?!]{0,30}\b(posting|req|role)\b[^.?!]{0,20}\b(goes up|is up|opens|is live|posted)\b/i.test(
            offer?.fact.text ?? '',
          ));
      const wantsTeam = /\b(picked|chosen|choose|pick|decided on)\b[^.?!]{0,15}\bteam\b/i.test(said);
      // an offer is not hedged ("completely fine if not" to someone who offered reads as not having listened)
      const out = offer || introOffer ? '' : ' Completely fine if not.';
      // one sentence of fit, when there is one on record
      const fitLine = ctx.user.credibility
        ? ` Most relevant to the role, I ${softLower(strip(ctx.user.credibility))}.`
        : '';
      body = `${G}\n\n${open} ${applyLine}${fitLine} ${askLine}${out}${wantsPosting ? `\n\nI'll follow up with ${wantsTeam ? 'the team I picked and ' : ''}the link to the posting as soon as it's up.` : ''}\n\n${S}`;
      subject = !label
        ? `${co}, a small ask`
        : applied
          ? `Quick update + applied to ${co} ${role}`
          : `${co} ${role}, a small ask`;
      if (tc?.link) body = body.replace(`\n\n${S}`, `\n\n${tc.link}\n\n${S}`);
      break;
    }
    case 'intro_request': {
      const t = ctx.target;
      if (!t?.name) {
        // nobody named yet: the ask is who they would suggest, so the note is whole without a name
        body = `${G}\n\nSmall ask. Is there anyone ${org ? `at ${shortOrg(org)} ` : ''}you'd suggest I talk to about ${fnLabel}? If someone comes to mind and you'd be comfortable making a short intro, I can send a two-line note you could forward.\n\nAnd if it's not a good fit to ask, no worries at all.\n\n${S}`;
        subject = threaded ? undefined : 'A small ask';
        break;
      }
      const tFirst = t.firstName ?? t.name.split(' ')[0]!;
      const tRole = roleNoun(t.title);
      const tOrg = shortOrg(t.org);
      // a colleague at their own firm needs no title or firm: they know who Lucas is
      const sameFirm = !!t.org && !!org && normalizeCompany(t.org) === normalizeCompany(org);
      const desc = sameFirm
        ? ''
        : tRole
          ? `, ${article(t.title!)} ${t.title}${tOrg ? ` at ${tOrg}` : ''}`
          : tOrg
            ? ` at ${tOrg}`
            : '';
      // the credibility line goes in the blurb only when it means something to the target (an engineer, a founder)
      const targetSector = sectorOf({ title: t.title, org: t.org }, ctx.user.targetFunctions);
      const credFits =
        !!ctx.user.credibility &&
        targetSector === 'tech' &&
        /\b(engineer|engineering|developer|cto|founder|product)\b/i.test(t.title ?? '');
      const cred = credFits
        ? ` ${ctx.user.firstName} ${softLower(strip(ctx.user.credibility!))}, and`
        : ` ${ctx.user.firstName}`;
      const link =
        ctx.connection?.kind === 'shared_employer' && ctx.connection.sharedOrg
          ? ` I noticed you two worked together at ${ctx.connection.sharedOrg}.`
          : '';
      // the topic is said once, in the note, to the person it is forwarded to ("your move from coverage into the
      // sponsors group", "how you chose the healthcare practice"); the message to the connector only asks
      const toYou = (x: string) =>
        x
          .replace(/\btheir\b/g, 'your')
          .replace(/\bthey\b/g, 'you')
          .replace(/\bthem\b/g, 'you')
          .replace(new RegExp(`\\b${tFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'s\\b`, 'g'), 'your');
      const blurbTopic = t.why
        ? toYou(strip(t.why))
        : tRole
          ? `your path to ${tRole}${tOrg ? ` at ${tOrg}` : ''}`
          : `your work${tOrg ? ` at ${tOrg}` : ''}`;
      const blurb = `"Hi ${tFirst}, ${ctx.user.fullName} is ${me}, ${pursuit(ctx, { late: true })}.${cred} would love 15 minutes to hear about ${blurbTopic}."`;
      // the conversation they had comes first; the ask follows it
      const since = meetingAt ? (sinceLabel(meetingAt, now, tz) ?? whenLabel(meetingAt, now, tz)) : undefined;
      const lead = meetingAt
        ? `Thanks again for talking with me${since ? ` ${since}` : ''}. One small ask: would you be comfortable introducing me to ${t.name}${desc}?`
        : `Small ask. Would you be comfortable introducing me to ${t.name}${desc}?`;
      body = `${G}\n\n${lead}${link} If so, here's a short note you could forward:\n\n${blurb}\n\nAnd if it's not a good fit to ask, no worries at all.\n\n${S}`;
      // the ask is sized to the tie (drafts/introAsk.ts): a thin one, the student's to this person or this person's
      // to the target, is asked first whether they know them well enough, with the note offered and not sent
      const shape = introAskShape({
        hasTarget: true,
        offered: t.offered,
        tie: ctx.person.strength,
        talked: !!meetingAt || !!ctx.history?.repliedEver,
        knows: t.knows,
      });
      if (shape === 'check') {
        const reason = t.whyLine
          ? ` ${t.whyLine.replace(/\.?$/, '.')}`
          : ` I'd love 15 minutes with ${tFirst} to hear about ${t.why ? strip(t.why) : tRole ? `their path to ${tRole}` : 'their work'}.`;
        // "Lucas Fischer, an engineering manager at Evercore," closes the aside it opens
        const who = `${t.name}${desc}${desc.startsWith(',') ? ',' : ''}`;
        const ask = meetingAt
          ? `Thanks again for talking with me${since ? ` ${since}` : ''}. One small ask: do you know ${who} well enough to introduce us?`
          : `Small ask. Do you know ${who} well enough to introduce us?`;
        body = `${G}\n\n${ask}${reason}${link} If so, I can send a short note you could forward.\n\nAnd if not, no worries at all.\n\n${S}`;
      } else if (t.noteBelow) {
        // four lines at most: the ask, why this person, what the two share, and the out; the note follows on its own
        const why = t.whyLine ? ` ${t.whyLine.replace(/\.?$/, '.')}` : '';
        body = `${G}\n\n${lead}${why}${link} If you think ${tFirst} would be open to it, there's a short note below you could forward.\n\nNo worries at all if not.\n\n${S}`;
      }
      claims.push({ text: `target: ${t.name}`, kind: 'logistics' });
      subject = threaded ? undefined : `Small ask: intro to ${t.name}?`;
      if (t.offered) {
        // following up on an intro they offered: name the offer, make forwarding a two-second task
        const offerBlurb = `"Hi ${tFirst}, ${ctx.user.fullName} is ${me}, ${pursuit(ctx, { late: true })}.${cred} would love 15 minutes to hear about ${t.why ? blurbTopic : `your work${tOrg ? ` at ${tOrg}` : ''}`}."`;
        body = `${G}\n\nWhen we spoke, you kindly offered to introduce me to ${t.name}. If that's still easy, here's a short note you could forward so it takes no time:\n\n${offerBlurb}\n\nAnd if the timing isn't right anymore, no worries at all. Thanks again for offering.\n\n${S}`;
        subject = threaded || ctx.thread ? undefined : `Intro to ${t.name}`;
      }
      break;
    }
    case 'report_back': {
      const rb = ctx.reportBack;
      const tName = rb?.targetName ?? 'them';
      const tFirst = tName.split(' ')[0]!;
      const typed = rb?.line?.trim() || ctx.takeaway?.trim();
      const line = typed ? strip(typed) : undefined;
      // the introducer enjoys hearing one thing from the conversation, so a report-back without one asks for it; a
      // non-event is not reported ("I've followed up"), and the student promises one report, once
      let text: string;
      if (rb?.outcome === 'spoke') {
        text = `Thanks again for connecting me with ${tFirst}. We spoke ${rb?.when ?? 'last week'}, and ${line ? lowerFirstWord(line) : 'it was really helpful'}. Really appreciate you making it happen, and I'll keep you posted on how recruiting goes.`;
      } else if (rb?.outcome === 'declined')
        text = `Thanks again for connecting me with ${tFirst}. The timing didn't work out on ${tFirst}'s end this cycle, which is completely fair. I really appreciate you making the intro, and I'll keep you posted on how recruiting goes.`;
      else
        text = `Thanks again for connecting me with ${tFirst}, I really appreciate it. I've written to ${tFirst} and will let you know how it goes once we've talked.`;
      body = `${G}\n\n${text}\n\n${S}`;
      claims.push({ text: `report back on ${tName}`, kind: 'logistics' });
      if (line) claims.push({ text: `takeaway: ${line}`, kind: 'shared' });
      subject = threaded ? undefined : `Thank you for the intro to ${tFirst}`;
      break;
    }
  }
  if (subject && BANNED_SUBJECT_PATTERNS.some((re) => re.test(subject!)))
    subject = `${school ? `${school} ${yl}, ` : ''}question about ${org ?? 'your path'}`;
  if (subject && !/^re:/i.test(subject)) subject = finishSubject(subject, ctx, { school, year: yl });
  if (ctx.channel === 'linkedin' && ctx.kind !== 'outreach') subject = undefined;
  let finalBody = body.replace(/[ \t]+\n/g, '\n').trim();
  // a first message on LinkedIn is a chat message: it ends with its question, with no "Thanks, Name" block under it
  // (LinkedIn shows who it is from). The student's own writing style, when it signs off, still does.
  const signs = !!(personalStyle(ctx.styleCard) && ctx.styleCard.signoffs[0]);
  const signed = `\n\n${S}`;
  if (
    ctx.channel === 'linkedin' &&
    ctx.kind === 'outreach' &&
    !introReply &&
    !signs &&
    finalBody.endsWith(signed)
  )
    finalBody = finalBody.slice(0, -signed.length).trimEnd();
  // the length the student chose in Settings, Writing style (only once they set their style by hand)
  finalBody = shapeLength(finalBody, ctx.styleCard, kind, MAX_WORDS[kind] ?? 100);
  // a "Dear" letter is written without contractions throughout, never "Dear Grace, I'm ..."; so is everything from a
  // student whose own sent mail has none (a learned card), but not a preset to a friend
  if ((personalStyle(ctx.styleCard) && ctx.styleCard.contractions === false) || /^Dear\b/.test(finalBody))
    finalBody = expandContractions(finalBody);
  // a phrase the student said they never use does not appear in their name
  if (ctx.styleCard.avoid?.length) finalBody = stripAvoided(finalBody, ctx.styleCard.avoid);
  return {
    subject,
    body: finalBody,
    // whatever wrote it above, a note leaves here at 200 characters or fewer
    bodyShort: bodyShort && fitConnectionNote(bodyShort),
    claims,
    needsInput,
    opening: firstSentence(finalBody),
    sector,
    register,
    kind,
    introReply,
    ...(writtenChannel ? { channel: writtenChannel } : {}),
    ...(holdUntil ? { holdUntil } : {}),
  };
}

/** The questions in their message, one per sentence that ends in "?", when the triage step found none. */
function questionsIn(text: string | undefined): string[] {
  if (!text) return [];
  const body = text.split(/\n\s*(?:On .{0,120}wrote:|-{2,}|From: )/)[0]!;
  return (
    (body.match(/[^.!?\n]+\?/g) ?? [])
      .map((q) => q.trim())
      .filter((q) => q.split(/\s+/).length >= 3)
      // "Would Thursday at 2pm work?" is a time they offered, which the scheduling reply answers, not a question
      .filter(
        (q) =>
          !TIMES_ASK.test(q) &&
          !/\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\b(tomorrow|next week|this week)\b/i.test(
            q,
          ),
      )
  );
}

/** A question about the student that their profile answers: when they graduate, what they are looking for. */
function profileAnswers(q: string, ctx: DraftContext, now: Date): string[] {
  const out: string[] = [];
  if (
    /\bgraduat|\bclass of\b|\bwhat year\b|\bfinish(ing)? (school|your degree)\b/i.test(q) &&
    ctx.user.gradYear
  ) {
    const year = ctx.user.gradYear;
    out.push(
      year < now.getFullYear() || (year === now.getFullYear() && now.getMonth() > 5)
        ? `I graduated in ${year}.`
        : `I graduate in ${year}.`,
    );
  }
  if (
    /\b(what|which) (kind of |sort of |type of )?(roles?|positions?|jobs?)\b|\bwhat are you looking (at|for)\b|\bwhat kind of (work|job)\b/i.test(
      q,
    )
  )
    out.unshift(`I'm ${pursuit(ctx)}.`);
  return out;
}

/** The most a subject line runs to: a subject reads at a glance in an inbox, and a short one is opened more. */
const SUBJECT_MAX_WORDS = 6;
const SUBJECT_LIMIT = 45;

/**
 * Every new email's subject, finished the same way: no "quick question" (inbox filters and readers both read it as a
 * pitch), the student's never rules kept (no class year for one who is not to be called a student, no school for one
 * who asked), a bare "Congratulations" made specific, and at most six words and 45 characters (a "School year, ..."
 * lead-in goes first, then trailing words).
 */
export function finishSubject(
  subject: string,
  ctx: Pick<DraftContext, 'user' | 'kind'>,
  me: { school?: string; year?: string },
): string {
  const never = { school: forbidsSchool(ctx.user.neverDo), student: forbidsStudent(ctx.user.neverDo) };
  let s = subject.replace(/\bquick question\b/gi, (m) => (m[0] === 'Q' ? 'Question' : 'question')).trim();
  const lead = me.school && me.year ? `${me.school} ${me.year}, ` : undefined;
  if (lead && s.startsWith(lead)) {
    const rest = s.slice(lead.length);
    const keep = never.school
      ? never.student
        ? ''
        : `${cap1(me.year!)}, `
      : never.student
        ? `${me.school}, `
        : lead;
    s = `${keep}${keep ? rest : cap1(rest)}`;
  }
  if (never.student)
    s = s.replace(/\bFellow (\S+ )?student,\s*/i, '').replace(/^(\p{Ll})/u, (c) => c.toUpperCase());
  if (/^congratulations$/i.test(s)) s = 'Congratulations on the new role';
  // the title of a piece they wrote is the one subject that says what this is: it may run a little long
  if (
    /^your (post|article|talk|piece|essay|paper|podcast|interview|video|thread|newsletter|book)\b/i.test(s) &&
    s.length <= 70
  )
    return s;
  // who suggested writing is the strongest subject there is, said whole
  if (/ suggested I (write|get in touch|reach)/.test(s) && s.length <= SUBJECT_LIMIT) return s;
  // a move says where they went, never only where they came from
  const fits = (x: string) => x.split(/\s+/).length <= SUBJECT_MAX_WORDS && x.length <= SUBJECT_LIMIT;
  const move = s.match(/^Your move from .+ to (.+)$/);
  if (move && !fits(s)) s = `Your move to ${move[1]}`;
  // a "School year, ..." lead-in is the first thing to go
  if (!fits(s) && /^[^,]{2,40}, /.test(s)) s = cap1(s.replace(/^[^,]{2,40}, /, ''));
  if (!fits(s)) {
    const words = s.split(/\s+/);
    while (words.length > 2 && !fits(words.join(' '))) words.pop();
    // never end on a dangling "to", "on", "about", "your" or "the"
    while (
      words.length > 2 &&
      /^(to|on|about|your|the|a|an|at|of|for|and|my)$/i.test(words[words.length - 1]!)
    )
      words.pop();
    s = words.join(' ');
  }
  return s;
}

/** "He walked me through ..." after "and": "he walked me through ...", keeping "I" and names. */
function lowerFirstWord(s: string): string {
  return /^(He|She|They|It|We|The|A|An|His|Her|Their)\b/.test(s) ? lower1(s) : s;
}

/** Something public about them or their firm, or something they said: the only kind of note a check-in writes back. */
const PUBLIC_HOOK =
  /\b(hiring|hire|launch\w*|announc\w*|publish\w*|released?|won|promot\w*|joined|spoke|speaking|keynote|podcast|article|post|book|opened|opening)\b/i;

/**
 * What the conversation was about, from the thread's subject, said the way people say it: "Postgres or
 * Elasticsearch?" was about "choosing between Postgres and Elasticsearch", never the subject line pasted in.
 */
function talkTopic(t: string | undefined): string | undefined {
  if (!t) return t;
  const either = t.match(/^([\w.+#-]+(?: [\w.+#-]+)?) or ([\w.+#-]+(?: [\w.+#-]+)?)$/i);
  if (either) return `choosing between ${either[1]} and ${either[2]}`;
  const before = t.match(/^([a-z]+) before ([a-z]+)$/i);
  if (before) return `doing ${before[1]} before ${before[2]}`;
  return t;
}

/**
 * An offer they made, picked back up after a change on their side ("once you've settled in"), never pushed: a
 * referral promised for when a posting goes up waits for the posting.
 */
function laterOffer(c: FactClause, ctx: DraftContext): string | undefined {
  if (!c.you || !c.rest) return undefined;
  const v = (c.verb ?? '').toLowerCase();
  if (!/^(offered|volunteered|agreed|promised)$/.test(v) && !(v === 'said' && /^you'd be /.test(c.rest)))
    return undefined;
  const r = theirWords(reported(c.rest.replace(/^(to|you'd be happy to|you'd be glad to)\s+/i, '')));
  const when = /\s+(when|once|after|as soon as)\b.*$/i;
  if (/\b(refer me|referral)\b/i.test(r) && when.test(r) && !ctx.targetCompany?.link)
    return `Once the posting is up, I'll send it your way, if your offer to ${r.replace(when, '')} still stands.`;
  return `Once you've settled in, if your offer to ${r} still stands, I'd love to take you up on it. No rush at all.`;
}

/**
 * The student's answer to their question with a lead-in, so a bare fragment ("Mostly healthcare and operations work,
 * since ...") does not read like a form field: "As for teams, mostly healthcare and operations work, since ...".
 */
function answerLine(question: string, answer: string): string {
  const a = strip(answer);
  const noun = question.match(
    /\b(?:which|what)\s+(?:kinds? of\s+|types? of\s+)?([a-z]+(?:\s+[a-z]+)?)\b/i,
  )?.[1];
  const full = /^(I|I'm|I've|I'd|My|We)\b/.test(a);
  if (!noun || /^(are|is|do|does|would|could|you|time|times)\b/i.test(noun) || /^(as for|on|for)\b/i.test(a))
    return `${cap1(a)}.`;
  const what = noun.split(' ')[0]!.toLowerCase();
  // "As for teams, ..." for a plural noun; anything else reads better without a lead-in
  if (!/[^s]s$/.test(what)) return `${cap1(a)}.`;
  return `As for ${what}, ${full ? a : lower1(a)}.`;
}

/** A role label as words in a sentence: "Software Engineering Intern" is "software engineering internship". */
function roleWords(label: string): string {
  const l = lowerPhrase(label.trim()).replace(/\bintern$/, 'internship');
  return /\b(internship|role|program|programme|position)$/.test(l) ? l : `${l} role`;
}

/**
 * What the student does with an offer the person made: the next step, never only "thanks also for offering ...". A
 * practice case is taken up with a time, an intro with a blurb, a template or a pointer with a plain "I'd love
 * that", a resume to pass along is attached, and a referral promised "when the posting goes up" gets the posting
 * once it is on record (`resume`: the note says the resume is attached, so the student attaches it).
 */
function offerNext(
  c: FactClause,
  ctx: DraftContext,
  mode: 'thanks' | 'nurture',
): { text: string; resume?: boolean; link?: string } | undefined {
  if (!c.you || !c.rest) return undefined;
  const v = (c.verb ?? '').toLowerCase();
  if (!/^(offered|volunteered|agreed|promised)$/.test(v) && !(v === 'said' && /^you'd be /.test(c.rest)))
    return undefined;
  const r = theirWords(reported(c.rest.replace(/^(to|you'd be happy to|you'd be glad to)\s+/i, '')));
  const lead =
    mode === 'thanks' ? `Thanks also for offering to ${r}.` : `When we spoke, you offered to ${r}.`;
  const org = ctx.person.org;
  const tc =
    ctx.targetCompany && (!org || normalizeCompany(ctx.targetCompany.name) === normalizeCompany(org))
      ? ctx.targetCompany
      : undefined;
  if (
    /\b(refer me|referral|(pass|forward|send|share|submit|put)\s+(along\s+)?my (resume|name|application))\b/i.test(
      r,
    )
  ) {
    const later = /\b(when|once|after|as soon as)\b.*\b(posting|role|req|opening|application|team)\b/i.test(
      r,
    );
    if (later && !tc?.applied && !tc?.link)
      // nothing to act on yet: the posting is not up, or the student has not picked the team
      return { text: `${lead} I'll send the posting as soon as it's live.` };
    const posting = tc?.link ? ', along with the posting (link below)' : '';
    return {
      text: `${lead} I've attached my resume${posting} so it's easy to pass along${mode === 'nurture' ? ' if the offer still stands' : ''}.`,
      resume: true,
      link: tc?.link,
    };
  }
  if (/^introduce me\b|^connect me\b|^put me in touch\b/i.test(r))
    return {
      text: `${lead} I'd love to take you up on that, and I can send a two-line blurb to make it easy.`,
    };
  if (/\b(practice|mock) (case|interview)s?\b|\bcase prep\b|\b(review|look over|go over) my\b/i.test(r))
    return { text: `${lead} I'd love to take you up on that. Would sometime in the next few weeks work?` };
  if (/^(share|send|show)\b/i.test(r)) return { text: `${lead} I'd love to see it whenever it's easy.` };
  if (/^(tell|let) me\b/i.test(r)) return { text: `${lead} I'd love to hear whenever you have a minute.` };
  return { text: `${lead} I'd love to take you up on that.` };
}

/**
 * A promise to send the resume, kept as an attachment: "As promised, my resume is attached." (and anything else in
 * the promise stays a promise: "..., and I'll send the marketplace project link by Friday."). Undefined when the
 * promise is not about the resume.
 */
function attachPromise(promise: string): string | undefined {
  const m = promise.match(/^As promised, I'll (.+)\.$/);
  if (!m) return undefined;
  const clauses = m[1]!.split(/,?\s+and\s+(?=(?:send|share|email|forward|introduce|connect|follow|get)\b)/i);
  const at = clauses.findIndex((c) => /^(send|share|email|forward)\b.*\bmy (resume|cv)\b/i.test(c));
  if (at < 0) return undefined;
  // "send my resume and the project link by Friday": the resume is attached, the rest is still a promise
  const objs = clauses[at]!.replace(/^(send|share|email|forward)\s+/i, '');
  const deadline = objs.match(/\s+(?:by|on|before|today|tomorrow|this|next)\b.*$/)?.[0] ?? '';
  const items = objs
    .slice(0, objs.length - deadline.length)
    .replace(/\bmy (resume|cv)\b(\s+and\s+)?/i, '')
    .replace(/\s+and\s*$/i, '')
    .trim();
  const rest = [...(items ? [`send ${items}${deadline}`] : []), ...clauses.filter((_, i) => i !== at)];
  return `As promised, my resume is attached${rest.length ? `, and I'll ${rest.join(' and ')}` : ''}.`;
}

/** "I will send my resume by Friday" -> "As promised, I'll send my resume by Friday." Undefined for anything else. */
export function promiseLine(text: string): string | undefined {
  const t = strip(text);
  const m = t.match(/^I(?: will|'ll| am going to| plan to| need to| promised to)\s+(.+)$/i);
  const rest = m
    ? m[1]!
    : /^(send|share|email|forward|introduce|connect|follow up)\b/i.test(t)
      ? lower1(t)
      : undefined;
  if (!rest || rest.split(' ').length > 22 || /\?/.test(rest)) return undefined;
  return `As promised, I'll ${rest.replace(/\b(them|him|her)\b/g, 'you')}.`;
}

/** "Thank you for making time yesterday, and especially for your advice to ..." (nothing the student did is claimed). */
function pointLine(thanks: string, phrase: string, seed: string): string {
  return pick(
    [`${thanks}, and especially for ${phrase}.`, `${thanks}. I really appreciated ${phrase}.`],
    seed,
    'ty1',
  );
}

/** Words that name someone other than the recipient: a pronoun after one of them may be theirs. */
const OTHER_PERSON =
  /^(mom|mother|dad|father|parents?|sister|brother|siblings?|cousin|aunt|uncle|wife|husband|partner|boyfriend|girlfriend|friends?|roommates?|classmates?|professors?|prof|teachers?|managers?|boss|recruiters?|coworkers?|co-workers?|colleagues?|mentors?|advisors?|advisers?|founders?|ceo|cto|director|analysts?|associates?|engineers?|interns?|interviewers?|someone|somebody|anyone|anybody|everyone|person|people|alums?|alumni|alumnus|alumna)$/i;
const NOT_A_NAME =
  /^(I|I'm|I've|I'll|I'd|January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/;
/** After an object "her" ("email her about ..."), not a possessive one ("her team"). */
const AFTER_OBJECT =
  /^(about|to|for|with|if|whether|that|and|or|but|when|before|after|at|on|in|by|from|again|directly|a|an|the|my|some|any|this|these|those|how|what|why|where|who|so|back|up|out|once|soon|later|next|today|tomorrow|know)$/i;

/**
 * "her team" in the student's own words is "your team" in a note addressed to her, but only while nobody else is in
 * the sentence: in "email Jenna and ask about her team" the team is Jenna's, so the student's words are kept. A
 * sentence with "she" or "he" in it keeps its pronouns too, since turning half of them would mix the two people.
 */
function toSecondPerson(s: string, person: DraftContext['person']): string {
  if (/\b(she|he)(?:'[a-z]+)?\b/i.test(s)) return s;
  const own = new Set(
    [
      person.firstName,
      person.lastName,
      ...(person.fullName ?? '').split(/\s+/),
      ...(person.org ?? '').split(/\s+/),
    ]
      .filter(Boolean)
      .map((w) => w!.toLowerCase()),
  );
  const tokens = s.split(/(\s+)/);
  let other = false;
  return tokens
    .map((tok, i) => {
      if (other || /^\s*$/.test(tok)) return tok;
      const m = tok.match(/^([^A-Za-z']*)([A-Za-z][A-Za-z'-]*)(.*)$/);
      if (!m) return tok;
      const [, pre, word, post] = m as unknown as [string, string, string, string];
      const lower = word.toLowerCase();
      const bare = lower.replace(/'s$/, '');
      if (lower === 'his') return `${pre}your${post}`;
      if (lower === 'him') return `${pre}you${post}`;
      if (lower === 'hers') return `${pre}yours${post}`;
      if (lower === 'himself' || lower === 'herself') return `${pre}yourself${post}`;
      if (lower === 'her') {
        const next = tokens[i + 2]?.match(/[A-Za-z][A-Za-z'-]*/)?.[0];
        const object = !next || /[.,;:!?)]/.test(post) || AFTER_OBJECT.test(next);
        return `${pre}${object ? 'you' : 'your'}${post}`;
      }
      if (OTHER_PERSON.test(bare)) other = true;
      else if (i > 0 && /^[A-Z]/.test(word) && !NOT_A_NAME.test(word) && !own.has(bare)) other = true;
      return tok;
    })
    .join('');
}

/**
 * The thank-you's opening from the student's own takeaway, typed in the editor. Their words are addressed to the
 * person ("your advice to ...", "your advice that I should ..."); a sentence about the student that is not advice
 * ("I loved the story about Stripe") stays the student's own sentence rather than being forced into a phrase.
 */
function takeawayLine(thanks: string, raw: string, person: DraftContext['person'], seed: string): string {
  const typed = strip(raw);
  const t = typed.replace(/^that\s+/i, '');
  // "I learned that recruiting starts in August": what they said is the part after "that"
  const heard = t.match(
    /^I\s+(?:learned|realized|realised|heard|took away|now know|found out|understood)\s+that\s+(.+)$/i,
  );
  if (heard && !/^(I|I'm|I've|I'll|I'd|me|my|we|our)\b/.test(heard[1]!))
    return pointLine(thanks, takeawayPhrase(heard[1]!, person, true), seed);
  const advice = t.match(
    /^I\s+((should|shouldn't|should not|need to|needn't|must|have to|ought to|don't need to|do not need to|could|can|might)\b(?!').*)$/i,
  );
  if (advice) {
    const noun = /^(could|can|might)$/i.test(advice[2]!) ? 'point' : 'advice';
    return pointLine(thanks, `your ${noun} that I ${toSecondPerson(advice[1]!, person)}`, seed);
  }
  if (/^(my|our)\s/i.test(t))
    return pointLine(thanks, `your point that ${toSecondPerson(lower1(t), person)}`, seed);
  // the student's own sentence follows the same thanks the other forms open with, so the note is not shorter
  if (/^(I|I'm|I've|I'll|I'd|me|we|we're)\b/i.test(t))
    return `${pointLine(thanks, 'everything you shared', seed)} ${cap1(toSecondPerson(t, person))}.`;
  return pointLine(thanks, takeawayPhrase(t, person, /^that\s/i.test(typed)), seed);
}

/** A takeaway about the person as a phrase addressed to them ("your advice to ..."); `isClause` after a typed "that". */
function takeawayPhrase(t: string, person: DraftContext['person'], isClause = false): string {
  const c = clause(t, person);
  let phrase: string | undefined;
  if (c?.you) {
    phrase = pointPhrase(c);
    if (!phrase && hookProposition(c)) phrase = `telling me that ${firstPart(hookProposition(c)!)}`;
  }
  if (!phrase && c && /^your (point|advice|idea|line|comment|suggestion|story|take)\b/.test(c.text))
    phrase = c.text;
  if (!phrase && /^to\s/i.test(t)) phrase = `your advice ${lower1(t)}`;
  if (!phrase && isClause) phrase = `your point that ${softLower(t)}`;
  if (!phrase) phrase = `what you said about ${softLower(t.replace(/^about\s+/i, ''))}`;
  return phrase;
}

/** A sentence carried on after "Hi Rachel,": "you spoke at ...", while "I", "Sarah" and "MIT" keep their capital. */
function afterComma(s: string): string {
  return /^(You|Your|We|Our|Saw|Read|Following|A|An|The|Just|Loved|Thanks)\b/.test(s)
    ? lower1(s)
    : softLower(s);
}

/** One short clause for the LinkedIn note, from the connection. */
function shortConnection(ctx: DraftContext, c: Connection): string {
  const org = shortOrg(ctx.person.org);
  switch (c.kind) {
    case 'met': {
      const when = c.lastAt ? sinceLabel(c.lastAt, ctx.now ?? new Date(), ctx.user.timezone) : undefined;
      return `Thanks again for talking with me${when ? ` ${when}` : ''}.`;
    }
    case 'prior_thread':
      return reconnectLine(ctx, c, ctx.now ?? new Date()).replace(/, and (sorry|I wanted).*\.$/, '.');
    case 'referral':
      return c.introduced
        ? `${c.referrerName ?? 'Our mutual contact'} introduced us by email.`
        : `${c.referrerName ?? 'A mutual contact'}${c.referrerTie ? `, ${c.referrerTie},` : ''} suggested I write to you.`;
    case 'event':
      return c.eventName ? `I was at the ${c.eventName.replace(/^the\s+/i, '')}.` : `${cap1(c.text)}.`;
    case 'alumni':
      // the note already opens with "{school} {year} here", so the school is not named again
      return `Saw you're an alum too${org ? `, now at ${org}` : ''}.`;
    case 'transition':
      return `Saw you moved from ${c.previous} to ${org ?? 'your current role'}.`;
    case 'shared_employer':
      return c.overlap === 'both_now'
        ? `We're both ${inOrAt(c.sharedOrg!)}.`
        : c.overlap === 'them_now'
          ? `${userAtOrg(c)}, where you are now.`
          : `We overlap on ${c.sharedOrg}; ${userAtOrg(c)}.`;
    case 'post':
    case 'warmup':
      return `Read your post ${postPhrase(c.text)}.`;
    case 'hook':
      return `Saw that ${firmHook(c.text, org)}.`;
    case 'user_supplied':
      return `${studentSentence(nameMutual(c.text, ctx.mutualName).text)}.`;
  }
}

/**
 * Everything a draft is allowed to mention, as plain text, for the validator's fabrication check: the context pack
 * plus the derived labels the templates use (short school name, function label, cycle phrase, formatted windows).
 */
export function contextText(ctx: DraftContext): string {
  const now = ctx.now ?? new Date();
  const tz = ctx.user.timezone;
  const windows = (ctx.proposedWindows ?? []).flatMap((w) => [
    `${fmtWindow(w, tz)} ${tzAbbr(tz, new Date(w.startIso))}`,
    withZone(fmtWindow(w, tz), tz, new Date(w.startIso), ctx.person.timezone),
  ]);
  const ref = ctx.thread?.lastInboundAt ? new Date(ctx.thread.lastInboundAt) : undefined;
  const proposed = (ctx.thread?.proposedTimes ?? [])
    .flatMap((w) => [w, rereadTime(w, ref, tz)])
    .flatMap((w) => [
      `${w.raw} ${fmtWindow(w, tz)} ${tzAbbr(tz, new Date(w.startIso))}`,
      `${w.raw} ${withZone(fmtWindow(w, tz), tz, new Date(w.startIso), ctx.person.timezone)}`,
    ]);
  return [
    JSON.stringify({
      ...ctx,
      styleCard: { greetingPatterns: ctx.styleCard.greetingPatterns, signoffs: ctx.styleCard.signoffs },
    }),
    schoolShort(ctx.user.school),
    fellowOf(schoolShort(ctx.user.school)),
    // firms as their people write them ("BCG", "a16z", "Lightspeed")
    ...[
      ctx.person.org,
      ctx.person.previousOrg,
      ctx.targetCompany?.name,
      ctx.newAffiliation?.org,
      ctx.target?.org,
    ]
      .map((o) => shortOrg(o) ?? '')
      .filter(Boolean),
    targetLabel(ctx),
    cyclePhrase(ctx.user.cycleLabel),
    yearLabel(ctx.user.gradYear, ctx.user.degree, now),
    classYear(ctx.user.gradYear),
    ...windows,
    ...proposed,
    ctx.chat?.upcomingAt
      ? `${fmtWindow({ startIso: ctx.chat.upcomingAt }, tz)} ${tzAbbr(tz, new Date(ctx.chat.upcomingAt))}\n${withZone(fmtWindow({ startIso: ctx.chat.upcomingAt }, tz), tz, new Date(ctx.chat.upcomingAt), ctx.person.timezone)}`
      : '',
    whenLabel(ctx.chat?.meetingAt ?? ctx.chat?.completedAt, now, tz) ?? '',
    whenLabel(ctx.thread?.firstOutboundAt, now, tz) ?? '',
    ctx.history ? `emailed before ${sinceLabel(ctx.history.lastAt, now, tz) ?? ''}` : '',
    ctx.chat?.commentedOnPost ? 'commented on their recent post' : '',
    now.getFullYear().toString(),
  ].join('\n');
}

/** Warm-up comment on a post: a question or an added point, never praise. Needs the claim the student wants to respond to. */
export function draftWarmUpComment(
  postClaim: string | undefined,
  opts: { seed?: string; ownExperience?: string } = {},
): { text: string; needsInput: 'post'[] } {
  const seed = opts.seed ?? 'c';
  if (!postClaim?.trim()) return { text: '', needsInput: ['post'] };
  const claim = strip(postClaim).replace(/^(that|the point that)\s+/i, '');
  const text = opts.ownExperience
    ? pick(
        [
          `${strip(opts.ownExperience)}. Curious whether that matches what you saw with ${lower1(claim)}.`,
          `We ran into the same thing: ${lower1(strip(opts.ownExperience))}. Did ${lower1(claim)} hold up for you once things got bigger?`,
        ],
        seed,
        'wc1',
      )
    : pick(
        [
          `The point about ${lower1(claim)} is new to me. What made you land on that, and does it hold for someone just starting out?`,
          `${claim.charAt(0).toUpperCase()}${claim.slice(1)}: is that something you'd push a new hire to do from week one, or does it only make sense later?`,
          `Curious about ${lower1(claim)}. Was there a specific moment that convinced you, or did it build up over time?`,
        ],
        seed,
        'wc2',
      );
  return { text, needsInput: [] };
}

export function wordsIn(body: string): number {
  // body words excluding greeting line and sign-off block
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  // a greeting is not a word of the message, but a one-paragraph note ("Hi Noah, I read your post...") keeps the rest
  if (lines.length) {
    const g = lines[0]!.match(/^(hi|hey|hello|dear)\b[^,.!?\n]{0,40}[,.!]?\s*/i);
    if (g) lines[0] = lines[0]!.slice(g[0].length).trim();
  }
  const content = lines.filter(
    (l) =>
      !!l &&
      !/^(best|thanks|thank you|cheers|regards|warmly|all the best|talk soon|sincerely|take care|thanks so much|many thanks|kind regards|best regards)[,!.]?$/i.test(
        l,
      ),
  );
  // drop trailing name/school lines (<= 4 words, no period)
  while (
    content.length > 1 &&
    /^[^.!?]{1,40}$/.test(content[content.length - 1]!) &&
    wordCount(content[content.length - 1]!) <= 5
  )
    content.pop();
  return wordCount(content.join('\n'));
}

// ---------------------------------------------------------------------------------------------------------------
// compose v2 fallbacks (plan 16 §7): a valid message for every kind and goal without an LLM

/** The kinds compose v2 writes; `reply` needs the thread and stays with the v1 engine. */
export const COMPOSE_KINDS = [
  'first_touch',
  'warm_first_touch',
  'intro_request',
  'forwardable_blurb',
  'reengage',
  'bump',
  'thank_you',
] as const satisfies readonly MessageKind[];
export type ComposeKind = (typeof COMPOSE_KINDS)[number];

export const COMPOSE_TEMPLATE_VERSION = 'template-v2';

export interface ComposeTemplateInput {
  kind: ComposeKind;
  goal: GoalKind;
  channel: 'gmail' | 'linkedin';
  personId: string;
  goalId?: string | null;
  user: {
    firstName: string;
    school?: string;
    /** who the student is, as a phrase after their name: "a junior at Cornell studying CS" */
    about?: string;
    /** their company, for sales, fundraising, hiring and co-founder goals */
    company?: string;
    /** what it does, as a clause after the company name: "helps clinics book patients" */
    pitch?: string;
    /** one line of traction, numbers first (fundraising): "We have 40 paying clinics." */
    traction?: string;
    /** what the student is proud of, in their own words: the proof of work a startup or a lab note leads with */
    proof?: string;
    /** the student's own link (GitHub, portfolio) from their resume, as written there */
    link?: string;
    /** what the student is going for, short ("product management", "PM internships"): the "trying to get into" clause */
    aim?: string;
  };
  recipient: {
    firstName: string;
    lastName?: string;
    org?: string;
    title?: string;
    /** the school they went to when it is the student's school too ("Cornell"): the strongest tie a stranger has */
    sharedSchool?: string;
  };
  /** the niche playbook the message follows (plan 30): a lab position or a startup role changes the greeting and ask */
  niche?: Niche;
  /** the opener from research or history, as a noun phrase: "your post on fraud models" */
  hook?: { text: string; sourceId: string };
  /** the role, question, problem, event or paper the message is about, or the student's news (reengage) */
  topic?: string;
  /** who the route goes through (warm first touch, intro request) */
  via?: { introducerId: string; introducerFirstName: string; pathScore?: number };
  /** the person an intro request or a blurb is about meeting */
  target?: { firstName: string; org?: string };
  /** an intro request that carries the note to forward (the note is added under the ask) */
  introNote?: boolean;
  sendWindow?: { notBefore: string; tz: string };
  id?: string;
}

/** Everything a fallback may draw on, as the text `validateComposed` checks names and numbers against. */
export function composeInputsText(i: ComposeTemplateInput): string {
  return [
    i.user.firstName,
    i.user.school,
    i.user.about,
    i.user.company,
    i.user.pitch,
    i.user.traction,
    i.user.proof,
    i.user.link,
    i.user.aim,
    i.recipient.firstName,
    i.recipient.org,
    i.recipient.title,
    i.recipient.sharedSchool,
    i.hook?.text,
    i.topic,
    i.via?.introducerFirstName,
    i.target?.firstName,
    i.target?.org,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The default ask per goal (§7.2), one sentence, in plain words. */
function goalAsk(i: ComposeTemplateInput): { text: string; kind: ComposedMessage['ask']['kind'] } {
  // a goal title ("Learn how people switched from audit") does not read as a topic, so a long one is left out
  const topic = i.topic && i.topic.trim().split(/\s+/).length <= 5 ? i.topic.trim() : 'your path';
  if (
    i.niche === 'ib_coffee_chat' ||
    i.niche === 'consulting_coffee_chat' ||
    i.niche === 'finance_coffee_chat'
  )
    return {
      kind: 'call',
      text: 'Would you have 15 minutes for a call about your path and your first year?',
    };
  if (i.niche === 'research_position')
    return {
      kind: 'question',
      text: 'Would there be room for an undergraduate in your lab, or a few minutes to talk about it?',
    };
  if (i.niche === 'startup_job') {
    const role = roleName(i.topic);
    return {
      kind: 'call',
      text: role
        ? `Would you be open to a short call about the ${role} role?`
        : 'Would you be open to a short call about the role you are hiring for?',
    };
  }
  switch (i.goal) {
    case 'recruiting':
      return { kind: 'call', text: 'Would you have 15 minutes for a call about your path and your team?' };
    case 'advice':
      return { kind: 'call', text: `Could I ask you about ${topic} on a 15 minute call?` };
    case 'fundraising':
      return { kind: 'interest', text: 'Would you be open to a look?' };
    case 'sales':
      return { kind: 'interest', text: 'Worth a quick look?' };
    case 'hiring':
      return { kind: 'interest', text: 'Open to hearing about it?' };
    case 'cofounder':
      return { kind: 'call', text: `Would you be up for a 20 minute call to compare notes on ${topic}?` };
    case 'community':
      return { kind: 'question', text: 'Would you like to join us at the next one?' };
    case 'collaboration':
      // the topic is often a role ("research assistant"), so the ask names their research, never the topic
      return { kind: 'question', text: 'Would you be open to a short call about your research this month?' };
  }
}

/** A role as the topic names it, without a leading "the" or a trailing "role" ("the Backend Intern role" is "Backend
 * Intern"), so a sentence that adds its own never doubles them. */
export function roleName(topic: string | undefined): string | undefined {
  const t = topic
    ?.trim()
    .replace(/^the\s+/i, '')
    .replace(/\s+(role|position|opening)$/i, '')
    .trim();
  return t || undefined;
}

/** A topic that names a role rather than a subject: "Product Manager", "SWE intern", "summer analyst". */
const ROLE_TOPIC =
  /\b(engineer|engineering|manager|analyst|intern|internship|associate|designer|scientist|consultant|developer|researcher|PM|SWE|APM|trader|banker|marketer|recruiter)s?\b/i;

/** The student's proof in their own words as one sentence, and their link when they have one. */
function proofLines(i: ComposeTemplateInput): string {
  const proof = i.user.proof?.trim().replace(/\s+/g, ' ');
  return sentences(
    proof && `${proof[0]!.toUpperCase()}${proof.slice(1)}`,
    i.user.link && `My work is at ${i.user.link}`,
  );
}

const sentences = (...xs: (string | undefined | false)[]) =>
  xs
    .filter((x): x is string => !!x && !!x.trim())
    .map((x) => (/[.!?]$/.test(x.trim()) ? x.trim() : `${x.trim()}.`))
    .join(' ');

/** Why the student writes to this person, per goal: two or three short sentences after the hook. */
function goalMiddle(i: ComposeTemplateInput): string {
  const org = i.recipient.org ? ` at ${i.recipient.org}` : '';
  if (i.niche === 'research_position')
    return sentences(
      proofLines(i),
      'I would like to get research experience in your area and I am ready to put in steady hours',
      'I can send my CV and transcript',
    );
  if (i.niche === 'startup_job')
    return sentences(proofLines(i), `I would like to help build what your team${org} is working on`);
  const co = i.user.company ?? 'our team';
  const topic = i.topic ?? 'this';
  // a topic that is a role ("Product Manager") is what the student is going for, never "the work your team does"
  const role = i.topic && ROLE_TOPIC.test(i.topic) ? lowerPhrase(roleName(i.topic) ?? i.topic) : undefined;
  const shortTopic = i.topic && i.topic.trim().split(/\s+/).length <= 5 ? i.topic.trim() : undefined;
  switch (i.goal) {
    case 'recruiting':
      return sentences(
        role
          ? `I'm going for ${role} roles`
          : i.user.aim
            ? `I'm trying to get into ${i.user.aim}`
            : shortTopic
              ? `I want to work on ${shortTopic}`
              : "I'm figuring out where I want to start my career",
        `It would help a lot to hear how you got ${i.recipient.org ? `to ${i.recipient.org}` : 'there'} and what a normal week looks like`,
      );
    case 'advice':
      return sentences(
        shortTopic
          ? `I'm trying to figure out ${shortTopic}`
          : i.user.aim && `I'm trying to get into ${i.user.aim}`,
        "You've been where I am, so hearing what worked for you, and what you'd do differently if you were starting out now, would help a lot",
      );
    // only what the student told Orbit: a pitch or traction they did not give is left out, never made up
    case 'fundraising':
      return sentences(
        i.user.pitch && `${co} ${i.user.pitch}.`,
        i.user.traction,
        `I am raising a round for ${co} and would value your view on it.`,
        'I would be glad to send more detail if it is useful.',
      );
    case 'sales':
      return sentences(
        i.user.pitch ? `${co} ${i.user.pitch}.` : `I work on ${co}.`,
        'I think it could be useful to your team, and I would value your honest view either way.',
        'If it is not a fit, that is completely fine.',
      );
    case 'hiring':
      return sentences(
        `We are hiring for ${topic} at ${co}.`,
        i.user.pitch && `${co} ${i.user.pitch}.`,
        'I would be glad to tell you more about the role and to hear what you are looking for next.',
      );
    case 'cofounder':
      return sentences(
        `These days I am building ${co}${i.user.pitch ? `, which ${i.user.pitch}` : ''}.`,
        `I am looking for a cofounder who knows ${topic}.`,
      );
    case 'community':
      return `I help run ${topic}. It is for people who care about ${topic}, and I would be glad to tell you more about what we do.`;
    case 'collaboration':
      return sentences(
        i.user.pitch && `I work on ${i.user.pitch}.`,
        'Your work seems close to mine, and I would like to share what I have found so far.',
      );
  }
}

const SUBJECTS: Record<GoalKind, (i: ComposeTemplateInput) => string> = {
  recruiting: (i) => (i.recipient.org ? `your path at ${i.recipient.org}` : 'your path and your team'),
  advice: () => 'a question about your work',
  fundraising: (i) => (i.user.company ? `${i.user.company} and a quick look` : 'a new company to look at'),
  sales: (i) => (i.recipient.org ? `an idea for ${i.recipient.org}` : 'an idea for your team'),
  hiring: (i) => (i.user.company ? `a role at ${i.user.company}` : 'a role on our team'),
  cofounder: (i) => (i.user.company ? `building ${i.user.company}` : 'looking for a cofounder'),
  community: () => 'join us next month',
  collaboration: () => 'your paper and my work',
};

/** Subjects a niche fixes: a startup note names the role, a lab note says it is from an undergraduate. */
const NICHE_SUBJECTS: Partial<Record<Niche, (i: ComposeTemplateInput) => string>> = {
  startup_job: (i) => {
    const role = roleName(i.topic);
    return role && role.split(/\s+/).length <= 5 ? `${role} role` : 'the role you are hiring for';
  },
  research_position: () => 'undergraduate interested in your lab',
};

/**
 * Who the student is, the way a person says it: "I'm Alex, a junior at Cornell studying CS." (never "My name is",
 * which reads like a form letter), with what they are going for when the playbook does not say it elsewhere.
 */
function intro(i: ComposeTemplateInput, withAim = false): string {
  const about = i.user.about ? `, ${i.user.about}` : '';
  const aim = withAim && i.user.aim ? `, trying to get into ${i.user.aim}` : '';
  return `I'm ${i.user.firstName}${about}${aim}.`;
}

/**
 * The tie a first message leads with when research gave no hook, from what Orbit holds about them: a school they
 * share with the student ("I saw you went from Cornell to Stripe."), else their role and company ("I saw you're a
 * product manager at Stripe."). Empty when it holds neither: nothing is made up.
 */
function tieLine(i: ComposeTemplateInput): string {
  const org = i.recipient.org?.trim()
    ? (shortOrg(i.recipient.org.trim()) ?? i.recipient.org.trim())
    : undefined;
  const school = i.recipient.sharedSchool?.trim()
    ? schoolShort(i.recipient.sharedSchool) || i.recipient.sharedSchool.trim()
    : undefined;
  if (school && org) return `I saw you went from ${school} to ${org}.`;
  if (school) return `I saw you went to ${school} too.`;
  const role = roleNoun(i.recipient.title);
  const plain =
    role &&
    role.split(/\s+/).length <= 4 &&
    /^[a-z][a-z&'/., -]*$/i.test(role) &&
    !/\b(at|for|student|self|freelanc\w*|founder|owner|ceo)\b/i.test(role) &&
    (!org || !role.toLowerCase().includes(org.toLowerCase()));
  if (plain && org) return `I saw you're ${article(role!)} ${role} at ${org}.`;
  return '';
}

/**
 * The hook as its own sentence: a noun phrase opens it ("Your post on fraud models stuck with me."); a fact written
 * as a sentence about them ("Her lab website says ...") is said to them ("I saw that your lab website says ...").
 */
function hookLine(i: ComposeTemplateInput): string {
  if (!i.hook) return '';
  const t = i.hook.text.trim().replace(/[.]+$/, '');
  const sentence =
    t.split(/\s+/).length > 8 ||
    /\b(says|lists|is|are|was|were|has|have|takes|runs|works|wrote|published)\b/i.test(t);
  if (!sentence) return `${t[0]!.toUpperCase()}${t.slice(1)} stuck with me.`;
  const toYou = t
    .replace(/\b(her|his|their)\b/gi, 'your')
    .replace(/\b(she|he|they)\b/gi, 'you')
    .replace(/^your\b/i, 'your');
  // only a common first word is lowered ("Your lab website says" to "your lab website says"); a name keeps its case
  const lead = /^(your|the|a|an|this|that|these|those)\b/i.test(toYou)
    ? `${toYou[0]!.toLowerCase()}${toYou.slice(1)}`
    : toYou;
  return `I saw that ${lead.replace(/^the the\b/i, 'the')}.`;
}

/** The greeting: a professor written to about a lab is "Dear Professor Kim", everyone else by first name. */
function greetingOf(i: ComposeTemplateInput): string {
  const academic = i.niche === 'research_position' || i.niche === 'research_collaboration';
  if (academic && i.recipient.lastName && /\bprofessor\b/i.test(i.recipient.title ?? ''))
    return `Dear Professor ${i.recipient.lastName},`;
  return academic ? `Dear ${i.recipient.firstName},` : `Hi ${i.recipient.firstName},`;
}

const paragraphs = (...ps: string[]) => ps.filter((p) => p.trim()).join('\n\n');

/**
 * A message for one kind and goal, built only from the inputs (§7.2): the plain register the playbook asks for,
 * one ask, a sourced hook in first touches, and LinkedIn's length limits. Used when there is no LLM, and when an LLM
 * draft still fails validation after one retry (§7.5); the caller runs `validateComposed` and fills `validator`.
 */
export function composeFallback(i: ComposeTemplateInput): Omit<ComposedMessage, 'validator'> {
  const ask = goalAsk(i);
  const sign = `Best,\n${i.user.firstName}`;
  const hi = greetingOf(i);
  const via = i.via?.introducerFirstName;
  const target = i.target?.firstName ?? 'them';
  const targetAt = i.target?.org ? ` at ${i.target.org}` : '';
  let subject: string | null = null;
  let body: string;
  let outAsk: ComposedMessage['ask'] = { kind: ask.kind, text: ask.text };
  const hooks = i.hook ? [i.hook] : [];
  switch (i.kind) {
    case 'first_touch':
    case 'warm_first_touch': {
      // the route is someone they both know, not someone who said anything: say only that
      const warm = i.kind === 'warm_first_touch' && via ? `I came across you through ${via}.` : '';
      // the connection comes first (docs/research/linkedin-messages.md): the research hook, else a tie Orbit holds
      // (a shared school, their role), then who the student is, then one specific ask
      const tie = i.hook ? '' : tieLine(i);
      // a shared school's tie makes the ask specific: how they made that jump, not "your path"
      const jump =
        !i.hook &&
        !!i.recipient.sharedSchool &&
        !!i.recipient.org &&
        (i.goal === 'recruiting' || i.goal === 'advice') &&
        ![
          'ib_coffee_chat',
          'consulting_coffee_chat',
          'finance_coffee_chat',
          'research_position',
          'startup_job',
        ].includes(i.niche ?? '');
      if (jump)
        outAsk = {
          kind: 'call',
          text: 'Would you have 15 minutes sometime to tell me how you made that jump?',
        };
      if (i.channel === 'linkedin') {
        body = [
          hi,
          [warm, i.hook ? `I read ${i.hook.text}.` : tie, intro(i, true), outAsk.text]
            .filter(Boolean)
            .join(' '),
        ].join('\n');
      } else {
        subject = warm
          ? `through ${via}`
          : (NICHE_SUBJECTS[i.niche ?? 'general']?.(i) ?? SUBJECTS[i.goal](i));
        body = paragraphs(
          hi,
          [warm, tie, intro(i), hookLine(i)].filter(Boolean).join(' '),
          goalMiddle(i),
          outAsk.text,
          sign,
        );
      }
      break;
    }
    case 'intro_request': {
      // the intro ask makes it a two-minute job (Iskold's forwardable intro): who, why them, and a note to pass on
      subject = `an intro to ${target}`;
      outAsk = { kind: 'intro', text: `Would you be open to introducing us?` };
      // sized to the tie (drafts/introAsk.ts): with the note to forward right under the ask, or asking first whether
      // they know the person well enough, with the note offered and not sent
      body = i.introNote
        ? paragraphs(
            hi,
            `I'm hoping to meet ${target}${targetAt} to hear about ${i.topic ?? 'their work'}. It looks like you two know each other, so a word from you would mean a lot.`,
            `${outAsk.text} If so, there's a short note below you could forward.`,
            `No worries at all if it's not a good time or you'd rather not.`,
            sign,
          )
        : paragraphs(
            hi,
            `I'm hoping to meet ${target}${targetAt} to hear about ${i.topic ?? 'their work'}. It looks like you two are connected, so I wanted to ask you before writing to them cold. Do you know them well enough to introduce us?`,
            `If so, I can send a short note you could forward, so it takes you a minute. No worries at all if it's not a good time or you'd rather not.`,
            sign,
          );
      if (!i.introNote) outAsk = { kind: 'intro', text: 'Do you know them well enough to introduce us?' };
      break;
    }
    case 'forwardable_blurb': {
      outAsk = { kind: 'none', text: '' };
      const about = i.user.about ? ` is ${i.user.about}` : ' would like to meet you';
      body = paragraphs(
        `Hi ${target},`,
        `${i.user.firstName}${about}. ${i.user.firstName} wants to learn about ${i.topic ?? 'your work'} and would value 15 minutes with you.`,
        i.hook
          ? `${i.user.firstName} read ${i.hook.text.replace(/^your\b/, 'the')} and has a few clear questions.`
          : `${i.user.firstName} has a few clear questions and will keep the call short.`,
        `If you are open to it, ${i.user.firstName} will send times that work. If now is not a good time, no worries at all.`,
      );
      break;
    }
    case 'reengage': {
      subject = i.channel === 'gmail' ? `news from ${i.user.firstName}` : null;
      outAsk = { kind: 'none', text: '' };
      body = paragraphs(
        hi,
        i.topic
          ? `It's been a while, so I wanted to share some news. ${i.topic.replace(/\.$/, '')}.`
          : "It's been a while, and I wanted to say hello.",
        i.hook ? `I saw ${i.hook.text}, and it made me think of you.` : '',
        'No need to reply. Hope things are good on your end.',
        sign,
      );
      break;
    }
    case 'bump': {
      // a startup or a lab follow-up names what the first note was about and carries the proof again in one line
      const role = i.niche === 'startup_job' ? roleName(i.topic) : undefined;
      // one short note that points back, keeps the same ask, offers a smaller one and an easy out; never "just
      // bumping this" or "in case it got buried" (docs/research/linkedin-messages.md)
      const about = role
        ? `Following up on my note from last week about the ${role} role.`
        : i.niche === 'research_position'
          ? 'Following up on my note from last week about a place for an undergraduate in your lab.'
          : 'Following up on my note from last week.';
      const proof = i.niche === 'startup_job' || i.niche === 'research_position' ? proofLines(i) : '';
      const smaller =
        i.niche === 'research_position' || i.niche === 'startup_job'
          ? ''
          : `If a call is hard to fit in, a couple of lines ${i.channel === 'linkedin' ? 'here' : 'by email'} would help just as much.`;
      body = paragraphs(
        hi,
        [about, proof, ask.text, smaller, "No worries if now isn't a good time."].filter(Boolean).join(' '),
        sign,
      );
      break;
    }
    case 'thank_you': {
      // within a day, specific (what they said, what the student will do), and a door left open for later
      subject = i.channel === 'gmail' ? 'thank you' : null;
      outAsk = { kind: 'none', text: '' };
      body = paragraphs(
        hi,
        `Thanks again for taking the time to talk with me.${i.hook ? ` What you said about ${i.hook.text.replace(/^your\b/, 'your')} was really helpful.` : ' I really appreciate you making the time.'}`,
        i.topic
          ? `I'm going to act on your advice about ${i.topic}, and I'll let you know how it goes.`
          : "I'll let you know how things go over the next few weeks.",
        "If it's alright, I'd love to keep you posted as things move along.",
        sign,
      );
      break;
    }
  }
  return {
    id: i.id ?? `cmp-${i.personId}-${i.kind}-${i.goal}`,
    goalId: i.goalId ?? null,
    personId: i.personId,
    kind: i.kind,
    channel: i.channel,
    subject: i.channel === 'gmail' ? subject : null,
    body,
    ask: outAsk,
    hooks,
    ...(i.via ? { via: { introducerId: i.via.introducerId, pathScore: i.via.pathScore ?? 0 } } : {}),
    sendWindow: i.sendWindow ?? { notBefore: new Date(0).toISOString(), tz: 'America/New_York' },
    promptVersion: COMPOSE_TEMPLATE_VERSION,
    variant: null,
  };
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [ROLE_VERBS, SCHOOL_DEMONYM]) Object.setPrototypeOf(table, null);
