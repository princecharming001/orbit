/**
 * What makes Orbi someone and not a list of rules: what it has noticed about the student's week, what it remembers
 * them saying, who it is rooting for, the one thing it is curious about this week, and how good it has become at
 * landing. It is all read from what the app already holds; nothing here is made up, and a line is only offered when
 * every word of it is true.
 *
 * It says at most one such thing a day, when the student opens it, and most days it says nothing (`remarkFor`).
 * What it keeps for itself (when it met them, what it said already) stays in this browser.
 */
import { classifyReply, type EmailMessage, type OwnWordsKey, type Person, type User } from '@orbit/core';
import { outboundIn } from '../db/reads';
import { db } from '../db/schema';
import { forget, remember } from './memory';
import { saveOwnWords } from './ownWords';
import { realCalls } from './realCalls';
import { isAnswer } from './today';

const DAY = 86_400_000;

// ---- what it keeps ----------------------------------------------------------------------------------------

export interface Mind {
  /** when it first met the student */
  met: string;
  landings: number;
  bumps: number;
  /** people who had written back, and messages gone out, the last time it looked */
  replies?: number;
  sent?: number;
  /** the day of its last remark, YYYY-MM-DD */
  saidOn?: string;
  /** when each kind of remark was last made */
  said: Record<string, string>;
  /** questions it has asked, by id */
  asked: string[];
  /** someone the student was nervous about, in their own words */
  nerves: { personId: string; at: string }[];
  /** when the student last said they were worn out */
  rough?: string;
  /** who it has a good feeling about */
  fave?: { personId: string; at: string };
}

const keyOf = (userId: string) => `orbit:orbi:${userId}`;
export function readMind(userId: string, now = new Date()): Mind {
  const fresh: Mind = { met: now.toISOString(), landings: 0, bumps: 0, said: {}, asked: [], nerves: [] };
  try {
    const m = JSON.parse(localStorage.getItem(keyOf(userId)) ?? 'null') as Partial<Mind> | null;
    if (m && typeof m.met === 'string')
      return {
        ...fresh,
        ...m,
        said: m.said ?? {},
        asked: Array.isArray(m.asked) ? m.asked : [],
        nerves: Array.isArray(m.nerves) ? m.nerves : [],
      };
  } catch {
    // a blocked or broken store: it has only just met them
  }
  return fresh;
}
export function changeMind(userId: string, change: (m: Mind) => Partial<Mind>, now = new Date()): Mind {
  const was = readMind(userId, now);
  const next = { ...was, ...change(was) };
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(next));
  } catch {
    // as above
  }
  return next;
}

/** The local day, YYYY-MM-DD. */
export const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ---- what it hears ----------------------------------------------------------------------------------------

const FEELING = '(?:scared|nervous|anxious|terrified|intimidated|afraid|freaking out|stressed)';
const NERVOUS = new RegExp(
  `\\b(?:i'?m|i am|i was|i feel|i get|im|kinda|so|too|really|lowkey|honestly)\\b[^.?!]{0,24}\\b${FEELING}\\b`,
  'i',
);
const NOT_NERVOUS = new RegExp(
  `\\b(?:not|never|no longer|isn'?t|wasn'?t|aren'?t|don'?t)\\b[^.?!]{0,20}\\b${FEELING}\\b`,
  'i',
);
/** A call they already have is what scares them, not something that worked out. */
const ABOUT_A_CALL = /\b(?:call|meeting|chat|coffee|interview|zoom)\b/i;
const HARD = '(?:rough|hard|bad|awful|terrible|brutal|tough)';
/** Their own week, said by them: "I had a rough week", "it's been a brutal few days", or just "rough week". */
const WORN_OUT = new RegExp(
  [
    `^(?:ugh|man|dude|honestly|oof)?[, ]*(?:(?:it'?s|its|this was|what|had|such) )?(?:been )?(?:such )?(?:a )?(?:really |pretty |so )?${HARD} (?:week|day|few days)[.! ]*$`,
    `\\b(?:i'?ve had|i had|i'?m having|im having|it'?s been|its been|this (?:was|is|has been))\\b[^.?!]{0,16}\\b${HARD} (?:week|day|few days)\\b`,
    `\\bmy (?:week|day) (?:was|is|has been) (?:so |really |pretty )?${HARD}\\b`,
    `\\b(?:i'?m|i am|im|i feel|feeling) (?:so |really |just |kinda |pretty |completely )*(?:exhausted|burnt out|burned out|drained|overwhelmed|worn out)\\b`,
    '\\bi need a break\\b',
  ].join('|'),
  'i',
);

/** Keeps what it would remember if it were a friend: who they were nervous about, and that they are worn out. */
export function hear(userId: string, text: string, about: Person | undefined, now = new Date()): void {
  const at = now.toISOString();
  if (WORN_OUT.test(text)) changeMind(userId, () => ({ rough: at }), now);
  if (!about) return;
  const others = (m: Mind) => m.nerves.filter((n) => n.personId !== about.id);
  if (NOT_NERVOUS.test(text)) changeMind(userId, (m) => ({ nerves: others(m) }), now);
  else if (NERVOUS.test(text) && !ABOUT_A_CALL.test(text))
    changeMind(userId, (m) => ({ nerves: [...others(m), { personId: about.id, at }].slice(-20) }), now);
}

/** The same, from the chat page: reads the people only when there is something to remember. */
export async function hearInChat(
  userId: string,
  text: string,
  who: (text: string, people: Person[]) => Person | undefined,
  now = new Date(),
): Promise<void> {
  if (!NERVOUS.test(text)) return hear(userId, text, undefined, now);
  const people = await db.people.where('userId').equals(userId).toArray();
  hear(
    userId,
    text,
    who(
      text,
      people.filter((p) => p.isHuman && !p.hiddenAt),
    ),
    now,
  );
}

// ---- what it sees -----------------------------------------------------------------------------------------

export interface Week {
  /** messages that went out through Orbit, ever */
  sent: number;
  /** people the student wrote to through Orbit who answered since, ever */
  replied: Person[];
  /** the newest answer of each, and whether it was a no */
  answers: Map<string, { at: string; no: boolean; automatic: boolean }>;
  /** days in the last seven on which something went out */
  daysWritten: number;
  /** people who answered in the last seven days, and how many of those said no */
  repliesThisWeek: number;
  nosThisWeek: number;
  /** written to in the last two weeks and not heard from, the closest first */
  hoping: Person[];
  /** the next call with each person, in the coming two days */
  calls: Map<string, string>;
}

const NO = new Set(['decline', 'unsubscribe']);
const readClass = (m: EmailMessage, now: Date) =>
  m.replyClass ?? classifyReply(m.bodyText ?? '', { now, direction: 'inbound' }).class;

export async function readWeek(userId: string, now = new Date()): Promise<Week> {
  const t = now.getTime();
  const out = (await outboundIn(userId, 'sent')).filter((o) => o.sentAt && Date.parse(o.sentAt) <= t);
  const firstSent = new Map<string, number>();
  const lastSent = new Map<string, number>();
  for (const o of out) {
    const at = Date.parse(o.sentAt!);
    firstSent.set(o.personId, Math.min(at, firstSent.get(o.personId) ?? Number.POSITIVE_INFINITY));
    lastSent.set(o.personId, Math.max(at, lastSent.get(o.personId) ?? 0));
  }
  const ids = [...firstSent.keys()];
  const [heard, people, events] = await Promise.all([
    db.messages
      .where('fromPersonId')
      .anyOf(ids)
      .filter((m) => m.userId === userId && isAnswer(m) && Date.parse(m.sentAt) <= t)
      .toArray(),
    db.people.bulkGet(ids),
    db.events
      .where('startAt')
      .between(now.toISOString(), new Date(t + 2 * DAY).toISOString())
      .filter((e) => e.userId === userId && e.status !== 'cancelled')
      .sortBy('startAt')
      .then((all) => realCalls(userId, all)),
  ]);
  const known = new Map(
    people
      .filter((p): p is Person => !!p && p.userId === userId && p.isHuman && !p.hiddenAt)
      .map((p) => [p.id, p]),
  );
  const answers: Week['answers'] = new Map();
  for (const m of heard) {
    const pid = m.fromPersonId!;
    if (!known.has(pid) || Date.parse(m.sentAt) <= firstSent.get(pid)!) continue;
    if ((answers.get(pid)?.at ?? '') >= m.sentAt) continue;
    const cls = readClass(m, now);
    answers.set(pid, { at: m.sentAt, no: NO.has(cls), automatic: cls === 'out_of_office' });
  }
  const lately = (iso: string, days: number) => t - Date.parse(iso) < days * DAY;
  const thisWeek = [...answers.values()].filter((a) => !a.automatic && lately(a.at, 7));
  const calls = new Map<string, string>();
  for (const e of events)
    if (!calls.has(e.attendeePersonIds[0]!)) calls.set(e.attendeePersonIds[0]!, e.startAt);
  return {
    sent: out.length,
    replied: [...answers].filter(([, a]) => !a.automatic).map(([pid]) => known.get(pid)!),
    answers,
    daysWritten: new Set(out.filter((o) => lately(o.sentAt!, 7)).map((o) => dayOf(new Date(o.sentAt!)))).size,
    repliesThisWeek: thisWeek.length,
    nosThisWeek: thisWeek.filter((a) => a.no).length,
    hoping: [...known.values()]
      .filter((p) => !answers.has(p.id) && t - lastSent.get(p.id)! < 14 * DAY)
      .sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0) || a.id.localeCompare(b.id)),
    calls,
  };
}

/** They said so, or a week in which people only said no. */
export const hardWeek = (w: Week, m: Mind, now = new Date()): boolean =>
  (!!m.rough && now.getTime() - Date.parse(m.rough) < 5 * DAY) ||
  (w.nosThisWeek >= 2 && w.nosThisWeek === w.repliesThisWeek);

// ---- big and small ----------------------------------------------------------------------------------------

/** What just happened, and how much it makes of it: the first reply ever is a lap, any later one a nod. */
export type Moment = { kind: 'lap'; who: Person } | { kind: 'nod' } | { kind: 'smile' };

/** Compares with the last time it looked. The first look only counts: what was there before it is not news. */
export function momentFor(w: Week, m: Mind, chance = Math.random()): Moment | undefined {
  if (m.replies === undefined || m.sent === undefined) return undefined;
  const newest = [...w.replied].sort((a, b) =>
    w.answers.get(b.id)!.at.localeCompare(w.answers.get(a.id)!.at),
  )[0];
  // one from before they met is old news that a first sync brought in
  if (newest && w.replied.length > m.replies && w.answers.get(newest.id)!.at > m.met) {
    // the first one ever, unless it is a no: nobody wants a lap for that
    if (m.replies === 0 && w.replied.length === 1 && !w.answers.get(newest.id)!.no)
      return { kind: 'lap', who: newest };
    return w.answers.get(newest.id)!.no ? undefined : { kind: 'nod' };
  }
  // something went out: now and then it looks up, smiles, and goes back to sleep without a word
  if (w.sent > m.sent && (m.sent === 0 || chance < 0.34)) return { kind: 'smile' };
  return undefined;
}

// ---- landing ----------------------------------------------------------------------------------------------

/** How likely a landing is to go a little wrong: about one in three at first, one in fifty after three months. */
export const clumsiness = (m: Pick<Mind, 'met' | 'landings'>, now = new Date()): number => {
  const months = (now.getTime() - Date.parse(m.met)) / (30 * DAY);
  // both time and practice teach it
  return Math.max(0.02, 0.33 * Math.max(0, 1 - months / 3) * Math.max(0.35, 1 - m.landings / 400));
};

// ---- its one question a week --------------------------------------------------------------------------------

export interface Question {
  id: string;
  text: string;
  /** which of the student's own words the answer becomes; without one it is a memory */
  key?: OwnWordsKey;
  /** how the answer is kept, so that it still makes sense on its own */
  keep: (answer: string) => string;
  /** what it will do with it, true of where the answer goes */
  thanks: string;
}

const asIs = (a: string) => a;
const WEEK = 7 * DAY;

/** What it does not know yet, the most useful first. What the student already wrote is never asked again. */
export function questionFor(
  known: Partial<Record<OwnWordsKey, string>> & { targetIndustries?: string[] },
  m: Mind,
  now = new Date(),
): Question | undefined {
  if (m.said.question && now.getTime() - Date.parse(m.said.question) < WEEK) return undefined;
  const field = known.targetIndustries?.[0]?.trim();
  const inField = field && /^[A-Z][a-z]+(?: [a-z]+)*$/.test(field) ? field.toLowerCase() : field;
  const all: Question[] = [
    {
      id: 'story',
      key: 'story',
      text: inField
        ? `Wait, how'd you even get into ${inField}?`
        : "Wait, what's your story? How'd you end up here?",
      keep: (a) => a.charAt(0).toUpperCase() + a.slice(1),
      thanks: "Love that. I'll use it when I write intros for you.",
    },
    {
      id: 'wantToMeet',
      key: 'wantToMeet',
      text: 'If I could get you coffee with anyone, who would it be?',
      keep: asIs,
      thanks: "Good pick. I'll look for people like that on Discover.",
    },
    {
      id: 'proudOf',
      key: 'proudOf',
      text: "Random, but what's the thing you've made or done that you're most proud of?",
      keep: asIs,
      thanks: "Okay, that's cool. I'll bring it up in your drafts when it fits.",
    },
    {
      id: 'aim',
      key: 'aim',
      text: 'What are you really hoping all this gets you?',
      keep: asIs,
      thanks: "Got it. I'll keep that in mind when I write for you.",
    },
    {
      id: 'networkingHard',
      key: 'networkingHard',
      text: "What's the worst part of networking for you?",
      keep: asIs,
      thanks: "Yeah, that's a real one. I'll help with that part.",
    },
    {
      id: 'nerdOut',
      text: 'What could you talk about for an hour without stopping?',
      keep: (a) => `Could talk for an hour about: ${a}`,
      thanks: "Ha, okay. I'll remember that.",
    },
    {
      id: 'lookUpTo',
      text: 'Whose career would you steal?',
      keep: (a) => `Would love a career like: ${a}`,
      thanks: "Good taste. I'll remember that.",
    },
    {
      id: 'offClock',
      text: "What do you do when you're not doing this?",
      keep: (a) => `Outside of work and school: ${a}`,
      thanks: "Nice. I'll remember that.",
    },
  ];
  return all.find((q) => !m.asked.includes(q.id) && !(q.key && known[q.key]?.trim()));
}

const PASS =
  /^(?:nah|no|nope|skip|pass|not now|later|maybe later|idk|i don'?t know|no idea|dunno|nothing|none|never ?mind|nvm|no thanks|not really|(?:i'?d )?rather not(?: say)?|forget it)[.! ]*$/i;
/** How a request is dressed up: "hey can you", "i want to", "let's". */
const LEAD =
  /^(?:(?:hey|yo|hi|ok|okay|so|wait|actually|orbi|please|pls|can (?:you|u|we)|could you|will you|would you|i (?:want|need|wanna|gotta|have)(?: you)?(?: to)?|i'?d like (?:you )?to|let'?s|help me)[, ]+)+/i;
/** Words that only ever begin a request here. */
const DO =
  /^(?:\/|show|open|draft|remind|undo|stop|cancel|look up|search|schedule|book|set up|pull up|take me|go to|go back|tell me|give me|get me|send|message|email|text|dm|reply|follow up)\b|^\//i;
/** Words that begin a request only with something of Orbit's after them: "write Maya a note", not "write music". */
const MAYBE_DO =
  /^(?:write|find|add|move|remove|delete|change|make|prep|help|go|get|check|compare)\b.*\b(?:me|my|his|her|their|a|an|the|this|that|to) (?:\w+ )?(?:message|draft|email|note|person|people|list|map|page|chat|call|reply|follow[- ]?up|pipeline|settings|calendar|discover|drafts|linkedin|intro)\b|^(?:find|add)\b.*\b(?:people|someone|alumni|founders|recruiters|\d+)\b/i;
const QUESTION =
  /^(?:who|what|when|where|how|why|which)(?:'s|’s)?\b\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|has|have|to)\b|^(?:who|what|where|how)(?:'s|’s)\b|^(?:do i|did i|am i|is there|are there|any|anything|is|are|can|should)\b/i;
/** Whether what was typed answers the question, passes on it, or is about something else. */
export function readAnswer(text: string): 'answer' | 'pass' | 'other' {
  const t = text.trim();
  if (PASS.test(t)) return 'pass';
  if (!t || /\?\s*$/.test(t)) return 'other';
  const bare = t.replace(LEAD, '');
  if (DO.test(bare) || MAYBE_DO.test(bare) || QUESTION.test(t)) return 'other';
  return 'answer';
}
/** A question that got something else for an answer may come round again, another week. */
export const askAgain = (userId: string, q: Question): Mind =>
  changeMind(userId, (m) => ({ asked: m.asked.filter((id) => id !== q.id) }));

/**
 * Keeps an answer where the rest of Orbit reads it: the student's own words (drafts, the chat and Discover) or a
 * memory (the chat). Never over something they wrote themselves in the meantime. Returns how to take it back.
 */
export async function keepAnswer(
  user: Pick<User, 'id'>,
  q: Question,
  answer: string,
): Promise<{ undo: () => Promise<boolean> } | undefined> {
  const text = q.keep(answer.trim()).slice(0, 600);
  if (q.key) {
    const key = q.key;
    if ((await db.goals.get(user.id))?.[key]?.trim()) return undefined;
    await saveOwnWords(user, { [key]: text });
    return {
      undo: async () => {
        if ((await db.goals.get(user.id))?.[key] !== text) return false;
        await saveOwnWords(user, { [key]: '' });
        return true;
      },
    };
  }
  const r = await remember(user, { text, kind: 'note' });
  if (!r.ok) return undefined;
  return { undo: async () => (await forget(user, r.memory.id)).ok };
}

// ---- its one remark a day -----------------------------------------------------------------------------------

export type Remark =
  | { kind: 'dayOff' }
  | { kind: 'cameTrue'; who: Person; call?: string }
  | { kind: 'calledIt'; who: Person }
  | { kind: 'effort'; days: number }
  | { kind: 'question'; q: Question }
  | { kind: 'fave'; who: Person };

/**
 * The one thing it has to say when it is opened, or nothing. Never on the day it met the student, and never twice in
 * a day. A hard week comes before everything: then it asks for nothing at all.
 */
export function remarkFor(
  w: Week,
  m: Mind,
  known: Parameters<typeof questionFor>[0],
  people: ReadonlyMap<string, Person>,
  now = new Date(),
): Remark | undefined {
  const today = dayOf(now);
  if (m.saidOn === today || dayOf(new Date(m.met)) === today) return undefined;
  const since = (what: string) => (m.said[what] ? now.getTime() - Date.parse(m.said[what]) : Infinity);
  if (hardWeek(w, m, now)) return since('dayOff') > 5 * DAY ? { kind: 'dayOff' } : undefined;
  for (const n of m.nerves) {
    const who = people.get(n.personId);
    if (!who || who.hiddenAt || m.said[`nerves:${n.personId}`]) continue;
    const call = w.calls.get(n.personId);
    const a = w.answers.get(n.personId);
    // it worked out once they answered after that: a call that was already there is what they were scared of
    if (!a || a.at <= n.at || a.no || a.automatic) continue;
    return { kind: 'cameTrue', who, ...(call && Date.parse(call) > now.getTime() ? { call } : {}) };
  }
  if (m.fave) {
    const who = people.get(m.fave.personId);
    const a = w.answers.get(m.fave.personId);
    if (who && !who.hiddenAt && a && a.at > m.fave.at && !a.no && !a.automatic)
      return { kind: 'calledIt', who };
  }
  if (w.daysWritten >= 5 && !w.repliesThisWeek && since('effort') > 6 * DAY)
    return { kind: 'effort', days: w.daysWritten };
  const q = questionFor(known, m, now);
  if (q) return { kind: 'question', q };
  if (since('fave') > 10 * DAY && w.hoping[0]) return { kind: 'fave', who: w.hoping[0] };
  return undefined;
}

/** Marks it said, so that it is not said again. */
export function saidIt(userId: string, r: Remark, now = new Date()): void {
  const at = now.toISOString();
  changeMind(
    userId,
    (m) => ({
      saidOn: dayOf(now),
      said: { ...m.said, [r.kind]: at, ...(r.kind === 'cameTrue' ? { [`nerves:${r.who.id}`]: at } : {}) },
      ...(r.kind === 'question' ? { asked: [...m.asked, r.q.id] } : {}),
      ...(r.kind === 'fave' ? { fave: { personId: r.who.id, at } } : {}),
      ...(r.kind === 'calledIt' ? { fave: undefined } : {}),
    }),
    now,
  );
}
