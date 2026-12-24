/**
 * The exact next thing to do with one person, as a typed action: what it is (an email, a LinkedIn connection request
 * or message, a follow-up, an intro ask, a thank-you), the channel, who it is for (and through whom), what it is about
 * and why now. The suggestion strip on Drafts shows one tile per action ("Email Isa about product roles at Stealth
 * Startup", "LinkedIn connection request to Lena", "Follow up with Marcus on your Oct 12 email", "Ask Maya to
 * introduce you to Julian", "Thank Tom for the chat"); its check opens exactly that, never sends it.
 *
 * Derived only from what is already synced to the browser (people, chats, drafts, cards, recommendations and their
 * routes, goals), so it reads the same in the demo and signed in. Actions the student put away are left out by their
 * `key`, which stays the same while the situation does (a first message stays one key whatever its channel; a
 * follow-up gets a new key once another message goes out).
 */
import { shortOrg } from '../drafts/phrasing';
import { maxBumpsFor, sectorOf } from '../drafts/sector';
import { isColdPitch, keptOutOfSuggestions } from '../text/coldPitch';
import type {
  CoffeeChat,
  Goal,
  OutboundMessage,
  Person,
  Recommendation,
  RecruitingGoals,
  Suggestion,
  UserSettings,
} from '../types';
import { todayKey } from '../util/ids';
import { dateText } from '../util/memo';
import { businessDaysBetween } from './calendar';
import { BUMP_AFTER_BUSINESS_DAYS, THANK_YOU_WINDOW_DAYS } from './rules';

export type NextActionKind =
  | 'email'
  | 'linkedin_connect'
  | 'linkedin_message'
  | 'follow_up'
  | 'intro_ask'
  | 'thank_you';

export const NEXT_ACTION_KINDS: readonly NextActionKind[] = [
  'email',
  'linkedin_connect',
  'linkedin_message',
  'follow_up',
  'intro_ask',
  'thank_you',
];

export interface NextAction {
  /** stable while the situation lasts: what a dismissal is kept under */
  key: string;
  kind: NextActionKind;
  channel: 'email' | 'linkedin';
  /** who the action is for (for an intro ask: the person to be introduced to) */
  personId: string;
  chatId?: string;
  /** an intro ask: the friend who would make the introduction */
  viaPersonId?: string;
  /** the message the check opens: a first message, a follow-up, a thank-you or an intro ask */
  messageKind: 'outreach' | 'bump' | 'thank_you' | 'intro_request';
  /** an email's subject line, or the thread a follow-up answers ("Re: Coffee next week?") */
  subject?: string;
  /** what it is about, as it reads after "about" ("product roles at Stealth Startup") */
  topic?: string;
  /** the tile's words: the exact action, with the person in it */
  label: string;
  /** why now, in a few words ("Added today", "No reply in 6 business days") */
  reason: string;
}

export type ActionPerson = Pick<
  Person,
  | 'id'
  | 'firstName'
  | 'displayName'
  | 'isHuman'
  | 'hiddenAt'
  | 'coldPitch'
  | 'sources'
  | 'createdAt'
  | 'primaryEmail'
  | 'linkedinUrl'
  | 'linkedinSlug'
  | 'linkedinConnectedOn'
  | 'currentTitle'
  | 'currentOrganizationRaw'
  | 'doNotContact'
>;

export type ActionChat = Pick<
  CoffeeChat,
  | 'id'
  | 'personId'
  | 'stage'
  | 'lastOutboundAt'
  | 'lastInboundAt'
  | 'bumpCount'
  | 'outreachChannel'
  | 'completedAt'
  | 'bumpNotBefore'
  | 'outOfOfficeUntil'
>;

export interface NextActionInput {
  now: Date;
  tz?: string;
  people: ActionPerson[];
  chats: ActionChat[];
  /** every card, whatever its status: a pending one covers its action; a recent dismissal is respected */
  suggestions: Pick<Suggestion, 'personId' | 'chatId' | 'kind' | 'status' | 'decidedAt' | 'createdAt'>[];
  outbound: Pick<OutboundMessage, 'personId' | 'chatId' | 'kind' | 'status'>[];
  /** the warm routes: a recommendation whose best path goes through a friend */
  recommendations?: Pick<Recommendation, 'personId' | 'bestPath' | 'status'>[];
  goals?: Pick<Goal, 'status' | 'targets'>[];
  recruiting?: Pick<RecruitingGoals, 'targetRoles'> | null;
  settings?: Pick<UserSettings, 'maxBumps'>;
  /** the subject of each chat's email thread, by chat id */
  subjects?: Map<string, string>;
  /** keys of the actions the student put away */
  dismissed?: ReadonlySet<string>;
  /**
   * the people LinkedIn lets the student write to now, by id (linkedin/reach.ts): a connection, or anyone with an
   * open LinkedIn conversation. Left out, only a connection counts
   */
  messageable?: ReadonlySet<string>;
  /** at most this many (default 10) */
  limit?: number;
}

const DAY = 86_400_000;
/** someone added by hand stays a suggestion this long */
export const NEW_PERSON_ACTION_DAYS = 14;
/** a dismissed card keeps its action out of the strip this long */
const DISMISS_HOLD_DAYS = 21;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Words a stored name can hold that a person's name does not: a sentence typed in the name box carries one. */
const SENTENCE_WORDS = new Set([
  'a',
  'an',
  'the',
  'at',
  'to',
  'for',
  'from',
  'with',
  'about',
  'in',
  'on',
  'my',
  'your',
  'our',
  'is',
  'me',
  'and',
]);

/** A name that reads as a sentence or a search ("Quick intro at Stripe", "PM 2027 (test)") and not as a person. */
export function looksLikeSentence(name: string): boolean {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 5) return true;
  if (/[0-9@:;?!()/]/.test(name)) return true;
  return tokens.length > 1 && tokens.some((t) => SENTENCE_WORDS.has(t.toLowerCase()));
}

/**
 * The person in a tile's words: their first name, or "them" when what is stored reads as a sentence. The first word
 * of a sentence is never made into a name ("Email Quick about ...").
 */
export function nameSlot(p: Pick<ActionPerson, 'firstName' | 'displayName'>): string {
  if (looksLikeSentence(p.displayName)) return 'them';
  return p.firstName?.trim() || p.displayName.trim().split(/\s+/)[0] || 'them';
}
const firstOf = nameSlot;

/** The longest a company runs in a tile's words ("software engineering roles at Stripe"). */
const TOPIC_ORG_MAX = 26;

/**
 * A company as a tile says it: the common short name, the part before a bracket, comma or dash, and at most a few
 * words ("Goldman Sachs Group, Inc. (Investment Banking Division)" reads "Goldman Sachs").
 */
export function topicOrg(raw: string | undefined): string | undefined {
  const head = raw
    ?.replace(/\s*[([].*$/, '')
    .split(/\s+[-|:]\s+|,/)[0]
    ?.trim();
  const o = shortOrg(head?.replace(/^the\s+(?=\S+\s)/i, ''));
  if (!o) return undefined;
  if (o.length <= TOPIC_ORG_MAX) return o;
  const kept: string[] = [];
  for (const w of o.split(' ')) {
    if (kept.length && [...kept, w].join(' ').length > TOPIC_ORG_MAX) break;
    kept.push(w);
  }
  return kept.join(' ').replace(/\s+(of|and|&|the|for|at)$/i, '');
}

/** "Oct 12" in the student's time zone. */
export function shortDate(iso: string, tz?: string): string {
  const k = todayKey(new Date(iso), tz);
  return `${MONTHS[Number(k.slice(5, 7)) - 1]} ${Number(k.slice(8, 10))}`;
}

/** "today", "yesterday", "Mon" within the week, else "Oct 12". */
function dayWord(iso: string, now: Date, tz?: string): string {
  const days = Math.round(
    (Date.parse(`${todayKey(now, tz)}T00:00:00Z`) - Date.parse(`${todayKey(new Date(iso), tz)}T00:00:00Z`)) /
      DAY,
  );
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) {
    try {
      return dateText(new Date(iso), 'en-US', { weekday: 'short', timeZone: tz || undefined });
    } catch {
      return dateText(new Date(iso), 'en-US', { weekday: 'short' });
    }
  }
  return shortDate(iso, tz);
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

/**
 * What a first message is about, from what Orbit knows: the student's target role at the person's company when one
 * fits ("product roles at Stealth Startup"), else their work there, else their line of work. Undefined with nothing to
 * go on.
 */
export function firstMessageTopic(
  person: Pick<ActionPerson, 'currentTitle' | 'currentOrganizationRaw'>,
  roles: readonly string[],
): string | undefined {
  const org = topicOrg(person.currentOrganizationRaw);
  // a long title reads as its first part: "Senior Associate, Investment Banking (TMT)" is "Senior Associate"
  const title = person.currentTitle
    ?.replace(/\s*[([].*$/, '')
    .split(/\s+[-|:]\s+|,/)[0]
    ?.trim();
  const titleWords = new Set(words(title ?? ''));
  // a target role that shares a word with their title; with no title known, the student's first target role
  const role =
    roles.find((r) => words(r).some((w) => titleWords.has(w))) ?? (org && !title ? roles[0] : undefined);
  // "Product Management Intern" reads "product management": the kind of role, not the posting's level or season
  const roleWords = role
    ?.toLowerCase()
    .replace(/\b(summer|fall|spring|winter|20\d\d|intern(ship)?s?|co-?op|roles?|positions?|jobs?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (roleWords && org) return `${roleWords} roles at ${org}`;
  if (org) return `their work at ${org}`;
  if (title) return `their work as ${/^[aeiou]/i.test(title) ? 'an' : 'a'} ${title}`;
  return undefined;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The roles the student is going for: active goals' target roles, then the recruiting profile's. */
export function targetRolesOf(
  goals: Pick<Goal, 'status' | 'targets'>[] = [],
  recruiting?: Pick<RecruitingGoals, 'targetRoles'> | null,
): string[] {
  const out: string[] = [];
  for (const g of goals) if (g.status === 'active') out.push(...(g.targets?.roles ?? []));
  out.push(...(recruiting?.targetRoles ?? []));
  return [...new Set(out.map((r) => r.trim()).filter(Boolean))];
}

/**
 * The first message to someone not written to yet: an intro ask when a friend is the way in, an email when there is
 * an address, a LinkedIn message when LinkedIn lets the student write to them (a connection, or an open conversation:
 * linkedin/reach.ts), a connection request when it does not. Undefined when there is no way to reach them.
 */
export function firstContactAction(
  person: ActionPerson,
  ctx: {
    now: Date;
    tz?: string;
    roles?: readonly string[];
    introducer?: Pick<ActionPerson, 'id' | 'firstName' | 'displayName' | 'primaryEmail'>;
    /** LinkedIn lets the student write to them now (linkedin/reach.ts); left out, only a connection counts */
    messageable?: boolean;
  },
): NextAction | undefined {
  const first = firstOf(person);
  const topic = firstMessageTopic(person, ctx.roles ?? []);
  const about = topic ? ` about ${topic}` : '';
  const reason = `Added ${dayWord(person.createdAt, ctx.now, ctx.tz)}`;
  const key = `first:${person.id}`;
  if (ctx.introducer && ctx.introducer.id !== person.id) {
    const via = firstOf(ctx.introducer);
    return {
      key,
      kind: 'intro_ask',
      channel: ctx.introducer.primaryEmail ? 'email' : 'linkedin',
      personId: person.id,
      viaPersonId: ctx.introducer.id,
      messageKind: 'intro_request',
      topic,
      label: `Ask ${via} to introduce you to ${first}`,
      reason: `${via} knows ${first}`,
    };
  }
  if (person.primaryEmail)
    return {
      key,
      kind: 'email',
      channel: 'email',
      personId: person.id,
      messageKind: 'outreach',
      topic,
      subject: topic ? capitalize(topic.replace(/^their work/, 'Your work')) : undefined,
      label: `Email ${first}${about}`,
      reason,
    };
  if (!person.linkedinUrl && !person.linkedinSlug) return undefined;
  if (ctx.messageable ?? !!person.linkedinConnectedOn)
    return {
      key,
      kind: 'linkedin_message',
      channel: 'linkedin',
      personId: person.id,
      messageKind: 'outreach',
      topic,
      label: `Message ${first} on LinkedIn${about}`,
      reason,
    };
  return {
    key,
    kind: 'linkedin_connect',
    channel: 'linkedin',
    personId: person.id,
    messageKind: 'outreach',
    topic,
    label: `LinkedIn connection request to ${first}`,
    reason,
  };
}

/**
 * A follow-up on a first message that got no answer, once it is due (5 business days for email, 10 for LinkedIn;
 * none past the bump cap or while an out-of-office reply holds it). Undefined otherwise.
 */
export function followUpAction(
  person: ActionPerson,
  chat: ActionChat,
  ctx: { now: Date; tz?: string; settings?: Pick<UserSettings, 'maxBumps'>; subject?: string },
): NextAction | undefined {
  if (chat.stage !== 'outreach_sent' || !chat.lastOutboundAt) return undefined;
  const since = new Date(chat.lastOutboundAt);
  if (chat.lastInboundAt && new Date(chat.lastInboundAt) >= since) return undefined;
  const max = maxBumpsFor(
    sectorOf({ title: person.currentTitle, org: person.currentOrganizationRaw }),
    ctx.settings?.maxBumps ?? 2,
  );
  if ((chat.bumpCount ?? 0) >= max) return undefined;
  const linkedin = chat.outreachChannel === 'linkedin';
  const steps = BUMP_AFTER_BUSINESS_DAYS[linkedin ? 'linkedin' : 'gmail'];
  const threshold = steps[Math.min(chat.bumpCount ?? 0, steps.length - 1)]!;
  const bdays = businessDaysBetween(since, ctx.now, ctx.tz);
  if (bdays < threshold) return undefined;
  const holds = [chat.bumpNotBefore, chat.outOfOfficeUntil ? `${chat.outOfOfficeUntil}T12:00:00Z` : undefined]
    .filter((d): d is string => !!d)
    .map((d) => Date.parse(d))
    .filter((t) => !Number.isNaN(t));
  if (holds.some((t) => ctx.now.getTime() < t)) return undefined;
  const first = firstOf(person);
  const subject = ctx.subject?.trim();
  return {
    key: `follow_up:${chat.id}:${chat.lastOutboundAt.slice(0, 10)}`,
    kind: 'follow_up',
    channel: linkedin ? 'linkedin' : 'email',
    personId: person.id,
    chatId: chat.id,
    messageKind: 'bump',
    subject: subject ? (/^re:/i.test(subject) ? subject : `Re: ${subject}`) : undefined,
    topic: subject || undefined,
    label: `Follow up with ${first} on your ${shortDate(chat.lastOutboundAt, ctx.tz)} ${linkedin ? 'LinkedIn message' : 'email'}`,
    reason: `No reply in ${bdays} business days`,
  };
}

/** A thank-you while the chat is fresh (3 days) and nothing has gone out since it ended. */
export function thankYouAction(
  person: ActionPerson,
  chat: ActionChat,
  ctx: { now: Date; tz?: string },
): NextAction | undefined {
  if (chat.stage !== 'completed' || !chat.completedAt) return undefined;
  const ended = Date.parse(chat.completedAt);
  if (Number.isNaN(ended) || ctx.now.getTime() - ended >= THANK_YOU_WINDOW_DAYS * DAY) return undefined;
  if (chat.lastOutboundAt && Date.parse(chat.lastOutboundAt) > ended) return undefined;
  const first = firstOf(person);
  return {
    key: `thank_you:${chat.id}`,
    kind: 'thank_you',
    channel: person.primaryEmail ? 'email' : 'linkedin',
    personId: person.id,
    chatId: chat.id,
    messageKind: 'thank_you',
    subject: person.primaryEmail ? 'Thank you' : undefined,
    label: `Thank ${first} for the chat`,
    reason: `You talked ${dayWord(chat.completedAt, ctx.now, ctx.tz)}`,
  };
}

/** The friend a warm route goes through: the first hop of the best path, when the path has a friend in it. */
export function introducerOf(rec: Pick<Recommendation, 'bestPath'> | undefined): string | undefined {
  const hops = rec?.bestPath?.hops;
  return hops && hops.length >= 2 ? hops[0]!.toId : undefined;
}

/** Card kinds that already stand for each action: one of these covers it, a recent dismissal of one holds it. */
const CARD_KINDS: Record<'first' | 'follow_up' | 'thank_you', Suggestion['kind'][]> = {
  first: ['new_outreach', 'warm_up_engage', 'intro_request'],
  follow_up: ['follow_up_bump'],
  thank_you: ['thank_you'],
};

/**
 * Every action worth a tile now, at most one per person, the time-bound ones first (a thank-you, a follow-up), then the
 * people added by hand, newest first. Nothing the student put away, nothing a card already covers, nothing for someone
 * kept out of suggestions or marked do-not-contact.
 */
export function nextActions(inp: NextActionInput): NextAction[] {
  const { now, tz } = inp;
  const byId = new Map(inp.people.map((p) => [p.id, p]));
  const usable = (p: ActionPerson | undefined): p is ActionPerson =>
    !!p && p.isHuman && !keptOutOfSuggestions(p) && !isColdPitch(p) && !p.doNotContact;
  const hold = now.getTime() - DISMISS_HOLD_DAYS * DAY;
  /** a card of these kinds for this person (and chat) is pending, snoozed, or was dismissed lately */
  const cards = new Map<string, NextActionInput['suggestions']>();
  for (const s of inp.suggestions)
    if (s.personId) cards.set(s.personId, [...(cards.get(s.personId) ?? []), s]);
  const covered = (personId: string, kinds: Suggestion['kind'][], chatId?: string) =>
    !!cards
      .get(personId)
      ?.some(
        (s) =>
          kinds.includes(s.kind) &&
          (!chatId || !s.chatId || s.chatId === chatId) &&
          (s.status === 'pending' ||
            s.status === 'snoozed' ||
            (s.status === 'dismissed' && Date.parse(s.decidedAt ?? s.createdAt) >= hold)),
      );
  const live = (o: Pick<OutboundMessage, 'status'>) => o.status !== 'cancelled';
  const going = new Set(
    inp.outbound
      .filter((o) => ['draft', 'queued', 'sending', 'handed_off', 'approved'].includes(o.status))
      .map((o) => o.personId),
  );
  const inFlight = (personId: string) => going.has(personId);
  const out: NextAction[] = [];
  const seen = new Set<string>();
  const push = (a: NextAction | undefined) => {
    if (!a || seen.has(a.personId) || inp.dismissed?.has(a.key)) return;
    seen.add(a.personId);
    out.push(a);
  };

  // time-bound first: a thank-you, then follow-ups, oldest silence first
  for (const c of inp.chats) {
    const p = byId.get(c.personId);
    if (!usable(p) || covered(p.id, CARD_KINDS.thank_you, c.id) || inFlight(p.id)) continue;
    push(thankYouAction(p, c, { now, tz }));
  }
  const quiet = [...inp.chats].sort((a, b) => (a.lastOutboundAt ?? '').localeCompare(b.lastOutboundAt ?? ''));
  for (const c of quiet) {
    const p = byId.get(c.personId);
    if (!usable(p) || covered(p.id, CARD_KINDS.follow_up, c.id) || inFlight(p.id)) continue;
    push(followUpAction(p, c, { now, tz, settings: inp.settings, subject: inp.subjects?.get(c.id) }));
  }

  // then the people added by hand and not written to yet
  const started = new Set([
    ...inp.chats.filter((c) => c.stage !== 'identified').map((c) => c.personId),
    ...inp.outbound.filter(live).map((o) => o.personId),
  ]);
  const roles = targetRolesOf(inp.goals, inp.recruiting);
  const recs = new Map(
    (inp.recommendations ?? []).filter((r) => r.status !== 'dismissed').map((r) => [r.personId, r]),
  );
  const fresh = inp.people
    .filter(
      (p) =>
        usable(p) &&
        p.sources.includes('manual') &&
        !started.has(p.id) &&
        !covered(p.id, CARD_KINDS.first) &&
        now.getTime() - Date.parse(p.createdAt) < NEW_PERSON_ACTION_DAYS * DAY,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // newest first, so the strip is full once it has its few: nobody after them can be on it
  const limit = inp.limit ?? 10;
  for (const p of fresh) {
    if (out.length >= limit) break;
    const viaId = introducerOf(recs.get(p.id));
    const via = viaId ? byId.get(viaId) : undefined;
    push(
      firstContactAction(p, {
        now,
        tz,
        roles,
        introducer: usable(via) ? via : undefined,
        ...(inp.messageable ? { messageable: !!p.linkedinConnectedOn || inp.messageable.has(p.id) } : {}),
      }),
    );
  }
  return out.slice(0, limit);
}
