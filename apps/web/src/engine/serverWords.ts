/**
 * An account's drafts are written on Orbit's server, from the whole conversation and the way the student writes to that
 * person (plan 53 §4.9). The cards and drafts this browser prepares keep Orbit's template as a placeholder; the words
 * are asked for when a draft is opened, so nothing is paid for a draft nobody reads. They come in behind the page
 * (engine/draftLater.ts): the first key the student presses keeps the words they have.
 */
import {
  type DraftContext,
  type DraftWords,
  fmtWindow,
  noteIn,
  type OutboundMessage,
  type Person,
  type Suggestion,
  settleIntroAsk,
  tzAbbr,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { callDraftStream } from '../integrations/draftStream';
import { type ApiFailure, isServerUser } from '../integrations/orbitApi';
import type { DraftInputs } from './brief';
import { type ConversationItem, conversationWith } from './conversation';
import { isBeingWritten, type DraftWords as NewWords, writeLater } from './draftLater';
import { liveValue } from './instant';
import { serverIdOf } from './serverSync';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The server says these instead of words when a card Orbit started should wait. */
const HELD: Record<string, NonNullable<NonNullable<OutboundMessage['plan']>['held']>> = {
  draft_hold: 'hold',
  draft_skip: 'skip',
  draft_ask_student: 'ask_student',
};

/** Whether the server can write to this person for this student: an account, and a person it can know. */
export function serverCanWrite(user: Pick<User, 'id'>, personId: string): boolean {
  return isServerUser(user.id) && !!serverIdOf(personId);
}

/** The words are still the template a loop left there, and nobody has touched them. */
export function awaitsWords(d: OutboundMessage): boolean {
  return d.placeholder === true && d.status === 'draft' && d.bodyFinal === undefined;
}

/**
 * When the writer that fits the person, the conversation so far and the student's own voice went live, with the rule
 * that a draft never leaves a blank to fill (plan 53). Words Orbit wrote before then are older than all of that.
 */
export const DRAFTING_SINCE = '2026-12-27T08:07:24.000Z';

/**
 * Words Orbit wrote before the new drafting, on a draft nobody has touched: not edited, approved, timed, starred or
 * sent. Where it cannot be told whether the student made the words theirs, the draft is left alone.
 */
export function holdsOldWords(d: OutboundMessage): boolean {
  if (d.status !== 'draft' || d.bodyFinal !== undefined || d.placeholder === true) return false;
  if (d.approvedAt || d.queuedAt || d.sendAt || d.afterAccept || d.autopilot || d.starredAt) return false;
  const written = Date.parse(d.draftedAt ?? d.createdAt);
  return Number.isFinite(written) && written < Date.parse(DRAFTING_SINCE);
}

/** Old drafts asked for in this page load: each is asked for once, so one that fails keeps its words in peace. */
const askedForOld = new Set<string>();
export const forgetOldDraftsForTests = (): void => askedForOld.clear();

/** The person's group has its own words for this draft (engine/funnels.ts): never the writer's to change. */
async function groupsWords(user: User, d: OutboundMessage): Promise<boolean> {
  if (d.channel !== 'gmail') return false;
  const person = await db.people.get(d.personId);
  if (!person) return true;
  const chat = d.chatId ? await db.chats.get(d.chatId) : undefined;
  const { funnelWordsForDraft } = await import('./funnels');
  return !!(await funnelWordsForDraft(user, person, d.kind, chat));
}

/** Drafts the server could not write just now, by id: the template stays, and the editor says that it is one. */
export const wordsFailed = liveValue<ReadonlySet<string>>(new Set());
const setFailed = (id: string, failed: boolean) =>
  wordsFailed.set((was) => {
    if (was.has(id) === failed) return was;
    const next = new Set(was);
    if (failed) next.add(id);
    else next.delete(id);
    return next;
  });

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** What only the card knows and the message may say, in plain lines. The server has the rest. */
export function cardFacts(ctx: DraftContext, inputs: DraftInputs = {}, s?: Suggestion): string {
  const tz = ctx.user.timezone;
  const at = (iso: string) => `${fmtWindow({ startIso: iso }, tz)} ${tzAbbr(tz, new Date(iso))}`;
  const day = (iso: string) => iso.slice(0, 10);
  const lines: (string | false | undefined)[] = [
    s?.reasonText && `why Orbit suggested it: ${s.reasonText}`,
    inputs.connection && `the student on why them: ${inputs.connection}`,
    (inputs.update ?? ctx.update) && `the student's own news, to share: ${inputs.update ?? ctx.update}`,
    (inputs.news ?? ctx.news) && `what to congratulate them on: ${inputs.news ?? ctx.news}`,
    inputs.answer && `the student's answer to what they asked, in the student's words: ${inputs.answer}`,
    (inputs.takeaway ?? ctx.takeaway) &&
      `what stayed with the student from the conversation: ${inputs.takeaway ?? ctx.takeaway}`,
    inputs.role && `the role the student wants a referral for: ${inputs.role}`,
    inputs.posting && `the posting: ${inputs.posting}`,
    ctx.target &&
      `the introduction is to: ${ctx.target.name}${ctx.target.title ? `, ${ctx.target.title}` : ''}${ctx.target.org ? ` at ${ctx.target.org}` : ''}${ctx.target.offered ? ' (they offered this introduction)' : ''}`,
    ctx.target?.whyLine && `why that person: ${ctx.target.whyLine}`,
    !!ctx.proposedWindows?.length &&
      `times the student is free, to offer: ${ctx.proposedWindows
        .slice(0, 4)
        .map((w) => `${fmtWindow(w, tz)} ${tzAbbr(tz, new Date(w.startIso))}`)
        .join('; ')}`,
    ctx.missedProposal &&
      `the time they proposed (${ctx.missedProposal.raw}) ${ctx.missedProposal.reason === 'passed' ? 'has passed' : 'does not work: the student is busy then'}`,
    ctx.chat?.meetingAt && `they spoke on ${day(ctx.chat.meetingAt)}`,
    ctx.chat?.upcomingAt && `a call with them is booked for ${at(ctx.chat.upcomingAt)}`,
    ctx.chat?.awayUntil && `they are away until ${ctx.chat.awayUntil}`,
    ctx.chat?.referrerName &&
      `${ctx.chat.referrerName} ${ctx.chat.introducedAt ? 'introduced the two of them by email' : 'pointed the student to them'}`,
    ctx.newAffiliation &&
      `their new role: ${[ctx.newAffiliation.title, ctx.newAffiliation.org].filter(Boolean).join(' at ')}`,
    ctx.applicationLine,
    ctx.targetCompany?.roleLabel &&
      `the student ${ctx.targetCompany.applied ? 'applied' : 'is applying'} for ${ctx.targetCompany.roleLabel} at ${ctx.targetCompany.name}`,
    ctx.reengage && `they said "${ctx.reengage.said}" on ${day(ctx.reengage.at)}`,
    ctx.reportBack &&
      `what came of the introduction to ${ctx.reportBack.targetName}: ${{ spoke: 'they spoke', no_reply: 'no answer yet', declined: 'they said no' }[ctx.reportBack.outcome]}`,
    ...(ctx.promises ?? []).slice(0, 2).map((p) => `the student said they would: ${p}`),
    ...[...ctx.facts]
      .filter((f) => !f.deletedAt)
      .sort((a, b) => (b.occurredAt ?? b.createdAt).localeCompare(a.occurredAt ?? a.createdAt))
      .slice(0, 6)
      .map((f) => `known about them: ${clip(f.text.replace(/\s+/g, ' '), 200)}`),
  ];
  return clip([...new Set(lines.filter((l): l is string => !!l))].join('\n'), 2500);
}

/** The newest lines the server may not have yet: what was sent from here and has not come back from the mailbox. */
function onlyHere(items: ConversationItem[]) {
  return items
    .filter((i) => i.text.trim() && !UUID.test(i.id) && !serverIdOf(i.id))
    .slice(-12)
    .map((i) => ({ id: i.id, at: i.at, out: i.out, channel: i.channel, text: clip(i.text, 1000) }));
}

/**
 * When they last wrote to the student, on any channel, after the draft's words were written; undefined when nothing
 * new came in. What the student wrote since does not make a draft old.
 */
export async function wroteSince(
  draft: Pick<OutboundMessage, 'userId' | 'personId' | 'createdAt' | 'draftedAt'>,
): Promise<string | undefined> {
  const since = draft.draftedAt ?? draft.createdAt;
  const theirs = (await conversationWith(draft.userId, draft.personId)).filter(
    (i) => !i.out && Date.parse(i.at) > Date.parse(since),
  );
  return theirs.at(-1)?.at;
}

/** The channel the two of them last wrote to each other on, when they have both been at it lately. */
export async function talksOn(userId: string, personId: string): Promise<'gmail' | 'linkedin' | undefined> {
  const items = await conversationWith(userId, personId);
  const last = items.at(-1);
  if (!last || !items.some((i) => !i.out)) return undefined;
  return last.channel === 'linkedin' ? 'linkedin' : last.channel === 'gmail' ? 'gmail' : undefined;
}

export interface AskWords {
  /** Orbit's own card, not a message the student asked for: it may be told to wait */
  orbitStarted?: boolean;
  inputs?: DraftInputs;
  /** what to change in the draft as it stands, in the student's words */
  changes?: string[];
  /** messages of theirs to leave out of this one */
  leaveOut?: string[];
}

/** Asks the server for a draft's words. Nothing is saved: the caller puts them on the draft. */
export async function askServer(
  user: User,
  draft: OutboundMessage,
  person: Person,
  o: AskWords = {},
  onText: (text: string) => void = () => undefined,
  /** the student took the draft over while this was getting ready: nothing is asked */
  stopped: () => boolean = () => false,
): Promise<{ ok: true; words: DraftWords } | ApiFailure | undefined> {
  const { buildDraftContext } = await import('./brief');
  const [s, chat, items] = await Promise.all([
    draft.suggestionId ? db.suggestions.get(draft.suggestionId) : undefined,
    draft.chatId ? db.chats.get(draft.chatId) : undefined,
    conversationWith(user.id, person.id),
  ]);
  const channel = draft.channel === 'linkedin' ? 'linkedin' : 'gmail';
  const ctx = await buildDraftContext(user, person, draft.kind, channel, s, o.inputs, chat);
  const facts = cardFacts(ctx, o.inputs, s);
  const answering = [s?.payload.inReplyTo, draft.kind === 'reply' ? newestInbound(items, channel) : undefined]
    .map((id) => (typeof id === 'string' ? serverIdOf(id) : undefined))
    .find(Boolean);
  const target = typeof s?.payload.targetPersonId === 'string' ? s.payload.targetPersonId : undefined;
  const note = draft.kind === 'intro_request' ? noteIn(draft.bodyDraft) : undefined;
  const here = onlyHere(items);
  const goal = serverIdOf(draft.goalId ?? chat?.goalId);
  if (stopped()) return undefined;
  const r = await callDraftStream(
    '/drafts/words',
    {
      personId: serverIdOf(person.id)!,
      kind: draft.kind,
      channel,
      ...(goal ? { goalId: goal } : {}),
      ...(draft.kind === 'reply' && answering ? { replyToMessageId: answering } : {}),
      ...(serverIdOf(target) ? { targetPersonId: serverIdOf(target) } : {}),
      ...(facts ? { facts } : {}),
      ...(note ? { forwardNote: note } : {}),
      ...(o.orbitStarted ? { orbitStarted: true } : {}),
      ...(here.length ? { conversation: here } : {}),
      ...(o.leaveOut?.length ? { leaveOut: o.leaveOut } : {}),
      ...(o.changes?.length ? { changes: o.changes, current: draft.bodyFinal ?? draft.bodyDraft } : {}),
    },
    (d) => onText(d.body),
  );
  return r.ok ? { ok: true, words: r.value.draft } : r;
}

const newestInbound = (items: ConversationItem[], channel: string) =>
  items.filter((i) => !i.out && i.channel === channel).at(-1)?.id;

/** The parts of a saved draft the server's words decide. */
export async function rowFor(draft: OutboundMessage, person: Person, w: DraftWords): Promise<NewWords> {
  const { orbitWords } = await import('./connectionNote');
  const channel = draft.channel === 'linkedin' ? 'linkedin' : 'gmail';
  const { body } = await orbitWords(w.body, { channel, error: draft.error }, person, draft.kind);
  // a note to someone waiting on an answer is that answer: by email it goes in the thread they wrote in
  const where =
    w.kind === 'reply' && channel === 'gmail' && !draft.externalThreadId
      ? await threadTheyWroteIn(draft)
      : undefined;
  const threaded = where?.externalThreadId ?? draft.externalThreadId;
  return {
    // an ask that points to a note with none under it loses the pointer (core drafts/introAsk.ts)
    bodyDraft: draft.kind === 'intro_request' ? settleIntroAsk(body) : body,
    ...(where ?? {}),
    subject: channel === 'linkedin' || threaded ? draft.subject : (w.subject ?? draft.subject),
    generatedBy: w.generatedBy,
    placeholder: false,
    briefVersion: w.briefVersion,
    draftedAt: new Date().toISOString(),
    plan:
      w.reason || w.note || w.stage
        ? {
            ...(w.reason ? { reason: w.reason } : {}),
            ...(w.note ? { note: w.note } : {}),
            ...(w.stage ? { stage: w.stage, move: w.move, basis: w.basis } : {}),
          }
        : undefined,
    claims: undefined,
    opening: undefined,
    needsInput: undefined,
    holdUntil: undefined,
  };
}

async function threadTheyWroteIn(
  draft: Pick<OutboundMessage, 'userId' | 'personId'>,
): Promise<Pick<OutboundMessage, 'externalThreadId' | 'inReplyToMessageId'> | undefined> {
  const last = (await conversationWith(draft.userId, draft.personId))
    .filter((i) => !i.out && i.channel === 'gmail' && i.externalThreadId)
    .at(-1);
  if (!last) return undefined;
  const m = await db.messages.get(last.id);
  return { externalThreadId: last.externalThreadId, inReplyToMessageId: m?.headers?.['message-id'] };
}

/**
 * Has a saved draft written by the server behind the page. `after`: something to wait for first (their profile being
 * read). `again`: the student pressed for it, so it takes the place of what is being written and of their own edits.
 * False when the server cannot write it, or already is.
 */
export function writeOnServer(
  user: User,
  draft: OutboundMessage,
  o: AskWords & {
    after?: Promise<unknown>;
    again?: boolean;
    /** the draft already has real words: one the server cannot write is not called a template */
    quiet?: boolean;
  } = {},
): boolean {
  if (!serverCanWrite(user, draft.personId) || draft.status !== 'draft') return false;
  if (!o.again && isBeingWritten(draft.id)) return false;
  setFailed(draft.id, false);
  writeLater(
    draft,
    async (onText, stopped) => {
      await o.after?.catch(() => undefined);
      const person = await db.people.get(draft.personId);
      if (!person || stopped()) return undefined;
      const r = await askServer(user, draft, person, o, onText, stopped).catch(() => undefined);
      if (stopped()) return undefined;
      if (r?.ok) {
        const row = await rowFor(draft, person, r.words);
        const { withKeptResume } = await import('./files');
        const withFile = await withKeptResume(user.id, { ...draft, ...row } as OutboundMessage);
        return withFile.attachments === draft.attachments
          ? row
          : { ...row, attachments: withFile.attachments };
      }
      const held = r?.code ? HELD[r.code] : undefined;
      if (held)
        return {
          bodyDraft: draft.bodyDraft,
          plan: { held, reason: r!.message.replace(/\.$/, '') },
          draftedAt: new Date().toISOString(),
        };
      if (!o.quiet) setFailed(draft.id, true);
      return undefined;
    },
    undefined,
    { edited: o.again },
  );
  return true;
}

/**
 * The student opened a draft: its words are written now when a loop left the template there, written once more when
 * they are from before the new drafting and nobody touched them, and written again when they wrote since and it is
 * Orbit's own card nobody touched. A draft the student changed is never rewritten by itself, and one they asked for
 * is not rewritten because of a new message; the editor says that they wrote.
 */
export async function wordsWhenOpened(user: User, draft: OutboundMessage): Promise<boolean> {
  if (draft.status !== 'draft' || draft.bodyFinal !== undefined) return false;
  if (!serverCanWrite(user, draft.personId)) return false;
  const orbitStarted = !!draft.suggestionId;
  if (awaitsWords(draft)) return writeOnServer(user, draft, { orbitStarted });
  // one at a time, as each is opened, never the whole list: if it cannot be written, the old words stay and still send
  if (holdsOldWords(draft) && !askedForOld.has(draft.id) && !(await groupsWords(user, draft))) {
    askedForOld.add(draft.id);
    return writeOnServer(user, draft, { orbitStarted, quiet: true });
  }
  if (!orbitStarted || !draft.briefVersion || !(await wroteSince(draft))) return false;
  return writeOnServer(user, draft, { orbitStarted, again: true });
}
