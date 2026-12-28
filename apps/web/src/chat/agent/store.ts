import type Anthropic from '@anthropic-ai/sdk';
import { newId } from '@orbit/core';
import Dexie from 'dexie';
import { db } from '../../db/schema';
import type { ChatAction, ChatConversation, ChatMessage } from '../types';

/**
 * Append-only persistence for the chat. Messages are stored as whole API content block arrays (thinking, tool_use,
 * tool_result, compaction and fallback blocks included) so the history replays byte for byte: the prompt cache and
 * the preserved-thinking prefix check both depend on that. Rows are never updated or deleted; a correction is a new
 * row. Temporary conversations live in memory only: the same API, nothing in Dexie, gone with the tab.
 */
export type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
export type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;

export interface AppendInput {
  role: ChatMessage['role'];
  content: unknown;
  meta?: ChatMessage['meta'];
  outputConfig?: ChatMessage['outputConfig'];
  model?: string;
  usage?: ChatMessage['usage'];
  stopReason?: string;
}

/** The untrusted-content nonce of a conversation: derived from its random id, so it is stable without a column. */
/** Pinned first (oldest pin first, so a new pin goes under the ones already there), then newest activity first. */
export function byPinThenActivity(
  a: Pick<ChatConversation, 'pinnedAt' | 'updatedAt'>,
  b: Pick<ChatConversation, 'pinnedAt' | 'updatedAt'>,
): number {
  if (a.pinnedAt && b.pinnedAt) return a.pinnedAt.localeCompare(b.pinnedAt);
  if (a.pinnedAt || b.pinnedAt) return a.pinnedAt ? -1 : 1;
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function conversationNonce(conversationId: string): string {
  const body = conversationId.slice(conversationId.indexOf('_') + 1);
  const hex = body.replace(/[^0-9a-f]/gi, '').toLowerCase();
  return (hex + '0'.repeat(16)).slice(0, 16);
}

/**
 * Dexie propagates an open transaction to every promise continuation started inside it. The chat store is called from
 * the SDK tool runner's own promise chain, so a leaked zone would make the next `db.transaction` wait forever. Every
 * Dexie call here runs outside any inherited zone.
 */
function outside<T>(fn: () => Promise<T>): Promise<T> {
  return Dexie.ignoreTransaction(fn);
}

interface TemporaryConversation {
  conversation: ChatConversation;
  messages: ChatMessage[];
  actions: Map<string, ChatAction>;
}

export class ChatStore {
  private temporary = new Map<string, TemporaryConversation>();

  isTemporary(conversationId: string): boolean {
    return this.temporary.has(conversationId);
  }

  async createConversation(opts: {
    userId: string;
    model: string;
    temporary: boolean;
    title?: string;
    now?: Date;
  }): Promise<ChatConversation> {
    const at = (opts.now ?? new Date()).toISOString();
    const conversation: ChatConversation = {
      id: newId('conv'),
      userId: opts.userId,
      title: opts.title ?? 'New chat',
      model: opts.model,
      createdAt: at,
      updatedAt: at,
    };
    if (opts.temporary) {
      this.temporary.set(conversation.id, { conversation, messages: [], actions: new Map() });
    } else {
      await outside(() => db.chatConversations.add(conversation));
    }
    return conversation;
  }

  async getConversation(id: string): Promise<ChatConversation | undefined> {
    return this.temporary.get(id)?.conversation ?? (await outside(() => db.chatConversations.get(id)));
  }

  /**
   * Saved conversations that are not archived: the pinned ones first, in the order they were pinned, then the rest by
   * newest activity. Temporary ones are not listed.
   */
  async listConversations(userId: string): Promise<ChatConversation[]> {
    const rows = await outside(() => db.chatConversations.where('userId').equals(userId).toArray());
    return rows.filter((c) => !c.archivedAt).sort(byPinThenActivity);
  }

  /** Pin a saved conversation to the top of Recent, or unpin it. A temporary chat is never kept, so never pinned. */
  async pinConversation(id: string, pinned: boolean, now = new Date()): Promise<void> {
    if (this.temporary.has(id)) return;
    await outside(() =>
      db.chatConversations.update(id, { pinnedAt: pinned ? now.toISOString() : undefined }),
    );
  }

  async renameConversation(id: string, title: string): Promise<void> {
    const t = this.temporary.get(id);
    const clean = title.trim().slice(0, 120) || 'New chat';
    if (t) {
      t.conversation = { ...t.conversation, title: clean };
      return;
    }
    await outside(() => db.chatConversations.update(id, { title: clean }));
  }

  async archiveConversation(id: string, now = new Date()): Promise<void> {
    const t = this.temporary.get(id);
    if (t) {
      this.temporary.delete(id);
      return;
    }
    await outside(() => db.chatConversations.update(id, { archivedAt: now.toISOString() }));
  }

  /** Append one message with the next sequence number. Never updates or removes an earlier row. */
  async append(conversationId: string, input: AppendInput, now = new Date()): Promise<ChatMessage> {
    const at = now.toISOString();
    const t = this.temporary.get(conversationId);
    if (t) {
      const seq = (t.messages.at(-1)?.seq ?? 0) + 1;
      const row: ChatMessage = {
        id: newId('cm'),
        conversationId,
        userId: t.conversation.userId,
        seq,
        createdAt: at,
        ...input,
      };
      t.messages.push(row);
      t.conversation = { ...t.conversation, updatedAt: at };
      return row;
    }
    return outside(() =>
      db.transaction('rw', db.chatMessages, db.chatConversations, async () => {
        const conv = await db.chatConversations.get(conversationId);
        if (!conv) throw new Error(`unknown conversation ${conversationId}`);
        const last = await db.chatMessages
          .where('[conversationId+seq]')
          .between([conversationId, -Infinity], [conversationId, Infinity])
          .last();
        const row: ChatMessage = {
          id: newId('cm'),
          conversationId,
          userId: conv.userId,
          seq: (last?.seq ?? 0) + 1,
          createdAt: at,
          ...input,
        };
        await db.chatMessages.add(row);
        await db.chatConversations.update(conversationId, { updatedAt: at });
        return row;
      }),
    );
  }

  /** Every stored row of a conversation in order. */
  async messages(conversationId: string): Promise<ChatMessage[]> {
    const t = this.temporary.get(conversationId);
    if (t) return [...t.messages];
    return outside(() =>
      db.chatMessages
        .where('[conversationId+seq]')
        .between([conversationId, -Infinity], [conversationId, Infinity])
        .toArray(),
    );
  }

  /**
   * The rows that go back to the API before the next student turn. Failed-turn notes (`meta: 'error'`) are for the
   * thread only. A `system` row must be followed by an assistant turn, so a snapshot left orphaned by a turn that
   * failed before the model answered is left out as well (the row stays; append-only). Everything else replays
   * verbatim.
   */
  async replayableRows(conversationId: string): Promise<ChatMessage[]> {
    // an answer the connection cut short (`interrupted`) is for the thread too: half a message never goes back
    const rows = (await this.messages(conversationId)).filter(
      (r) => r.meta !== 'error' && r.meta !== 'interrupted',
    );
    // an effort-only row may sit anywhere (plan 37 §5): it never needs an assistant turn after it
    return rows.filter(
      (r, i) => r.role !== 'system' || r.meta === 'effort' || rows[i + 1]?.role === 'assistant',
    );
  }

  /** The API history: replayable rows mapped verbatim to `BetaMessageParam`. */
  async history(
    conversationId: string,
    /** the pictures of the message about to go with it, which take their share of the room first */
    coming: { size: number; count: number } = { size: 0, count: 0 },
  ): Promise<BetaMessageParam[]> {
    const rows = await this.replayableRows(conversationId);
    // the API takes a system row only after a user row (or an assistant turn that ended in a server tool result):
    // an Orbit nudge stored right after an assistant row (one build did that) replays as Orbit's own user message,
    // which the prompt reads the same way, so an old conversation never refuses every later turn
    return withinBody(answeredTools(rows.map(withoutUnfinishedCode)), coming).map((r, i, rows) =>
      r.meta === 'effort' && r.outputConfig
        ? effortMessage(r.outputConfig.effort)
        : {
            role: r.role === 'system' && rows[i - 1]?.role === 'assistant' ? 'user' : r.role,
            content: r.content as BetaMessageParam['content'],
          },
    );
  }

  /** The effort the next reply runs at: the last effort-only row the model still sees, else the request's own. */
  async currentEffort(conversationId: string): Promise<string | undefined> {
    const rows = sinceCompaction(await this.replayableRows(conversationId));
    return [...rows].reverse().find((r) => r.meta === 'effort')?.outputConfig?.effort;
  }

  /**
   * The context the model still sees: the text of the last snapshot row and of the last context row of either kind
   * (a snapshot, or a memory-only row), among the rows that replay after the last compaction block. A compaction
   * block stands in for everything before it, so a snapshot appended before one is gone for the model and a fresh
   * one must go out; an orphaned snapshot does not count either.
   */
  async lastContextTexts(conversationId: string): Promise<{ snapshot?: string; memory?: string }> {
    const rows = sinceCompaction(await this.replayableRows(conversationId)).reverse();
    const snapshot = rows.find((r) => r.meta === 'snapshot');
    const context = rows.find((r) => r.meta === 'snapshot' || r.meta === 'memory');
    return { snapshot: snapshot && textOfRow(snapshot), memory: context && textOfRow(context) };
  }

  /** The text of the last snapshot the model will see again, if any. */
  async lastSnapshotText(conversationId: string): Promise<string | undefined> {
    return (await this.lastContextTexts(conversationId)).snapshot;
  }

  // ---- actions (tool executions and pending confirmations) ----

  async putAction(action: ChatAction): Promise<void> {
    const t = this.temporary.get(action.conversationId);
    if (t) {
      t.actions.set(action.id, action);
      return;
    }
    await outside(() => db.chatActions.put(action));
  }

  async getAction(id: string): Promise<ChatAction | undefined> {
    for (const t of this.temporary.values()) {
      const a = t.actions.get(id);
      if (a) return a;
    }
    return outside(() => db.chatActions.get(id));
  }

  async updateAction(
    id: string,
    changes: Partial<ChatAction>,
    now = new Date(),
  ): Promise<ChatAction | undefined> {
    const current = await this.getAction(id);
    if (!current) return undefined;
    const next = { ...current, ...changes, updatedAt: now.toISOString() };
    await this.putAction(next);
    return next;
  }

  async actions(conversationId: string): Promise<ChatAction[]> {
    const t = this.temporary.get(conversationId);
    if (t) return [...t.actions.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return outside(() => db.chatActions.where('conversationId').equals(conversationId).sortBy('createdAt'));
  }
}

// ---- helpers over stored content ----

/**
 * A per-message effort change (beta `mid-conversation-output-config-2026-07-01`): a system message with empty content
 * that sets the level from the next student message on, without the cache reset a request-level change causes.
 */
export function effortMessage(effort: string): BetaMessageParam {
  return { role: 'system', content: [], output_config: { effort } } as unknown as BetaMessageParam;
}

function textOfRow(row: Pick<ChatMessage, 'content'>): string | undefined {
  const content = row.content as BetaContentBlockParam[] | string;
  if (typeof content === 'string') return content;
  return content.find((b) => b.type === 'text')?.text;
}

/** The rows from the last one holding a server-side compaction block on; all of them when there is none. */
export function sinceCompaction<R extends Pick<ChatMessage, 'content'>>(rows: R[]): R[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const c = rows[i]!.content;
    if (Array.isArray(c) && c.some((b) => b?.type === 'compaction')) return rows.slice(i);
  }
  return rows;
}

/** How much of the pictures in a conversation goes with one request at most, in characters. */
export const PICTURES_MAX = 760_000;
/** The server takes 1.5 MB in all; this is what is left of it beside the tools and what a turn adds as it runs. */
const BODY_ROOM = 1_100_000;
/** Past this many the API holds each picture to a smaller size and refuses the request (Anthropic, Vision limits). */
const PICTURES_COUNT = 20;

const pictureSize = (b: BetaContentBlockParam) =>
  b.type === 'image' && b.source.type === 'base64' ? b.source.data.length : 0;
/** What the pictures of a message take. */
export const picturesIn = (blocks: BetaContentBlockParam[]) => ({
  size: blocks.reduce((n, b) => n + pictureSize(b), 0),
  count: blocks.filter((b) => b.type === 'image').length,
});

/** The newest pictures as they are, as far as they fit beside the words; an older one is named in its place. */
function withinBody(rows: ChatMessage[], coming: { size: number; count: number }): ChatMessage[] {
  const of = (r: ChatMessage) =>
    Array.isArray(r.content) ? picturesIn(r.content as BetaContentBlockParam[]) : { size: 0, count: 0 };
  if (!rows.some((r) => of(r).count)) return rows;
  const words = rows.reduce(
    (n, r) => n + new TextEncoder().encode(JSON.stringify(r.content)).length - of(r).size,
    0,
  );
  let left = Math.min(PICTURES_MAX, BODY_ROOM - words) - coming.size;
  let more = PICTURES_COUNT - coming.count;
  const out = [...rows];
  for (let i = out.length - 1; i >= 0; i--) {
    const { size, count } = of(out[i]!);
    if (!count) continue;
    left -= size;
    more -= count;
    if (left >= 0 && more >= 0) continue;
    // one that does not fit ends it: an older one never goes in its place
    left = -1;
    out[i] = {
      ...out[i]!,
      content: (out[i]!.content as BetaContentBlockParam[]).map((b) =>
        b.type === 'image' ? { type: 'text', text: '[A screenshot from earlier, no longer attached]' } : b,
      ),
    };
  }
  return out;
}

/**
 * An assistant row without the code calls that never got a result. Web search used to run from inside Claude's code
 * execution, and a turn that failed while that code was waiting stored the call with no result; the API then refuses
 * every later message of the conversation. Such a call can never finish (it needs a container the proxy refuses), so
 * it is left out when the history goes back, with the searches it made. A row with no such call comes back as it is;
 * the stored row is never changed. A plain search with no result yet stays: the API runs that one on the next request.
 */
export function withoutUnfinishedCode<T extends Pick<ChatMessage, 'role' | 'content'>>(row: T): T {
  if (row.role !== 'assistant' || !Array.isArray(row.content)) return row;
  type Block = {
    type?: string;
    id?: string;
    name?: string;
    tool_use_id?: string;
    caller?: { tool_id?: string };
  };
  const blocks = row.content as Block[];
  const answered = new Set(blocks.map((b) => b?.tool_use_id).filter(Boolean));
  const dead = new Set(
    blocks
      .filter((b) => b?.type === 'server_tool_use' && b.name === 'code_execution' && !answered.has(b.id))
      .map((b) => b.id),
  );
  if (!dead.size) return row;
  // what the dead code called goes with it, and so does the result of anything it called
  for (const b of blocks) if (b?.type === 'server_tool_use' && dead.has(b.caller?.tool_id)) dead.add(b.id);
  const content = blocks.filter(
    (b) => !(dead.has(b?.id) || dead.has(b?.tool_use_id) || dead.has(b?.caller?.tool_id)),
  );
  return { ...row, content };
}

const NOT_FINISHED = JSON.stringify({ kind: 'error', summary: 'Not finished: this was cut off.' });

/**
 * Every tool call followed by its result, as the API demands. A conversation carried on from another device can hold a
 * call whose result was never stored (it was still running there): it gets one that says so, or every later message
 * would be refused. A conversation whose calls are all answered comes back as it is.
 */
function answeredTools(rows: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  rows.forEach((r, i) => {
    out.push(r);
    if (r.role !== 'assistant') return;
    const next = rows[i + 1];
    const has = new Set((next?.role === 'user' ? toolResultsOf(next.content) : []).map((x) => x.tool_use_id));
    const open = toolUsesOf(r.content).filter((u) => !has.has(u.id));
    // some answered and some not does not happen (they are stored together); all of them are answered here
    if (!open.length || has.size) return;
    out.push({
      ...r,
      id: `${r.id}:results`,
      role: 'user',
      meta: undefined,
      content: open.map((u) => ({
        type: 'tool_result',
        tool_use_id: u.id,
        content: NOT_FINISHED,
        is_error: true,
      })),
    });
  });
  return out;
}

/** The `tool_use` blocks of an assistant message's content, in order. */
export function toolUsesOf(content: unknown): Anthropic.Beta.BetaToolUseBlockParam[] {
  if (!Array.isArray(content)) return [];
  return content.filter((b): b is Anthropic.Beta.BetaToolUseBlockParam => b?.type === 'tool_use');
}

/** The `tool_result` blocks of a user message's content. */
export function toolResultsOf(content: unknown): Anthropic.Beta.BetaToolResultBlockParam[] {
  if (!Array.isArray(content)) return [];
  return content.filter((b): b is Anthropic.Beta.BetaToolResultBlockParam => b?.type === 'tool_result');
}

/**
 * The invariant the loop maintains: every stored `tool_use` is answered by a `tool_result` in the next stored
 * message of the conversation. Returns the ids that are not, so a test (or a repair) can see them.
 */
export function unpairedToolUses(rows: Pick<ChatMessage, 'role' | 'content'>[]): string[] {
  const missing: string[] = [];
  rows.forEach((row, i) => {
    if (row.role !== 'assistant') return;
    const uses = toolUsesOf(row.content);
    if (!uses.length) return;
    const answered = new Set(toolResultsOf(rows[i + 1]?.content).map((r) => r.tool_use_id));
    for (const u of uses) if (!answered.has(u.id)) missing.push(u.id);
  });
  return missing;
}
