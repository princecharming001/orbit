/**
 * The long jobs of an outreach (writing the rest of a group, sending) and how far each is. They live outside the card,
 * so a chat scrolled away or left and opened again finds them still going, and a second press joins the first.
 */
import { useSyncExternalStore } from 'react';
import { type GroupWritten, writeGroup } from '../../../../engine/outreachBatch';
import { type SendOutreachResult, sendOutreach } from '../../../../engine/outreachSend';

export interface Job {
  done: number;
  total: number;
  running: boolean;
  /** Stop was pressed: the one on its way finishes first */
  stopping?: boolean;
  wrote?: GroupWritten;
  sent?: SendOutreachResult;
}

const jobs = new Map<string, Job>();
const stops = new Map<string, AbortController>();
const listeners = new Set<() => void>();

const put = (key: string, job: Job | undefined) => {
  if (job) jobs.set(key, job);
  else jobs.delete(key);
  for (const l of listeners) l();
};
const listen = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const useJob = (key: string): Job | undefined => useSyncExternalStore(listen, () => jobs.get(key));

/** Every group's writing at once: a new array only when one of them changed. */
export function useWriting(batchId: string, groupIds: string[]): Map<string, Job> {
  const read = () => groupIds.map((g) => jobs.get(writeKey(batchId, g)));
  const seen = useSyncExternalStore(listen, () => {
    const now = read();
    const last = snapshots.get(batchId);
    if (last && last.length === now.length && last.every((j, i) => j === now[i])) return last;
    snapshots.set(batchId, now);
    return now;
  });
  return new Map(groupIds.flatMap((g, i) => (seen[i] ? [[g, seen[i]] as const] : [])));
}
const snapshots = new Map<string, (Job | undefined)[]>();

const writeKey = (batchId: string, groupId: string) => `write:${batchId}:${groupId}`;
export const sendKey = (batchId: string) => `send:${batchId}`;

const lookAgain = new Set<string>();

/** Write everyone in a group who has no message yet, or an old one. The student approved its sample, or wrote it. */
export async function writeRest(batchId: string, groupId: string): Promise<void> {
  const key = writeKey(batchId, groupId);
  if (jobs.get(key)?.running) {
    // what they are told may have changed since it started: it looks again when it is done
    lookAgain.add(key);
    return;
  }
  let wrote: GroupWritten;
  do {
    lookAgain.delete(key);
    put(key, { done: 0, total: 0, running: true });
    wrote = await writeGroup(batchId, groupId, {
      onProgress: (done, total) => put(key, { done, total, running: true }),
    }).catch((): GroupWritten => ({ ok: false, error: 'Orbit could not write these. Try again.' }));
  } while (lookAgain.has(key));
  const at = jobs.get(key);
  put(key, { done: at?.done ?? 0, total: at?.total ?? 0, running: false, wrote });
}

/** The press on Send, for exactly these people. */
export async function send(
  batchId: string,
  personIds: string[],
  pastSafe: boolean,
): Promise<SendOutreachResult> {
  const key = sendKey(batchId);
  const stop = new AbortController();
  stops.set(key, stop);
  put(key, { done: 0, total: personIds.length, running: true });
  const sent = await sendOutreach(batchId, {
    personIds,
    ...(pastSafe ? { pastSafe: true } : {}),
    signal: stop.signal,
    onProgress: (done, total) => put(key, { ...jobs.get(key), done, total, running: true }),
  }).catch(
    (): SendOutreachResult => ({
      sent: [],
      requested: [],
      failed: [],
      left: personIds,
      error: 'That did not work. Try again.',
    }),
  );
  const at = jobs.get(key);
  put(key, { done: at?.done ?? 0, total: at?.total ?? 0, running: false, sent });
  stops.delete(key);
  return sent;
}

export function stopSending(batchId: string): void {
  const key = sendKey(batchId);
  stops.get(key)?.abort();
  const job = jobs.get(key);
  if (job?.running) put(key, { ...job, stopping: true });
}
