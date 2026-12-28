/**
 * The chat thread as the UI sees it: the current conversation, its turns, and whether a turn is running. It lives
 * outside React so the thread survives moving to another page and back, and a running turn keeps streaming while
 * the student looks at Today. A turn belongs to its conversation, not to the screen: opening another chat or a new
 * one leaves it running, and coming back shows it where it is. Only Stop ends it. The engine stays the source of
 * truth: opening a conversation loads it from there.
 */

import { useRef, useSyncExternalStore } from 'react';
import { type Sent, sentIn, sentOn } from '../../engine/feedbackShots';
import { track } from '../../lib/analytics';
import { withoutButtonTalk } from '../agent/buttonTalk';
import { isOrbitNote, isOrbitText } from '../agent/orbitNote';
import { SETUP_CHIPS } from '../agent/setupChips';
import { webSources } from '../agent/webSearch';
import type {
  ChatAction,
  ChatConversation,
  ChatEngine,
  ChatMessage,
  ResultEnvelope,
  StepRun,
  TurnEvent,
} from '../types';

export interface TextBlock {
  type: 'text';
  text: string;
}
export interface ProgressBlock {
  type: 'progress';
  text: string;
}
export interface ToolBlock {
  type: 'tool';
  toolUseId: string;
  toolName: string;
  progress?: string;
  envelope?: ResultEnvelope;
  status: 'running' | 'done' | 'pending' | 'approved' | 'cancelled';
  /** what Approve produced, shown in place of the confirmation */
  outcome?: ResultEnvelope;
}
/** Claude searched the web: what for, and what it found (the sources the answer leans on) */
export interface WebBlock {
  type: 'web';
  id: string;
  query?: string;
  sources: { title: string; url: string }[];
  status: 'searching' | 'done' | 'failed';
}
export type Block = TextBlock | ProgressBlock | ToolBlock | WebBlock;
export type ErrorKind = Extract<TurnEvent, { type: 'error' }>['kind'];

export interface UserTurn {
  id: string;
  role: 'user';
  text: string;
  at: string;
  /** the screenshots it was sent with */
  sent?: Sent;
}
export interface AssistantTurn {
  id: string;
  role: 'assistant';
  blocks: Block[];
  status: 'streaming' | 'done' | 'error' | 'stopped';
  error?: { message: string; kind: ErrorKind };
  /**
   * The connection dropped while this answer was on its way: the words that arrived are kept (its last text), and
   * Continue picks the turn up from the student's stored message.
   */
  interrupted?: boolean;
  at: string;
}
export interface LineTurn {
  id: string;
  role: 'decision' | 'note';
  text: string;
  at: string;
}
export type Turn = UserTurn | AssistantTurn | LineTurn;

export interface ThreadState {
  conversation?: ChatConversation;
  temporary: boolean;
  turns: Turn[];
  running: boolean;
  /** bumps when the history list may have changed (a turn ended, a rename, an archive) */
  historyVersion: number;
}

let state: ThreadState = { temporary: false, turns: [], running: false, historyVersion: 0 };
const listeners = new Set<() => void>();
/** a turn still running, by conversation: its own copy of the turns, so it keeps going while another chat is open */
interface LiveTurn {
  conversation: ChatConversation;
  turns: Turn[];
  controller: AbortController;
}
const live = new Map<string, LiveTurn>();
/** the conversation each running assistant turn belongs to */
const turnHome = new Map<string, string>();
let seq = 0;
const id = () => `t_${++seq}_${Date.now().toString(36)}`;

/** The shortest time between two draws of an answer that is being written: about one frame. */
const FRAME_MS = 16;
let toldAt = 0;
let telling: (() => void) | undefined;
function tell() {
  telling?.();
  telling = undefined;
  toldAt = performance.now();
  for (const fn of listeners) fn();
}
/**
 * Tell the page about a few more words of an answer. Words can arrive many times in one frame and the page can only
 * show the last of them, so what arrives within a frame of the last draw is shown together at the next one. The store
 * itself always holds every word already.
 */
function tellSoon() {
  if (telling) return;
  if (performance.now() - toldAt >= FRAME_MS) {
    tell();
    return;
  }
  // a tab in the background gets no frames: the timer shows the words there
  const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(tell) : 0;
  const timer = setTimeout(tell, 100);
  telling = () => {
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

function set(
  patch: Partial<ThreadState> | ((s: ThreadState) => Partial<ThreadState>),
  opts: { words?: boolean } = {},
) {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  // a change to the open chat's turns (an approval, a cancel) reaches its running copy too
  const l = state.conversation ? live.get(state.conversation.id) : undefined;
  if (l && next.turns) l.turns = state.turns;
  if (opts.words) tellSoon();
  else tell();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function useThread(): ThreadState {
  return useSyncExternalStore(subscribe, () => state);
}
/**
 * A few things about the thread, drawn again only when one of them changes. Everything outside the thread itself (the
 * sidebar, the home, the message box) reads it this way, so an answer being written draws only the answer.
 */
export function useThreadPart<T extends object>(pick: (s: ThreadState) => T): T {
  const last = useRef<T | undefined>(undefined);
  return useSyncExternalStore(subscribe, () => {
    const next = pick(state);
    const was = last.current;
    if (was && (Object.keys(next) as (keyof T)[]).every((k) => Object.is(was[k], next[k]))) return was;
    last.current = next;
    return next;
  });
}
export function getThread(): ThreadState {
  return state;
}
/** The open chat's id (none for a new one), re-read only when it changes: a chat's tokens do not wake the reader. */
export function useConversationId(): string | undefined {
  return useSyncExternalStore(subscribe, () => state.conversation?.id);
}
/** tests only */
export function resetThread() {
  for (const l of live.values()) l.controller.abort();
  live.clear();
  turnHome.clear();
  set({ conversation: undefined, temporary: false, turns: [], running: false });
}

/** tests only */
export function setTurnsForTests(turns: Turn[]) {
  set({ turns });
}

/** tests only: which chat is open, without an engine */
export function setConversationForTests(id: string | undefined) {
  set({ conversation: id ? ({ id } as ChatConversation) : undefined });
}

/** Whether a turn is still running in this conversation (the sidebar can mark it). */
export function isRunning(conversationId: string | undefined): boolean {
  return !!conversationId && live.has(conversationId);
}

/** Whether any chat is working out an answer right now: what else the page does can wait for it. */
export function anyTurnRunning(): boolean {
  return live.size > 0;
}

const autoOpenListeners = new Set<(href: string) => void>();
/** Called with the in-app route when a live tool result asks to be shown in the side panel (never for stored history). */
export function subscribeAutoOpen(l: (href: string) => void): () => void {
  autoOpenListeners.add(l);
  return () => autoOpenListeners.delete(l);
}

/** A result that opens its page beside the chat by itself. Never a draft: its card in the thread is where it is
 * read, edited and sent, so nothing opens beside it. */
function opensPanel(env: ResultEnvelope): boolean {
  return !!env.autoOpen && !!env.href && env.kind !== 'draft';
}

/** what a finished answer was about: the pages its cards point at, whether it drew any card at all, and whether it
 * opened a page beside the chat itself */
export interface TurnTopic {
  hrefs: string[];
  cards: number;
  opened: boolean;
}
const turnDoneListeners = new Set<(topic: TurnTopic) => void>();
/** Called when an answer in the chat on screen finishes (the side panel drops a page the assistant opened that the
 * answer has moved on from). */
export function subscribeTurnDone(l: (topic: TurnTopic) => void): () => void {
  turnDoneListeners.add(l);
  return () => turnDoneListeners.delete(l);
}
function turnTopic(turnId: string): TurnTopic | undefined {
  const home = turnHome.get(turnId);
  if (home && state.conversation?.id !== home) return undefined;
  const turns = (home ? live.get(home)?.turns : undefined) ?? state.turns;
  const t = turns.find((x) => x.id === turnId && x.role === 'assistant') as AssistantTurn | undefined;
  if (!t) return undefined;
  const envs = t.blocks.flatMap((b) => (b.type === 'tool' && b.envelope ? [b.envelope] : []));
  return {
    hrefs: envs.flatMap((e) => (e.href ? [e.href] : [])),
    cards: envs.length,
    opened: envs.some(opensPanel),
  };
}

function updateTurn(turnId: string, fn: (t: AssistantTurn) => AssistantTurn, opts?: { words?: boolean }) {
  const map = (turns: Turn[]) => turns.map((t) => (t.id === turnId && t.role === 'assistant' ? fn(t) : t));
  const home = turnHome.get(turnId);
  const l = home ? live.get(home) : undefined;
  if (l) l.turns = map(l.turns);
  // the screen shows it only while its conversation is the open one
  if (!home || state.conversation?.id === home) set((s) => ({ turns: l ? l.turns : map(s.turns) }), opts);
}

/** Folds one engine event into the assistant turn it belongs to. Exported for the tests. */
export function applyEvent(turnId: string, e: TurnEvent) {
  switch (e.type) {
    case 'text':
      updateTurn(
        turnId,
        (t) => {
          const last = t.blocks[t.blocks.length - 1];
          const blocks =
            last?.type === 'text'
              ? [...t.blocks.slice(0, -1), { type: 'text' as const, text: last.text + e.delta }]
              : [...t.blocks, { type: 'text' as const, text: e.delta }];
          return { ...t, blocks };
        },
        { words: true },
      );
      break;
    case 'progress':
      updateTurn(turnId, (t) => ({ ...t, blocks: [...t.blocks, { type: 'progress', text: e.text }] }));
      break;
    case 'tool_start':
      updateTurn(turnId, (t) => ({
        ...t,
        blocks: [
          ...t.blocks,
          {
            type: 'tool',
            toolUseId: e.toolUseId,
            toolName: e.toolName,
            progress: e.progress,
            status: 'running',
          },
        ],
      }));
      break;
    case 'tool_result': {
      // a side panel opens only for the chat on screen, never for one running in the background
      const home = turnHome.get(turnId);
      if (opensPanel(e.envelope) && e.envelope.href && (!home || state.conversation?.id === home))
        for (const l of autoOpenListeners) l(e.envelope.href);
      updateTurn(turnId, (t) => ({
        ...t,
        blocks: t.blocks.map((b) =>
          b.type === 'tool' && b.toolUseId === e.toolUseId
            ? {
                ...b,
                envelope: e.envelope,
                status: e.envelope.kind === 'needs_confirmation' ? 'pending' : 'done',
              }
            : b,
        ),
      }));
      break;
    }
    case 'web_search':
      updateTurn(turnId, (t) =>
        t.blocks.some((b) => b.type === 'web' && b.id === e.id)
          ? {
              ...t,
              blocks: t.blocks.map((b) => (b.type === 'web' && b.id === e.id ? { ...b, query: e.query } : b)),
            }
          : {
              ...t,
              blocks: [
                ...t.blocks,
                { type: 'web', id: e.id, query: e.query, sources: [], status: 'searching' },
              ],
            },
      );
      break;
    case 'web_results':
      updateTurn(turnId, (t) => {
        const status = e.failed ? ('failed' as const) : ('done' as const);
        const found = t.blocks.some((b) => b.type === 'web' && b.id === e.id);
        return {
          ...t,
          blocks: found
            ? t.blocks.map((b) =>
                b.type === 'web' && b.id === e.id ? { ...b, sources: e.sources, status } : b,
              )
            : [...t.blocks, { type: 'web', id: e.id, sources: e.sources, status }],
        };
      });
      break;
    case 'done': {
      const topic = turnTopic(turnId);
      updateTurn(turnId, (t) => ({ ...t, status: 'done' }));
      if (topic) for (const l of turnDoneListeners) l(topic);
      break;
    }
    case 'error':
      updateTurn(turnId, (t) =>
        e.kind === 'aborted'
          ? { ...t, status: 'stopped' }
          : {
              ...t,
              status: 'error',
              error: { message: e.message, kind: e.kind },
              ...(e.interrupted ? { interrupted: true } : {}),
            },
      );
      break;
  }
}

/**
 * Rebuilds turns from what the engine stored (whole content block arrays, plus the actions by tool_use id). One answer
 * is often several stored assistant messages (a card, then the reply chips, then the words after a tool result or a
 * nudge): they read as the one turn they were live, so a conversation opened later reads the way it did then, with no
 * empty turn and no row of buttons between its parts.
 *
 * A turn that failed and was picked up again (Continue, Retry) reads as the one answer it became: the half answer the
 * connection cut and the failure's note go, and what came after joins what came before. `resuming` draws the last
 * turn that way before its answer exists, for the moment it is being picked up.
 */
export function hydrate(
  messages: ChatMessage[],
  actions: ChatAction[],
  opts: { resuming?: boolean } = {},
): Turn[] {
  const byId = new Map(actions.map((a) => [a.id, a]));
  const byMessage = new Map<string, ChatAction[]>();
  for (const a of actions)
    if (a.messageId) byMessage.set(a.messageId, [...(byMessage.get(a.messageId) ?? []), a]);
  const turns: Turn[] = [];
  // the answer being built: assistant messages join it until the student says something or a line is drawn
  let open: AssistantTurn | undefined;
  // an answer the connection cut short: its turn, and where in the turn the half answer starts
  let cut: { turn: AssistantTurn; from: number } | undefined;
  // a turn that failed: its note, and the answer it was part of
  let failed: { note: LineTurn; before?: AssistantTurn } | undefined;
  /** The failed turn went on (or is about to): the half answer and the note go, the rest joins what came before. */
  const pickedUp = () => {
    if (cut) {
      cut.turn.blocks.splice(cut.from);
      cut.turn.interrupted = undefined;
      cut.turn.status = 'done';
      open = cut.turn;
      cut = undefined;
    }
    if (failed) {
      const i = turns.indexOf(failed.note);
      if (i >= 0) turns.splice(i, 1);
      open = failed.before;
      failed = undefined;
    }
  };
  for (const m of [...messages].sort((a, b) => a.seq - b.seq)) {
    if (m.meta === 'snapshot' || m.meta === 'memory') continue;
    // the note of a turn the connection cut: the quiet line under its words says it, with the way on
    if (m.meta === 'error' && cut && cut.turn === open) continue;
    if (m.meta === 'decision' || m.meta === 'error') {
      const line: LineTurn = {
        id: m.id,
        role: m.meta === 'decision' ? 'decision' : 'note',
        text: textOf(m.content),
        at: m.createdAt,
      };
      cut = undefined;
      failed = m.meta === 'error' ? { note: line, before: open } : undefined;
      open = undefined;
      turns.push(line);
      continue;
    }
    // Orbit's own note to the model (the nudge for words after a turn of cards alone): not the student's, so no
    // bubble, and the answer it asked for goes on in the same turn, as it read live
    if (isOrbitNote(m)) continue;
    if (m.role === 'user') {
      // the agent's own user-role rows (tool results, a follow-up it asked itself for) have no words of the
      // student's: nothing to draw, not an empty bubble, and the answer goes on
      const text = textOf(m.content).trim();
      if (text) {
        open = undefined;
        cut = undefined;
        failed = undefined;
        const sent = sentIn(m.content) ?? sentOn(m.id);
        turns.push({ id: m.id, role: 'user', text, at: m.createdAt, ...(sent ? { sent } : {}) });
      }
      continue;
    }
    if (m.role !== 'assistant') continue;
    if (m.meta === 'interrupted') {
      const text = withoutButtonTalk(textOf(m.content));
      if (!text.trim()) continue;
      // a second cut of the same turn: only the latest half answer is shown
      if (cut && cut.turn === open) cut.turn.blocks.splice(cut.from);
      else if (failed) pickedUp();
      if (!open) {
        open = { id: m.id, role: 'assistant', blocks: [], status: 'error', at: m.createdAt };
        turns.push(open);
      }
      cut = { turn: open, from: open.blocks.length };
      open.blocks.push({ type: 'text', text });
      open.status = 'error';
      open.interrupted = true;
      continue;
    }
    // the turn went on after it failed: it reads as the one answer it became
    if (cut || failed) pickedUp();
    const blocks: Block[] = [];
    for (const raw of Array.isArray(m.content) ? m.content : [m.content]) {
      const b = raw as {
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: { query?: unknown };
        tool_use_id?: string;
        content?: unknown;
      };
      // a sentence about the buttons was never shown live, and is not shown when the chat is opened again
      if (b?.type === 'text' && b.text) {
        const text = withoutButtonTalk(b.text);
        if (text.trim()) blocks.push({ type: 'text', text });
      }
      // Claude's web search, as it read live: the query, then the sources it found
      else if (b?.type === 'server_tool_use' && b.name === 'web_search' && b.id)
        blocks.push({
          type: 'web',
          id: b.id,
          query: typeof b.input?.query === 'string' ? b.input.query : undefined,
          sources: [],
          status: 'searching',
        });
      else if (b?.type === 'web_search_tool_result' && b.tool_use_id) {
        const web = [...(open?.blocks ?? []), ...blocks].find(
          (x): x is WebBlock => x.type === 'web' && x.id === b.tool_use_id,
        );
        const sources = webSources(b.content);
        const status = Array.isArray(b.content) ? ('done' as const) : ('failed' as const);
        if (web) Object.assign(web, { sources, status });
        else blocks.push({ type: 'web', id: b.tool_use_id, sources, status });
      } else if (b?.type === 'tool_use' && b.id) {
        const a = byId.get(b.id);
        blocks.push({
          type: 'tool',
          toolUseId: b.id,
          toolName: b.name ?? a?.toolName ?? 'tool',
          envelope: a?.envelope,
          status:
            a?.status === 'pending'
              ? 'pending'
              : a?.status === 'cancelled'
                ? 'cancelled'
                : a?.envelope?.kind === 'needs_confirmation' && a?.status === 'done'
                  ? 'approved'
                  : 'done',
        });
      }
    }
    // a turn the no-key router ran (a chip, a command): its row holds the words, its card is the action recorded under
    // the row, so a reopened chat shows the card as it read live, the lead without the summary the card says
    const routed = (byMessage.get(m.id) ?? []).filter(
      (a) => a.envelope && !a.origin && !blocks.some((b) => b.type === 'tool' && b.toolUseId === a.id),
    );
    for (const a of routed) {
      const env = a.envelope!;
      const last = blocks.at(-1);
      if (last?.type === 'text' && env.summary && last.text.endsWith(env.summary)) {
        const lead = last.text.slice(0, -env.summary.length).trim();
        if (lead) last.text = lead;
        else blocks.pop();
      }
      blocks.push({
        type: 'tool',
        toolUseId: a.id,
        toolName: a.toolName,
        envelope: env,
        status:
          a.status === 'pending'
            ? 'pending'
            : a.status === 'cancelled'
              ? 'cancelled'
              : env.kind === 'needs_confirmation' && a.status === 'done'
                ? 'approved'
                : 'done',
      });
    }
    const stopped = m.stopReason === 'aborted';
    if (open) {
      open.blocks.push(...blocks);
      if (stopped) open.status = 'stopped';
      continue;
    }
    // a message with nothing to draw (only the model's thinking) starts no turn of its own
    if (!blocks.length && !stopped) continue;
    open = { id: m.id, role: 'assistant', blocks, status: stopped ? 'stopped' : 'done', at: m.createdAt };
    turns.push(open);
  }
  // the last turn is being picked up right now: drawn as it will read once its answer comes
  if (opts.resuming) pickedUp();
  return turns;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return (
      content
        .map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : ''))
        // Orbit's note after the student's words (what they tapped in cards) is for the model, not their bubble
        .filter((t) => !isOrbitText(t))
        .join('')
    );
  return '';
}

/** The actions the page and the shell call. They take the engine from wherever the caller got it. */
export function threadActions(engine: ChatEngine) {
  async function ensureConversation(): Promise<ChatConversation> {
    if (state.conversation) return state.conversation;
    const c = await engine.startConversation({ temporary: state.temporary });
    set({ conversation: c });
    return c;
  }
  async function turn(
    userText: string,
    go: (conversationId: string, onEvent: (e: TurnEvent) => void, signal: AbortSignal) => Promise<void>,
    /**
     * a stored turn picked up again: the thread as stored, with no new bubble for the student, and the answer goes
     * on in the turn it belongs to (the last one, when that is an assistant turn)
     */
    from?: Turn[],
    sent?: Sent,
  ) {
    if (state.conversation ? live.has(state.conversation.id) : state.running) return;
    const mine: Turn = {
      id: id(),
      role: 'user',
      text: userText,
      at: new Date().toISOString(),
      ...(sent ? { sent } : {}),
    };
    // a new chat has no conversation yet: the student's own words show on the press, while it is being made
    const before = state;
    if (!before.conversation && !from) set({ running: true, turns: [...before.turns, mine] });
    const c = await ensureConversation().catch((e) => {
      set({ running: before.running, turns: before.turns });
      throw e;
    });
    if (live.has(c.id)) return;
    if (!from) track('chat_asked');
    const controller = new AbortController();
    const last = from?.at(-1);
    const assistant: AssistantTurn =
      last?.role === 'assistant'
        ? { ...last, status: 'streaming', error: undefined, interrupted: undefined }
        : { id: id(), role: 'assistant', blocks: [], status: 'streaming', at: new Date().toISOString() };
    const turns: Turn[] = from
      ? [...(last?.role === 'assistant' ? from.slice(0, -1) : from), assistant]
      : [...before.turns, mine, assistant];
    live.set(c.id, { conversation: c, turns, controller });
    turnHome.set(assistant.id, c.id);
    set({ running: true, turns });
    // a new chat is in Recent from its first word, named by then: a student who leaves during the first answer can
    // see it is still working and go back to it
    let listed = false;
    try {
      await go(
        c.id,
        (e) => {
          if (!listed) {
            listed = true;
            set((s) => ({ historyVersion: s.historyVersion + 1 }));
          }
          applyEvent(assistant.id, e);
        },
        controller.signal,
      );
    } catch (err) {
      applyEvent(assistant.id, {
        type: 'error',
        kind: 'other',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      const l = live.get(c.id);
      live.delete(c.id);
      turnHome.delete(assistant.id);
      const finish = (ts: Turn[]) =>
        ts.map((t) =>
          t.id === assistant.id && t.role === 'assistant' && t.status === 'streaming'
            ? { ...t, status: 'done' as const }
            : t,
        );
      set((s) =>
        s.conversation?.id === c.id
          ? { running: false, historyVersion: s.historyVersion + 1, turns: finish(l?.turns ?? s.turns) }
          : { historyVersion: s.historyVersion + 1 },
      );
    }
  }
  /** Shows a conversation: its running turn as it is now when one is going, else what the engine stored. */
  function show(conversation: ChatConversation | undefined, turns: Turn[], temporary: boolean) {
    const l = conversation ? live.get(conversation.id) : undefined;
    set({ conversation, turns: l ? l.turns : turns, running: !!l, temporary });
  }
  return {
    newChat() {
      // a turn still running in the chat being left keeps going; it is there when the student opens it again
      show(undefined, [], state.temporary);
    },
    /**
     * A temporary chat is its own conversation: switching starts fresh either way. What was on screen is returned, so
     * the page can say so and offer to go back (the chat is still in this tab's memory).
     */
    setTemporary(on: boolean): { conversation?: ChatConversation; turns: Turn[]; temporary: boolean } {
      const was = { conversation: state.conversation, turns: state.turns, temporary: state.temporary };
      show(undefined, [], on);
      return was;
    },
    /** Puts back what `setTemporary` replaced. */
    goBack(was: { conversation?: ChatConversation; turns: Turn[]; temporary: boolean }) {
      show(was.conversation, was.turns, was.temporary);
    },
    send: (text: string, sent?: Sent) =>
      turn(text, (cid, on, signal) => engine.send(cid, text, on, signal, sent), undefined, sent),
    /** a card button that acts in place (plan 37 §4): no turn, nothing added to the thread */
    async runStep(origin: string, step: { label: string; run: StepRun }): Promise<ResultEnvelope> {
      // the card is in the conversation on screen
      const conversation = await ensureConversation();
      return engine.runStep(conversation.id, origin, step);
    },
    runChip(chipId: string) {
      const chip = [...engine.chips(), ...SETUP_CHIPS].find((c) => c.id === chipId);
      return turn(chip?.asUser ?? chipId, (cid, on) => engine.runChip(cid, chipId, on));
    },
    /** the home's Connect buttons: post the LinkedIn or Gmail setup widget into the thread */
    connect(what: 'linkedin' | 'google') {
      return this.runChip(what === 'linkedin' ? 'connect-linkedin' : 'connect-gmail');
    },
    /** `said`: what the student typed in the "+" box, shown as their message in place of a file name */
    attach(file: File, kind: 'note' | 'resume' | 'linkedin' | 'email', said?: string) {
      const label = {
        note: 'a note',
        resume: 'my resume',
        linkedin: 'my LinkedIn connections',
        email: 'an email',
      }[kind];
      return turn(said ?? `Attached ${label}: ${file.name}`, (cid, on) => engine.attach(cid, file, kind, on));
    },
    stop() {
      if (state.conversation) live.get(state.conversation.id)?.controller.abort();
    },
    /**
     * Runs the student's message before this assistant turn again. A turn that did not finish (the connection
     * dropped, a failure, Stop) and is still the last thing in the chat is picked up from what is stored: their
     * message is not stored or shown a second time, and tools that already ran do not run again. Anything else (an
     * answer that finished) asks again as a new message.
     */
    async retry(turnId: string) {
      const before = state.turns;
      const i = before.findIndex((t) => t.id === turnId);
      const failedTurn = before[i];
      const prev = before
        .slice(0, i)
        .reverse()
        .find((t): t is UserTurn => t.role === 'user');
      if (!prev) return;
      const c = state.conversation;
      // nothing after it but the failure's own note (a chat opened again draws the failure as a line under the turn)
      const after = before.slice(i + 1);
      const unfinished =
        failedTurn?.role === 'assistant' &&
        after.every((t) => t.role === 'note') &&
        (failedTurn.status === 'error' || failedTurn.status === 'stopped' || after.length > 0);
      // an answer that finished and is the newest thing in the chat: asked again in its place, so the question is not
      // shown twice (the engine still stores it again, as a new message)
      if (c && !unfinished && failedTurn?.role === 'assistant' && after.length === 0 && !live.has(c.id))
        return turn(
          prev.text,
          (cid, on, signal) => engine.send(cid, prev.text, on, signal, prev.sent),
          before.slice(0, i),
        );
      if (!c || !unfinished || !engine.resume || live.has(c.id)) return this.send(prev.text, prev.sent);
      let stored: Turn[];
      try {
        const { messages, actions } = await engine.loadConversation(c.id);
        stored = hydrate(messages, actions, { resuming: true });
      } catch {
        return this.send(prev.text, prev.sent);
      }
      let resumed = false;
      await turn(
        prev.text,
        async (cid, on, signal) => {
          resumed = await engine.resume!(cid, on, signal);
        },
        stored,
      );
      if (resumed) return;
      // nothing stored to pick up (the message never reached the store, or the turn ended on an answer): as before
      if (state.conversation?.id === c.id) set({ turns: before });
      return this.send(prev.text, prev.sent);
    },
    async approve(
      toolUseId: string,
      edited?: { body: string; subject?: string },
    ): Promise<string | undefined> {
      const block = findTool(toolUseId);
      if (!block) return 'That card is gone.';
      const actionId = block.envelope?.confirmationId ?? toolUseId;
      const result = await engine.approve(actionId, edited);
      if (result.kind === 'error') return result.summary;
      // these replace or clear this browser's data (the chat included): start the app again where the result points
      const tool = (block.envelope?.data as { toolName?: string } | undefined)?.toolName ?? block.toolName;
      if (RESTARTS.has(tool) && typeof window !== 'undefined') {
        window.location.assign(`${import.meta.env.BASE_URL}${(result.href ?? '/').replace(/^\//, '')}`);
        return undefined;
      }
      set((s) => ({
        historyVersion: s.historyVersion + 1,
        turns: [
          ...s.turns.map((t) =>
            t.role === 'assistant'
              ? {
                  ...t,
                  blocks: t.blocks.map((b) =>
                    b.type === 'tool' && b.toolUseId === toolUseId
                      ? { ...b, status: 'approved' as const, outcome: result }
                      : b,
                  ),
                }
              : t,
          ),
          {
            id: id(),
            role: 'decision',
            text: `Approved: ${block.envelope?.summary ?? result.summary}`,
            at: new Date().toISOString(),
          },
        ],
      }));
      return undefined;
    },
    /**
     * Send one of the drafts a card holds (several drafts at once, or one written inside a routes card): `origin` is
     * the run that wrote it, and the send goes through send_draft's confirmation like a draft card's own Send.
     * Resolves to the reason it did not go, or undefined once it went (or is on its way).
     */
    async sendDraft(
      origin: string,
      draftId: string,
      edited?: { body: string; subject?: string },
    ): Promise<string | undefined> {
      const result = await engine.approve(origin, edited, { draftId });
      if (result.kind === 'error') return result.summary;
      set((s) => ({ historyVersion: s.historyVersion + 1 }));
      return undefined;
    },
    async cancel(toolUseId: string) {
      const block = findTool(toolUseId);
      if (!block) return;
      await engine.cancel(block.envelope?.confirmationId ?? toolUseId);
      set((s) => ({
        turns: [
          ...s.turns.map((t) =>
            t.role === 'assistant'
              ? {
                  ...t,
                  blocks: t.blocks.map((b) =>
                    b.type === 'tool' && b.toolUseId === toolUseId
                      ? { ...b, status: 'cancelled' as const }
                      : b,
                  ),
                }
              : t,
          ),
          {
            id: id(),
            role: 'decision',
            text: `Cancelled: ${block.envelope?.summary ?? block.toolName}`,
            at: new Date().toISOString(),
          },
        ],
      }));
    },
    async open(conversationId: string) {
      if (state.conversation?.id === conversationId && state.running) return;
      const running = live.get(conversationId);
      if (running) return show(running.conversation, running.turns, false);
      const { conversation, messages, actions } = await engine.loadConversation(conversationId);
      show(conversation, hydrate(messages, actions), false);
    },
    /** refreshes the open conversation from the engine (on returning to the page) */
    async refresh() {
      const c = state.conversation;
      if (!c || state.running) return;
      try {
        const { conversation, messages, actions } = await engine.loadConversation(c.id);
        if (state.conversation?.id === c.id && !state.running)
          set({ conversation, turns: hydrate(messages, actions) });
      } catch {
        // the engine forgot it (a temporary chat after a reload): keep what the store has
      }
    },
    async rename(conversationId: string, title: string) {
      await engine.renameConversation(conversationId, title);
      set((s) => ({
        historyVersion: s.historyVersion + 1,
        conversation: s.conversation?.id === conversationId ? { ...s.conversation, title } : s.conversation,
      }));
    },
    async pin(conversationId: string, pinned: boolean) {
      await engine.pinConversation(conversationId, pinned);
      set((s) => ({ historyVersion: s.historyVersion + 1 }));
    },
    async archive(conversationId: string) {
      await engine.archiveConversation(conversationId);
      if (state.conversation?.id === conversationId) this.newChat();
      set((s) => ({ historyVersion: s.historyVersion + 1 }));
    },
  };
}

/** Approving one of these wipes or swaps the local data, so the page reloads on the result's route. */
export const RESTARTS = new Set(['load_demo', 'leave_demo', 'delete_all_data']);

function findTool(toolUseId: string): ToolBlock | undefined {
  for (const t of state.turns)
    if (t.role === 'assistant')
      for (const b of t.blocks) if (b.type === 'tool' && b.toolUseId === toolUseId) return b;
  return undefined;
}
