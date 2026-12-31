/**
 * What the chat learns after a turn (plan 16 §10.6, §1.6; plan 17 §G). Every pass runs once the reply is done and
 * never holds up or fails the chat: none is awaited by the turn, and any failure is dropped.
 *
 * In this browser (no Orbit account): engine/memoryLearn.ts reads the student's last message (Claude when it is
 * reachable, Orbit's own rules otherwise), keeps what they said about themselves in local memory, and says so in one
 * short line under the reply. Recruiting targets they stated (roles, industries, places, companies) and profile
 * fields are not written from a sentence said in passing: the chat asks first, "Want me to add these to your goals?
 * Product Manager, Stripe, New York.", with Yes and Not now, the same way account mode offers a goal. A yes adds
 * them and says what was added; anything else drops the offer.
 *
 * In account mode, on the server:
 *
 * - Memory: a turn whose message is at least 20 characters and states something (not only a question or a request)
 *   sends the last two student turns and the replies after them to /memory/extract, which keeps what is worth
 *   remembering (the chat recalls it when asked).
 * - Goals: a turn whose message mentions plans (the §1.6 keywords) and also states something (the memory test above:
 *   a plain question about jobs is not a plan) sends the last six turns to /goals/infer, at most once per
 *   conversation every ten minutes (plan 35 A4: PLAN_WORDS alone matched most turns of a recruiting app). The
 *   first proposal that is not already a goal is offered under the reply: "Want me to track this as a goal?" with
 *   tap-to-answer choices (the offer_choices widget). The offer is shown live and not stored, so the history the
 *   model replays is left exactly as it was; instead the proposal goes into the next turn's snapshot, and on "yes"
 *   the model calls set_goal with its kind, targets and the student's words as evidence. The no-key router reads the
 *   Yes choice ("Track a goal: <title>") as set_goal too. An offer lasts for the next turn of its conversation only.
 *
 * One question at a time (Anish, Dec 31 2026): a reply that already asks something, or already has options to tap, is
 * never given a second question here. The offer is held instead: it goes under the next reply that asks nothing, or
 * the model asks it itself, as that reply's only question.
 */
import type { ChatTurn, ProposedGoal, User } from '@orbit/core';
import { extractStatements, mayHoldFacts, newId } from '@orbit/core';
import { activeGoals, GOAL_KIND_LABELS, inferGoalsFromChat } from '../../engine/goals';
import { extractFromChat } from '../../engine/memory';
import {
  applyLearned,
  learnedNote,
  learnFromTurn,
  type PendingLearned,
  pendingWords,
} from '../../engine/memoryLearn';
import { isServerUser } from '../../integrations/orbitApi';
import type { ChatMessage, TurnEvent } from '../types';
import { isOrbitNote, isOrbitText } from './orbitNote';
import { kindFrom } from './routerNetwork';
import type { ChatStore } from './store';

/** A message shorter than this holds nothing worth remembering ("thanks", "yes please"). */
export const MEMORY_MIN_CHARS = 20;
/** §1.6: the words that say a student is talking about plans. */
export const PLAN_WORDS =
  /\b(?:rais(?:e|es|ed|ing)|hir(?:e|es|ed|ing)|looking for|apply(?:ing)?|applied|internships?|jobs?|customers?|co-?founders?|collaborat\w*|mentors?|community)\b/i;
export const MAX_TURNS = 6;
export const MAX_CHARS = 8000;
const TURN_CHARS = 2000;
/** an offer nobody answered is dropped after this long */
const OFFER_TTL_MS = 30 * 60_000;
/** One /goals/infer per conversation in this long (plan 35 A4). */
export const GOAL_INFER_EVERY_MS = 10 * 60_000;
const lastInfer = new Map<string, number>();

/**
 * Whether this turn may ask the server for goals: it talks about plans and states something, and the conversation
 * has not asked in the last ten minutes. Taking the slot records it.
 */
export function takeGoalInfer(conversationId: string, text: string, now = Date.now()): boolean {
  if (!mentionsPlans(text) || !worthRemembering(text)) return false;
  const at = lastInfer.get(conversationId);
  if (at !== undefined && now - at < GOAL_INFER_EVERY_MS) return false;
  lastInfer.set(conversationId, now);
  return true;
}

export function mentionsPlans(text: string): boolean {
  return PLAN_WORDS.test(text);
}

/**
 * Worth a memory read on the server (§10.6, "a turn in which the user stated something"): long enough, and either a
 * first-person statement that is not only a question or a request to Orbit, or a statement Orbit's own rules read
 * ("don't contact Maya Chen"). A question like "who should I email about PM roles today?" costs no model call.
 */
export function worthRemembering(text: string): boolean {
  const t = text.trim();
  if (t.length < MEMORY_MIN_CHARS) return false;
  return mayHoldFacts(t) || extractStatements(t).memories.length > 0;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) =>
      b && typeof b === 'object' && (b as { type?: string }).type === 'text'
        ? (b as { text: string }).text
        : '',
    )
    .filter((t) => t && !isOrbitText(t))
    .join('\n');
}

/**
 * The conversation as text turns, oldest first: what the student wrote and what Orbit answered. Tool results,
 * snapshots, decisions and error notes are left out; the replies of one tool loop become one turn.
 */
export function textTurns(messages: ChatMessage[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const m of [...messages].sort((a, b) => a.seq - b.seq)) {
    if (m.meta || (m.role !== 'user' && m.role !== 'assistant') || isOrbitNote(m)) continue;
    const text = textOf(m.content).trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role && m.role === 'assistant') last.text = `${last.text}\n${text}`;
    else out.push({ role: m.role, text });
  }
  return out;
}

/** The last `users` student turns with the replies after each: at most 6 turns and 8,000 characters in all. */
export function lastTurns(turns: ChatTurn[], users: number): ChatTurn[] {
  const starts = turns.flatMap((t, i) => (t.role === 'user' ? [i] : []));
  if (!starts.length) return [];
  const from = starts[Math.max(0, starts.length - users)]!;
  const picked = turns
    .slice(from)
    .slice(-MAX_TURNS)
    .map((t) => ({
      role: t.role,
      text: t.text.length > TURN_CHARS ? `${t.text.slice(0, TURN_CHARS - 1)}…` : t.text,
    }));
  while (picked.length > 1 && picked.reduce((n, t) => n + t.text.length, 0) > MAX_CHARS) picked.shift();
  return picked;
}

// ---- goal offers ---------------------------------------------------------------------------------------------------

interface GoalOffer {
  conversationId: string;
  /** the last stored message when it was offered: a later one means the student has answered (or moved on) */
  seq: number;
  at: number;
  goal: ProposedGoal;
  /** not asked yet: the reply it belonged under was already asking something */
  held?: true;
}

const offers = new Map<string, GoalOffer>();

/** The goal the chat just offered to track, while the student's next turn can still answer it. */
export function offeredGoal(userId: string, now = Date.now()): ProposedGoal | undefined {
  const o = openOffer(userId, now);
  return o?.held ? undefined : o?.goal;
}

function openOffer(userId: string, now = Date.now()): GoalOffer | undefined {
  const o = offers.get(userId);
  if (o && now - o.at > OFFER_TTL_MS) {
    offers.delete(userId);
    return undefined;
  }
  return o;
}

/** Someone else's question, or an example of one, is not Orbit asking: quoted words do not count. */
const QUOTED = /"[^"\n]*"|\u201c[^\u201d\n]*\u201d|`[^`\n]*`|^\s*>.*$/gm;

/** How many questions a reply puts to the student. */
export function questionsIn(text: string): number {
  return (text.replace(QUOTED, ' ').match(/\?+(?=[\s*_)\]]|$)/g) ?? []).length;
}

/** The model's own words for the goal question. */
const ASKS_TO_TRACK = /\btrack (?:this|that|it)\b[^?]*\?/i;

/** Whether the newest reply already waits on the student: it asks something, or shows options or a setup card. */
export function waitsOnStudent(messages: ChatMessage[]): boolean {
  const rows = [...messages].sort((a, b) => a.seq - b.seq);
  let from = rows.length;
  while (from > 0) {
    const m = rows[from - 1]!;
    if (m.role === 'user' && !m.meta && textOf(m.content).trim()) break;
    from--;
  }
  return rows.slice(from).some((m) => {
    if (m.role !== 'assistant') return false;
    if (questionsIn(textOf(m.content)) > 0) return true;
    return (
      Array.isArray(m.content) &&
      m.content.some((b) => {
        const t = b as { type?: string; name?: string };
        return t?.type === 'tool_use' && (t.name === 'offer_choices' || t.name === 'show_setup');
      })
    );
  });
}

/** The snapshot's line for an open offer, so a "yes" becomes set_goal with what was proposed. */
export function offeredGoalLine(userId: string): string | undefined {
  const o = openOffer(userId);
  if (!o) return undefined;
  const g = o.goal;
  const targets = Object.fromEntries(Object.entries(g.targets).filter(([, v]) => v.length));
  const goal = {
    kind: g.kind,
    title: g.title,
    ...(Object.keys(targets).length ? { targets } : {}),
    ...(Object.keys(g.criteria).length ? { criteria: g.criteria } : {}),
    ...(g.successMetric ? { successMetric: g.successMetric } : {}),
    ...(g.dueAt ? { dueAt: g.dueAt } : {}),
  };
  if (o.held)
    return `Goal to offer, not asked yet: ${JSON.stringify(goal)}. When a reply of yours has no other question, ask "Want me to track this as a goal?" as its only one, with yes and not now as the options; on yes, call set_goal with it and evidence ${JSON.stringify(g.quote)}. Never beside another question.`;
  return `Goal offered under your last reply ("Want me to track this as a goal?"): ${JSON.stringify(goal)}. If the student says yes, call set_goal with it and evidence ${JSON.stringify(g.quote)}; otherwise drop it.`;
}

/** Tests only. */
export function resetGoalOffersForTests(): void {
  offers.clear();
  lastInfer.clear();
  learnedOffers.clear();
  heldLearned.clear();
}

// ---- in this browser: what a turn would add to the goals and the profile, offered first -----------------------------

interface LearnedOffer {
  conversationId: string;
  at: number;
  pending: PendingLearned;
  /** the Yes choice's message: the student's next turn, when they tap it */
  yes: string;
}

const learnedOffers = new Map<string, LearnedOffer>();
/** By conversation: what a turn would add, kept until a reply that asks nothing else. */
const heldLearned = new Map<string, { at: number; pending: PendingLearned }>();

/** The question, and the Yes choice, for what a turn would add. */
export function learnedOfferText(p: PendingLearned): { question: string; yesLabel: string; yes: string } {
  const w = pendingWords(p);
  if (p.recruiting) {
    const also = w.profile ? ` I can fill in your profile's ${w.profile} too.` : '';
    return {
      question: w.targets
        ? `Want me to add these to your goals? ${w.targets}.${also}`
        : `Want me to add what you said to your goals?${also}`,
      yesLabel: 'Yes, add them',
      yes: 'Yes, add those to my goals.',
    };
  }
  return {
    question: `Want me to fill in your profile's ${w.profile} from what you said?`,
    yesLabel: 'Yes, fill it in',
    yes: 'Yes, fill in my profile.',
  };
}

/**
 * The student's next message after an offer: the Yes choice hands back what was held (to be written now); anything
 * else, in that conversation, drops the offer. An offer nobody answered is dropped after half an hour.
 */
export function takeLearnedOffer(
  userId: string,
  conversationId: string,
  text: string,
  now = Date.now(),
): PendingLearned | undefined {
  const o = learnedOffers.get(userId);
  if (!o) return undefined;
  if (now - o.at > OFFER_TTL_MS) {
    learnedOffers.delete(userId);
    return undefined;
  }
  if (o.conversationId !== conversationId) return undefined;
  learnedOffers.delete(userId);
  return text.trim() === o.yes ? o.pending : undefined;
}

/** A yes to the offer: write it, and say what was added in one line. */
export async function acceptLearnedOffer(user: Pick<User, 'id'>, pending: PendingLearned): Promise<string> {
  const applied = await applyLearned(user, pending);
  return learnedNote(applied) ?? 'Those are in your goals already.';
}

/** The Yes choice: words the no-key router reads as set_goal, with the kind when the title does not say it. */
export function trackMessage(g: ProposedGoal): string {
  const title = g.title.replace(/\s+/g, ' ').trim();
  return `Track a goal: ${title}${kindFrom(title) === g.kind ? '' : ` (${g.kind})`}`.slice(0, 280);
}

// ---- after a turn --------------------------------------------------------------------------------------------------

export interface AfterTurn {
  user: Pick<User, 'id'>;
  conversationId: string;
  store: ChatStore;
  /** the finished turn's event sink: the goal offer is shown under its reply */
  onEvent: (e: TurnEvent) => void;
}

const lastSeq = (messages: ChatMessage[]) => messages.reduce((n, m) => Math.max(n, m.seq), 0);

/** Run the memory and goal passes for the turn that just finished. Resolves when both are done; never rejects. */
export async function learnAfterTurn(o: AfterTurn): Promise<void> {
  try {
    if (o.store.isTemporary(o.conversationId)) return;
    if (!isServerUser(o.user.id)) return await learnHere(o);
    const messages = await o.store.messages(o.conversationId);
    const seq = lastSeq(messages);
    // an offer from an earlier turn of this chat has had its answer
    const open = openOffer(o.user.id);
    const waits = waitsOnStudent(messages);
    if (open?.held && open.conversationId === o.conversationId) {
      if (ASKS_TO_TRACK.test(lastReply(messages))) {
        // the model asked it as this reply's one question: the next message answers it
        offers.set(o.user.id, { ...open, held: undefined, seq });
      } else if (!waits) {
        const have = await activeGoals(o.user.id);
        if (have.some((g) => sameTitle(g.title, open.goal.title))) offers.delete(o.user.id);
        else if (lastSeq(await o.store.messages(o.conversationId)) === seq) askGoal(o, open.goal, seq);
      }
    } else if (open && !open.held && (open.conversationId !== o.conversationId || open.seq < seq))
      offers.delete(o.user.id);
    const turns = textTurns(messages);
    const last = [...turns].reverse().find((t) => t.role === 'user');
    if (!last) return;
    await Promise.all([
      worthRemembering(last.text)
        ? extractFromChat(o.user, lastTurns(turns, 2)).catch(() => undefined)
        : undefined,
      takeGoalInfer(o.conversationId, last.text)
        ? offerGoal(o, lastTurns(turns, MAX_TURNS), seq, waits).catch(() => undefined)
        : undefined,
    ]);
  } catch {
    // learning is a bonus: the chat goes on without it
  }
}

/** A message shorter than this holds no statement Orbit's rules read ("ok", "thanks"). */
export const LOCAL_MIN_CHARS = 8;

/** This browser: learn from the student's last message and say in one line what was kept. */
async function learnHere(o: AfterTurn): Promise<void> {
  const messages = await o.store.messages(o.conversationId);
  const seq = lastSeq(messages);
  const turns = textTurns(messages);
  const last = [...turns].reverse().find((t) => t.role === 'user');
  if (!last || last.text.trim().length < LOCAL_MIN_CHARS) return;
  // the student's own message, not a tool result or a decision note
  const userSeq = [...messages]
    .sort((a, b) => b.seq - a.seq)
    .find((m) => m.role === 'user' && !m.meta && textOf(m.content).trim())?.seq;
  // goals and profile fields are held (`hold`): the student is asked before either changes
  const learned = await learnFromTurn(o.user, lastTurns(turns, 2), {
    sourceTurn: userSeq !== undefined ? { conversationId: o.conversationId, seq: userSeq } : undefined,
    hold: true,
  });
  const note = learnedNote(learned);
  // the student has already said something else: the line belongs to a reply they have moved past
  if (lastSeq(await o.store.messages(o.conversationId)) !== seq) return;
  if (note) o.onEvent({ type: 'text', delta: `\n\n${note}` });
  const kept = heldLearned.get(o.conversationId);
  const pending =
    learned.pending ?? (kept && Date.now() - kept.at <= OFFER_TTL_MS ? kept.pending : undefined);
  heldLearned.delete(o.conversationId);
  if (!pending) return;
  // the reply already asks something: this waits for one that does not
  if (waitsOnStudent(messages)) {
    heldLearned.set(o.conversationId, {
      at: learned.pending ? Date.now() : (kept?.at ?? Date.now()),
      pending,
    });
    return;
  }
  const offer = learnedOfferText(pending);
  learnedOffers.set(o.user.id, {
    conversationId: o.conversationId,
    at: Date.now(),
    pending,
    yes: offer.yes,
  });
  const toolUseId = newId('run');
  o.onEvent({ type: 'text', delta: `\n\n${offer.question}` });
  o.onEvent({ type: 'tool_start', toolUseId, toolName: 'offer_choices' });
  o.onEvent({
    type: 'tool_result',
    toolUseId,
    envelope: {
      kind: 'choices',
      data: {
        options: [
          { label: offer.yesLabel, message: offer.yes },
          { label: 'Not now', message: 'Not now, thanks.' },
        ],
      },
      summary: 'Asked whether to add what the student said to their goals.',
    },
  });
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What Orbit said last, all of it. */
const lastReply = (messages: ChatMessage[]) => {
  const last = textTurns(messages).at(-1);
  return last?.role === 'assistant' ? last.text : '';
};

async function offerGoal(o: AfterTurn, turns: ChatTurn[], seq: number, waits: boolean): Promise<void> {
  const proposals = await inferGoalsFromChat(o.user, turns);
  if (!proposals.length) return;
  const have = await activeGoals(o.user.id);
  const goal = proposals.find((g) => !g.isUpdateOf && !have.some((h) => sameTitle(h.title, g.title)));
  if (!goal) return;
  // this reply already asks something, or the student has gone on: it is asked later, on its own
  if (waits || lastSeq(await o.store.messages(o.conversationId)) !== seq) {
    // the model asked it in the reply itself: the next message is the answer
    const asked = waits && ASKS_TO_TRACK.test(turns.at(-1)?.text ?? '');
    offers.set(o.user.id, {
      conversationId: o.conversationId,
      seq,
      at: Date.now(),
      goal,
      ...(asked ? {} : { held: true as const }),
    });
    return;
  }
  askGoal(o, goal, seq);
}

function askGoal(o: AfterTurn, goal: ProposedGoal, seq: number): void {
  offers.set(o.user.id, { conversationId: o.conversationId, seq, at: Date.now(), goal });
  const toolUseId = newId('run');
  o.onEvent({
    type: 'text',
    delta: `\n\nWant me to track this as a goal? ${GOAL_KIND_LABELS[goal.kind]}: ${goal.title}.`,
  });
  o.onEvent({ type: 'tool_start', toolUseId, toolName: 'offer_choices' });
  o.onEvent({
    type: 'tool_result',
    toolUseId,
    envelope: {
      kind: 'choices',
      data: {
        options: [
          { label: 'Yes, track it', message: trackMessage(goal) },
          { label: 'Not now', message: 'Not now, thanks.' },
        ],
      },
      summary: 'Asked whether to track a goal.',
    },
  });
}
