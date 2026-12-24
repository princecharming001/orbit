/**
 * The words of an outreach message written in this browser: without an account there is no server to write it, and
 * one message for all or "I write them" needs no writer at all. Built only from what the student said and what Orbit
 * holds; never in the sales register, so nothing here asks for or adds an address or an opt-out line.
 */
import {
  composeFallback,
  type GoalKind,
  type MessageKind,
  newId,
  type OutboundMessage,
  type Person,
  shortOrg,
  type User,
} from '@orbit/core';
import { type BatchOutreach, db } from '../db/schema';
import { saveFollowUp } from './afterAccept';
import { type BatchWriter, FIRST_KINDS } from './batch';
import { activeGoals } from './goals';
import { messageableOnLinkedIn } from './linkedinReach';
import { mailAddress } from './mailAddress';
import { addToPipeline } from './pipelineAdd';

export type OutreachPurpose = BatchOutreach['purpose'];

/** What a message is written for: a coffee chat follows the student's own goal, everything else says its own. */
export function registerFor(purpose: OutreachPurpose): GoalKind | undefined {
  if (purpose === 'coffee') return undefined;
  return purpose === 'investors' ? 'fundraising' : 'advice';
}

/** The words "one message for all" starts from, per purpose. */
export const DEFAULT_TEMPLATES: Record<OutreachPurpose, { subject: string; body: string }> = {
  coffee: {
    subject: 'Quick question about {company}',
    body: "Hi {first},\n\nI'm a student at {school} and I'd like to hear how you got to {company}. Would you have 15 minutes in the next couple of weeks for a call?\n\nThank you,",
  },
  investors: {
    subject: 'A new company to look at',
    body: "Hi {first},\n\nI'm raising a round for my company and would value your view on it. Would you be open to a look?\n\nThank you,",
  },
  beta: {
    subject: 'Would you try something new?',
    body: "Hi {first},\n\nI'm building something new and looking for a few people to try it and tell me what they think. Would you be up for trying it?\n\nThank you,",
  },
  other: {
    subject: 'A quick question',
    body: 'Hi {first},\n\nI have a quick question for you. Would you have a few minutes in the next couple of weeks?\n\nThank you,',
  },
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sentence = (t: string) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s ? `${s[0]!.toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '';
};
/** "Ask them for a call" is said about them; in their message it is "I'd like to ask you for a call". */
const toThem = (say: string) => {
  const t = say.trim();
  if (!/^(?:ask|tell|invite|thank|offer|remind|show|give)\b/i.test(t)) return say;
  const you = t
    .replace(/\bthem\b/gi, 'you')
    .replace(/\btheir\b/gi, 'your')
    .replace(/\bthey\b/gi, 'you');
  return `I'd like to ${you[0]!.toLowerCase()}${you.slice(1)}`;
};
const firstOf = (p: Person) => p.firstName || p.displayName.split(/\s+/)[0] || 'there';

/** First names that are also words ("Will you...", "May I..."): only the greeting's is the person. */
const WORDY =
  /^(?:will|may|mark|bill|grace|hope|faith|joy|art|rose|drew|chase|sky|april|june|summer|dawn|rich|pat|jack|sue)$/i;

/**
 * The approved sample said to someone else: its words, with who it was for swapped for who this is for. With no `to`,
 * or for a fact this person lacks, a field is left ("{company}"), so the message waits for a line instead of saying
 * something untrue. The student's own school stays theirs, even when the sample's person works there.
 */
export function followSample(text: string, from: Person, to?: Person): string {
  const short = (p?: Person) => (p?.currentOrganizationRaw ? shortOrg(p.currentOrganizationRaw) : undefined);
  const first = firstOf(from);
  const mine = '(?<!\\b(?:student|studying|study|studied|freshman|sophomore|junior|senior|major) (?:at|in) )';
  const swaps: { old?: string; now?: string; field: string; before?: string }[] = [
    { old: from.displayName, now: to?.displayName, field: '{name}' },
    { old: from.currentOrganizationRaw, now: to?.currentOrganizationRaw, field: '{company}', before: mine },
    { old: short(from), now: short(to) ?? to?.currentOrganizationRaw, field: '{company}', before: mine },
    { old: from.currentTitle, now: to?.currentTitle, field: '{title}' },
    {
      old: first,
      now: to && firstOf(to),
      field: '{first}',
      before: WORDY.test(first) ? '(?<=\\b(?:Hi|Hey|Hello|Dear) )' : '',
    },
  ];
  // the longest first ("Ana Ruiz" before "Ana"), each put aside until all are found, so no swap reads another's
  const found = swaps
    .filter((s) => (s.old?.trim().length ?? 0) > 1)
    .sort((a, b) => b.old!.length - a.old!.length);
  let out = text;
  for (const [i, s] of found.entries())
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${s.before ?? ''}${esc(s.old!.trim())}(?![\\p{L}\\p{N}])`, 'gu'),
      `\u27e6${i}\u27e7`,
    );
  return out.replace(
    /\u27e6(\d+)\u27e7/g,
    (_m, i: string) => found[Number(i)]!.now?.trim() || found[Number(i)]!.field,
  );
}

/** A first message from what the student said: who they are, their words, one ask. */
async function freshWords(
  user: User,
  person: Person,
  how: BatchWriter,
): Promise<{ subject?: string; body: string }> {
  const kind = how.register ?? 'recruiting';
  const goal = (await activeGoals(user.id).catch(() => [])).find((g) => g.kind === kind);
  const c = (goal?.criteria ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const out = composeFallback({
    kind: 'first_touch',
    goal: kind,
    channel: 'gmail',
    personId: person.id,
    user: {
      firstName: user.firstName || user.fullName.split(' ')[0] || 'me',
      school: user.school || undefined,
      about: user.school ? `a student at ${user.school}` : undefined,
      company: str(c.company),
      pitch: str(goal?.description) ?? str(c.pitch),
      traction: str(c.traction),
    },
    recipient: { firstName: firstOf(person), org: person.currentOrganizationRaw },
  });
  // greeting, who I am, why, the ask, the sign-off
  const [hi, me, ...rest] = out.body.split('\n\n');
  const sign = rest.pop();
  const ask = rest.pop();
  const say = how.brief ? sentence(toThem(how.brief)) : undefined;
  return {
    subject: out.subject ?? undefined,
    body: [
      hi,
      [me, how.note && sentence(how.note)].filter(Boolean).join(' '),
      say ?? rest.join('\n\n'),
      say?.includes('?') ? undefined : ask,
      sign,
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

const quoted = (t: string) => t.replace(/^["'\u201c\u2018]+|["'\u201d\u2019.]+$/g, '').trim();
const same = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(words)}(?![\\p{L}\\p{N}])`, 'giu');

/**
 * One change made without a writer, or undefined when it needs one: these words for those, a line put in or taken
 * out, shorter, calmer. Never a guess at anything else.
 */
function changeOne(text: { subject?: string; body: string }, change: string): typeof text | undefined {
  const c = change.trim();
  const swap =
    /^(?:please\s+)?(?:say|use|write|put)\s+(.+?)\s+instead\s+of\s+(.+)$/i.exec(c)?.slice(1) ??
    /^(?:please\s+)?(?:change|replace)\s+(.+?)\s+(?:to|with)\s+(.+)$/i.exec(c)?.slice(1).reverse();
  if (swap) {
    const [now, old] = swap.map(quoted);
    if (!now || !old || !same(old).test(text.body)) return undefined;
    return { ...text, body: text.body.replace(same(old), () => now) };
  }
  const parts = text.body.split('\n\n');
  const sentences = (p: string) => p.match(/[^.!?]+[.!?]*\s*/g) ?? [p];
  // the greeting and the sign-off always stay
  const inner = (edit: (p: string) => string) =>
    parts.map((p, i) => (i === 0 || i === parts.length - 1 ? p : edit(p))).filter((p) => p.trim());
  const done = (next: string[]) => {
    const body = next.join('\n\n');
    return next.length > 2 && body !== text.body ? { ...text, body } : undefined;
  };
  const out =
    /^(?:please\s+)?(?:don['\u2019]?t\s+mention|do\s+not\s+mention|leave\s+out|remove|take\s+out|drop)\s+(.+)$/i.exec(
      c,
    );
  if (out) {
    const what = quoted(out[1]!.replace(/^(?:the|my|any)\s+/i, ''));
    if (!what || !same(what).test(text.body)) return undefined;
    return done(
      inner((p) =>
        sentences(p)
          .filter((s) => !same(what).test(s))
          .join('')
          .trim(),
      ),
    );
  }
  const add = /^(?:please\s+)?(?:(?:mention|say|add)\s+that|add:)\s+(.+)$/i.exec(c);
  if (add && parts.length > 2) return done([...parts.slice(0, -2), sentence(add[1]!), ...parts.slice(-2)]);
  if (/^(?:please\s+)?(?:make\s+(?:it|this)\s+)?(?:a\s+(?:bit|little)\s+)?shorter$/i.test(c)) {
    // each paragraph down to its first sentence; the ask is the last one before the sign-off, and stays whole
    const ask = parts.length - 2;
    return done(parts.map((p, i) => (i > 0 && i < ask ? sentences(p)[0]!.trim() : p)));
  }
  if (/^(?:please\s+)?(?:no|fewer|less|without)\s+exclamation\s+(?:marks?|points?)$/i.test(c))
    return text.body.includes('!') ? { ...text, body: text.body.replace(/!+/g, '.') } : undefined;
  return undefined;
}

/** What the student asked to change, made here as far as it can be with no writer; `notApplied` is the rest. */
export function changeHere(
  base: { subject?: string; body: string },
  changes: string[],
): { subject?: string; body: string; notApplied: string[] } {
  let text = base;
  const notApplied: string[] = [];
  for (const c of changes) {
    const next = changeOne(text, c);
    if (next) text = next;
    else notApplied.push(c);
  }
  return { ...text, notApplied };
}

/** The same shape as the approved sample; the line about the sample's own person is left out, this person's put in. */
async function sampleWords(
  person: Person,
  how: BatchWriter & { example: NonNullable<BatchWriter['example']> },
): Promise<{ subject?: string; body: string } | undefined> {
  const from = how.example.personId ? await db.people.get(how.example.personId) : undefined;
  if (!from) return undefined;
  let body = how.example.body;
  if (how.example.note) {
    const line = sentence(how.example.note);
    body = body.replace(` ${line}`, '').replace(line, '');
  }
  if (how.note) {
    const [hi, me, ...rest] = body.split('\n\n');
    body = me ? [hi, `${me} ${sentence(how.note)}`, ...rest].join('\n\n') : `${body} ${sentence(how.note)}`;
  }
  return {
    subject: how.example.subject && followSample(how.example.subject, from, person),
    body: followSample(body, from, person),
  };
}

/**
 * The draft the app just wrote in this browser, made an outreach message: a full LinkedIn message instead of a note,
 * what the student said to the group and about the person, the approved sample's shape. A plain coffee chat keeps the
 * app's own words. Never one of a sales goal's messages.
 */
export async function writeHere(
  user: User,
  person: Person,
  draft: OutboundMessage,
  how: BatchWriter,
): Promise<OutboundMessage> {
  const goal = draft.goalId ? await db.userGoals.get(draft.goalId) : undefined;
  const sales = goal?.kind === 'sales';
  const first = FIRST_KINDS.includes(draft.kind);
  const full = draft.channel === 'linkedin' && !!how.asMessage && !(await messageableOnLinkedIn(person));
  const own = first && (full || sales || !!(how.register || how.brief || how.note || how.example));
  if (!own && !sales) return draft;
  const words = !own
    ? undefined
    : how.example
      ? ((await sampleWords(person, { ...how, example: how.example })) ??
        (await freshWords(user, person, how)))
      : // the sample has the changes in it already; a message with none to follow gets them here
        changeHere(await freshWords(user, person, how), how.changes ?? []);
  // a note that goes with the request keeps the app's own 200 characters
  const note = draft.channel === 'linkedin' && !how.asMessage && !(await messageableOnLinkedIn(person));
  await db.outbound.update(draft.id, {
    ...(sales ? { goalId: undefined } : {}),
    ...(words && !note
      ? {
          bodyDraft: words.body,
          bodyFinal: undefined,
          ...(draft.channel === 'gmail' ? { subject: words.subject ?? draft.subject } : {}),
          generatedBy: 'template' as const,
          claims: undefined,
          needsInput: undefined,
        }
      : {}),
  });
  // the whole message is the draft itself now: nothing else waits for after they accept
  if (full) await saveFollowUp(person.id, '', draft.id).catch(() => undefined);
  return (await db.outbound.get(draft.id))!;
}

/** A message with no writer: the shared one filled in, or an empty one for the student to write. */
export async function addRowDraft(
  user: User,
  person: Person,
  channel: 'gmail' | 'linkedin',
  kind: MessageKind,
  words: { subject?: string; body: string },
): Promise<OutboundMessage> {
  const chat = (await addToPipeline(user, person.id, { channel, reason: 'outreach:written' }))?.chat;
  const d: OutboundMessage = {
    id: newId('out'),
    userId: user.id,
    personId: person.id,
    ...(chat ? { chatId: chat.id } : {}),
    channel,
    kind,
    toEmail: mailAddress(person),
    toLinkedinUrl: person.linkedinUrl,
    ...(channel === 'gmail' && words.subject ? { subject: words.subject } : {}),
    bodyDraft: words.body,
    status: 'draft',
    generatedBy: 'template',
    createdAt: new Date().toISOString(),
  };
  await db.outbound.add(d);
  return d;
}
