/**
 * Shared contract for the chat-first home. Three parts are built against this file: the tool registry (what the
 * assistant can do), the agent loop (how it talks to Claude and the no-key router), and the UI (how results render).
 * Keep this file small and stable; add to it, do not rename.
 */
import type { User } from '@orbit/core';
import type { z } from 'zod/v4';
import type { Sent } from '../engine/feedbackShots';

/** read: never changes data. write: local bookkeeping, runs at once, idempotent. risky: needs an explicit Approve. */
export type ToolKind = 'read' | 'write' | 'risky';

/** How the UI renders a result; the model reads `summary` plus a compact projection of `data`. */
export type ResultKind =
  | 'text'
  | 'person'
  | 'people'
  /** a network search's result (plan 32): rows with a band and the evidence behind each, counts, what limited it */
  | 'people_table'
  /** /email and /linkedin (plan 47): data `OutreachData`, the card from the people found to the replies */
  | 'outreach'
  | 'draft'
  | 'drafts'
  | 'pipeline'
  | 'routes'
  /** routes to several people at once: data `{ people: <a routes card's data each> }` */
  | 'routes_many'
  | 'brief'
  | 'suggestion'
  | 'note'
  | 'facts'
  | 'company'
  | 'settings'
  /** one setting and the way straight to it: data `{ id, label, section, what, now?, href }` (settingsMap.ts) */
  | 'setting'
  | 'import'
  | 'prep'
  /** a plan from a job posting (plan 23 §4.1): data `{ planId }`, drawn live from the stored plan */
  | 'plan'
  /** roles that fit (plan 44): data `{ query, matches: RoleMatch[], coverage?, stretch? }`, the Roles table in a card */
  | 'roles'
  /** tap-to-answer pills under a message: data `{ options: { label: string; message: string }[] }` */
  | 'choices'
  /** an inline setup widget (connect Google, import LinkedIn, add a Claude key, upload a resume): data `{ what: SetupWhat }` */
  | 'setup'
  /** a titled list of rows (goals, a score's reasons, research, search results, replies, memories): data
   * `{ title, items: { text, sub?, chip?, href?, links?: { label, url }[] }[] }` */
  | 'list'
  /** conversations in the people-card look (the inbox, the replies): data `{ title, sub?, rows: MessageRow[] }` */
  | 'messages'
  /** the last messages with one person, in order, their own words, with Reply: data `ThreadData` (ThreadCard.tsx) */
  | 'thread'
  /** one short question when a name in the ask fits several things (plan 37): data `ClarifyData` */
  | 'clarify'
  | 'needs_confirmation'
  | 'error';

export interface ResultEnvelope<D = unknown> {
  kind: ResultKind;
  /** full object for the UI; the model gets `toModel(data)` when the tool defines it */
  data: D;
  /** one or two plain sentences: what happened or what was found (no em dashes, no exclamation marks) */
  summary: string;
  /** in-app route for "Open in app" ("/people/p12", "/map?reach=1&to=p12", "/inbox?draft=out_1") */
  href?: string;
  /** the UI opens `href` in the side panel by itself (the assistant just made or found the thing the student asked for) */
  autoOpen?: boolean;
  /** only on needs_confirmation: the single-use token the Approve button presents */
  confirmationId?: string;
  /** on needs_confirmation: the assistant had further planned steps after this action */
  continues?: boolean;
}

/** Which setup widget a `setup` envelope asks for. */
export type SetupWhat = 'google' | 'linkedin' | 'claude_key' | 'resume';

/** One tap-to-answer option: `label` is the pill, `message` is sent as the student's turn when tapped. */
export interface ChoiceOption {
  label: string;
  message: string;
}

/** What a clarify result asks about. */
export type ClarifyAbout = 'company' | 'person' | 'draft';

/**
 * A question back (plan 37 §3.1): the ask named something that fits several things, so nothing ran. Each option is a
 * tap; the tap sends `pickMessage(...)` as the student's next turn and the original ask runs with the choice.
 */
export interface ClarifyData {
  about: ClarifyAbout;
  /** the words in the ask that fit several things ("Triumph") */
  term: string;
  /** the question in one line ("Which Triumph?") */
  question: string;
  options: { id: string; label: string; sub?: string }[];
}

/** A pick the student made in this conversation: `term` (normalised) means this one from now on (plan 37 R5). */
export interface Resolution {
  about: ClarifyAbout;
  term: string;
  id: string;
  label: string;
  organizationId?: string;
}

/** Third-party text (emails, notes, LinkedIn fields) is wrapped before it reaches the model. */
export type Wrap = (label: string, text: string) => string;

export interface ToolContext {
  user: User;
  now: Date;
  conversationId: string;
  /** per-conversation nonce used by `wrap` so content cannot forge the delimiters */
  nonce: string;
  wrap: Wrap;
  /** idempotency key: the model's tool_use id, or the confirmation id on Approve */
  toolUseId?: string;
  /** confirmation token presented by the UI on Approve (risky tools) */
  confirmation?: string;
  /** on Approve of send_draft: the text as edited in the card */
  edited?: { body: string; subject?: string };
  signal?: AbortSignal;
  /** 'llm' when called by the model, 'router' from the no-key router, 'ui' from a chip or an Approve click */
  caller: 'llm' | 'router' | 'ui';
  /** a button on a card the student tapped (plan 37 §4): their own clear choice, like their typed words */
  tapped?: boolean;
  /** the student's own latest message, as they typed it: what they asked for, before the model restated it */
  said?: string;
  /** that message came with pictures, which only the model has read */
  pictures?: boolean;
}

/**
 * A card button that acts in place (plan 37 §4): the tool runs at once, the button shows `done`, and nothing is added
 * to the thread.
 */
export interface StepRun {
  tool: string;
  input: Record<string, unknown>;
  /** the button's words once it ran ("Added to targets") */
  done: string;
  /**
   * Where the result goes: `panel` opens it in the side panel beside the chat (a draft to edit and send, the routes
   * to someone), so the tap adds nothing to the thread. Without it the button only says it is done.
   */
  show?: 'panel';
  /** who the run is about, by name, so the panel can name each one while the tool works (never part of the id) */
  names?: string[];
}

/**
 * The action row a tapped card button records: one per card, button and input (other rows picked on the same card are
 * another tap), so a reload shows it done.
 */
export function tapActionId(toolUseId: string, step: { label: string; run: StepRun }): string {
  const slug = step.label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  let h = 0;
  for (const ch of JSON.stringify(step.run.input)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `tap_${toolUseId}_${slug}_${(h >>> 0).toString(36)}`;
}

export interface ToolSpec<I extends z.ZodObject = z.ZodObject, D = unknown> {
  /** verb_noun, snake_case, unique */
  name: string;
  kind: ToolKind;
  /** when to call it, not only what it does */
  description: string;
  /** zod v4 object; every field has .describe(); fixed sets are enums; only truly required fields are required */
  input: I;
  /** capability ids from capabilities.ts this tool satisfies (the coverage test checks every id has a tool) */
  capabilities: string[];
  execute: (input: z.infer<I>, ctx: ToolContext) => Promise<ResultEnvelope<D>>;
  /** compact projection of `data` for the model; default: the whole data */
  toModel?: (data: D) => unknown;
  /**
   * risky tools only: the student's own words, read exactly by the no-key router ("Add to People: Dana Lee [rec x]",
   * "add Priya Shah, priya@evercore.com"), are the choice, so a router call runs at once. A call from the model still
   * needs Approve: adding someone to the student's People is never a side effect of the model's turn.
   */
  runsOnStudentWords?: boolean;
  /** risky tools: the sentence the Approve card shows (what will happen, and any engine reason it is blocked) */
  summarizeIntent?: (
    input: z.infer<I>,
    ctx: ToolContext,
  ) => Promise<{
    text: string;
    blockedReason?: string;
    nothingToDo?: boolean;
    /** the approval read as a short list under the sentence (sends by day), instead of one long sentence */
    lines?: string[];
    /** the Approve button's words when "Approve" says less ("Schedule 6") */
    approveLabel?: string;
  }>;
  /** short labels the UI shows while the tool runs ("Looking at your pipeline") */
  progress?: string;
}

/** One capability a user has in Orbit today (ids come from the inventory); the registry must cover all of them. */
export interface Capability {
  id: string;
  area: string;
  title: string;
  kind: ToolKind;
  /** three ways a student would ask for it */
  utterances: string[];
}

// ---- Persistence (Dexie, append-only) -------------------------------------------------------------------

export interface ChatConversation {
  id: string;
  userId: string;
  title: string;
  /** model the conversation was started on; a model change starts a new conversation */
  model: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  /** pinned to the top of Recent in the sidebar, when */
  pinnedAt?: string;
  /** what the student picked when Orbit asked which one they meant (plan 37) */
  resolved?: Resolution[];
}

/** A stored turn. `content` holds the whole API content block array for assistant turns (thinking, tool_use,
 * compaction and fallback blocks included) and the user's blocks for user turns, so the history replays exactly. */
export interface ChatMessage {
  id: string;
  conversationId: string;
  userId: string;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: unknown;
  /**
   * 'decision' = an Approve/Cancel line; 'snapshot' = an appended context block; 'memory' = an appended context block
   * holding only the Remembered line; 'error' = a failed turn note; 'interrupted' = the words of an answer the
   * connection cut short, kept for the thread and never sent back to the model
   */
  meta?: 'decision' | 'snapshot' | 'memory' | 'error' | 'effort' | 'interrupted';
  model?: string;
  /** an effort-only row (plan 37 §5): the level for this reply on, sent as `output_config` with empty content */
  outputConfig?: { effort: 'low' | 'medium' | 'high' };
  /** the effort the reply ran at and why Auto picked it (plan 37 §5.4) */
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    effort?: string;
    effortReason?: string;
  };
  stopReason?: string;
  createdAt: string;
}

/** One tool execution or pending confirmation, keyed by tool_use id or confirmation id (idempotency). */
export interface ChatAction {
  id: string;
  conversationId: string;
  userId: string;
  messageId?: string;
  toolName: string;
  input: unknown;
  status: 'pending' | 'running' | 'done' | 'cancelled' | 'expired' | 'error';
  /** the full envelope for the UI (status done or error) */
  envelope?: ResultEnvelope;
  /** for pending confirmations */
  summary?: string;
  blockedReason?: string;
  expiresAt?: string;
  /** a card button the student tapped (plan 37 §4): the card's tool_use id and the button; `noted` once the model was told */
  origin?: { toolUseId: string; label: string; noted?: boolean };
  /** it came from another of the student's devices: shown here, never approved or run here (engine/ownRows.ts) */
  away?: true;
  createdAt: string;
  updatedAt: string;
}

// ---- Rendering events the loop emits to the UI -----------------------------------------------------------

export type TurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'progress'; text: string }
  | { type: 'tool_start'; toolUseId: string; toolName: string; progress?: string }
  | { type: 'tool_result'; toolUseId: string; envelope: ResultEnvelope }
  /** Claude searched the web (its query, once known) */
  | { type: 'web_search'; id: string; query?: string }
  /** what that search found, or that it failed */
  | { type: 'web_results'; id: string; sources: { title: string; url: string }[]; failed?: boolean }
  | { type: 'done'; stopReason: string; messageId: string }
  | {
      type: 'error';
      message: string;
      kind: 'no_key' | 'cap' | 'refusal' | 'network' | 'aborted' | 'other';
      /** the connection dropped mid-answer: the words that arrived are kept, and the turn can be continued */
      interrupted?: boolean;
    };

// ---- The engine the UI talks to (built by the loop track; faked in UI tests) ----------------------------

export interface ChipSpec {
  id: string;
  label: string;
  /** the tool and input the chip runs directly, without a model call */
  tool: string;
  input: Record<string, unknown>;
  /** the message shown in the thread as the student's turn */
  asUser: string;
  /** a chip that just says something: the home sends this as a normal turn instead of running `tool` */
  message?: string;
}

export interface ChatEngine {
  /** the part that answers is downloaded later (chat/lazyEngine.ts): fetch it now, before it is asked for */
  load?(): Promise<unknown>;
  /** 'llm' when a Claude key is set and the chat feature is on; 'router' otherwise */
  mode(): 'llm' | 'router';
  /** why the mode is 'router', in one plain sentence, with the settings route to fix it */
  modeNote(): { text: string; href?: string; fixKey?: true } | undefined;
  startConversation(opts: { temporary: boolean }): Promise<ChatConversation>;
  listConversations(): Promise<ChatConversation[]>;
  loadConversation(
    id: string,
  ): Promise<{ conversation: ChatConversation; messages: ChatMessage[]; actions: ChatAction[] }>;
  renameConversation(id: string, title: string): Promise<void>;
  archiveConversation(id: string): Promise<void>;
  /** pin a saved conversation to the top of Recent, or unpin it */
  pinConversation(id: string, pinned: boolean): Promise<void>;
  /** one student turn; events stream to the UI; resolves when the turn ends (done or error event already emitted) */
  send(
    conversationId: string,
    text: string,
    onEvent: (e: TurnEvent) => void,
    signal?: AbortSignal,
    /** the screenshots it was sent with */
    sent?: Sent,
  ): Promise<void>;
  /**
   * Pick up the last turn from what is stored, without storing the student's message a second time: after the
   * connection dropped mid-answer, a failure, or Stop. Tools that already ran are in the history with their results
   * and do not run again. Resolves false, with no event emitted, when the stored conversation does not end on a
   * message still waiting for its answer; the caller then sends the text as a new turn.
   */
  resume?(conversationId: string, onEvent: (e: TurnEvent) => void, signal?: AbortSignal): Promise<boolean>;
  chips(): ChipSpec[];
  runChip(conversationId: string, chipId: string, onEvent: (e: TurnEvent) => void): Promise<void>;
  /**
   * A card button that acts in place (plan 37 §4): runs the step's tool as the student's own tap, records it under
   * `tapActionId(origin, label)` and returns the result. Nothing is added to the thread.
   */
  runStep(
    conversationId: string,
    origin: string,
    step: { label: string; run: StepRun },
  ): Promise<ResultEnvelope>;
  /**
   * Approve a pending confirmation; for send_draft pass the edited text from the card. `draftId` sends one of the
   * drafts a done card holds (several drafts at once, a draft written inside a routes card): the same send_draft
   * confirmation and approval as a draft card's own Send.
   */
  approve(
    actionId: string,
    edited?: { body: string; subject?: string },
    opts?: { draftId?: string },
  ): Promise<ResultEnvelope>;
  cancel(actionId: string): Promise<void>;
  /** attachments from the "+" menu: the engine routes by kind */
  attach(
    conversationId: string,
    file: File,
    kind: 'note' | 'resume' | 'linkedin' | 'email',
    onEvent: (e: TurnEvent) => void,
  ): Promise<void>;
}
