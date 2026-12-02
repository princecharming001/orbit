/**
 * Long-term memory (plan 16 §10, plan 17 §G): durable things the student told Orbit, which the chat can recall, and
 * which the student can ask about and have forgotten, in the chat (Settings has no page for it). Signed in to an Orbit
 * account they live on the server; otherwise in this browser (engine/memoryLocal.ts), with the same calls and shapes.
 */
import type { ChatTurn, MemoryItem, MemoryKind, User } from '@orbit/core';
import { callApi, isAccountMode, isServerUser, NO_SERVER, SIGN_IN_FIRST } from '../integrations/orbitApi';
import { localForget, localMemories, localRemember, localSearch, toMemoryItem } from './memoryLocal';

export const MEMORY_KINDS: readonly MemoryKind[] = [
  'preference',
  'constraint',
  'goal_detail',
  'outcome',
  'person_fact',
  'note',
];

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  preference: 'Preference',
  constraint: 'Constraint',
  goal_detail: 'About a goal',
  outcome: 'Outcome',
  person_fact: 'About someone',
  note: 'Note',
};

type Fail = { ok: false; message: string };
const notHere = (): Fail => ({ ok: false, message: isAccountMode() ? SIGN_IN_FIRST : NO_SERVER });

/** Where this student's memories live: the server when signed in to their account, else this browser. */
export function memoryOnServer(user: Pick<User, 'id'>): boolean {
  return isServerUser(user.id);
}

export async function listMemories(
  user: Pick<User, 'id'>,
): Promise<{ ok: true; memories: MemoryItem[] } | Fail> {
  if (!isServerUser(user.id)) return { ok: true, memories: (await localMemories(user.id)).map(toMemoryItem) };
  const r = await callApi('/memory/list', {});
  return r.ok ? { ok: true, memories: r.value.memories } : { ok: false, message: r.message };
}

type Found = { ok: true; memories: (MemoryItem & { score: number })[] };

/**
 * The server's answers to a memory search, kept ten minutes by the normalised query (plan 34 B3): the chat asks on
 * every turn, and the same words a few turns apart get the same memories. Anything that adds or removes a memory
 * clears it.
 */
export const MEMORY_SEARCH_KEEP_MS = 10 * 60_000;
const searchMemo = new Map<string, { at: number; value: Found }>();

/** tests, and anything that changed the memories */
export function resetMemorySearchMemo(): void {
  searchMemo.clear();
}

function memoKey(userId: string, query: string, personId: string | undefined, limit: number): string {
  return [userId, personId ?? '', limit, query.toLowerCase().replace(/\s+/g, ' ').trim()].join('|');
}

export async function searchMemories(
  user: Pick<User, 'id'>,
  query: string,
  opts: { personId?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<Found | Fail> {
  if (!isServerUser(user.id)) {
    const ranked = await localSearch(user.id, query, {
      personId: opts.personId,
      limit: opts.limit ?? 8,
      onlyMatches: true,
    });
    return { ok: true, memories: ranked.map((m) => ({ ...toMemoryItem(m), score: m.score })) };
  }
  const key = memoKey(user.id, query, opts.personId, opts.limit ?? 8);
  const hit = searchMemo.get(key);
  if (hit && Date.now() - hit.at < MEMORY_SEARCH_KEEP_MS) return hit.value;
  const r = await callApi(
    '/memory/search',
    { query, personId: opts.personId, limit: opts.limit ?? 8 },
    { signal: opts.signal },
  );
  if (!r.ok) return { ok: false, message: r.message };
  const value: Found = { ok: true, memories: r.value.memories };
  searchMemo.set(key, { at: Date.now(), value });
  return value;
}

/** Words this short ("ok", "thanks") find nothing worth a server search for the chat's Remembered line. */
export const MEMORY_SEARCH_MIN_CHARS = 12;

export async function remember(
  user: Pick<User, 'id'>,
  m: { text: string; kind: MemoryKind; personId?: string },
): Promise<{ ok: true; memory: MemoryItem; deduped: boolean } | Fail> {
  const text = m.text.trim();
  if (!text) return { ok: false, message: 'Say what to remember.' };
  if (!isServerUser(user.id)) {
    const r = await localRemember(user.id, { ...m, text, source: 'remember', importance: 0.7 });
    return r
      ? { ok: true, memory: toMemoryItem(r.memory), deduped: r.deduped }
      : { ok: false, message: 'Say what to remember.' };
  }
  const r = await callApi('/memory/add', { text: text.slice(0, 500), kind: m.kind, personId: m.personId });
  if (r.ok) resetMemorySearchMemo();
  return r.ok
    ? { ok: true, memory: r.value.memory, deduped: r.value.deduped }
    : { ok: false, message: r.message };
}

export async function forget(user: Pick<User, 'id'>, memoryId: string): Promise<{ ok: true } | Fail> {
  if (!isServerUser(user.id))
    return (await localForget(user.id, memoryId))
      ? { ok: true }
      : { ok: false, message: 'Orbit has no memory with that id.' };
  const r = await callApi('/memory/forget', { id: memoryId });
  if (r.ok) resetMemorySearchMemo();
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

/** What the server kept from the last chat turns (§10.6): the memories it found and how many are new. */
export async function extractFromChat(
  user: Pick<User, 'id'>,
  turns: ChatTurn[],
): Promise<{ ok: true; memories: MemoryItem[]; added: number } | Fail> {
  if (!isServerUser(user.id)) return notHere();
  if (!turns.length) return { ok: true, memories: [], added: 0 };
  const r = await callApi('/memory/extract', { turns });
  if (r.ok && r.value.added > 0) resetMemorySearchMemo();
  return r.ok
    ? { ok: true, memories: r.value.memories, added: r.value.added }
    : { ok: false, message: r.message };
}

/**
 * "Remembered" for the chat's context: the memories closest to what the student just said (and, in this browser,
 * the most important ones when nothing matches), within `maxChars`. The closest are picked first, then the lines
 * are put in id order, so the same set of memories gives the same line whatever the ranking that turn, and the
 * chat appends the line again only when the set changed.
 */
export async function rememberedLines(
  user: Pick<User, 'id'>,
  lastUserText: string | undefined,
  opts: { signal?: AbortSignal; maxChars?: number } = {},
): Promise<string[]> {
  if (!lastUserText?.trim()) return [];
  const server = isServerUser(user.id);
  if (server && lastUserText.trim().length < MEMORY_SEARCH_MIN_CHARS) return [];
  const r = server
    ? await searchMemories(user, lastUserText.slice(0, 500), { limit: 8, signal: opts.signal })
    : {
        ok: true as const,
        memories: await localSearch(user.id, lastUserText.slice(0, 500), { limit: 8 }),
      };
  if (!r.ok) return [];
  const max = opts.maxChars ?? 1200;
  const out: string[] = [];
  let used = 0;
  for (const m of r.memories) {
    const line = `${m.id} ${m.text.replace(/\s+/g, ' ').trim().slice(0, 200)}`;
    if (used + line.length > max) break;
    out.push(line);
    used += line.length + 2;
  }
  return out.sort();
}
