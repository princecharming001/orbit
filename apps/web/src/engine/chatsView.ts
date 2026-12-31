/**
 * Your chats (plan 23 §4.4): the week's coffee chats as the student needs them on a phone at 2:50 pm. Pure: every
 * table it reads is passed in, so the page, the chat tool and the tests read the same days.
 *
 * Rows come from calendar events that are coffee chats (or carry a chat), not cancelled, from 48 hours back to 14 days
 * ahead, plus chats agreed to with no time set yet. A chat that already happened says what came back from it: the
 * notes and the facts they added, the thank-you waiting, or that the notetaker has nothing yet.
 */
import type {
  ActionItem,
  CalendarEvent,
  CallApp,
  CoffeeChat,
  EmailMessage,
  MeetingNote,
  Person,
  PersonFact,
  ProposedTime,
  Suggestion,
} from '@orbit/core';
import { callAppOfUrl, dateText } from '@orbit/core';
import { isOwnFact } from './ownFacts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How far back "Just happened" looks, and how far ahead the week goes. */
export const CHATS_BACK_MS = 48 * HOUR;
export const CHATS_AHEAD_MS = 14 * DAY;
/** A notetaker gets this long after the end before the row says it has no recording. */
export const NOTES_GRACE_MS = 2 * HOUR;

/** What came back from a chat that happened. */
export type ChatAfter =
  | { kind: 'notes_in'; facts: number; thankYou: boolean; noteId: string }
  | { kind: 'waiting'; app: string }
  | { kind: 'no_recording'; app: string }
  | { kind: 'no_notetaker' };

export interface ChatRow {
  key: string;
  person: Person;
  chat?: CoffeeChat;
  event?: CalendarEvent;
  startAt?: string;
  endAt?: string;
  minutes?: number;
  joinUrl?: string;
  /** the same chat on the calendar again with a different link: worth checking which one the invite uses */
  otherJoinUrls?: string[];
  /** the disclosure's three lines; each only when there is a stored row behind it */
  lines: { goal?: string; lastSaid?: string; fact?: string };
  after?: ChatAfter;
  /**
   * For a chat agreed to with no time on the calendar: the card Drafts already shows about its time, so this page says
   * the same thing (confirm the time they suggested, or propose times) and opens that card, never a second draft.
   */
  timeCard?: { id: string; kind: 'schedule_confirm' | 'schedule_propose'; startIso?: string; label?: string };
}

export interface ChatDay {
  /** YYYY-MM-DD in the student's zone */
  key: string;
  /** "Today", "Tomorrow", "Wednesday", "Mon, Oct 19" */
  label: string;
  rows: ChatRow[];
}

export interface ChatsView {
  justHappened: ChatRow[];
  days: ChatDay[];
  noTime: ChatRow[];
  /** chats today that have not ended yet: the sidebar badge */
  todayCount: number;
  /** the next chat still ahead, for the chat home's line */
  next?: ChatRow;
}

export interface ChatsInput {
  events: CalendarEvent[];
  chats: CoffeeChat[];
  people: Person[];
  notes: MeetingNote[];
  facts: PersonFact[];
  suggestions: Suggestion[];
  messages?: EmailMessage[];
  actionItems?: ActionItem[];
  /** the notetaker connected now (Fathom, Granola, ...), by name; none when nothing records meetings */
  notetaker?: string;
  /**
   * the call apps that are on (Zoom, Google Meet): with no notetaker, a chat held on one of their links waits for
   * that app's transcript
   */
  callApps?: CallApp[];
}

const CALL_APP_NAMES: Record<CallApp, string> = { zoom: 'Zoom', google_meet: 'Google Meet' };

export function dayKey(d: Date | string, tz: string): string {
  return dateText(new Date(d), 'en-CA', { timeZone: tz });
}

/** "Today", "Tomorrow", a weekday this week, or "Mon, Oct 19" for the day with this key */
export function dayLabel(key: string, now: Date, tz: string): string {
  const today = dayKey(now, tz);
  const tomorrow = dayKey(new Date(now.getTime() + DAY), tz);
  if (key === today) return 'Today';
  if (key === tomorrow) return 'Tomorrow';
  const d = new Date(`${key}T12:00:00Z`);
  const days = Math.round((Date.parse(`${key}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
  if (days > 0 && days < 7) return dateText(d, 'en-US', { weekday: 'long', timeZone: 'UTC' });
  return dateText(d, 'en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "Thursday 2pm", "Thursday 2:30pm": a time said the way a student would say it, in their zone. */
export function timeWords(iso: string, tz: string): string {
  const d = new Date(iso);
  const day = dateText(d, 'en-US', { weekday: 'long', timeZone: tz });
  const parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })
    .formatToParts(d)
    .reduce<Record<string, string>>((o, p) => ({ ...o, [p.type]: p.value }), {});
  const clock = `${parts.hour}${parts.minute === '00' ? '' : `:${parts.minute}`}${(parts.dayPeriod ?? '').toLowerCase()}`;
  return `${day} ${clock}`;
}

/** The first sentence of what they last wrote, short enough for one line. */
function firstSentence(text: string | undefined): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  const s = t.split(/(?<=[.!?])\s+/)[0] ?? t;
  return s.length > 140 ? `${s.slice(0, 137).trimEnd()}…` : s;
}

const OPEN_STAGES = new Set(['scheduling', 'scheduled']);
const ENDED_STAGES = new Set(['declined', 'archived', 'no_response']);

export function upcomingChats(input: ChatsInput, now: Date, tz: string): ChatsView {
  const people = new Map(input.people.map((p) => [p.id, p]));
  const chatsById = new Map(input.chats.map((c) => [c.id, c]));
  const chatOf = (personId: string, eventId?: string) =>
    (eventId ? input.chats.find((c) => c.scheduledEventId === eventId) : undefined) ??
    input.chats.find((c) => c.personId === personId && !c.archivedAt && !ENDED_STAGES.has(c.stage));
  const t = now.getTime();
  const lastSaid = (personId: string) =>
    firstSentence(
      (input.messages ?? [])
        .filter((m) => m.fromPersonId === personId && m.direction === 'inbound' && !m.isAutomated)
        .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0]?.bodyText,
    );
  const factFor = (personId: string) =>
    input.facts
      .filter((f) => f.personId === personId && !f.deletedAt && f.type !== 'contact_info')
      .sort((a, b) => b.confidence - a.confidence || b.createdAt.localeCompare(a.createdAt))[0]?.text;
  const goalFor = (chat: CoffeeChat | undefined) => {
    if (!chat) return undefined;
    const q = chat.prepQuestions?.[0];
    if (q) return `Ask: ${q}`;
    if (chat.goalTags.length) return `For ${chat.goalTags.join(', ')}`;
    return undefined;
  };
  const afterOf = (person: Person, chat: CoffeeChat | undefined, ev: CalendarEvent): ChatAfter => {
    const start = Date.parse(ev.startAt);
    const end = Date.parse(ev.endAt);
    const matched = input.notes
      .filter(
        (n) =>
          n.matchStatus !== 'rejected' &&
          ((!!chat && n.chatId === chat.id) ||
            n.calendarEventId === ev.id ||
            (n.personIds.includes(person.id) && Math.abs(Date.parse(n.occurredAt) - start) <= 3 * HOUR)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const note = matched[0];
    if (note) {
      // every note of this call, not only the newest: a note added after the first one makes the number go up, as the
      // person's About tab does (the same definition of a fact: engine/ownFacts)
      const noteIds = new Set(matched.map((n) => n.id));
      const facts = input.facts.filter(
        (f) =>
          f.personId === person.id && isOwnFact(f) && f.sourceTable === 'notes' && noteIds.has(f.sourceId),
      ).length;
      const thankYou = input.suggestions.some(
        (s) =>
          s.kind === 'thank_you' &&
          s.status === 'pending' &&
          (s.personId === person.id || (!!chat && s.chatId === chat.id)),
      );
      return { kind: 'notes_in', facts, thankYou, noteId: note.id };
    }
    const onCall = callAppOfUrl(ev.conferenceUrl);
    const app =
      input.notetaker ?? (onCall && input.callApps?.includes(onCall) ? CALL_APP_NAMES[onCall] : undefined);
    if (!app) return { kind: 'no_notetaker' };
    return t - end < NOTES_GRACE_MS ? { kind: 'waiting', app } : { kind: 'no_recording', app };
  };

  const rows: ChatRow[] = [];
  const seenChats = new Set<string>();
  // the same chat on the calendar twice (two invites for one time, each with its own Meet link) is one chat
  const seenSlots = new Map<string, ChatRow>();
  for (const ev of input.events) {
    if (ev.status === 'cancelled') continue;
    const viaChat = ev.chatId ? chatsById.get(ev.chatId) : undefined;
    // the callers pass the calendar through engine/realCalls.ts, which marks what is a call and puts its person first
    if (!ev.isCoffeeChat) continue;
    const start = Date.parse(ev.startAt);
    if (start < t - CHATS_BACK_MS || start > t + CHATS_AHEAD_MS) continue;
    const personId = viaChat?.personId ?? ev.attendeePersonIds[0];
    const person = personId ? people.get(personId) : undefined;
    if (!person || person.hiddenAt) continue;
    const chat = viaChat ?? chatOf(person.id, ev.id);
    if (chat) seenChats.add(chat.id);
    const slot = `${person.id}|${start}`;
    const twin = seenSlots.get(slot);
    if (twin) {
      if (ev.conferenceUrl && twin.joinUrl && ev.conferenceUrl !== twin.joinUrl)
        twin.otherJoinUrls = [...(twin.otherJoinUrls ?? []), ev.conferenceUrl];
      continue;
    }
    const ended = Date.parse(ev.endAt) <= t;
    rows.push({
      key: ev.id,
      person,
      chat,
      event: ev,
      startAt: ev.startAt,
      endAt: ev.endAt,
      minutes: Math.max(0, Math.round((Date.parse(ev.endAt) - start) / 60_000)),
      joinUrl: ev.conferenceUrl,
      lines: { goal: goalFor(chat), lastSaid: lastSaid(person.id), fact: factFor(person.id) },
      after: ended ? afterOf(person, chat, ev) : undefined,
    });
    seenSlots.set(slot, rows.at(-1)!);
  }
  // agreed to talk, no time on the calendar yet
  const noTime: ChatRow[] = [];
  for (const c of input.chats) {
    if (seenChats.has(c.id) || c.archivedAt || !OPEN_STAGES.has(c.stage)) continue;
    const hasEvent =
      !!c.scheduledEventId &&
      input.events.some((e) => e.id === c.scheduledEventId && e.status !== 'cancelled');
    if (hasEvent) continue;
    const person = people.get(c.personId);
    if (!person || person.hiddenAt) continue;
    // the time card Drafts shows for them (their suggested time to confirm, or times to propose), while it is true
    const card = input.suggestions
      .filter(
        (s) =>
          s.status === 'pending' &&
          (s.kind === 'schedule_confirm' || s.kind === 'schedule_propose') &&
          (s.chatId === c.id || (!s.chatId && s.personId === person.id)) &&
          !(
            s.kind === 'schedule_confirm' &&
            Date.parse((s.payload.time as ProposedTime | undefined)?.startIso ?? '') <= t
          ),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const proposed =
      card?.kind === 'schedule_confirm' ? (card.payload.time as ProposedTime | undefined) : undefined;
    noTime.push({
      key: c.id,
      person,
      chat: c,
      lines: { goal: goalFor(c), lastSaid: lastSaid(person.id), fact: factFor(person.id) },
      ...(card
        ? {
            timeCard: {
              id: card.id,
              kind: card.kind as 'schedule_confirm' | 'schedule_propose',
              ...(proposed?.startIso
                ? { startIso: proposed.startIso, label: timeWords(proposed.startIso, tz) }
                : {}),
            },
          }
        : {}),
    });
  }
  rows.sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? ''));
  const justHappened = rows
    .filter((r) => r.after)
    .sort((a, b) => (b.startAt ?? '').localeCompare(a.startAt ?? ''));
  const ahead = rows.filter((r) => !r.after);
  const days: ChatDay[] = [];
  for (const r of ahead) {
    const key = dayKey(r.startAt!, tz);
    const day = days.at(-1)?.key === key ? days.at(-1)! : undefined;
    if (day) day.rows.push(r);
    else days.push({ key, label: dayLabel(key, now, tz), rows: [r] });
  }
  const today = dayKey(now, tz);
  return {
    justHappened,
    days,
    noTime: noTime.sort((a, b) => a.person.displayName.localeCompare(b.person.displayName)),
    todayCount: ahead.filter((r) => dayKey(r.startAt!, tz) === today).length,
    next: ahead[0],
  };
}

/** "3:00 pm" in the student's zone */
export function clockOf(iso: string, tz: string): string {
  return dateText(new Date(iso), 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }).replace(
    /\s?([AP])M$/i,
    (_, x: string) => ` ${x.toLowerCase()}m`,
  );
}

/** What came back, in the row's words: "Notes in · 3 facts · Thank-you ready". */
export function afterText(a: ChatAfter): string {
  switch (a.kind) {
    case 'notes_in':
      return [
        'Notes in',
        a.facts ? `${a.facts} ${a.facts === 1 ? 'fact' : 'facts'}` : undefined,
        a.thankYou ? 'Thank-you ready' : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'waiting':
      return `Waiting for ${a.app}'s notes`;
    case 'no_recording':
      return `${a.app} has no recording of this chat`;
    case 'no_notetaker':
      return 'No notetaker';
  }
}

/** What the open call says about the person: three short lines, and what they last wrote. */
export interface ChatBrief {
  /** `learned`: what this call's notes brought; `knew`: what Orbit had before it (or has, for a call ahead) */
  kind: 'learned' | 'knew';
  lines: string[];
  /** their last message, short */
  lastSaid?: string;
}

const BRIEF_LINES = 3;

/** Their message without its greeting and their name under it, whole sentences up to about two lines. */
function shortMessage(text: string | undefined, person: Person): string | undefined {
  const paras = (text ?? '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (paras.length > 1 && /^(hi|hey|hello|dear)\b[^.!?]{0,40}[,!]?$/i.test(paras[0]!)) paras.shift();
  const names = [person.firstName, person.displayName].map((n) => n.toLowerCase());
  const signed = (l: string) =>
    names.includes(l.replace(/^[-\u2013\u2014\s]+|[.,\s]+$/g, '').toLowerCase()) ||
    /^((best|kind|warm)( regards| wishes)?|regards|thanks|thank you|cheers|talk soon|sincerely),?$/i.test(l);
  while (paras.length > 1 && signed(paras.at(-1)!)) paras.pop();
  const t = paras.join(' ').replace(/\s+/g, ' ');
  if (!t) return undefined;
  let out = '';
  for (const s of t.split(/(?<=[.!?])\s+/)) {
    if (out && out.length + s.length > 170) break;
    out = out ? `${out} ${s}` : s;
  }
  return out.length > 220 ? `${out.slice(0, 217).trimEnd()}…` : out;
}

/**
 * The brief for one call, from the student's rows about that person. A call with notes says what they brought; any
 * other says what Orbit knows: the question picked for it, the surest facts, then the shared school and a question
 * that fits their work (`ask`), so a call with someone Orbit knows little about still opens on something to say.
 */
export function chatBrief(input: {
  person: Person;
  chat?: CoffeeChat;
  facts: PersonFact[];
  messages: EmailMessage[];
  /** the notes of this call */
  noteIds?: ReadonlySet<string>;
  /** the call is over: nothing is suggested to ask */
  past?: boolean;
  school?: string;
  /** who introduced them to the student, by name */
  introducedBy?: string;
  /** their company is one the student is going for */
  target?: boolean;
  /** the job they had before this one: "Product Manager at Ramp" */
  before?: string;
  /** a question that fits them, for a call ahead */
  ask?: string;
  /** a fact as the student reads it ("you", never "I") */
  say?: (text: string) => string;
}): ChatBrief {
  const { person, chat, noteIds, past } = input;
  const say = input.say ?? ((t: string) => t);
  const facts = input.facts
    .filter((f) => f.personId === person.id && !f.deletedAt && f.type !== 'contact_info')
    .sort((a, b) => b.confidence - a.confidence || b.createdAt.localeCompare(a.createdAt));
  const fromCall = (f: PersonFact) => f.sourceTable === 'notes' && !!noteIds?.has(f.sourceId);
  const lines: string[] = [];
  const add = (text: string | undefined) => {
    const t = text?.trim();
    if (t && lines.length < BRIEF_LINES && !lines.some((l) => l.toLowerCase() === t.toLowerCase()))
      lines.push(t);
  };
  const last = input.messages
    .filter((m) => m.fromPersonId === person.id && m.direction === 'inbound' && !m.isAutomated)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0];
  const lastSaid = shortMessage(last?.bodyText, person);
  if (past) {
    for (const f of facts.filter(fromCall)) add(say(f.text));
    if (lines.length) return { kind: 'learned', lines, lastSaid };
  }
  const q = chat?.prepQuestions?.[0];
  if (q) add(past ? `You planned to ask: ${q}` : `Ask: ${q}`);
  else if (chat?.goalTags.length) add(`For ${chat.goalTags.join(', ')}`);
  for (const f of facts.filter((f) => !fromCall(f))) add(say(f.text));
  if (input.introducedBy) add(`${input.introducedBy} introduced you`);
  if (person.isAlumni && input.school) add(`Also went to ${input.school}`);
  if (input.target && person.currentOrganizationRaw)
    add(`${person.currentOrganizationRaw} is on your target list`);
  if (input.before) add(`Before this: ${input.before}`);
  // with nothing picked to ask, a question that fits them has the last place
  if (!past && !q && input.ask) {
    lines.splice(BRIEF_LINES - 1);
    add(`Ask: ${input.ask}`);
  }
  return { kind: 'knew', lines, lastSaid };
}

/** When a call is, as its row says it: "2:00 pm" today, "Thu 24" over "10:00 am" this week or next, else "Jan 14". */
export function rowWhen(startAt: string, now: Date, tz: string): { day?: string; clock: string } {
  const clock = clockOf(startAt, tz);
  const key = dayKey(startAt, tz);
  const days = daysFrom(key, now, tz);
  if (days === 0) return { clock };
  const d = new Date(`${key}T12:00:00Z`);
  if (days > 0 && days < 14)
    return {
      day: `${dateText(d, 'en-US', { weekday: 'short', timeZone: 'UTC' })} ${d.getUTCDate()}`,
      clock,
    };
  return { day: dateText(d, 'en-US', { month: 'short', day: 'numeric', ...year(key, now, tz) }), clock };
}

/** When the open call is, in two lines: "Today, 2:00 pm" over "December 23, 30 minutes". */
export function callWhen(
  call: { startAt: string; endAt?: string },
  now: Date,
  tz: string,
): { title: string; sub: string } {
  const start = Date.parse(call.startAt);
  const end = call.endAt ? Date.parse(call.endAt) : start;
  if (start <= now.getTime() && end > now.getTime())
    return { title: 'Happening now', sub: `Until ${clockOf(call.endAt!, tz)}` };
  const key = dayKey(call.startAt, tz);
  const days = daysFrom(key, now, tz);
  const d = new Date(`${key}T12:00:00Z`);
  const date = dateText(d, 'en-US', { month: 'long', day: 'numeric', ...year(key, now, tz) });
  const weekday = dateText(d, 'en-US', { weekday: 'long', timeZone: 'UTC' });
  const near = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : undefined;
  const minutes = Math.round((end - start) / 60_000);
  // an all-day block is not a call's length
  const length =
    minutes <= 0 || minutes >= 720
      ? undefined
      : minutes % 60 === 0
        ? `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`
        : `${minutes} minutes`;
  const close = near ?? (Math.abs(days) < 7 ? weekday : undefined);
  return {
    title: `${close ?? date}, ${clockOf(call.startAt, tz)}`,
    sub: [close ? date : weekday, length].filter(Boolean).join(', '),
  };
}

const daysFrom = (key: string, now: Date, tz: string) =>
  Math.round((Date.parse(`${key}T00:00:00Z`) - Date.parse(`${dayKey(now, tz)}T00:00:00Z`)) / DAY);

const year = (key: string, now: Date, tz: string) => ({
  timeZone: 'UTC',
  ...(key.slice(0, 4) === dayKey(now, tz).slice(0, 4) ? {} : { year: 'numeric' as const }),
});
