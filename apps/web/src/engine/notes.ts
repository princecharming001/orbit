import type { Candidate, MeetingNote, NoteSource, Person, PersonFact, User } from '@orbit/core';
import {
  heuristicNoteExtraction,
  isPlaceholderName,
  looksLikeNotetakerText,
  newId,
  normalizeEmail,
  parseGranolaText,
  parseName,
  STAGE_LABELS,
  stripDiacritics,
} from '@orbit/core';
import { addTouchpoint, notify, recomputePersonStrength } from '../db/repo';
import { db } from '../db/schema';
import { hasLlm, llmNoteExtraction } from '../integrations/anthropic';
import {
  evaluateImmediateSuggestions,
  FACT_DRAFT_KINDS,
  refreshIfFactsNewer,
  refreshPendingDrafts,
  refreshPersonSummary,
  regenerateDraft,
  surfaceLlmFailure,
  upsertSuggestions,
} from './brief';
import { detectionBlocked } from './notNetworking';
import { upsertPerson } from './people';
import { evaluateTrigger, retireSuggestions } from './stages';

/** The stage event reason for a chat opened by a note about someone the student had never messaged. */
const NOTE_OPENED_CHAT = 'note:met';

export interface CaptureInput {
  /**
   * The note's own id, chosen at the press (engine/pressed.ts): saving it again after a reload finishes the first try.
   */
  id?: string;
  text: string;
  source: NoteSource;
  personIds?: string[];
  occurredAt?: string;
  title?: string;
  externalId?: string;
  attendees?: { name?: string; email?: string }[];
  /**
   * Whether the student says they talked with the person. Left out, picking the person on a note page counts as a
   * conversation (unless the note is only a plan). The chat passes `false` for a note that is only about someone
   * ("note about Mei: likes jazz"): it saves a fact and moves nothing, until the note's own words, a notetaker or the
   * calendar say they talked, or the student says so.
   */
  talked?: boolean;
  /**
   * A recorded meeting with more people than a conversation (a class, a team meeting, a panel): it is filed only with
   * the attendees the student already has a chat with, as a light touch, and makes nobody new.
   */
  group?: boolean;
}

/** Notetakers that record a meeting: a note from one is a meeting by itself. */
const RECORDED: ReadonlySet<NoteSource> = new Set([
  'granola_api',
  'granola_email',
  'fathom',
  'fireflies',
  'wispr_notetaker',
  // a call's own transcript (Zoom, Google Meet)
  'zoom',
  'google_meet',
]);

/**
 * THE RULE for what a note may change (audit NU-9, PL-14): a note records a note.
 *
 * It makes a meeting, moves the person's chat on, raises closeness, sets "last touch" and brings a thank-you only when
 * it clearly reports a conversation the student had with that person: the student's own words for one ("talked with",
 * "had a call", "coffee with", "she offered to refer me", a notetaker's transcript), a meeting on the calendar, or the
 * student saying so (`talked: true`). Picking a person on the note page says who the note is about, not that they
 * talked. Meeting someone in passing ("Met at the career fair, said to email in the fall"), a plan, or a fact about
 * them is a note on their page: its facts and promises are kept, and nothing else changes. When a note does move a
 * chat, the page says so in plain words ("Moved Hannah to Completed") with Undo (`refileNoteAsMention`).
 */

/** Past-tense talk: "met with", "talked", "she offered to", "walked me through", "had a call". Not a bare "met". */
const PAST_MET =
  /\b(?:met (?:with|up|for|over)|talked|spoke|chatted|caught up|grabbed (?:a )?(?:coffee|lunch|dinner|drinks)|hopped on|jumped on|had (?:a |an |our |my )?(?:quick |great |good |long |nice )?(?:coffee|call|chat|lunch|dinner|zoom|meeting|conversation|phone call|video call|1:1)|(?:she|he|they) (?:said|says|told|mentioned|recommended|suggested|offered|walked|shared|explained|gave|asked|introduced|thinks|thought)|told me|walked me through|offered to|advised me|promised|agreed to|thanks? for (?:the|your) time)\b/i;
/** "Lena said ...", "Tom recommended ...": a name and something they said. */
const NAME_SAID =
  /\b\p{Lu}\p{Ll}+ (?:said|says|told|mentioned|recommended|suggested|offered|explained|shared)\b/u;
/** A conversation named as a thing: "Coffee with Maya Wu", "quick call", "coffee chat" (a plan when a time follows). */
const NOUN_MET =
  /\b(?:meeting with|(?:coffee|phone|video|zoom|intro|informational) (?:chat|call)|(?:quick|great|good|nice|long|short|helpful|productive|fun|lovely) (?:chat|call|conversation|talk|meeting|catch[ -]?up)|coffee chat|(?:coffee|call|chat|zoom|lunch|dinner|1:1|conversation|talk) with|one[- ]on[- ]one|informational interview|catch(?:ing)?[ -]up with)\b/i;
/** Words that make what follows a plan or a reminder: "need to set up a call with", "email Sarah about". */
const PLAN_WORDS =
  /\b(?:need to|needs to|have to|should|going to|gonna|will|plan(?:ning)? to|want to|hoping to|hope to|let'?s|to-?do|remind me|reminder|set up|book|schedule|reach out|email|e-mail|write to|message|ping|text|ask|invite)\b|'ll\b/i;
/** A time still to come: "next Tuesday", "tomorrow", "at 3pm". */
const LATER =
  /\b(?:next (?:week|month|time|mon|tue|wed|thu|fri|sat|sun)\w*|tomorrow|tonight|upcoming|later today|this (?:afternoon|evening)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|at \d{1,2}(?::\d\d)?\s*(?:am|pm)|scheduled for)\b/i;

const clausesOf = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|\n+|[,;:]\s+|\s+(?:and|but|so|which|also|then)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);

/** Stages where "we talked" changes something: the chat is not done yet. */
export const STAGES_BEFORE_TALK: ReadonlySet<string> = new Set([
  'identified',
  'warming',
  'outreach_sent',
  'replied',
  'scheduling',
  'scheduled',
]);

/** "he said to email him in the fall": what someone told the student to do next is no sign they talked (audit V-8). */
const SAID_TO = /\b(?:said|says|told me|tells me) to\b/gi;

function clauseSaysMet(clause: string): boolean {
  const c = clause.replace(SAID_TO, ' ');
  for (const [re, noun] of [
    [PAST_MET, false],
    [NAME_SAID, false],
    [NOUN_MET, true],
  ] as const) {
    const m = re.exec(c);
    if (!m) continue;
    if (PLAN_WORDS.test(c.slice(0, m.index))) continue;
    if (noun && LATER.test(c)) continue;
    return true;
  }
  return false;
}

/**
 * The note says the student met or talked with someone: a clause with meeting language that is not a plan ("Coffee
 * with Maya Wu", "she offered to refer me", "just talked to Lena"), or a notetaker transcript. "Need to email Sarah
 * Chen about a referral" and "Coffee chat with Sarah next Tuesday" do not.
 */
export function noteSaysMet(text: string): boolean {
  if (looksLikeNotetakerText(text)) return true;
  return clausesOf(text).some(clauseSaysMet);
}

/** The note is only a plan or a reminder about someone: plan language, and nothing about a conversation. */
export function noteIsPlanOnly(text: string): boolean {
  return !noteSaysMet(text) && (PLAN_WORDS.test(text) || LATER.test(text));
}

/** First names that are also everyday words or months: only a full-name mention counts for them. */
const WORD_NAMES = new Set(
  (
    'may june april august summer autumn winter will bill mark grace hope faith joy chase max ray rich frank ' +
    'sunny dawn rose art page hunter rocky sky river angel honey cash miles lane drew brook'
  ).split(' '),
);
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * People a note names: full names ("Maya Wu"), and first names alone ("call with Maya") when exactly one
 * person has that first name. A first name, or a full name, shared by several people comes back as
 * `ambiguous`.
 */
export function mentionedPeople(
  text: string,
  people: Person[],
  userFirstName?: string,
): { full: Person[]; byFirstName: Person[]; ambiguous: Person[] } {
  const folded = stripDiacritics(text);
  const humans = people.filter((p) => p.isHuman && !p.hiddenAt && !isPlaceholderName(p));
  const fullHit = (name: string) =>
    new RegExp(`(?:^|[^\\p{L}])${escapeRe(stripDiacritics(name))}(?![\\p{L}])`, 'iu').test(folded);
  const fullHits = humans.filter((p) => p.displayName.includes(' ') && fullHit(p.displayName));
  // a full name several people share ("Tom Wu" at Bain and "Tom Wu" at Google) does not say which one
  const nameKey = (p: Person) => stripDiacritics(p.displayName).toLowerCase().replace(/\s+/g, ' ').trim();
  const fullCount = new Map<string, number>();
  for (const p of fullHits) fullCount.set(nameKey(p), (fullCount.get(nameKey(p)) ?? 0) + 1);
  const full = fullHits.filter((p) => fullCount.get(nameKey(p)) === 1);
  const sharedFull = fullHits.filter((p) => fullCount.get(nameKey(p))! > 1);
  // capitalised words in the note: "Maya", "Mary-Kate" (a first name written in lower case is too risky)
  const words = new Set(folded.match(/\p{Lu}[\p{L}-]*\p{L}/gu) ?? []);
  const self = stripDiacritics(userFirstName ?? '').toLowerCase();
  const byFirst = new Map<string, Person[]>();
  for (const p of humans) {
    const first = stripDiacritics(p.firstName);
    const key = first.toLowerCase();
    if (first.length < 3 || key === self || WORD_NAMES.has(key)) continue;
    const cap = first[0]!.toUpperCase() + first.slice(1);
    if (!words.has(first) && !words.has(cap)) continue;
    byFirst.set(key, [...(byFirst.get(key) ?? []), p]);
  }
  const named = new Set(fullHits.map((p) => stripDiacritics(p.firstName).toLowerCase()));
  const byFirstName: Person[] = [];
  const ambiguous: Person[] = [...sharedFull];
  for (const [key, list] of byFirst) {
    if (named.has(key)) continue; // "Maya Wu ... Maya said" is the person already named in full
    if (list.length === 1) byFirstName.push(list[0]!);
    else ambiguous.push(...list);
  }
  return { full, byFirstName, ambiguous };
}

/**
 * Who Orbit will file a note with when the student leaves "Let Orbit figure it out", shown under the picker before
 * saving. It follows ingestNote's order: people the title line names, then full names in the text, then first names
 * only one person has, then the chat on the calendar that just ended.
 */
export type NoteMatchPreview =
  | { kind: 'person'; person: Person; why: 'named' | 'calendar' | 'recent' }
  | { kind: 'several'; people: Person[] }
  | { kind: 'none' };
/**
 * `recentPeople` are the people of chats on the calendar in the last few days: a first name in the note that matches
 * one of them is that chat (the page then dates the note to it, so saving files it with them for sure).
 */
export function previewNoteMatch(
  text: string,
  people: Person[],
  user: Pick<User, 'firstName' | 'fullName'>,
  calendarPerson?: Person,
  recentPeople: Person[] = [],
): NoteMatchPreview {
  const self = parseName(user.fullName || user.firstName || '').normalized;
  const fromTitle = looksLikeNotetakerText(text)
    ? (parseGranolaText(text).attendees ?? [])
        .map((a) => parseName(a.name).normalized)
        .filter((n) => n && n !== self)
        .map((n) => people.filter((p) => p.nameNormalized === n && p.isHuman && !p.hiddenAt))
        .filter((hits) => hits.length === 1)
        .map((hits) => hits[0]!)
    : [];
  if (fromTitle.length === 1) return { kind: 'person', person: fromTitle[0]!, why: 'named' };
  if (fromTitle.length > 1) return { kind: 'several', people: fromTitle };
  const m = mentionedPeople(text, people, user.firstName);
  if (m.full.length === 1 && !m.byFirstName.length && !m.ambiguous.length)
    return { kind: 'person', person: m.full[0]!, why: 'named' };
  const named = [...m.full, ...m.byFirstName, ...m.ambiguous];
  // exactly one person is named, by a first name only they have: that is who it is (the page's button says "Save for
  // Hannah Brooks", and the picker above changes it), not a question asked twice (audit PL-16)
  if (named.length === 1) return { kind: 'person', person: named[0]!, why: 'named' };
  if (named.length) {
    if (calendarPerson && named.some((p) => p.id === calendarPerson.id))
      return { kind: 'person', person: calendarPerson, why: 'calendar' };
    const recent = recentPeople.filter((r) => named.some((p) => p.id === r.id));
    if (recent.length === 1 && !m.full.some((p) => p.id !== recent[0]!.id))
      return { kind: 'person', person: recent[0]!, why: 'recent' };
    return { kind: 'several', people: named };
  }
  return calendarPerson ? { kind: 'person', person: calendarPerson, why: 'calendar' } : { kind: 'none' };
}

/**
 * The people a note names, said once each: "Ethan and Lena", or "Ethan and 5 people named Priya" when several people
 * share a first name (listing "Priya" five times reads like a bug).
 */
export function namedPeopleLabel(people: Person[]): string {
  const byFirst = new Map<string, number>();
  for (const p of people) byFirst.set(p.firstName, (byFirst.get(p.firstName) ?? 0) + 1);
  const parts = [...byFirst].map(([first, n]) => (n > 1 ? `${n} people named ${first}` : first));
  return parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * What a note did to a chat, in the toast (audit PL-14): " Moved Hannah to Completed." when it moved their chat,
 * " Added Priya to Completed." when it opened one, nothing when the chat stayed where it was.
 */
export function movedWords(first: string, before?: string, after?: string): string {
  if (!after || after === before) return '';
  const stage = STAGE_LABELS[after as keyof typeof STAGE_LABELS] ?? after;
  return before ? ` Moved ${first} to ${stage}.` : ` Added ${first} to ${stage}.`;
}

/** "Chat with Maya Wu" for a conversation, "Note about Maya Wu" for a note that only names her. */
function noteTitleFor(kind: MeetingNote['noteKind'], p: Pick<Person, 'displayName'>): string {
  return kind === 'mention' ? `Note about ${p.displayName}` : `Chat with ${p.displayName}`;
}

/** "Tue, Oct 6" in the student's time zone. */
function dayLabel(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export async function ingestNote(user: User, inp: CaptureInput, now = new Date()): Promise<MeetingNote> {
  // a first try cut short: what it had written goes first (a chat it opened too), and the note is read again
  const cut = inp.id ? await db.notes.get(inp.id) : undefined;
  if (cut) await retireNoteEffects(cut, now);
  const parsed =
    inp.source.startsWith('granola') || looksLikeNotetakerText(inp.text)
      ? parseGranolaText(inp.text)
      : undefined;
  const occurredAt = inp.occurredAt ?? now.toISOString();
  const attendees: { name?: string; email?: string }[] = [
    ...(inp.attendees ?? []),
    ...(parsed?.attendees ?? []),
  ];
  // match people: explicit ids > attendee emails > names > calendar window > names in the text
  const personIds = new Set(inp.personIds ?? []);
  // people the note could be with when Orbit cannot tell on its own; the match card offers them first
  const candidates = new Set<string>();
  let confidence = personIds.size ? 1 : 0;
  // what says they talked (see THE RULE above): a notetaker recording or a transcript, a small meeting on the
  // calendar that has started, the words of the note themselves, or the student saying so. Picking the person alone
  // does not
  let met = inp.talked ?? false;
  const self = normalizeEmail(user.email);
  if (inp.group) {
    // a large recorded meeting: only the attendees the student already has a chat with, and nobody new
    for (const a of attendees) {
      if (!a.email || normalizeEmail(a.email) === self) continue;
      const hit = await db.people
        .where('emails')
        .equals(normalizeEmail(a.email))
        .filter((p) => p.userId === user.id)
        .first();
      if (!hit) continue;
      const open = await db.chats
        .where('personId')
        .equals(hit.id)
        .filter((c) => !['declined', 'no_response', 'archived'].includes(c.stage))
        .first();
      if (open) personIds.add(hit.id);
    }
    confidence = 0.98;
  } else
    for (const a of attendees) {
      if (a.email && normalizeEmail(a.email) !== self) {
        const { person } = await upsertPerson({
          userId: user.id,
          email: a.email,
          displayName: a.name,
          source: 'note',
          userSchool: user.school,
        });
        personIds.add(person.id);
        confidence = Math.max(confidence, 0.98);
        met = true;
      } else if (a.name) {
        const n = parseName(a.name);
        if (n.normalized === parseName(user.fullName).normalized) continue;
        const hit = await db.people
          .where('userId')
          .equals(user.id)
          .filter((p) => p.nameNormalized === n.normalized)
          .toArray();
        if (hit.length === 1) {
          personIds.add(hit[0]!.id);
          confidence = Math.max(confidence, 0.8);
          met = true;
        } else for (const h of hit) candidates.add(h.id);
      }
    }
  if (RECORDED.has(inp.source) && attendees.length) met = true;
  let calendarEventId: string | undefined;
  const t = new Date(occurredAt).getTime();
  const everyone = inp.group ? [] : await db.people.where('userId').equals(user.id).toArray();
  // a meeting the student went to, with a few people, a few hours either side of the note, or any time the day before
  // (a note written that evening or the next morning is about that meeting, not a second one: audit F-8)
  const nearby = inp.group
    ? []
    : await db.events
        .where('userId')
        .equals(user.id)
        .filter(
          (e) =>
            e.status !== 'cancelled' &&
            (Math.abs(new Date(e.startAt).getTime() - t) < 3 * 3_600_000 ||
              (new Date(e.startAt).getTime() <= t && t - new Date(e.startAt).getTime() < 24 * 3_600_000)) &&
            e.attendeePersonIds.length > 0 &&
            e.attendees.filter((a) => !a.self && normalizeEmail(a.email) !== self).length <= 3 &&
            !e.attendees.some(
              (a) => (a.self || normalizeEmail(a.email) === self) && a.responseStatus === 'declined',
            ),
        )
        .toArray();
  if (nearby.length) {
    // the note goes with a nearby meeting only when it names someone who was there, or the meeting was one-on-one
    // and the note names nobody else in full
    const m = mentionedPeople(inp.text, everyone, user.firstName);
    const named = new Set([...m.full, ...m.byFirstName].map((p) => p.id));
    const fullElsewhere = (e: (typeof nearby)[number]) =>
      m.full.some((p) => !e.attendeePersonIds.includes(p.id));
    const fits = nearby.filter((e) =>
      personIds.size
        ? e.attendeePersonIds.some((id) => personIds.has(id))
        : e.attendeePersonIds.some((id) => named.has(id)) ||
          (e.attendeePersonIds.length === 1 && !fullElsewhere(e)),
    );
    const ev = fits.sort(
      (a, b) => Math.abs(new Date(a.startAt).getTime() - t) - Math.abs(new Date(b.startAt).getTime() - t),
    )[0];
    if (ev) {
      calendarEventId = ev.id;
      // the person the note names first, then the others who were there
      const order = [
        ...ev.attendeePersonIds.filter((id) => personIds.has(id) || named.has(id)),
        ...ev.attendeePersonIds,
      ];
      const before = [...personIds];
      personIds.clear();
      for (const id of [...before.filter((id) => order.includes(id)), ...order, ...before]) personIds.add(id);
      confidence = Math.max(confidence, 0.9);
      // the meeting has started by the time of the note: they met (a note before it is prep)
      if (new Date(ev.startAt).getTime() <= t + 15 * 60_000 && !noteIsPlanOnly(inp.text)) met = true;
    }
  }
  if (!personIds.size && !inp.group) {
    // scan the text for people the student knows: full names, then first names that only one person has
    const m = mentionedPeople(inp.text, everyone, user.firstName);
    if (m.full.length === 1 && !m.byFirstName.length && !m.ambiguous.length) {
      personIds.add(m.full[0]!.id);
      confidence = 0.8;
    } else if (m.full.length || m.byFirstName.length) {
      // a likely match: attach it, and ask the student to confirm
      for (const p of [...m.full, ...m.byFirstName]) personIds.add(p.id);
      confidence = 0.7;
    }
    for (const p of m.ambiguous) candidates.add(p.id);
  }
  // a name in the text is who the note is about; only the note's own words say they talked
  // (a note the caller says is not about a talk stays a mention: "Where we met: the career fair" has the word and
  // is a fact, not a chat that took place)
  if (!met && inp.talked !== false && noteSaysMet(inp.text)) met = true;
  const noteKind: MeetingNote['noteKind'] = inp.group ? 'group_meeting' : met ? 'meeting' : 'mention';
  const ids = [...personIds];
  const primary = ids[0] ? await db.people.get(ids[0]) : undefined;
  const chat =
    primary && noteKind === 'meeting'
      ? await db.chats
          .where('personId')
          .equals(primary.id)
          .filter((c) => !['declined', 'no_response', 'archived'].includes(c.stage))
          .first()
      : undefined;
  const sure = ids.length > 0 && confidence >= 0.8;
  // a note dated before the chat booked with them is not from that chat (prep, or an earlier talk): it lands on
  // their page but does not mark the booked chat done, so the chat stays under Coming up
  const bookedLater = !!primary && (await bookedAfter(user.id, primary.id, occurredAt));
  const note: MeetingNote = {
    id: inp.id ?? newId('n'),
    userId: user.id,
    source: inp.source,
    externalId: inp.externalId,
    title:
      inp.title ??
      parsed?.title ??
      (primary && sure
        ? noteTitleFor(noteKind, primary)
        : `Note from ${dayLabel(occurredAt, user.timezone || 'UTC')}`),
    occurredAt,
    rawText: inp.text,
    rawSummary: parsed?.summary,
    attendees,
    personIds: ids,
    // an unconfirmed guess touches nothing in the pipeline until the student confirms it
    // a card at To contact (nothing sent yet) is moved to completed below, as for someone met with no card
    chatId: sure && !bookedLater && chat?.stage !== 'identified' ? chat?.id : undefined,
    calendarEventId,
    // a large meeting with nobody the student has a chat with is filed with nobody, and asks nothing
    matchStatus: inp.group ? (ids.length ? 'auto' : 'rejected') : sure ? 'auto' : 'unmatched',
    matchConfidence: confidence,
    noteKind,
    createdAt: now.toISOString(),
  };
  if (inp.externalId) {
    const dup = await db.notes.where('[source+externalId]').equals([inp.source, inp.externalId]).first();
    if (dup) return dup;
  }
  await db.notes.put(note);
  await processNote(user, note, now);
  if (note.matchStatus === 'unmatched')
    await upsertSuggestions(user.id, [await noteMatchCandidate(user, note, [...candidates])], now);
  return note;
}

/**
 * The "who was this note with?" card for a note Orbit could not match for sure: it names the person Orbit
 * guessed, or the people the note could be about. Raised as soon as the note is saved (so it is in Drafts
 * right away, not after the next brief) and refreshed by the brief with the same wording.
 */
export async function noteMatchCandidate(
  user: Pick<User, 'id' | 'timezone'>,
  note: MeetingNote,
  candidates?: string[],
): Promise<Candidate & { priorityScore: number }> {
  const dedupeKey = `note:${note.id}`;
  const known =
    candidates ??
    ((await db.suggestions.where('dedupeKey').equals(dedupeKey).first())?.payload.candidatePersonIds as
      | string[]
      | undefined) ??
    [];
  const guessed = (await db.people.bulkGet(note.personIds)).filter((p): p is Person => !!p);
  const others = (await db.people.bulkGet(known.filter((id) => !note.personIds.includes(id)))).filter(
    (p): p is Person => !!p && !p.hiddenAt,
  );
  const day = dayLabel(note.occurredAt, user.timezone || 'UTC');
  const everyone = [...guessed, ...others];
  // two people with the same name are told apart by where they work (or their address)
  const label = (p: Person) => {
    if (everyone.filter((q) => q.displayName === p.displayName).length < 2) return p.displayName;
    const where = p.currentOrganizationRaw ?? p.primaryEmail ?? p.emails[0];
    return where ? `${p.displayName} ${p.currentOrganizationRaw ? 'at' : 'with'} ${where}` : p.displayName;
  };
  const names = (ps: Person[], joiner: string) =>
    ps.length <= 2
      ? ps.map(label).join(` ${joiner} `)
      : `${ps.slice(0, -1).map(label).join(', ')}, ${joiner} ${label(ps[ps.length - 1]!)}`;
  // a note that only names people (a plan, a reminder) is about them, not with them
  const about = note.noteKind === 'mention';
  const reasonText = about
    ? guessed.length === 1
      ? `Is your note from ${day} about ${label(guessed[0]!)}?`
      : guessed.length > 1
        ? `Who is your note from ${day} about? It mentions ${names(guessed, 'and')}.`
        : others.length
          ? `Who is your note from ${day} about? It could be ${names(others, 'or')}.`
          : `Who is your note from ${day} about?`
    : guessed.length === 1
      ? `Was your note from ${day} with ${label(guessed[0]!)}?`
      : guessed.length > 1
        ? `Who was your note from ${day} with? It mentions ${names(guessed, 'and')}.`
        : others.length
          ? `Who was your note from ${day} with? It could be ${names(others, 'or')}.`
          : `Who was your note from ${day} with?`;
  return {
    kind: 'confirm_note_match',
    dedupeKey,
    reasonText,
    signals: {},
    payload: { noteId: note.id, candidatePersonIds: [...guessed, ...others].map((p) => p.id) },
    urgency: 0.5,
    goalRelevance: 0.3,
    confidence: 1,
    priorityScore: 0.3,
  };
}

/**
 * The student says who a note was with (or that it was with nobody they track). Whatever an earlier
 * guess wrote from this note is removed first, then the note is processed for the chosen person.
 */
export async function rematchNote(
  user: User,
  noteId: string,
  personId: string | undefined,
  now = new Date(),
  /** `talked`: the student says they did talk, so a note that only mentioned the person becomes a conversation */
  opts: { talked?: boolean } = {},
): Promise<void> {
  const note = await db.notes.get(noteId);
  if (!note) return;
  await db.suggestions.where('dedupeKey').equals(`note:${noteId}`).modify({ status: 'done' });
  const previous = note.personIds;
  // an unconfirmed guess wrote nothing but the extraction; an automatic match wrote facts and pipeline state
  const applied = note.matchStatus !== 'unmatched' && !!note.processedAt;
  const nowTalked = !!opts.talked && note.noteKind === 'mention';
  if (personId && previous.length === 1 && previous[0] === personId && applied && !nowTalked) {
    await db.notes.update(noteId, { matchStatus: 'confirmed', matchConfidence: 1 });
    return;
  }
  if (previous.length) await retireNoteEffects(note, now);
  const chatId = personId
    ? (
        await db.chats
          .where('personId')
          .equals(personId)
          .filter((c) => !['declined', 'no_response', 'archived'].includes(c.stage))
          .first()
      )?.id
    : undefined;
  const person = personId ? await db.people.get(personId) : undefined;
  // the student says who it was with, which is not that they talked (THE RULE above): the note keeps the kind its own
  // words, the notetaker or the calendar gave it when it was saved; a note saved before the kind existed was a meeting
  const noteKind: MeetingNote['noteKind'] =
    note.noteKind === 'group_meeting'
      ? 'group_meeting'
      : opts.talked
        ? 'meeting'
        : (note.noteKind ?? 'meeting');
  await db.notes.update(noteId, {
    personIds: personId ? [personId] : [],
    matchStatus: personId ? 'confirmed' : 'rejected',
    matchConfidence: 1,
    chatId: noteKind === 'meeting' ? chatId : undefined,
    noteKind,
    title:
      person && /^(Note from |Chat with |Note about )/.test(note.title ?? '')
        ? noteTitleFor(noteKind, person)
        : note.title,
  });
  const fresh = (await db.notes.get(noteId))!;
  if (personId) await processNote(user, fresh, now);
  for (const id of previous)
    if (id !== personId) {
      await recomputePersonStrength(id, now);
      await refreshPersonSummary(user, id);
    }
}

/**
 * Undo what processing a note wrote for the people it was matched to: facts, action items and
 * touchpoints from the note, the chat stage it moved (and the completion date it set), the
 * suggestions that only made sense because of that stage, and the "Notes are in" notification.
 */
async function retireNoteEffects(note: MeetingNote, now: Date): Promise<void> {
  const previous = note.personIds;
  const noteId = note.id;
  const fromNote = (x: { sourceTable?: string; sourceId?: string }) =>
    x.sourceTable === 'notes' && x.sourceId === noteId;
  const factIds = new Set(
    (await db.facts.where('personId').anyOf(previous).filter(fromNote).toArray()).map((f) => f.id),
  );
  await db.facts.where('personId').anyOf(previous).filter(fromNote).delete();
  await db.actionItems.where('personId').anyOf(previous).filter(fromNote).delete();
  await db.touchpoints
    .where('personId')
    .anyOf(previous)
    .filter((tp) => tp.refTable === 'notes' && (tp.refId === noteId || tp.refId === `${noteId}:meeting`))
    .delete();
  const at = now.toISOString();
  const reverted = new Set<string>();
  const events = await db.stageEvents
    .where('userId')
    .equals(note.userId)
    .filter((e) => e.evidenceRefTable === 'notes' && e.evidenceRefId === noteId && e.status !== 'rejected')
    .toArray();
  for (const ev of events) {
    await db.stageEvents.update(ev.id, { status: 'rejected', decidedAt: at });
    // a chat this note opened (the student met someone they had never messaged) goes with the note
    if (ev.reason === NOTE_OPENED_CHAT) {
      const opened = await db.chats.get(ev.chatId);
      if (opened && opened.stage === 'completed' && !opened.lastOutboundAt && !opened.lastInboundAt) {
        await db.chats.delete(opened.id);
        await db.suggestions
          .where('userId')
          .equals(note.userId)
          .filter((x) => x.chatId === opened.id && (x.status === 'pending' || x.status === 'snoozed'))
          .modify({ status: 'expired', decidedAt: at });
        continue;
      }
    }
    await db.suggestions
      .where('dedupeKey')
      .equals(`stage:${ev.id}`)
      .filter((x) => x.status === 'pending' || x.status === 'snoozed')
      .modify({ status: 'expired', decidedAt: at });
    const chat = await db.chats.get(ev.chatId);
    if (ev.status !== 'proposed' && chat && chat.stage === ev.toStage) {
      await db.chats.update(chat.id, {
        stage: ev.fromStage,
        stageEnteredAt: at,
        updatedAt: at,
        ...(ev.toStage === 'completed' ? { completedAt: undefined } : {}),
      });
      reverted.add(chat.id);
    }
  }
  for (const chat of await db.chats.where('personId').anyOf(previous).toArray()) {
    if (chat.completedAt && chat.completedAt === note.occurredAt && chat.stage !== 'completed') {
      await db.chats.update(chat.id, { completedAt: undefined, updatedAt: at });
      reverted.add(chat.id);
    }
  }
  // suggestions raised because the chat had happened no longer hold
  for (const chatId of reverted) {
    const stale = await db.suggestions
      .where('userId')
      .equals(note.userId)
      .filter(
        (x) =>
          x.chatId === chatId &&
          (x.status === 'pending' || x.status === 'snoozed') &&
          ['thank_you', 'ask_referral', 'report_back'].includes(x.kind),
      )
      .toArray();
    for (const x of stale) {
      await db.suggestions.update(x.id, { status: 'expired', decidedAt: at });
      if (x.outboundMessageId)
        await db.outbound
          .where('id')
          .equals(x.outboundMessageId)
          .filter((m) => m.status === 'draft')
          .modify({ status: 'cancelled' });
    }
  }
  await settleDraftsCiting(note.userId, previous, factIds, now);
  const body = note.extraction?.suggestedNextStep;
  await db.notifications
    .where('userId')
    .equals(note.userId)
    .filter(
      (x) =>
        previous.some((id) => x.link === `/people/${id}`) &&
        /^Notes from your chat with /.test(x.title) &&
        x.body === body,
    )
    .delete();
}

/**
 * Drafts that quote a fact the note had put on someone now cite something that person never said. An untouched
 * draft is written again from what is still known; one the student already edited cannot be rewritten, so it is
 * cancelled and its card retired.
 */
async function settleDraftsCiting(
  userId: string,
  personIds: string[],
  factIds: Set<string>,
  now: Date,
): Promise<void> {
  if (!factIds.size || !personIds.length) return;
  const drafts = await db.outbound
    .where('personId')
    .anyOf(personIds)
    .filter((m) => m.status === 'draft' && (m.claims ?? []).some((c) => !!c.factId && factIds.has(c.factId)))
    .toArray();
  const user = drafts.length ? await db.users.get(userId) : undefined;
  for (const d of drafts) {
    if (user && d.bodyFinal === undefined && (await regenerateDraft(user, d.id, {}, now))) continue;
    await db.outbound.update(d.id, { status: 'cancelled' });
    const s = d.suggestionId ? await db.suggestions.get(d.suggestionId) : undefined;
    if (s) await retireSuggestions([{ ...s, outboundMessageId: undefined }], 'note_moved', now);
  }
}

/**
 * A note older versions filed as a meeting although it only names the person (no meeting language, no calendar, no
 * notetaker): what it said about them stays on their page; the meeting, the chat it completed or opened, its
 * notification and the thank-you it asked for go. Promises the student already ticked off stay ticked off.
 */
export async function refileNoteAsMention(user: User, noteId: string, now = new Date()): Promise<boolean> {
  const note = await db.notes.get(noteId);
  if (!note || note.noteKind === 'mention' || !note.personIds.length) return false;
  const settled = await db.actionItems
    .where('userId')
    .equals(user.id)
    .filter((a) => a.sourceTable === 'notes' && a.sourceId === noteId && a.status !== 'open')
    .toArray();
  await retireNoteEffects(note, now);
  const person = await db.people.get(note.personIds[0]!);
  await db.notes.update(noteId, {
    noteKind: 'mention',
    chatId: undefined,
    title:
      person && /^(Chat with |Note from )/.test(note.title ?? '')
        ? noteTitleFor('mention', person)
        : note.title,
  });
  await processNote(user, (await db.notes.get(noteId))!, now, { reuseExtraction: true });
  for (const d of settled)
    await db.actionItems
      .where('userId')
      .equals(user.id)
      .filter((a) => a.sourceTable === 'notes' && a.sourceId === noteId && a.text === d.text)
      .modify({ status: d.status });
  for (const id of note.personIds) await recomputePersonStrength(id, now);
  return true;
}

/**
 * The student rewrites a note they saved (audit V-1): what Orbit took from the old words goes, and the new words are
 * read the way any note is. A note that said they talked keeps that kind; one that only mentioned the person stays one.
 * Returns the note as it was, for Undo, or undefined when it is gone or the new text is empty.
 */
export async function editNoteText(
  user: User,
  noteId: string,
  text: string,
  now = new Date(),
): Promise<MeetingNote | undefined> {
  const body = text.trim();
  const note = await db.notes.get(noteId);
  if (!note || note.userId !== user.id || !body) return undefined;
  if (note.rawText.trim() === body) return note;
  if (note.personIds.length) await retireNoteEffects(note, now);
  await db.notes.update(noteId, {
    rawText: body,
    rawSummary: undefined,
    extraction: undefined,
    summary: undefined,
    processedAt: undefined,
  });
  const fresh = (await db.notes.get(noteId))!;
  await processNote(user, fresh, now);
  for (const id of note.personIds) {
    await recomputePersonStrength(id, now);
    await refreshPersonSummary(user, id);
  }
  return note;
}

/** Put a note back as it was before an edit: its words, what it took from them and what it moved. */
export async function restoreNoteText(user: User, before: MeetingNote, now = new Date()): Promise<void> {
  const note = await db.notes.get(before.id);
  if (!note) return;
  if (note.personIds.length) await retireNoteEffects(note, now);
  await db.notes.put(before);
  await processNote(user, before, now, { reuseExtraction: true });
  for (const id of before.personIds) {
    await recomputePersonStrength(id, now);
    await refreshPersonSummary(user, id);
  }
}

/**
 * The student deletes a note (audit V-1): the note goes with what Orbit took from it (facts, promises, a meeting it
 * counted, a stage it moved). Returns the note, for Undo.
 */
export async function deleteNote(
  user: User,
  noteId: string,
  now = new Date(),
): Promise<MeetingNote | undefined> {
  const note = await db.notes.get(noteId);
  if (!note || note.userId !== user.id) return undefined;
  if (note.personIds.length) await retireNoteEffects(note, now);
  await db.notes.delete(noteId);
  await db.suggestions.where('dedupeKey').equals(`note:${noteId}`).modify({ status: 'done' });
  for (const id of note.personIds) {
    await recomputePersonStrength(id, now);
    await refreshPersonSummary(user, id);
  }
  return note;
}

/** Undo a delete: the note comes back and is filed again from what it already held. */
export async function restoreDeletedNote(user: User, note: MeetingNote, now = new Date()): Promise<void> {
  if (await db.notes.get(note.id)) return;
  await db.notes.add(note);
  await processNote(user, note, now, { reuseExtraction: true });
  for (const id of note.personIds) {
    await recomputePersonStrength(id, now);
    await refreshPersonSummary(user, id);
  }
}

/**
 * A note older versions filed with everyone at a meeting near it, although the meeting had several people and the
 * note names none of them: it goes back to "Who was this with?", offering the people who were there.
 */
export async function unfileNote(user: User, noteId: string, now = new Date()): Promise<boolean> {
  const note = await db.notes.get(noteId);
  if (!note?.personIds.length) return false;
  const was = note.personIds;
  await retireNoteEffects(note, now);
  await db.notes.update(noteId, {
    personIds: [],
    chatId: undefined,
    calendarEventId: undefined,
    matchStatus: 'unmatched',
    matchConfidence: 0,
    title: /^Chat with /.test(note.title ?? '')
      ? `Note from ${dayLabel(note.occurredAt, user.timezone || 'UTC')}`
      : note.title,
  });
  const fresh = (await db.notes.get(noteId))!;
  await upsertSuggestions(user.id, [await noteMatchCandidate(user, fresh, was)], now);
  for (const id of was) {
    await recomputePersonStrength(id, now);
    await refreshPersonSummary(user, id);
  }
  return true;
}

/** A chat with this person is booked to start after `at`: a note from then is not about that chat. */
export async function bookedAfter(userId: string, personId: string, at: string): Promise<boolean> {
  const t = new Date(at).getTime() + 15 * 60_000;
  const later = await db.events
    .where('userId')
    .equals(userId)
    .filter(
      (e) =>
        e.status !== 'cancelled' &&
        e.attendeePersonIds.includes(personId) &&
        new Date(e.startAt).getTime() > t,
    )
    .first();
  return !!later;
}

export async function processNote(
  user: User,
  note: MeetingNote,
  now = new Date(),
  /** reuse the extraction the note already has (a repair refiling it), instead of reading the text again */
  opts: { reuseExtraction?: boolean } = {},
): Promise<void> {
  const notePeople = (await db.people.bulkGet(note.personIds)).filter((p): p is Person => !!p);
  const primary = notePeople.find((p) => p.id === note.personIds[0]);
  const ext =
    (opts.reuseExtraction ? note.extraction : undefined) ??
    (hasLlm()
      ? await llmNoteExtraction(note.rawText, primary?.displayName, user.fullName).catch((e) =>
          surfaceLlmFailure(user.id, e),
        )
      : undefined) ??
    heuristicNoteExtraction(note.rawSummary ?? note.rawText, {
      people: notePeople.map((p) => ({ key: p.id, first: p.firstName, last: p.lastName || undefined })),
      userNames: [user.fullName, user.firstName].filter(Boolean),
      organizations: notePeople.map((p) => p.currentOrganizationRaw).filter((o): o is string => !!o),
    });
  await db.notes.update(note.id, { extraction: ext, summary: ext.summary, processedAt: now.toISOString() });
  note.extraction = ext;
  // nothing is written for a guess the student has not confirmed: no facts, no meeting, no chat stage,
  // no notification. Confirming it (rematchNote) processes the note again for the person they chose.
  if (!primary || note.matchStatus === 'unmatched') return;
  // notes saved before the kind existed were all filed as meetings
  const kind = note.noteKind ?? 'meeting';
  const meeting = kind === 'meeting';
  // A note about a conversation is written after it. Someone the student met without messaging first (a career fair,
  // a club event, an intro in person) has no chat yet: open one at "completed", so the thank-you comes next, not a
  // cold first message to the person they just talked to. A note that only mentions someone opens nothing.
  const early = await bookedAfter(user.id, primary.id, note.occurredAt);
  if (meeting && !note.chatId && !early) {
    const open = await db.chats
      .where('personId')
      .equals(primary.id)
      .filter((c) => !['declined', 'no_response', 'archived'].includes(c.stage))
      .first();
    if (open && open.stage === 'identified') {
      // on the pipeline at To contact (Add a person) and met before anything was sent: the card moves to completed,
      // so the thank-you comes next, as for someone with no card
      const at = now.toISOString();
      await db.chats.update(open.id, {
        stage: 'completed',
        stageEnteredAt: note.occurredAt,
        completedAt: note.occurredAt,
        updatedAt: at,
      });
      await db.stageEvents.add({
        id: newId('se'),
        userId: user.id,
        chatId: open.id,
        fromStage: 'identified',
        toStage: 'completed',
        status: 'applied',
        actor: 'system',
        reason: NOTE_OPENED_CHAT,
        evidenceRefTable: 'notes',
        evidenceRefId: note.id,
        confidence: note.matchConfidence ?? 0.8,
        createdAt: at,
        decidedAt: at,
      });
      note.chatId = open.id;
      const firstMessage = await db.suggestions
        .where('personId')
        .equals(primary.id)
        .filter((x) => x.kind === 'new_outreach' && (x.status === 'pending' || x.status === 'snoozed'))
        .toArray();
      if (firstMessage.length) await retireSuggestions(firstMessage, 'superseded:met', now);
    } else if (open) {
      note.chatId = open.id;
    } else if (!(await detectionBlocked(user.id, { personId: primary.id }))) {
      const at = now.toISOString();
      const met = {
        id: newId('c'),
        userId: user.id,
        personId: primary.id,
        organizationId: primary.currentOrganizationId,
        stage: 'completed' as const,
        stageEnteredAt: note.occurredAt,
        source: 'detected' as const,
        goalTags: [],
        bumpCount: 0,
        priority: 2 as const,
        completedAt: note.occurredAt,
        createdAt: at,
        updatedAt: at,
      };
      await db.chats.add(met);
      await db.stageEvents.add({
        id: newId('se'),
        userId: user.id,
        chatId: met.id,
        toStage: 'completed',
        status: 'applied',
        actor: 'system',
        reason: NOTE_OPENED_CHAT,
        evidenceRefTable: 'notes',
        evidenceRefId: note.id,
        confidence: note.matchConfidence ?? 0.8,
        createdAt: at,
        decidedAt: at,
      });
      note.chatId = met.id;
      // the first-message card for this person no longer holds: they have already talked
      const firstMessage = await db.suggestions
        .where('personId')
        .equals(primary.id)
        .filter((x) => x.kind === 'new_outreach' && (x.status === 'pending' || x.status === 'snoozed'))
        .toArray();
      if (firstMessage.length) await retireSuggestions(firstMessage, 'superseded:met', now);
    }
    await db.notes.update(note.id, { chatId: note.chatId });
  }
  // each fact belongs to the person it is about: an id from the heuristic path, a name from the LLM path. A fact
  // about someone the note was not filed with ("her manager Tom leads payments") is nobody's here: it never lands on
  // the main person. In a large meeting, only a fact that names one of its people is kept.
  const personFor = (about: string | undefined): Person | undefined => {
    const a = about?.toLowerCase().trim();
    if (!a || /^(she|he|they|them|her|him|their|the person|this person|the contact)$/.test(a))
      return kind === 'group_meeting' ? undefined : primary;
    const byId = notePeople.find((p) => p.id === about);
    if (byId) return byId;
    return (
      notePeople.find((p) => p.displayName.toLowerCase() === a) ??
      notePeople.find((p) => p.firstName.toLowerCase() === a || a.startsWith(`${p.firstName.toLowerCase()} `))
    );
  };
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, '')
      .trim();
  const existingByPerson = new Map<string, PersonFact[]>();
  const existingFor = async (personId: string) => {
    let list = existingByPerson.get(personId);
    if (!list) {
      list = await db.facts.where('personId').equals(personId).toArray();
      existingByPerson.set(personId, list);
    }
    return list;
  };
  const touched = new Set<string>([primary.id]);
  const addFact = async (
    personId: string,
    type: PersonFact['type'],
    text: string,
    confidence: number,
    evidence?: string,
  ) => {
    const list = await existingFor(personId);
    if (list.some((e) => e.type === type && norm(e.text) === norm(text))) return;
    const f: PersonFact = {
      id: newId('f'),
      userId: user.id,
      personId,
      type,
      text,
      evidence,
      sourceTable: 'notes',
      sourceId: note.id,
      occurredAt: note.occurredAt,
      confidence,
      createdAt: now.toISOString(),
    };
    await db.facts.add(f);
    list.push(f);
    touched.add(personId);
  };
  for (const f of ext.facts) {
    const who = personFor(f.about);
    if (who) await addFact(who.id, f.type, f.text, f.confidence, f.evidence);
  }
  // offers were made in a conversation; a large meeting's are not the student's to file on one person
  if (kind !== 'group_meeting')
    for (const o of ext.offers) {
      if (ext.facts.some((f) => f.type === 'offer' && norm(f.text) === norm(o))) continue;
      await addFact(primary.id, 'offer', o, 0.75);
    }
  // the same promise written down twice (the notetaker's summary and the student's own note) is kept once
  const STOP = new Set([
    'i',
    'my',
    'me',
    'her',
    'him',
    'them',
    'the',
    'a',
    'an',
    'to',
    'and',
    'by',
    'of',
    'over',
    'send',
  ]);
  const words = (t: string) =>
    new Set(
      norm(t)
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP.has(w)),
    );
  const samePromise = (x: string, y: string) => {
    const a = words(x);
    const b = words(y);
    if (!a.size || !b.size) return false;
    const shared = [...a].filter((w) => b.has(w)).length;
    return shared / Math.min(a.size, b.size) >= 0.6;
  };
  for (const a of ext.actionItems) {
    if (a.owner !== 'user') continue;
    const pid = (personFor(a.about) ?? (kind === 'group_meeting' ? undefined : primary))?.id;
    if (!pid) continue;
    const open = await db.actionItems
      .where('personId')
      .equals(pid)
      .filter((x) => x.status === 'open')
      .toArray();
    if (open.some((x) => samePromise(x.text, a.text))) continue;
    const due = parseDueHint(a.dueHint, new Date(note.occurredAt), user.timezone);
    await db.actionItems.add({
      id: newId('ai'),
      userId: user.id,
      personId: pid,
      chatId: note.chatId,
      text: a.text,
      dueAt: due.toISOString(),
      status: 'open',
      sourceTable: 'notes',
      sourceId: note.id,
      createdAt: now.toISOString(),
    });
  }
  const calendarEvent = note.calendarEventId ? await db.events.get(note.calendarEventId) : undefined;
  // everyone in a conversation's note was in it; a large meeting is a light touch; a mention is no touch at all
  for (const p of kind === 'mention' ? [] : notePeople) {
    await addTouchpoint({
      userId: user.id,
      personId: p.id,
      kind: 'note',
      // notes on a calendar meeting are from that meeting, so they are not one more time in touch the next day
      occurredAt: calendarEvent?.startAt ?? note.occurredAt,
      refTable: 'notes',
      refId: note.id,
      summary: `Notes: ${note.title ?? ''}`,
      weight: kind === 'group_meeting' ? 0.15 : 0.3,
    });
    // the meeting itself, unless the calendar already recorded it for them. A note that goes with a calendar meeting
    // records that meeting under the calendar's own key, so the calendar sync later finds it and adds no second one.
    const onCalendar =
      !!note.calendarEventId &&
      !!(await db.touchpoints
        .where('[personId+refTable+refId]')
        .equals([p.id, 'events', note.calendarEventId])
        .first());
    if (meeting && !early && !onCalendar)
      await addTouchpoint(
        calendarEvent
          ? {
              userId: user.id,
              personId: p.id,
              kind: 'meeting',
              occurredAt: calendarEvent.startAt,
              refTable: 'events',
              refId: calendarEvent.id,
              summary: `Meeting: ${calendarEvent.title ?? 'Meeting'}`,
              weight: 1,
            }
          : {
              userId: user.id,
              personId: p.id,
              kind: 'meeting',
              occurredAt: note.occurredAt,
              refTable: 'notes',
              refId: `${note.id}:meeting`,
              summary: `Meeting (from notes): ${note.title ?? ''}`,
              weight: 1,
            },
      );
  }
  const chat = meeting && note.chatId ? await db.chats.get(note.chatId) : undefined;
  if (chat) {
    await evaluateTrigger(
      chat,
      { type: 'note_ingested', confidence: note.matchConfidence ?? 0.8 },
      { table: 'notes', id: note.id },
      now,
      new Date(note.occurredAt),
    );
    if (!chat.completedAt) await db.chats.update(chat.id, { completedAt: note.occurredAt });
  }
  for (const p of notePeople) await recomputePersonStrength(p.id, now);
  for (const id of touched) await refreshPersonSummary(user, id);
  if (meeting)
    await notify(
      user.id,
      'system',
      `Notes from your chat with ${primary.firstName} are in`,
      ext.suggestedNextStep,
      `/people/${primary.id}`,
    );
  // a thank-you (or check-in) drafted before these notes arrived is redrafted with what they said
  await refreshPendingDrafts(user, { personId: primary.id });
  // and the fact-driven kinds (thank-you, check-in, referral ask) remember which facts they were drafted with, so
  // the validity pass does not re-draft them again for the same facts
  const drafted = await db.suggestions
    .where('personId')
    .equals(primary.id)
    .filter((s) => FACT_DRAFT_KINDS.has(s.kind) && s.status === 'pending' && !!s.outboundMessageId)
    .toArray();
  await evaluateImmediateSuggestions(user.id, { personId: primary.id, chatId: chat?.id }, now);
  for (const s of drafted) {
    const fresh = await db.suggestions.get(s.id);
    if (fresh?.status === 'pending') await refreshIfFactsNewer(user.id, fresh, { factsJustAdded: true });
  }
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};
const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

/** Calendar date and weekday of an instant in a time zone. */
function zonedDate(d: Date, timeZone: string): { y: number; m: number; day: number; wd: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { y: Number(get('year')), m: Number(get('month')) - 1, day: Number(get('day')), wd };
}

/** The instant at which the wall clock in `timeZone` reads y-m-day hour:00. */
function zonedInstant(y: number, m: number, day: number, hour: number, timeZone: string): Date {
  const wall = Date.UTC(y, m, day, hour, 0, 0);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(guess));
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
    const shown = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'));
    guess += wall - shown;
  }
  return new Date(guess);
}

/**
 * Turn a due phrase from a note ("by Friday", "tomorrow", "in two weeks", "by Oct 20", "by the early
 * deadline in October") into a due time, 5 pm in the student's time zone. Undated promises get a week.
 */
export function parseDueHint(hint: string | undefined, from: Date, timeZone = 'UTC'): Date {
  const h = (hint ?? '').toLowerCase();
  const base = zonedDate(from, timeZone);
  let { y, m, day } = base;
  let hour = 17;
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const wd = days.findIndex((x) => h.includes(x));
  const monthDay = h.match(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/,
  );
  const monthOnly = h.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/,
  );
  const slash = h.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  const inN = h.match(/\bin\s+(a|an|one|two|three|four|five|six|\d+)\s+(day|week)s?\b/);
  const addDays = (n: number) => {
    const t = new Date(Date.UTC(y, m, day + n));
    y = t.getUTCFullYear();
    m = t.getUTCMonth();
    day = t.getUTCDate();
  };
  const fixedDate = (mo: number, d: number) => {
    // a date that already passed this year means next year
    const thisYear = Date.UTC(base.y, mo, d) < Date.UTC(base.y, base.m, base.day) ? base.y + 1 : base.y;
    y = thisYear;
    m = mo;
    day = d;
  };
  if (h.includes('tomorrow')) addDays(1);
  else if (h.includes('tonight')) hour = 21;
  else if (h.includes('eod') || h.includes('today')) hour = 17;
  else if (monthDay) fixedDate(MONTH_INDEX[monthDay[1]!.slice(0, 3)]!, Number(monthDay[2]));
  else if (slash) fixedDate(Number(slash[1]) - 1, Number(slash[2]));
  else if (wd >= 0) addDays((wd - base.wd + 7) % 7 || 7);
  else if (inN) addDays((NUMBER_WORDS[inN[1]!] ?? Number(inN[1])) * (inN[2] === 'week' ? 7 : 1));
  else if (/end of (the )?week|this week/.test(h)) addDays((5 - base.wd + 7) % 7);
  else if (/end of (the )?month|this month/.test(h)) day = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  else if (monthOnly) {
    // "in October": the end of that month
    const mo = MONTH_INDEX[monthOnly[1]!.slice(0, 3)]!;
    y = mo < base.m ? base.y + 1 : base.y;
    m = mo;
    day = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  } else if (h.includes('next month')) addDays(30);
  else if (h.includes('week')) addDays(7);
  else addDays(7);
  return zonedInstant(y, m, day, hour, timeZone);
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [MONTH_INDEX, NUMBER_WORDS]) Object.setPrototypeOf(table, null);
