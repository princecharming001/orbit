/**
 * Which events on the student's calendar are calls Orbit should talk about (the morning report, Orbi, Conversations,
 * "Coming up", prep cards, medals). A calendar is full of things that are not one: classes, stand-ups, team syncs,
 * dentists, a customer demo. Orbit only mentions a call it can be sure of:
 *
 * - `booked`: set up through Orbit. Always a call, whoever is on it and whatever it is called.
 * - `confirmed`: not booked here, but surely one conversation with one person: exactly one other person is invited and
 *   nobody declined, it does not repeat, it is as long as a conversation, its title is not a class or a team meeting,
 *   and the person is in the student's Orbit (connected, written to, added by hand, or in a chat under way) with
 *   something to prepare from (a profile, or messages both ways).
 * - `other`: everything else. Never mentioned.
 *
 * When something is missing or unclear the answer is `other`: a call left out is one the student already knows about,
 * a stand-up announced as a coffee chat makes every other line look wrong.
 */
import type { CalendarEvent, CoffeeChat, Person } from '../types';

export type CallStanding = 'booked' | 'confirmed' | 'other';

export type CallNo =
  | 'cancelled'
  | 'declined'
  | 'not_booked'
  | 'repeats'
  | 'length'
  | 'title'
  | 'nobody'
  | 'group'
  | 'unknown_person'
  | 'not_in_orbit'
  | 'nothing_to_prep';

export type CallPerson = Pick<
  Person,
  | 'id'
  | 'isHuman'
  | 'hiddenAt'
  | 'doNotContact'
  | 'coldPitch'
  | 'sources'
  | 'linkedinUrl'
  | 'linkedinSlug'
  | 'linkedinConnectedOn'
  | 'currentTitle'
  | 'currentOrganizationRaw'
>;
export type CallChat = Pick<
  CoffeeChat,
  | 'id'
  | 'personId'
  | 'stage'
  | 'source'
  | 'archivedAt'
  | 'scheduledEventId'
  | 'lastInboundAt'
  | 'lastOutboundAt'
>;

export interface CallContext {
  people: ReadonlyMap<string, CallPerson>;
  chats: readonly CallChat[];
  /** people the student wrote to, and people who wrote to the student, on any channel */
  wroteTo: ReadonlySet<string>;
  heardFrom: ReadonlySet<string>;
  /** the first day on Orbit: the calendar was only just read, so only what was booked here counts */
  bookedOnly?: boolean;
}

export interface CallVerdict {
  standing: CallStanding;
  /** who the call is with */
  personId?: string;
  /** why it is not one */
  no?: CallNo;
}

const MIN = 60_000;
/** a conversation: shorter is a reminder, longer is a workshop, a shift or a day off */
export const CALL_MIN_MINUTES = 10;
export const CALL_MAX_MINUTES = 120;

/** One day of an event that repeats: Google names each "<id>_20261231T170000Z" (or without the time, all day). */
const REPEATS = /_\d{8}(?:T\d{6}Z?)?$/;

/** What Orbit writes in the invites it sends (calendarInvite.ts), and the ids of times saved by hand (stages.ts). */
const ORBIT_INVITE = /^\s*Set up with Orbit\b/;
const MANUAL_ID = /^manual:/;

/** Titles that say it is a class, a team meeting, an appointment or time off, not a conversation with someone. */
const NOT_A_CALL =
  /\b(?:stand[ -]?ups?|sync(?:s|[ -]?up)?|scrum|sprint|retro(?:spective)?|all[ -]hands|town ?hall|(?:bi-?)?weekly|daily|monthly|team|staff|board|committee|planning|kick[ -]?off|onboarding|orientation|training|workshop|webinar|demo|hackathon|class|lecture|lab|section|discussion section|seminar|recitation|tutorial|tutoring|office hours|exam|midterm|final|quiz|study(?:ing)?|homework|review session|rehearsal|practice|club|chapter|(?<!informational )interviews?|dentist|doctor|therapy|appointment|haircut|gym|workout|flight|birthday|party|wedding|movie|rent|focus time|do not book|busy|ooo|out of office|hold|blocked?|1:1 with (?:my )?manager|performance review)\b/i;

/** Invited addresses that are a tool or a room, not someone on the call. */
const NOT_A_GUEST =
  /@(?:resource|group)\.calendar\.google\.com$|(?:^|[.@])(?:fathom\.video|fireflies\.ai|read\.ai|otter\.ai|tldv\.io|grain\.(?:com|co)|avoma\.com|granola\.(?:ai|so))$|^(?:notetaker|noreply|no-reply|donotreply|calendar|meet|zoom)@/i;

const OVER: ReadonlySet<CoffeeChat['stage']> = new Set(['declined', 'no_response', 'archived']);

/** The chat an event was booked for through Orbit. A chat Orbit only guessed from the calendar is no booking. */
function bookedFor(e: CalendarEvent, chats: readonly CallChat[]): CallChat | true | undefined {
  const chat = chats.find((c) => c.id === e.chatId || c.scheduledEventId === e.id);
  if (e.inviteSentAt || MANUAL_ID.test(e.externalEventId ?? '') || ORBIT_INVITE.test(e.description ?? ''))
    return chat ?? true;
  // the calendar reader's own guess (below 0.9) links a chat it made up from the event itself
  const guessed = (e.coffeeChatConfidence ?? 1) < 0.9 || chat?.source === 'detected';
  return e.chatId && !guessed ? (chat ?? true) : undefined;
}

/** What an event on the calendar is, and who it is with. */
export function callStanding(e: CalendarEvent, ctx: CallContext): CallVerdict {
  const no = (why: CallNo): CallVerdict => ({ standing: 'other', no: why });
  if (e.status === 'cancelled') return no('cancelled');
  const guests = (e.attendees ?? []).filter((a) => !NOT_A_GUEST.test(a.email.trim()));
  const others = guests.filter((a) => !a.self);
  if (guests.some((a) => a.self && a.responseStatus === 'declined')) return no('declined');
  if (others.length && others.every((a) => a.responseStatus === 'declined')) return no('declined');

  const booked = bookedFor(e, ctx.chats);
  if (booked) {
    const personId = (booked === true ? undefined : booked.personId) ?? e.attendeePersonIds[0];
    const p = personId ? ctx.people.get(personId) : undefined;
    if (!p) return no('unknown_person');
    return p.hiddenAt ? no('not_in_orbit') : { standing: 'booked', personId };
  }
  if (ctx.bookedOnly) return no('not_booked');
  if (REPEATS.test(e.externalEventId ?? '')) return no('repeats');
  const minutes = (Date.parse(e.endAt) - Date.parse(e.startAt)) / MIN;
  if (!(minutes >= CALL_MIN_MINUTES && minutes <= CALL_MAX_MINUTES)) return no('length');
  if (NOT_A_CALL.test(e.title ?? '')) return no('title');
  if (!e.attendeePersonIds.length) return no('nobody');
  // someone invited whom Orbit does not know still makes it a group
  if (Math.max(others.length, e.attendeePersonIds.length) !== 1) return no('group');

  const personId = e.attendeePersonIds[0]!;
  const p = ctx.people.get(personId);
  if (!p?.isHuman) return no('unknown_person');
  if (p.hiddenAt || p.doNotContact || p.coldPitch?.verdict === 'pitch') return no('not_in_orbit');
  const wrote = ctx.wroteTo.has(personId);
  const heard = ctx.heardFrom.has(personId);
  // a chat the calendar reader made from an event says nothing about the person by itself
  const chat = ctx.chats.some(
    (c) =>
      c.personId === personId &&
      !c.archivedAt &&
      !OVER.has(c.stage) &&
      (c.source !== 'detected' || !!c.lastInboundAt || !!c.lastOutboundAt),
  );
  // the calendar alone, or a message they sent, does not put someone in the student's Orbit
  if (!p.linkedinConnectedOn && !wrote && !chat && !p.sources.includes('manual')) return no('not_in_orbit');
  const profile = !!(p.linkedinUrl || p.linkedinSlug || p.currentTitle || p.currentOrganizationRaw);
  if (!profile && !(wrote && heard)) return no('nothing_to_prep');
  return { standing: 'confirmed', personId };
}
