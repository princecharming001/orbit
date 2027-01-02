/**
 * What each result kind's `data` is expected to hold. The registry's tools return `{ ui, forModel }`: `ui` holds
 * compact references (a person as `{ id, name, title, company }`, a draft as `{ id, person, status, firstLine }`, a
 * card as `{ id, kind, reason }`) and, where a page needs it, the domain object itself. The scripted engine of the UI
 * tests hands bare domain objects. Every reader here takes either, ignores fields it does not know and never throws;
 * a card with nothing it can read falls back to the envelope's summary.
 */

import type {
  CoffeeChat,
  MeetingNote,
  Organization,
  OutboundMessage,
  Person,
  PersonFact,
  RoleMatch,
  RolesCoverage,
  Suggestion,
} from '@orbit/core';
import type { PeopleSearchResult } from '../../../engine/peopleSearch';
import type { SetupStatus } from '../../setupStatus';
import type { ChoiceOption, SetupWhat } from '../../types';

const obj = (d: unknown): Record<string, unknown> =>
  d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
const str = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() ? x : undefined);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const isPerson = (x: unknown): x is Person =>
  !!x && typeof x === 'object' && typeof (x as Person).displayName === 'string';
const isDraft = (x: unknown): x is OutboundMessage =>
  !!x && typeof x === 'object' && typeof (x as OutboundMessage).bodyDraft === 'string';
const isSuggestion = (x: unknown): x is Suggestion =>
  !!x && typeof x === 'object' && typeof (x as Suggestion).reasonText === 'string';
const present = <T>(x: T | undefined): x is T => x !== undefined;
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const strings = (x: unknown): string[] =>
  arr(x)
    .map((v) => (typeof v === 'string' ? v : str(obj(v).text)))
    .filter((v): v is string => typeof v === 'string');

// ---------- unpacking ----------

/** Third-party text reaches the model inside `<untrusted_…>` elements; the student sees the text alone. */
const UNTRUSTED = /<\/?untrusted_[A-Za-z0-9]+(?:\s[^>]*)?>\n?/g;
export function unwrapText(s: string): string {
  return s.includes('<untrusted_') ? s.replace(UNTRUSTED, '').replace(/\n+$/, '').trim() : s;
}
function clean(x: unknown, depth = 0): unknown {
  if (typeof x === 'string') return unwrapText(x);
  if (depth > 6 || !x || typeof x !== 'object') return x;
  if (Array.isArray(x)) return x.map((v) => clean(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) out[k] = clean(v, depth + 1);
  return out;
}

/** The UI half of a tool's data (`ui` of `{ ui, forModel }`), or the data itself, with untrusted wrappers removed. */
export function unpack(d: unknown): unknown {
  const o = obj(d);
  return clean('ui' in o && 'forModel' in o ? o.ui : d);
}

/** A compact reference's closeness (0 to 100) as the fields a Person carries it in: the score, and strength 0 to 1. */
function closenessFields(closeness: number | undefined): { tieScore?: number; strength: number } {
  if (closeness === undefined) return { strength: 0 };
  const score = Math.min(100, Math.max(0, closeness));
  return { tieScore: score, strength: score / 100 };
}

/** A person from a domain row or a compact reference `{ id, name, title?, company?, closeness? }`. */
export function personOf(x: unknown): Person | undefined {
  if (isPerson(x)) return x;
  const o = obj(x);
  const id = str(o.id) ?? str(o.personId);
  const name = str(o.name) ?? (typeof o.person === 'string' ? str(o.person) : undefined);
  if (!id || !name) return undefined;
  const [first, ...rest] = name.split(' ');
  return {
    id,
    displayName: name,
    firstName: first ?? name,
    lastName: rest.join(' '),
    currentTitle: str(o.title),
    currentOrganizationRaw: str(o.company),
    headline: str(o.headline),
    // a tool's `closeness` is already 0 to 100 (the tie score); a Person's `strength` is 0 to 1
    ...closenessFields(num(o.closeness)),
  } as unknown as Person;
}

// ---------- readers ----------

/** person: `{ person, chat?, facts? }`, a get_person view, or a bare Person */
export interface PersonView {
  person: Person;
  chat?: CoffeeChat;
  facts: string[];
  lastTouch?: string;
  stageLabel?: string;
  questions: string[];
  summary?: string;
  /** get_person's timeline section: newest first */
  timeline: { when?: string; text: string }[];
  /** get_person's "who they know" section */
  connections: { person: Person; how?: string }[];
  notes: { when?: string; summary: string }[];
  promises: string[];
  /** the kind of message Orbit would write next, or that a message should wait */
  nextMessage?: { kind?: string; label?: string; wait: boolean };
  nextMeeting?: string;
  /** a person just added by hand: the one question under the card ("Where did you meet Jordan?") and its pills */
  ask?: { question: string; options: ChoiceOption[] };
}
export function readPerson(d: unknown): PersonView | undefined {
  const o = obj(unpack(d));
  const person = personOf(o.person) ?? personOf(o);
  if (!person) return undefined;
  const chat = str(obj(o.chat).stage) ? (o.chat as CoffeeChat) : undefined;
  const prep = obj(o.prep);
  const next = obj(o.nextMessage);
  return {
    person,
    chat,
    facts: strings(o.facts),
    lastTouch: str(o.lastTouch),
    stageLabel: str(o.stage),
    questions: strings(prep.questions).slice(0, 5),
    summary: str(o.summary),
    timeline: arr(o.timeline)
      .map((t) => ({ when: str(obj(t).when), text: str(obj(t).text) ?? '' }))
      .filter((t) => t.text),
    connections: arr(o.connections)
      .map((c) => {
        const p = personOf(c);
        return p ? { person: p, how: str(obj(c).how) } : undefined;
      })
      .filter(present),
    notes: arr(o.notes)
      .map((n) => ({ when: str(obj(n).when), summary: str(obj(n).summary) ?? '' }))
      .filter((n) => n.summary),
    promises: strings(o.promises),
    nextMessage:
      str(next.kind) || next.wait
        ? { kind: str(next.kind), label: str(next.label), wait: !!next.wait }
        : undefined,
    nextMeeting: str(o.nextMeeting),
    ask: readAsk(o.ask),
  };
}

function readAsk(d: unknown): PersonView['ask'] {
  const o = obj(d);
  const question = str(o.question);
  const options = arr(o.options)
    .map((x) => ({ label: str(obj(x).label), message: str(obj(x).message) }))
    .filter((x): x is ChoiceOption => !!x.label && !!x.message)
    .slice(0, 4);
  return question && options.length ? { question, options } : undefined;
}

/** Someone a person can be reached through. */
export interface ViaPerson {
  id: string;
  name: string;
}

/**
 * people: `{ people | recommendations | candidates }` of Person, `{ person, why }` or references; or a bare array.
 * `via` is set on people to meet (empty when there is no way in), and missing on people the student already has.
 */
export function readPeople(
  d: unknown,
): { person: Person; why?: string; stage?: string; via?: ViaPerson[] }[] {
  const u = unpack(d);
  const o = obj(u);
  const raw = Array.isArray(u) ? u : (o.people ?? o.recommendations ?? o.candidates ?? o.thereNow);
  return arr(raw)
    .map((x) => {
      const r = obj(x);
      const person = personOf(r.person) ?? personOf(x);
      if (!person) return undefined;
      const why =
        str(r.why) ?? (strings(r.reasons).length ? strings(r.reasons).slice(0, 2).join('. ') : undefined);
      // a list from before `via` names only who would introduce them
      const introId = str(r.introducerId);
      const intro = str(r.introducer);
      const via = Array.isArray(r.via)
        ? r.via.flatMap((v) => {
            const id = str(obj(v).id);
            const name = str(obj(v).name);
            return id && name ? [{ id, name }] : [];
          })
        : introId && intro
          ? [{ id: introId, name: intro }]
          : str(r.recommendationId)
            ? []
            : undefined;
      return { person, why, stage: str(r.stage), ...(via ? { via } : {}) };
    })
    .filter(present);
}

/** The heading a people list carries of its own ("People to meet"). */
export const readPeopleTitle = (d: unknown): string | undefined => str(obj(unpack(d)).title);

/** What a people list was asked for: the search words or the filter, when there were any. */
export function readPeopleQuery(d: unknown): { query?: string; filter?: string; nameQuery: boolean } {
  const o = obj(unpack(d));
  const filter = str(o.filter);
  return {
    query: str(o.query),
    filter: filter && filter !== 'all' ? filter : undefined,
    // older results carry no flag: they were all treated as names
    nameQuery: o.nameQuery !== false,
  };
}

/** draft: `{ draft, person? }`, a draft reference `{ id, person, firstLine }`, or a bare OutboundMessage */
export function readDraft(
  d: unknown,
): { draft?: OutboundMessage; draftId: string; person?: Person; personName?: string } | undefined {
  const o = obj(unpack(d));
  const draft = isDraft(o.draft) ? o.draft : isDraft(o) ? (o as unknown as OutboundMessage) : undefined;
  const draftId = draft?.id ?? (str(o.kindLabel) || str(o.body) ? str(o.id) : undefined);
  if (!draftId) return undefined;
  const person = isPerson(o.person) ? o.person : undefined;
  return { draft, draftId, person, personName: person?.displayName ?? str(o.person) };
}

export interface DraftRow {
  id: string;
  personName?: string;
  status?: string;
  kindLabel?: string;
  text?: string;
}

function draftRow(x: unknown): DraftRow | undefined {
  const r = obj(x);
  if (isDraft(r.draft))
    return {
      id: r.draft.id,
      personName: isPerson(r.person) ? r.person.displayName : (r.draft.toEmail ?? undefined),
      status: r.draft.status,
      text: r.draft.bodyFinal ?? r.draft.bodyDraft,
    };
  if (isDraft(x))
    return { id: x.id, personName: x.toEmail, status: x.status, text: x.bodyFinal ?? x.bodyDraft };
  // a card row `{ card, draft? }`: the draft when the card has one
  const ref = r.card || r.draft ? obj(r.draft ?? {}) : r;
  const card = obj(r.card);
  const id = str(ref.id);
  if (!id) return undefined;
  return {
    id,
    personName: str(ref.person) ?? str(card.person),
    status: str(ref.status),
    kindLabel: str(ref.kindLabel) ?? str(card.kindLabel),
    text: str(ref.firstLine) ?? str(card.reason),
  };
}

/** drafts: `{ drafts }`, list_drafts sections (`toSend`, `started`, `opened`, ...), or `{ cards: { card, draft }[] }` */
export function readDrafts(d: unknown): DraftRow[] {
  const u = unpack(d);
  const o = obj(u);
  const raw = Array.isArray(u)
    ? u
    : [
        ...arr(o.drafts),
        ...arr(o.cards),
        ...arr(o.toSend),
        ...arr(o.started),
        ...arr(o.opened),
        ...arr(o.canWait),
        ...arr(o.snoozed),
        ...arr(o.sent),
      ];
  const seen = new Set<string>();
  return raw
    .map(draftRow)
    .filter(present)
    .filter((r) => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
}

/** create_drafts: the people it did not write to, and why */
export function readSkipped(d: unknown): { name: string; why: string; id?: string }[] {
  return arr(obj(unpack(d)).skipped)
    .map((x) => {
      const r = obj(x);
      const name = str(obj(r.person).name) ?? str(r.person);
      const why = str(r.why);
      return name && why ? { name, why, id: str(obj(r.person).id) } : undefined;
    })
    .filter(present);
}

/** pipeline: `{ items: { chat, person, nextStep? }[] }`, list_pipeline `{ rows, counts }`, or one moved `{ chat, person }` */
export interface PipelineItem {
  person: Person;
  stage?: string;
  stageLabel?: string;
  nextStep?: string;
  /** waiting a week or more for a reply to the student's last message */
  quiet?: boolean;
  youWroteOn?: string;
}
export function readPipeline(d: unknown): { items: PipelineItem[]; counts: Record<string, number> } {
  const u = unpack(d);
  const o = obj(u);
  const raw = Array.isArray(u) ? u : (o.items ?? o.rows ?? (o.person ? [o] : []));
  const items = arr(raw)
    .map((x): PipelineItem | undefined => {
      const r = obj(x);
      const person = personOf(r.person) ?? personOf({ ...r, id: r.personId, name: r.person });
      if (!person) return undefined;
      const chat = obj(r.chat);
      const next = obj(r.nextCard);
      return {
        person,
        stage: str(chat.stage) ?? str(r.stage),
        stageLabel: str(chat.stageLabel) ?? str(r.stageLabel),
        nextStep:
          str(r.nextStep) ??
          (str(r.when) ? `Meeting ${r.when}` : undefined) ??
          (str(r.meetingAt) ? `Meeting ${r.meetingAt}` : undefined) ??
          str(next.title) ??
          str(next.kindLabel) ??
          str(next.kind),
        quiet: r.quiet === true,
        youWroteOn: str(r.youWroteOn),
      };
    })
    .filter(present);
  const counts = Object.fromEntries(
    Object.entries(obj(o.counts)).filter(([, v]) => typeof v === 'number' && v > 0),
  ) as Record<string, number>;
  return { items, counts };
}

/** list_pipeline's own word on whether it is the whole pipeline (not one stage, not just the quiet ones). */
export function readWholePipeline(d: unknown): boolean | undefined {
  const w = obj(unpack(d)).whole;
  return typeof w === 'boolean' ? w : undefined;
}

/** routes: `{ to | target, routes }` with hops as ReachPath or `{ to, toId, how }`; intro chains as `{ stories }` */
export interface RouteView {
  band?: string;
  bandLabel?: string;
  score: number;
  names: string[];
  /**
   * the people on the route in order, with the LinkedIn profile to open when Orbit has it, and what each hop rests on
   * as the tool said it (how well the pair knows each other, the evidence in words), for the Map's route card
   */
  hops: {
    id?: string;
    name: string;
    linkedinUrl?: string;
    tie?: number;
    kind?: string;
    how?: string;
    band?: 'close' | 'know' | 'connected' | 'unclear';
    fading?: boolean;
  }[];
  text: string[];
  /** the route rests on a LinkedIn mutual and nothing else: a weaker route */
  weak?: boolean;
  /** a direct route to someone the student knows only slightly */
  cold?: boolean;
}

/** How well the two people on a hop know each other, as the routes say it. */
const HOP_BANDS = ['close', 'know', 'connected', 'unclear'] as const;

export interface WarmIntro {
  introducer: string;
  headline?: string;
  /** the Orbit person who would introduce, when known */
  introducerId?: string;
  warmth: number;
  /** warmth in a word ("warm", "good", "a stretch") */
  warmthWord: string;
  hops: string[];
  note?: string;
  /** the Orbit person the intro would be to, when the lookup named one (a company path names someone there) */
  targetId?: string;
}

/** Warmth as a word when the tool did not give one. */
function warmthWordOf(w: number): string {
  return w >= 0.7 ? 'warm' : w >= 0.45 ? 'good' : 'a stretch';
}

/** warm intros: `{ warmIntros: [{ introducer: { name, headline?, personId? }, warmth, warmthWord?, hops, note? }] }` */
export function readWarmIntros(d: unknown): WarmIntro[] {
  const o = obj(unpack(d));
  return arr(o.warmIntros)
    .map((x): WarmIntro | undefined => {
      const w = obj(x);
      const intro = obj(w.introducer);
      const name = str(intro.name);
      if (!name) return undefined;
      const warmth = num(w.warmth) ?? 0;
      return {
        introducer: name,
        headline: str(intro.headline),
        introducerId: str(intro.personId),
        warmth,
        warmthWord: str(w.warmthWord) ?? warmthWordOf(warmth),
        hops: arr(w.hops)
          .map((h) => str(h) ?? '')
          .filter(present),
        note: str(w.note),
        targetId: str(w.targetPersonId),
      };
    })
    .filter(present);
}

export function readRoutes(d: unknown): {
  to?: Person;
  routes: RouteView[];
  stories: string[];
  warmIntros: WarmIntro[];
  /**
   * the student knows them themselves (Warm or better), so no introduction is needed: their tie out of 100 when the
   * tool gave it, the same number as on the person's page and the Map
   */
  direct?: { band?: string; text?: string; score?: number };
  /** the lookup failed for this person */
  failed?: boolean;
} {
  const o = obj(unpack(d));
  const people = obj(o.people);
  const to = personOf(o.to) ?? personOf(o.target);
  const routes = arr(o.routes)
    .map((x): RouteView | undefined => {
      const r = obj(x);
      const hops = arr(r.hops).map(obj);
      if (!hops.length) return undefined;
      const views = hops.map((h) => {
        const id = str(h.toId);
        const p = id ? people[id] : undefined;
        const name =
          str(h.to) ??
          (isPerson(p) ? p.firstName : undefined) ??
          (id === to?.id ? to?.firstName : 'someone') ??
          'someone';
        const linkedinUrl =
          str(h.toLinkedin) ??
          (isPerson(p) ? p.linkedinUrl : undefined) ??
          (id && id === to?.id ? to?.linkedinUrl : undefined);
        const said = str(h.band);
        const band = HOP_BANDS.find((b) => b === said);
        return {
          id,
          name,
          linkedinUrl,
          ...((num(h.tie) ?? num(h.weight)) !== undefined ? { tie: num(h.tie) ?? num(h.weight) } : {}),
          ...((str(h.kind) ?? str(h.type)) ? { kind: str(h.kind) ?? str(h.type) } : {}),
          ...((str(h.how) ?? str(h.text)) ? { how: str(h.how) ?? str(h.text) } : {}),
          ...(band ? { band } : {}),
          ...(h.fading === true ? { fading: true } : {}),
        };
      });
      return {
        band: str(r.band),
        bandLabel: str(r.bandLabel),
        score: num(r.score) ?? 0,
        names: views.map((h) => h.name),
        hops: views,
        text: hops.map((h) => str(h.how) ?? str(h.text)).filter(present),
        ...(r.weak === true ? { weak: true } : {}),
        ...(r.cold === true ? { cold: true } : {}),
      };
    })
    .filter(present);
  const warmIntros = readWarmIntros(d);
  return {
    to,
    routes,
    stories: arr(o.stories)
      .map((s) => str(obj(s).text))
      .filter(present),
    warmIntros,
    ...(o.direct && typeof o.direct === 'object'
      ? {
          direct: {
            band: str(obj(o.direct).band),
            text: str(obj(o.direct).text),
            ...(num(obj(o.direct).score) !== undefined ? { score: num(obj(o.direct).score) } : {}),
          },
        }
      : {}),
    ...(o.failed === true ? { failed: true } : {}),
  };
}

/** routes_many: `{ people: <routes data each> }`, one entry per person asked about */
export function readRoutesMany(d: unknown): ReturnType<typeof readRoutes>[] {
  const o = obj(unpack(d));
  return arr(o.people)
    .map((x) => readRoutes(x))
    .filter((r) => !!r.to);
}

/** brief / suggestion: domain Suggestions, or card references `{ id, kind, reason }` (alone or as `{ card }`) */
export function readSuggestions(d: unknown): {
  suggestions: Suggestion[];
  ids: string[];
  /** today's cards (the brief's `cards`), without the ones that can wait (`more`); empty when the result has no split */
  todayIds: string[];
  summary?: string;
} {
  const u = unpack(d);
  const o = obj(u);
  if (isSuggestion(u)) return { suggestions: [u], ids: [], todayIds: [] };
  if (isSuggestion(o.suggestion)) return { suggestions: [o.suggestion], ids: [], todayIds: [] };
  const domain = arr(Array.isArray(u) ? u : o.suggestions).filter(isSuggestion);
  const refOf = (x: unknown) => {
    const r = obj(x);
    return str(obj(r.card).id) ?? (str(r.reason) !== undefined || str(r.kind) ? str(r.id) : undefined);
  };
  const today = [o.card, ...arr(o.cards)].map(refOf).filter(present);
  const refs = [...today, ...arr(o.more).map(refOf).filter(present)];
  return {
    suggestions: domain,
    ids: [...new Set(refs)],
    todayIds: Array.isArray(o.more) ? [...new Set(today)] : [],
    summary: str(o.summary),
  };
}

/** brief extras: `{ nextUp?: { startAt, title?, person? }, quiet: CoffeeChat[] }`, for the "Coming up" line and the count of chats waiting on a reply */
export function readBriefExtras(d: unknown): {
  nextUp?: { startAt: string; title?: string; person?: string };
  waiting: number;
  /** this week's first messages against the weekly target, and the 30-day reply rate when there is enough to say */
  week?: { sent: number; target: number; replyRate?: number };
  /**
   * what is waiting, counted the way the Drafts badge counts it (engine/waiting.ts): `extra` is the part of `messages`
   * that has no card in the list (a draft the student started, one opened and not marked sent, a batch)
   */
  toSend?: { messages: number; batches: number; extra: number };
  /** people whose questions read as sales: left out of the rows and counts, named only on the collapsed line */
  sales: { personId: string; name: string }[];
} {
  const o = obj(unpack(d));
  const n = obj(o.nextUp);
  const t = obj(o.toSend);
  const messages = num(t.messages);
  const startAt = str(n.startAt);
  const w = obj(o.week);
  const sent = num(w.sentThisWeek);
  const target = num(w.weeklyTarget);
  return {
    nextUp: startAt ? { startAt, title: str(n.title), person: str(n.person) } : undefined,
    waiting: arr(o.quiet).length,
    week: sent !== undefined && target ? { sent, target, replyRate: num(w.replyRate) } : undefined,
    toSend:
      messages !== undefined
        ? { messages, batches: num(t.batches) ?? 0, extra: Math.max(0, num(t.extra) ?? 0) }
        : undefined,
    sales: arr(o.sales)
      .map((x) => obj(x))
      .map((x) => ({ personId: str(x.personId) ?? '', name: str(x.name) ?? '' }))
      .filter((x) => x.personId && x.name),
  };
}

/** note: `{ note, person?, facts? }`, an add_note result `{ noteId, person, facts, summary }`, or `{ notes }` */
export function readNote(d: unknown): {
  note?: MeetingNote;
  person?: Person;
  facts: string[];
  summary?: string;
  notes: { when?: string; people: string[]; summary?: string }[];
  candidates: Person[];
  when?: string;
  promises: string[];
  /** Orbit could not tell who the note was with */
  unmatched: boolean;
  /** the thank-you Orbit drafted from the note, when there is one */
  thankYouDraftId?: string;
  noteId?: string;
  /** the note only mentions the person and a chat is open: the card asks whether they talked */
  askTalked: boolean;
} {
  const o = obj(unpack(d));
  const note = obj(o.note).rawText !== undefined ? (o.note as MeetingNote) : undefined;
  return {
    when: str(o.when),
    promises: strings(o.promises),
    unmatched: o.matchStatus === 'unmatched',
    thankYouDraftId: str(obj(o.thankYou).draftId),
    noteId: str(o.noteId),
    askTalked: o.askTalked === true,
    note,
    person: personOf(o.person) ?? personOf(arr(o.people)[0]),
    facts: strings(o.facts),
    summary: str(o.summary) ?? note?.summary,
    notes: arr(o.notes).map((n) => {
      const r = obj(n);
      return { when: str(r.when), people: strings(r.people), summary: str(r.summary) };
    }),
    candidates: arr(o.candidates).map(personOf).filter(present),
  };
}

/** facts: `{ person?, facts: (PersonFact | string)[] }` or one saved fact `{ person, type, typeLabel, text }` */
export interface FactItem {
  text: string;
  type?: string;
}
export function readFacts(d: unknown): { person?: Person; facts: FactItem[] } {
  const u = unpack(d);
  const o = obj(u);
  const raw = Array.isArray(u) ? u : Array.isArray(o.facts) ? o.facts : str(o.text) ? [o] : [];
  const facts = raw
    .map((f): FactItem | undefined =>
      typeof f === 'string'
        ? { text: f }
        : str(obj(f).text)
          ? { text: (f as PersonFact).text, type: str(obj(f).typeLabel) ?? (f as PersonFact).type }
          : undefined,
    )
    .filter(present);
  return { person: personOf(o.person), facts };
}

/** One way in to a company: a person there, how the student gets to them, and who to ask when it is through someone. */
export interface WayIn {
  person: Person;
  kind: 'direct' | 'warm' | 'cold';
  how: string;
  via?: { id: string; name: string };
}

/** company: `{ organization, people?, target? }` or a find_routes company view `{ company, thereNow, former }` */
export function readCompany(d: unknown): {
  name?: string;
  industry?: string;
  people: Person[];
  former: Person[];
  target?: boolean;
  /** there, but only saved to contact: not someone the student knows yet */
  saved: Person[];
  /** two-hop routes: someone there, through someone the student knows */
  via: { target: Person; through: string }[];
  /** the card answers an ask for a way in: the best ways in lead, each with how to get to them */
  focus?: 'intro';
  /** false when Orbit has nothing on this company (no organization, nobody known there, not a target) */
  known?: boolean;
  /** the best ways in, strongest first */
  ways: WayIn[];
} {
  const o = obj(unpack(d));
  const org = obj(
    o.organization ?? (typeof o.company === 'object' ? o.company : undefined),
  ) as Partial<Organization>;
  return {
    focus: o.focus === 'intro' ? 'intro' : undefined,
    known: typeof o.known === 'boolean' ? o.known : undefined,
    ways: arr(o.bestWaysIn)
      .map((x): WayIn | undefined => {
        const r = obj(x);
        const person = personOf(r);
        if (!person) return undefined;
        const v = obj(r.via);
        const viaId = str(v.id);
        const viaName = str(v.name);
        return {
          person,
          kind: r.route === 'direct' || r.route === 'warm' ? r.route : 'cold',
          how: str(r.how) ?? '',
          ...(viaId && viaName ? { via: { id: viaId, name: viaName } } : {}),
        };
      })
      .filter(present),
    name: str(org.name) ?? str(o.company) ?? str(o.name),
    industry: str(org.industry) ?? str(o.industry),
    people: arr(o.people ?? o.thereNow)
      .map(personOf)
      .filter(present),
    former: arr(o.former).map(personOf).filter(present),
    saved: arr(o.savedToContact).map(personOf).filter(present),
    target: typeof o.target === 'boolean' ? o.target : o.target ? true : undefined,
    via: arr(o.viaSomeoneYouKnow)
      .map((x) => {
        const r = obj(x);
        const target = personOf(r.target);
        const through = str(obj(r.route).firstHop);
        return target && through ? { target, through } : undefined;
      })
      .filter(present),
  };
}

/** A sentence a write tool says about what it just did ("Added Priya Shah."), shown above the card it returns. */
export function readSaid(d: unknown): string | undefined {
  return str(obj(unpack(d)).said);
}

/** The tool call that puts a write back (`undo: { tool, input }`), when the tool gave one. */
export function readUndo(d: unknown): { tool: string; input: Record<string, unknown> } | undefined {
  const u = obj(obj(unpack(d)).undo);
  const tool = str(u.tool);
  return tool ? { tool, input: obj(u.input) } : undefined;
}

/** settings: `{ changes: { label, from?, to }[] }`, or any settings view, shown as its plain values */
export interface SettingChange {
  label: string;
  from?: string;
  to: string;
}
const SKIP = new Set(['href', 'id', 'userId', 'json', 'ranges', 'isDemo', 'model']);
const human = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
function valueText(v: unknown): string | undefined {
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v)) {
    const parts = v
      .map((x) => (typeof x === 'string' ? x : (str(obj(x).label) ?? str(obj(x).name))))
      .filter(present);
    return parts.length ? parts.join(', ') : undefined;
  }
  return undefined;
}
export function readSettings(d: unknown): SettingChange[] {
  const u = unpack(d);
  const o = obj(u);
  const raw = Array.isArray(u) ? u : o.changes;
  if (Array.isArray(raw))
    return raw
      .map((c): SettingChange | undefined => {
        const r = obj(c);
        return typeof r.label === 'string'
          ? {
              label: r.label,
              from: r.from === undefined ? undefined : String(r.from),
              to: String(r.to ?? ''),
            }
          : undefined;
      })
      .filter(present);
  const out: SettingChange[] = [];
  const walk = (x: Record<string, unknown>, depth: number) => {
    for (const [k, v] of Object.entries(x)) {
      if (SKIP.has(k) || out.length >= 14) continue;
      const t = valueText(v);
      if (t !== undefined) out.push({ label: human(k), to: t.length > 120 ? `${t.slice(0, 117)}...` : t });
      else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1)
        walk(v as Record<string, unknown>, depth + 1);
    }
  };
  walk(o, 0);
  return out;
}

/** import: `{ source?, counts }`, a LinkedIn import result `{ imported, updated, ... }`, or a resume `{ facets }` */
export function readImport(d: unknown): {
  source?: string;
  counts: { label: string; value: number }[];
  lines: string[];
} {
  const o = obj(unpack(d));
  const raw = o.counts;
  const counts = Array.isArray(raw)
    ? raw
        .map((c) => obj(c))
        .filter((c) => typeof c.label === 'string' && typeof c.value === 'number')
        .map((c) => ({ label: c.label as string, value: c.value as number }))
    : Object.entries(raw ? obj(raw) : o)
        .filter(([k, v]) => typeof v === 'number' && !SKIP.has(k))
        .map(([k, v]) => ({ label: human(k).toLowerCase(), value: v as number }));
  const lines = arr(o.facets)
    .map((f) => {
      const r = obj(f);
      return [str(r.title), str(r.organization)].filter(present).join(', ') || str(r.text);
    })
    .filter(present);
  return { source: str(o.source) ?? (lines.length ? str(o.filename) : undefined), counts, lines };
}

/** prep: `{ person, when?, summary?, questions?, facts? }` or picked questions `{ picked }` */
export function readPrep(d: unknown): {
  person?: Person;
  when?: string;
  summary?: string;
  questions: string[];
  facts: string[];
} {
  const o = obj(unpack(d));
  return {
    person: personOf(o.person),
    when: str(o.when),
    summary: str(o.summary),
    questions: strings(o.questions).length ? strings(o.questions) : strings(o.picked),
    facts: strings(o.facts),
  };
}

export interface ListRow {
  /** a recommendationId: the row can be picked, for add_sourced */
  id?: string;
  /** the Orbit person this row already is */
  known?: string;
  text: string;
  sub?: string;
  chip?: string;
  href?: string;
  links: { label: string; url: string }[];
  avatar?: { name: string; src?: string };
  /** a person found in a search: drawn as a people row */
  person?: ListPerson;
}

export interface ListPerson {
  name: string;
  role?: string;
  email?: string;
  emailConfidence?: 'verified' | 'page' | 'pattern' | 'guess';
  why?: string;
  tier?: number;
  linkedinUrl?: string;
  url?: string;
  photo?: string;
}

const SURE = new Set(['verified', 'page', 'pattern', 'guess']);
const https = (u: string | undefined) => (u && /^https?:\/\//.test(u) ? u : undefined);

function readListPerson(x: unknown): ListPerson | undefined {
  const o = obj(x);
  const name = str(o.name);
  if (!name) return undefined;
  const email = str(o.email);
  const sure = str(o.emailConfidence);
  const tier = typeof o.tier === 'number' ? o.tier : undefined;
  return {
    name,
    role: str(o.role),
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
    emailConfidence: email && sure && SURE.has(sure) ? (sure as ListPerson['emailConfidence']) : undefined,
    why: str(o.why),
    tier,
    linkedinUrl: https(str(o.linkedinUrl)),
    url: https(str(o.url)),
    photo: (() => {
      const src = str(o.photo);
      return src && /^https:\/\//.test(src) ? src : undefined;
    })(),
  };
}

/**
 * Roles that fit (plan 44, find_roles): the ask, the matches as the server scored them and what was searched, kept
 * with the message so the card draws the same table after a reload. A row without a job or an id is left out.
 */
export function readRoles(
  d: unknown,
): { query: string; matches: RoleMatch[]; coverage?: RolesCoverage; stretch: boolean } | undefined {
  const o = obj(unpack(d));
  const matches = arr(o.matches).filter((m): m is RoleMatch => {
    const x = obj(m);
    const j = obj(x.job);
    return typeof x.id === 'string' && typeof j.title === 'string' && typeof j.companyName === 'string';
  });
  if (!Array.isArray(o.matches)) return undefined;
  return {
    query: str(o.query) ?? 'Roles that fit you',
    matches: matches.map((m) => ({
      ...m,
      job: { ...m.job, places: Array.isArray(m.job.places) ? m.job.places : [] },
    })),
    coverage: o.coverage ? (obj(o.coverage) as unknown as RolesCoverage) : undefined,
    stretch: o.stretch === true,
  };
}

/** list: `{ title, items: { text, sub?, chip?, href?, links? }[] }` */
/**
 * A people search the chat ran through the same engine as Discover's Find people (find_people): the sentence, how it
 * was read and every row, kept with the message so the card draws the same table after a reload.
 */
export function readPeopleTable(d: unknown): { query: string; result: PeopleSearchResult } | undefined {
  const t = obj(obj(unpack(d)).table);
  const result = obj(t.result);
  const form = obj(result.form);
  if (!Array.isArray(result.rows) || !Array.isArray(form.criteria) || !form.filters) return undefined;
  const rows = result.rows.filter((r) => {
    const o = obj(r);
    return typeof o.key === 'string' && typeof o.name === 'string' && Array.isArray(o.checks);
  });
  if (!rows.length) return undefined;
  return {
    query: str(t.query) ?? str(form.ask) ?? '',
    result: {
      ...(result as unknown as PeopleSearchResult),
      rows: rows as PeopleSearchResult['rows'],
      notes: arr(result.notes).filter((n): n is string => typeof n === 'string'),
      counts: { network: 0, outside: 0, ...obj(result.counts) } as PeopleSearchResult['counts'],
      unchecked: result.unchecked === true,
    },
  };
}

/** No filters set, and only the student's own people: a kept search's rows came from their network. (Written out
 * here so reading a kept card does not load the search engine.) */
const KEPT_FILTERS: PeopleSearchResult['form']['filters'] = {
  titles: [],
  families: [],
  roleNeed: 'must',
  seniority: [],
  places: [],
  placesNeed: 'must',
  currentCompanies: [],
  companies: [],
  companiesNeed: 'must',
  schools: [],
  keywords: [],
  keywordsNeed: 'must',
  reach: 'mine',
};

/**
 * A network search kept before it carried its table (and any that comes without one): its rows as the same table, so
 * a search is never drawn as a list card of its own. The people who fit; else the closest, each with why it is there.
 */
export function readKeptPeopleTable(d: unknown): { query: string; result: PeopleSearchResult } | undefined {
  const o = obj(unpack(d));
  if (!Array.isArray(o.rows) || typeof o.setId !== 'string') return undefined;
  const person = (r: unknown) => obj(obj(r).person);
  const valid = (r: unknown) => typeof person(r).id === 'string' && typeof person(r).displayName === 'string';
  const fits = o.rows.filter((r) => valid(r) && (obj(r).band === 'strong' || obj(r).band === 'likely'));
  const closest = arr(o.fallback).flatMap((s) => arr(obj(s).rows).filter(valid));
  const from = fits.length ? fits : closest;
  const seen = new Set<string>();
  const rows: PeopleSearchResult['rows'] = [];
  for (const r of from) {
    const p = person(r);
    const id = p.id as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const why = str(obj(r).evidence);
    rows.push({
      key: `p:${id}`,
      personId: id,
      name: p.displayName as string,
      photoUrl: str(p.photoUrl),
      linkedinUrl: str(p.linkedinUrl),
      // no job on file: the headline is the line under the name
      title: str(p.currentTitle) ?? (str(p.currentOrganizationRaw) ? undefined : str(p.headline)),
      company: str(p.currentOrganizationRaw),
      ...(str(p.currentTitle) || str(p.currentOrganizationRaw) ? { headline: str(p.headline) } : {}),
      match: fits.length ? (obj(r).band === 'strong' ? 100 : 85) : 0,
      checks: [],
      ...(fits.length ? { evidence: why } : { aside: why ?? 'Close to what you asked' }),
    });
  }
  if (!rows.length) return undefined;
  return {
    query: str(o.ask) ?? '',
    result: {
      form: { ask: str(o.ask) ?? '', filters: KEPT_FILTERS, criteria: [] },
      rows,
      counts: { network: rows.length, outside: 0 },
      notes: [],
      unchecked: false,
    },
  };
}

export function readList(d: unknown): { title?: string; items: ListRow[] } {
  const o = obj(unpack(d));
  const items = arr(o.items)
    .map((x): ListRow | undefined => {
      const r = obj(x);
      const text = str(r.text);
      if (!text) return undefined;
      const href = str(r.href);
      return {
        id: str(r.id),
        known: str(r.known),
        text,
        sub: str(r.sub),
        chip: str(r.chip),
        // only in-app routes become links here; outside pages come as `links`
        href: href?.startsWith('/') ? href : undefined,
        links: arr(r.links)
          .map((l) => {
            const lo = obj(l);
            const url = str(lo.url);
            return url && /^https?:\/\//.test(url) ? { label: str(lo.label) ?? 'source', url } : undefined;
          })
          .filter(present),
        avatar: (() => {
          const a = obj(r.avatar);
          const name = str(a.name);
          const src = str(a.src);
          return name ? { name, src: src && /^https:\/\//.test(src) ? src : undefined } : undefined;
        })(),
        person: readListPerson(r.person),
      };
    })
    .filter(present);
  return { title: str(o.title), items };
}

/** text: the words to copy or the file to save, when a text result carries one */
export function readText(d: unknown): {
  quote?: string;
  file?: { name: string; json: string };
  /** an answer saved before 2027, when create_draft offered something else instead of writing the message */
  writeTo?: Person;
  /** create_draft asks first: this person has no email and no LinkedIn link, so what is theirs? */
  needsWay?: Person;
  /** an answer saved before 2026-12-25, when create_draft said a message should wait ("too_soon", "away") */
  wait?: { person: Person; until?: string; reason?: string };
} {
  const o = obj(unpack(d));
  const quote = str(o.comment) ?? str(o.textToPaste);
  const file =
    str(o.json) && str(o.filename) ? { name: o.filename as string, json: o.json as string } : undefined;
  const person = personOf(o.person);
  const w = obj(o.wait);
  return {
    quote,
    file,
    writeTo: o.choice === 'warmup' || typeof o.warmUpStarted === 'boolean' ? person : undefined,
    needsWay: o.choice === 'reach' ? person : undefined,
    wait: person && o.wait ? { person, until: str(w.until), reason: str(w.reason) } : undefined,
  };
}

/** needs_confirmation: `{ toolName, input, summary | text, blockedReason?, draft? }` */
export function readConfirm(d: unknown): {
  toolName?: string;
  text?: string;
  blockedReason?: string;
  draft?: OutboundMessage;
  draftId?: string;
  person?: Person;
  lines?: string[];
  approveLabel?: string;
} {
  const o = obj(d);
  const toolName = str(o.toolName);
  const lines = arr(o.lines).filter((l): l is string => typeof l === 'string' && !!l);
  const input = obj(o.input);
  return {
    toolName,
    text: str(o.text) ?? str(o.summary),
    blockedReason: str(o.blockedReason),
    draft: isDraft(o.draft) ? o.draft : undefined,
    draftId: toolName === 'send_draft' ? str(input.draftId) : undefined,
    person: isPerson(o.person) ? o.person : undefined,
    lines: lines.length ? lines : undefined,
    approveLabel: str(o.approveLabel),
  };
}

/** error: `{ message? }` */
export function readError(d: unknown): string | undefined {
  return str(obj(d).message);
}

/** choices: `{ options: { label, message }[] }`; an option without both words is dropped, and three is the most shown */
export function readChoices(d: unknown): ChoiceOption[] {
  return arr(obj(d).options)
    .map((o) => ({ label: str(obj(o).label), message: str(obj(o).message) }))
    .filter((o): o is ChoiceOption => !!o.label && !!o.message)
    .slice(0, 3);
}

/** setup: `{ what, ...status }` (the status the tool read when it ran); the card reads the live status itself */
export function readSetup(d: unknown): { what?: SetupWhat; status?: SetupStatus } {
  const o = obj(d);
  const what = (['google', 'linkedin', 'claude_key', 'resume'] as const).find((w) => w === o.what);
  return what ? { what, status: o as unknown as SetupStatus } : {};
}

// ---------- chats and the week, drawn as their own cards ----------

export interface ChatCardRow {
  personId: string;
  name: string;
  photoUrl?: string;
  role?: string;
  /** "Just happened", "Tomorrow", "No time yet" */
  when: string;
  time?: string;
  /** the day a chat that already happened was on ("Today", "Mon, Oct 5"), since it is not under a day heading */
  day?: string;
  minutes?: number;
  join?: string;
  /** what came back from a chat that happened: "Notes in", "5 facts", "Thank-you ready" */
  after?: string[];
  href?: string;
}

/** list_upcoming_chats's `chats`, when the tool sent them. */
export function readChatsCard(d: unknown): ChatCardRow[] | undefined {
  const o = obj(unpack(d));
  if (!Array.isArray(o.chats)) return undefined;
  return arr(o.chats)
    .map((x): ChatCardRow | undefined => {
      const r = obj(x);
      const personId = str(r.personId);
      const name = str(r.name);
      const when = str(r.when);
      if (!personId || !name || !when) return undefined;
      return {
        personId,
        name,
        photoUrl: str(r.photoUrl),
        role: str(r.role),
        when,
        time: str(r.time),
        day: str(r.day),
        minutes: num(r.minutes),
        join: str(r.join),
        after: strings(r.after),
        href: str(r.href),
      };
    })
    .filter(present);
}

export interface WeekFace {
  personId: string;
  name: string;
  photoUrl?: string;
}

export interface WeekCardView {
  target: number;
  reached: WeekFace[];
  replied: WeekFace[];
  booked: WeekFace[];
  quiet: WeekFace[];
  moved: (WeekFace & { text: string })[];
}

/** week_review's `week`, when the tool sent it. */
export function readWeekCard(d: unknown): WeekCardView | undefined {
  const w = obj(obj(unpack(d)).week);
  if (!Object.keys(w).length) return undefined;
  const faces = (x: unknown): WeekFace[] =>
    arr(x)
      .map((f) => {
        const r = obj(f);
        const personId = str(r.personId);
        const name = str(r.name);
        return personId && name ? { personId, name, photoUrl: str(r.photoUrl) } : undefined;
      })
      .filter(present);
  return {
    target: num(w.target) ?? 0,
    reached: faces(w.reached),
    replied: faces(w.replied),
    booked: faces(w.booked),
    quiet: faces(w.quiet),
    moved: arr(w.moved)
      .map((m) => {
        const r = obj(m);
        const text = str(r.text);
        const personId = str(r.personId);
        return text && personId ? { personId, name: str(r.name) ?? '', text } : undefined;
      })
      .filter(present),
  };
}
