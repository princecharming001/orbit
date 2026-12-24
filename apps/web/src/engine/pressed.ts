import type { CoffeeChat, OutboundMessage, User } from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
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
  | (PressedBase & {
      kind: 'warmup';
      personId: string;
      source: CoffeeChat['source'];
      /** the person's runs before the press: any other one is what this press started */
      knew?: string[];
    })
  /** Send now on a scheduled message (engine/queue.ts); its Cancel is kept with the approvals (approving.ts) */
  | (PressedBase & {
      kind: 'send_now';
      draftId: string;
      personId: string;
      channel: OutboundMessage['channel'];
      /** the time it was waiting for: it still goes then when it could not go now */
      sendAt: string;
    })
  /**
   * A connection request (engine/connectRequest.ts). `id` is the draft its words are written on, chosen before anything
   * else, so whatever is asked again is asked for that one draft.
   */
  | (PressedBase & {
      kind: 'connect';
      /** missing while someone picked from a search is still being saved */
      personId?: string;
      note: string;
      followUp: string;
      /** the draft was there before the press (a card, the conversation): it is never dropped when the request fails */
      draftWas?: boolean;
      /** the student chooses what to do when LinkedIn takes no more notes this month: never sent without one by itself */
      askOnNoteLimit?: boolean;
    });
export type SendNowPress = Extract<Pressed, { kind: 'send_now' }>;
export type ConnectPress = Extract<Pressed, { kind: 'connect' }>;

/** One that sends something: pressed longer ago than this, it is never sent late on its own. */
const STALE_MS = 10 * 60_000;

const keyOf = (p: Pick<Pressed, 'userId' | 'id'>) => `pressed:${p.userId}:${p.id}`;
const lockOf = (id: string) => `orbit-pressed:${id}`;
const here = new Set<string>();

/** Kept before the page says it is done. */
export const keepPressed = async (p: Pressed): Promise<void> => {
  await db.kv.put({ key: keyOf(p), value: p });
};

export async function keptSendNows(userId: string): Promise<SendNowPress[]> {
  const rows = await db.kv.where('key').startsWith(`pressed:${userId}:`).toArray();
  return rows.map((r) => r.value as Pressed).filter((p) => p.kind === 'send_now');
}

const locks = (): LockManager | undefined =>
  (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;

/** Let go without doing it. */
export const forgetPressed = (p: Pressed): Promise<void> => db.kv.delete(keyOf(p));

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
    // these wait for what the server has first, so nothing else waits for them
    else
      void (p.kind === 'warmup' ? resumeWarmUp(user, p, now) : resumeSend(user, p)).catch((e) =>
        console.warn('[orbit pressed]', p.kind, e),
      );
  }
}

/** A pull leaves out what changed on the server in its last moments (2 seconds), and says so: asked again after it. */
let lagMs = 2500;
/** Unit-test hook: no waiting between pulls. */
export function setPullLagForTests(ms: number | undefined): void {
  lagMs = ms ?? 2500;
}

/**
 * What the server has of a press comes before anything is asked again: one it already heard is only brought up to date
 * here, so a message that went, or that LinkedIn never confirmed, is not asked for a second time.
 */
async function hearFirst(p: Pressed): Promise<{ stale: boolean }> {
  const sync = await import('./serverSync');
  for (let heard = 0; heard < 4; ) {
    if (!isServerUser(p.userId)) throw new Error('signed out');
    const r = await sync.pullNow(p.userId).catch(() => undefined);
    if (r?.ok && !(r.again || r.more)) break;
    if (r?.ok) heard++;
    // no answer: nothing is asked before there is one (the press stays kept, and one that took too long is not sent late)
    await new Promise((go) => setTimeout(go, r?.ok ? lagMs : lagMs * 6));
  }
  return { stale: Date.now() - Date.parse(p.at) > STALE_MS };
}

async function resumeSend(user: User, p: SendNowPress | ConnectPress): Promise<void> {
  if (p.kind === 'send_now') {
    const { finishSendNow } = await import('./queue');
    await finishPressed(p, async () => {
      const { stale } = await hearFirst(p);
      await finishSendNow(user, p, stale);
    });
    return;
  }
  const { finishConnect } = await import('./connectRequest');
  await finishConnect(user, p, () => hearFirst(p));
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
  // the server answers a second ask with the run under way, but one that has ended since (someone not active gets a
  // view and the request within minutes) it would start again: what this press started is looked for first
  await hearFirst(p);
  const mine = (await db.warmups.where('personId').equals(p.personId).toArray()).find((r) =>
    p.knew ? !p.knew.includes(r.id) : r.startedAt >= p.at,
  );
  if (mine && mine.status !== 'running') {
    await forgetPressed(p);
    const { showWarmUp } = await import('./warmupAuto');
    if (mine.status !== 'stopped') await showWarmUp(user, mine, p.source, now);
    return;
  }
  // under way, or never heard of: this keeps the press again while it runs
  const { startWarmUpOneClick } = await import('./warmupOneClick');
  const r = await startWarmUpOneClick(user, p.personId, p.source, now);
  if (r.kind === 'refused') lateNotice({ text: r.notice.text, tone: 'bad' });
}
