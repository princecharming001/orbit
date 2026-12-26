/**
 * The private chats of bounties (plan 52), the browser's side. The lists, the unread dots and the badge on Friends read
 * the student's own lines in Dexie (`bountyChats`), which the pull brings; the words of a chat are read from the server
 * when it is opened, and again only after the last ones held, when its line moves. No timers.
 *
 * What a chat shows is kept here, not in the page: a message on its way, or one that was refused, is still there when
 * the chat is closed and opened again.
 */
import type { BountyChat, BountyChatResponse, BountyMessage, SchoolGroupSlug, User } from '@orbit/core';
import { db } from '../db/schema';
import { callApi } from '../integrations/orbitApi';
import { type FriendsResult, fail, friendsAvailable, needsAccount } from './friends';
import { liveValue, whyFailed } from './instant';
import { writeFromServer } from './serverSync';

type Who = Pick<User, 'id'>;

const LISTED_MS = 30 * 86_400_000;
/**
 * Whether a list still shows this chat. A bounty the student called off, an offer they took back once it ended, and
 * what ended a month ago are on none, so nothing unread there could ever be opened and cleared.
 */
export const reachable = (c: BountyChat) =>
  c.bountyState === 'open' ||
  (Date.now() - Date.parse(c.updatedAt) < LISTED_MS &&
    (c.role === 'asker' ? c.bountyState !== 'cancelled' : c.state !== 'withdrawn'));

/** How many chats have something the student has not read: a chat counts once, however much is in it. */
export async function unreadBountyChats(userId: string): Promise<number> {
  return db.bountyChats
    .where('userId')
    .equals(userId)
    .filter((c) => c.unread > 0 && reachable(c))
    .count();
}

/** The same, by the group each is in: the dot on its card and on its Bounties tab. */
export async function unreadByGroup(userId: string): Promise<Partial<Record<SchoolGroupSlug, number>>> {
  const n: Partial<Record<SchoolGroupSlug, number>> = {};
  for (const c of await db.bountyChats.where('userId').equals(userId).toArray())
    if (c.unread > 0 && reachable(c)) n[c.groupSlug] = (n[c.groupSlug] ?? 0) + 1;
  return n;
}

/** The student's lines, by the claim each belongs to. */
export async function bountyLines(userId: string): Promise<Map<string, BountyChat>> {
  const rows = await db.bountyChats.where('userId').equals(userId).toArray();
  return new Map(rows.map((r) => [r.claimId, r]));
}

const CAUGHT_UP = 'bounties:lines:';
/**
 * A browser from before this table skipped its rows, and its place in the pull moved past them: they are asked for by
 * name, once.
 */
export async function catchUpBountyLines(user: Who): Promise<void> {
  if (!friendsAvailable(user)) return;
  const key = `${CAUGHT_UP}${user.id}`;
  if (await db.kv.get(key)) return;
  const r = await callApi('/sync/pull', { tables: ['bounty_chats'] });
  if (!r.ok) return;
  await writeFromServer('bounty_chats', r.value.changes?.bounty_chats ?? [], user.id);
  await db.kv.put({ key, value: true });
}

export interface ThreadMessage extends BountyMessage {
  /** on the student's own: not on the server yet, or refused with this reason */
  state?: 'going' | 'refused';
  reason?: string;
  /** refused for good today: the day's limit, or a chat that closed. Another try would be refused too */
  final?: boolean;
}
export interface BountyThreadState extends Pick<BountyChatResponse, 'canWrite' | 'why' | 'other' | 'more'> {
  bounty: BountyChatResponse['bounty'];
  role: BountyChat['role'];
  /** oldest first; what is on its way stands last */
  messages: ThreadMessage[];
  /** the last message an answer brought (never one of the student's own sends): the next read starts after it */
  heard?: string;
  /** when the student's line had last moved, as of that answer */
  line: string;
}
type Threads = Readonly<Record<string, BountyThreadState | { failed: string } | undefined>>;
export const bountyThreads = liveValue<Threads>({});
const keyOf = (user: Who, claimId: string) => `${user.id}:${claimId}`;

export function threadIn(all: Threads, user: Who, claimId: string): Threads[string] {
  return all[keyOf(user, claimId)];
}
const held = (user: Who, claimId: string): BountyThreadState | undefined => {
  const t = threadIn(bountyThreads.get(), user, claimId);
  return t && 'messages' in t ? t : undefined;
};
const change = (user: Who, claimId: string, f: (t: BountyThreadState) => BountyThreadState) =>
  bountyThreads.set((all) => {
    const t = all[keyOf(user, claimId)];
    return t && 'messages' in t ? { ...all, [keyOf(user, claimId)]: f(t) } : all;
  });

/** Messages from an answer beside the ones held: one of each, oldest first, with what is on its way last. */
function merge(have: readonly ThreadMessage[], came: readonly BountyMessage[]): ThreadMessage[] {
  const byId = new Map<string, ThreadMessage>();
  for (const m of have) if (!m.state) byId.set(m.id, m);
  for (const m of came) byId.set(m.id, m);
  const landed = new Set([...byId.values()].map((m) => m.clientId).filter(Boolean));
  return [
    ...[...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    ...have.filter((m) => m.state && !landed.has(m.clientId)),
  ];
}

const readChat = async (
  user: Who,
  claimId: string,
  at: { before?: string; after?: string } = {},
): Promise<FriendsResult<BountyChatResponse>> => {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/bounties/chat', { claimId, ...at });
  if (!r.ok) return fail(r);
  // the line as the server has it now, unless this browser has it already: the same line may have been marked read here since
  const line = r.value.chat;
  const have = await db.bountyChats.get(line.id);
  if (!have || have.updatedAt < line.updatedAt) await db.bountyChats.put(line);
  return { ok: true, value: r.value };
};

const reading = new Map<string, Promise<void>>();

/**
 * Brings a chat up to date: the newest messages the first time, and after that only what came since. One read at a
 * time for each chat; a call while one is under way waits for it, then looks again. With `line`, when the student's line
 * moved, a chat already read since then is not read again.
 */
export function rememberChat(user: Who, claimId: string, line?: string): Promise<void> {
  const key = keyOf(user, claimId);
  const run = async () => {
    if (line && (held(user, claimId)?.line ?? '') >= line) return;
    for (let more = true; more; ) {
      const t = held(user, claimId);
      const after = t?.heard;
      const r = await readChat(user, claimId, after ? { after } : {}).catch((e: unknown) => ({
        ok: false as const,
        message: whyFailed(e),
      }));
      if (!r.ok) {
        // what is on screen stays; only a chat that never opened says why
        if (!t) bountyThreads.set((all) => ({ ...all, [key]: { failed: r.message } }));
        return;
      }
      const { messages, chat, bounty, canWrite, why, other } = r.value;
      bountyThreads.set((all) => {
        const now = all[key];
        const was = now && 'messages' in now ? now : undefined;
        return {
          ...all,
          [key]: {
            bounty,
            role: chat.role,
            canWrite,
            why,
            other,
            messages: merge(was?.messages ?? [], messages),
            heard: messages.at(-1)?.id ?? was?.heard,
            line: chat.updatedAt,
            more: after ? (was?.more ?? false) : r.value.more,
          },
        };
      });
      more = !!after && r.value.more;
    }
  };
  const next = (reading.get(key) ?? Promise.resolve()).then(run, run).finally(() => {
    if (reading.get(key) === next) reading.delete(key);
  });
  reading.set(key, next);
  return next;
}

/** The messages before the first one held. Answers why they could not be read, or nothing. */
export async function earlierMessages(user: Who, claimId: string): Promise<string | undefined> {
  const before = held(user, claimId)?.messages.find((m) => !m.state)?.id;
  if (!before) return undefined;
  const r = await readChat(user, claimId, { before });
  if (!r.ok) return r.message;
  change(user, claimId, (t) => ({
    ...t,
    messages: merge(t.messages, r.value.messages),
    more: r.value.more,
  }));
  return undefined;
}

/**
 * Writes in a chat: the message stands in it at once. One that was refused stays, marked, with the reason, and
 * `clientId` sends that same one again (the server keeps one copy of it, however often it is sent).
 */
export async function sendBountyMessage(
  user: Who,
  claimId: string,
  body: string,
  clientId: string = crypto.randomUUID(),
): Promise<boolean> {
  const text = body.trim();
  if (!text) return false;
  const at = new Date().toISOString();
  change(user, claimId, (t) => ({
    ...t,
    messages: [
      ...t.messages.filter((m) => m.clientId !== clientId),
      {
        id: clientId,
        clientId,
        kind: 'text',
        body: text,
        userId: user.id,
        mine: true,
        createdAt: at,
        state: 'going',
      },
    ],
  }));
  const line = await db.bountyChats.where('claimId').equals(claimId).first();
  const sent = await callApi('/friends/bounties/chat/send', { claimId, body: text, clientId });
  const r = sent.ok ? sent : fail(sent);
  if (r.ok) {
    change(user, claimId, (t) => ({
      ...t,
      messages: merge(
        t.messages.filter((m) => m.clientId !== clientId),
        [r.value.message],
      ),
    }));
    // the row above the chat says the newest words; the pull brings the server's own line after
    if (line)
      await db.bountyChats.update(line.id, {
        lastText: text.replace(/\s+/g, ' ').slice(0, 140),
        lastAt: r.value.message.createdAt,
        lastMine: true,
        unread: 0,
      });
    return true;
  }
  // the network and the server's own trouble pass; an answer about the message itself does not
  const final =
    !sent.ok &&
    (!!sent.day || (sent.reason === 'error' && !!sent.status && sent.status >= 400 && sent.status < 500));
  const reason = (!sent.ok && sent.said) || r.message;
  change(user, claimId, (t) => ({
    ...t,
    messages: t.messages.map((m) =>
      m.clientId === clientId ? { ...m, state: 'refused' as const, reason, final } : m,
    ),
  }));
  // the chat ended while it was being written in: say so where the box was
  if (r.code === 'closed') void rememberChat(user, claimId);
  return false;
}

/** The chat is open: nothing in it is unread, here at once and on the server behind it. */
export async function readBountyChat(claimId: string): Promise<void> {
  const line = await db.bountyChats.where('claimId').equals(claimId).first();
  if (line && !line.unread) return;
  if (line) await db.bountyChats.update(line.id, { unread: 0 });
  const r = await callApi('/friends/bounties/chat/read', { claimId });
  if (r.ok || !line) return;
  // it did not go: still unread, unless the pull said otherwise meanwhile
  const now = await db.bountyChats.get(line.id);
  if (now && !now.unread && now.updatedAt === line.updatedAt)
    await db.bountyChats.update(line.id, { unread: line.unread });
}

const draftKey = (user: Who, claimId: string) => `bounties:draft:${user.id}:${claimId}`;
/** What the student was writing in a chat, kept until it is sent. */
export async function bountyDraft(user: Who, claimId: string): Promise<string> {
  const v = (await db.kv.get(draftKey(user, claimId)).catch(() => undefined))?.value;
  return typeof v === 'string' ? v : '';
}
export async function keepBountyDraft(user: Who, claimId: string, text: string): Promise<void> {
  const key = draftKey(user, claimId);
  try {
    if (text.trim()) await db.kv.put({ key, value: text });
    else await db.kv.delete(key);
  } catch {
    // no room to keep it: the box still holds the words
  }
}

/** Test hook. */
export function resetBountyChatsForTests(): void {
  reading.clear();
  bountyThreads.set({});
}
