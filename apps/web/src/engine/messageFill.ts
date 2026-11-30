/**
 * The text of emails Orbit stored without it (Orbit accounts). A person's Messages tab that shows a Gmail message with
 * no text asks the server to read its thread again (POST /messages/fill), stores the messages that come back, and pulls
 * so the rest of the browser's copy follows. Once per thread per session; requests within a short moment go together,
 * ten threads a call. Only networking threads are asked for: Orbit keeps no text of other mail, so there is nothing to
 * read. While a thread is being read its bubbles say so; when the read failed, or the email truly has no text, they
 * show the subject with a link to Gmail instead.
 */
import type { User } from '@orbit/core';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { pullNow, serverIdOf, writeFromServer } from './serverSync';

export type FillStatus = 'loading' | 'done' | 'failed';

export interface FillState {
  status: FillStatus;
  /** the server's reason when it failed: not_connected or needs_reauth when Google is the cause */
  code?: string;
}

/** how long requests wait for others to go with them */
export const FILL_DEBOUNCE_MS = 250;
/** threads one call asks for (the route takes at most 10) */
export const FILL_PER_CALL = 10;

const states = new Map<string, FillState>();
const waiting = new Map<string, Set<string>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
let version = 0;

const key = (userId: string, threadId: string) => `${userId}:${threadId}`;

function set(userId: string, threadIds: string[], s: FillState) {
  for (const id of threadIds) states.set(key(userId, id), s);
  version++;
  for (const l of listeners) l();
}

/** Where the read of a thread stands this session; undefined when it was never asked for. */
export function fillStateOf(userId: string, threadId: string | undefined): FillState | undefined {
  const id = serverIdOf(threadId);
  return id ? states.get(key(userId, id)) : undefined;
}

/** Whether a thread can be read again: an Orbit account's own networking Gmail thread, known to the server. */
export function canFill(userId: string | undefined, m: { threadId?: string; networking?: boolean }): boolean {
  return !!userId && !!m.networking && !!serverIdOf(m.threadId) && isServerUser(userId);
}

/**
 * Ask for the text of these threads (local or server ids): each at most once a session, gathered for a moment, ten a
 * call. Threads that cannot be read again are ignored.
 */
export function requestFill(user: Pick<User, 'id'>, threadIds: (string | undefined)[]): void {
  if (!isServerUser(user.id)) return;
  const fresh = [...new Set(threadIds.map(serverIdOf).filter((x): x is string => !!x))].filter(
    (id) => !states.has(key(user.id, id)),
  );
  if (!fresh.length) return;
  set(user.id, fresh, { status: 'loading' });
  const queue = waiting.get(user.id) ?? new Set<string>();
  for (const id of fresh) queue.add(id);
  waiting.set(user.id, queue);
  if (timers.has(user.id)) return;
  timers.set(
    user.id,
    setTimeout(() => {
      timers.delete(user.id);
      void flush(user.id);
    }, FILL_DEBOUNCE_MS),
  );
}

async function flush(userId: string): Promise<void> {
  const ids = [...(waiting.get(userId) ?? [])];
  waiting.delete(userId);
  let filled = 0;
  for (let i = 0; i < ids.length; i += FILL_PER_CALL) {
    const batch = ids.slice(i, i + FILL_PER_CALL);
    try {
      const r = await callApi('/messages/fill', { threadIds: batch });
      if (!r.ok) {
        set(userId, batch, { status: 'failed', ...(r.code ? { code: r.code } : {}) });
        continue;
      }
      // the messages come back as a pull shapes them: stored at once, so the bubbles fill now
      if (r.value.messages?.length) await writeFromServer('messages', r.value.messages, userId);
      filled += r.value.filled ?? 0;
      set(userId, batch, { status: 'done' });
    } catch {
      set(userId, batch, { status: 'failed' });
    }
  }
  // and the rest of the browser's copy follows (the rows' updated_at moved on the server)
  if (filled) void pullNow(userId).catch(() => undefined);
}

/** For useSyncExternalStore: a number that changes whenever a thread's state does. */
export function fillVersion(): number {
  return version;
}

export function subscribeFill(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Unit-test hook. */
export function resetMessageFillForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  waiting.clear();
  states.clear();
  version = 0;
}
