import type { CoffeeChat, User } from '@orbit/core';
import { db } from '../db/schema';
import { lateNotice } from './lateNotice';
import { giveNoteBack } from './noteDraft';
import type { CaptureInput } from './notes';

/**
 * Presses that read as done while their work goes on behind the page. Each is kept in this browser until the work has
 * ended, so a page reloaded or closed in the middle loses nothing: the next start finishes it (`resumePressed`).
 * Emails being approved have their own (engine/approving.ts).
 */
interface PressedBase {
  /** what the work makes, so doing it again finishes the first try instead of making a second one */
  id: string;
  userId: string;
  at: string;
  /** who it is about, for what is said later */
  who?: string;
}
export type Pressed =
  | (PressedBase & {
      kind: 'note';
      input: CaptureInput;
      /** the person's running note (PersonNoteCard): what of it counts as read once this is done */
      running?: { personId: string; key: string; text: string };
    })
  | (PressedBase & { kind: 'warmup'; personId: string; source: CoffeeChat['source'] });

/** A warm-up acts on LinkedIn: one pressed longer ago than this is never started late on its own. */
const STALE_MS = 10 * 60_000;

const keyOf = (p: Pick<Pressed, 'userId' | 'id'>) => `pressed:${p.userId}:${p.id}`;
const lockOf = (id: string) => `orbit-pressed:${id}`;
const here = new Set<string>();

/** Kept before the page says it is done. */
export const keepPressed = async (p: Pressed): Promise<void> => {
  await db.kv.put({ key: keyOf(p), value: p });
};

const locks = (): LockManager | undefined =>
  (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;

/** Does the work of a kept press, one tab at a time, and forgets it once it has ended, well or not. */
export async function finishPressed<T>(p: Pressed, work: () => Promise<T>): Promise<T> {
  here.add(p.id);
  const l = locks();
  try {
    return (await (l?.request ? l.request(lockOf(p.id), work) : work())) as T;
  } finally {
    here.delete(p.id);
    await db.kv.delete(keyOf(p)).catch(() => undefined);
  }
}

async function busyElsewhere(id: string): Promise<boolean> {
  if (here.has(id)) return true;
  const l = locks();
  if (!l?.request) return false;
  return (await l.request(lockOf(id), { ifAvailable: true }, async (got) => !got)) as boolean;
}

/** At the app's start: what was pressed just before Orbit was closed or reloaded. */
export async function resumePressed(user: User, now = new Date()): Promise<void> {
  const rows = await db.kv.where('key').startsWith(`pressed:${user.id}:`).toArray();
  for (const row of rows) {
    const p = row.value as Pressed;
    if (await busyElsewhere(p.id).catch(() => false)) continue;
    if (p.kind === 'note') await resumeNote(user, p);
    else await resumeWarmUp(user, p, now);
  }
}

async function resumeNote(user: User, p: Extract<Pressed, { kind: 'note' }>): Promise<void> {
  try {
    await finishPressed(p, async () => {
      const { ingestNote } = await import('./notes');
      await ingestNote(user, { ...p.input, id: p.id }, new Date(p.at));
      if (p.running) await db.kv.put({ key: p.running.key, value: p.running.text });
    });
    lateNotice({ text: `Your note${p.who ? ` on ${p.who}` : ''} is saved.`, tone: 'good' });
  } catch {
    // a person's running note keeps its own words; any other goes back to the page it was typed on
    if (!p.running) giveNoteBack(p.input.text);
    lateNotice({
      text: `Your note${p.who ? ` on ${p.who}` : ''} was not finished. Its words are kept: save it again.`,
      tone: 'bad',
      link: p.running
        ? { label: 'Open the note', to: `/people/${p.running.personId}` }
        : { label: 'Open the note', to: '/notes/new' },
    });
  }
}

async function resumeWarmUp(user: User, p: Extract<Pressed, { kind: 'warmup' }>, now: Date): Promise<void> {
  const who = p.who || 'them';
  if (now.getTime() - Date.parse(p.at) > STALE_MS) {
    await db.kv.delete(keyOf(p));
    // it may have started all the same: what the server has comes first
    const sync = await import('./serverSync');
    await sync.pullNow(user.id).catch(() => undefined);
    const runs = await db.warmups.where('personId').equals(p.personId).toArray();
    if (runs.some((r) => r.startedAt >= p.at || r.status === 'running')) return;
    lateNotice({
      text: `Orbit was closed before the warm-up with ${who} started. Press Warm up again.`,
      tone: 'bad',
      link: { label: 'Open', to: `/people/${p.personId}` },
    });
    return;
  }
  // the server starts one warm-up a person however often it is asked, and this keeps the press again while it runs
  const { startWarmUpOneClick } = await import('./warmupOneClick');
  const r = await startWarmUpOneClick(user, p.personId, p.source, now);
  if (r.kind === 'refused') lateNotice({ text: r.notice.text, tone: 'bad' });
}
