import type { OutboundMessage } from '@orbit/core';
import { db } from '../db/schema';
import { DRAFTS_AT_ONCE, limiter, liveValue } from './instant';

/**
 * A draft opens at once with Orbit's own template, and the model's version takes its place when it is written: word by
 * word on screen, saved only once it is whole and has passed the same checks. The student is never waited for and
 * never overruled: the first key they press, or Send, keeps the words they have (`keepWords`), and nothing written
 * after that reaches the draft.
 */
export interface DraftWriting {
  /** the model is still thinking: the template is on screen and is the draft */
  phase: 'waiting' | 'writing';
  /** the message so far */
  text?: string;
}

/** The drafts the model is writing now, by draft id. Kept outside the pages, so an editor opened later sees it too. */
export const draftsInWriting = liveValue<ReadonlyMap<string, DraftWriting>>(new Map());

interface Job {
  stopped: boolean;
  done: Promise<void>;
}
const jobs = new Map<string, Job>();
const inLine = limiter(DRAFTS_AT_ONCE);

function show(id: string, w: DraftWriting | undefined): void {
  draftsInWriting.set((was) => {
    const next = new Map(was);
    if (w) next.set(id, w);
    else next.delete(id);
    return next;
  });
}

/** The parts of a draft its words decide. */
export type DraftWords = Partial<OutboundMessage> & Pick<OutboundMessage, 'bodyDraft'>;

/**
 * Write the better version of a saved draft behind the page. `write` calls the model (its words so far go to
 * `onText`) and answers with the draft's new words, or nothing when the template stays. They are saved only while the
 * draft is still exactly what was saved with the template: a draft, not edited, with the same words.
 */
export function writeLater(
  draft: Pick<OutboundMessage, 'id' | 'bodyDraft' | 'subject' | 'bodyFinal'>,
  write: (onText: (text: string) => void, stopped: () => boolean) => Promise<DraftWords | undefined>,
  saved?: () => Promise<unknown>,
  /** `edited`: the student pressed to have it written again, so their own edits as they stood give way to it */
  how: { edited?: boolean } = {},
): void {
  const before = jobs.get(draft.id);
  if (before) before.stopped = true;
  const job: Job = { stopped: false, done: Promise.resolve() };
  jobs.set(draft.id, job);
  show(draft.id, { phase: 'waiting' });
  // words arrive many times a second: the screen is told once a frame at most
  let latest = '';
  let told: ReturnType<typeof setTimeout> | undefined;
  const onText = (text: string) => {
    latest = text;
    if (job.stopped || told || !text) return;
    told = setTimeout(() => {
      told = undefined;
      if (!job.stopped && jobs.get(draft.id) === job) show(draft.id, { phase: 'writing', text: latest });
    }, 32);
  };
  job.done = inLine(async () => {
    if (job.stopped) return;
    const words = await write(onText, () => job.stopped);
    if (!words || job.stopped) return;
    const applied = await db.transaction('rw', db.outbound, async () => {
      const cur = await db.outbound.get(draft.id);
      if (job.stopped || cur?.status !== 'draft') return false;
      if (cur.bodyFinal !== undefined && !(how.edited && cur.bodyFinal === draft.bodyFinal)) return false;
      if (cur.bodyDraft !== draft.bodyDraft || (cur.subject ?? '') !== (draft.subject ?? '')) return false;
      await db.outbound.update(
        draft.id,
        how.edited ? { bodyFinal: undefined, bodyFinalHash: undefined, ...words } : words,
      );
      return true;
    });
    if (applied) await saved?.();
  })
    // the template stays: a model that is down is told in Settings (surfaceLlmFailure), never on the draft
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(told);
      if (jobs.get(draft.id) !== job) return;
      jobs.delete(draft.id);
      show(draft.id, undefined);
    });
}

/** Whether something is being written for it now. */
export const isBeingWritten = (draftId: string): boolean => jobs.has(draftId);

/** The student typed, sent or dropped it: the words they have are the draft, whatever the model still writes. */
export function keepWords(draftId: string): void {
  const job = jobs.get(draftId);
  if (!job) return;
  job.stopped = true;
  jobs.delete(draftId);
  show(draftId, undefined);
}

/** The draft once nothing is being written for it any more: for a caller that needs its final words (the chat). */
export async function settledDraft(draft: OutboundMessage): Promise<OutboundMessage> {
  const job = jobs.get(draft.id);
  if (!job) return draft;
  await job.done;
  return (await db.outbound.get(draft.id)) ?? draft;
}
