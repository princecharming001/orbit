/**
 * "Tell Orbit what to change" on a group's sample: each change is a tag in the student's words, and the sample is
 * written again from its words before any change with all of them. Everyone written after it gets them too. A change
 * that could not be made is not kept, so a tag that shows is one the sample has.
 */
import { type BatchRow, db } from '../db/schema';
import { changeBatch, outreachFrozen } from './batch';
import { inTurn, makeChanges, type SampleResult } from './outreachBatch';
import { groupIn } from './outreachGroups';

export const MAX_CHANGES = 6;
export const CHANGE_MAX = 160;

const clean = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, CHANGE_MAX).trimEnd();
const at = (list: string[] | undefined, text: string) =>
  (list ?? []).findIndex((c) => c.toLowerCase() === text.toLowerCase());

/** The sample as it is, when it can still be changed. */
async function sampleNow(batchId: string, groupId: string): Promise<SampleResult> {
  const b: BatchRow | undefined = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  if (!g) return { ok: false, error: 'That group is gone.' };
  if (g.mode === 'mine') return { ok: false, error: 'You wrote this one yourself, so change it there.' };
  const draft = g.sample && (await db.outbound.get(g.sample.draftId));
  if (!draft) return { ok: false, error: 'Write the sample first.' };
  if (draft.status !== 'cancelled' && outreachFrozen(draft))
    return { ok: false, error: 'This one has already gone. Try someone else for a new sample.' };
  return { ok: true, personId: draft.personId, draft };
}

const setChanges = (batchId: string, groupId: string, edit: (list: string[]) => string[]) =>
  changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (!g) return;
    const next = edit(g.changes ?? []);
    if (next.length) g.changes = next;
    else delete g.changes;
  });

/** One more change. An empty one, or one that is there already, changes nothing. */
export async function addChange(batchId: string, groupId: string, text: string): Promise<SampleResult> {
  const change = clean(text);
  const start = await sampleNow(batchId, groupId);
  if (!start.ok || !change) return start;
  let state: 'added' | 'there' | 'full' = 'added';
  await setChanges(batchId, groupId, (list) => {
    if (at(list, change) >= 0) state = 'there';
    else if (list.length >= MAX_CHANGES) state = 'full';
    else return [...list, change];
    return list;
  });
  if ((state as string) === 'there') return start;
  if ((state as string) === 'full')
    return { ok: false, error: `${MAX_CHANGES} changes at most. Take one away first.` };
  const r = await inTurn(groupId, () => makeChanges(batchId, groupId));
  if (r.ok && !r.notApplied?.includes(change)) return r;
  await setChanges(batchId, groupId, (list) => list.filter((_, i) => i !== at(list, change)));
  return r.ok ? { ok: false, error: 'Orbit cannot make that change here. Edit the message instead.' } : r;
}

/** Take a change away: the sample is written again with the ones left, or is back as it was when none are. */
export async function removeChange(batchId: string, groupId: string, text: string): Promise<SampleResult> {
  const start = await sampleNow(batchId, groupId);
  if (!start.ok) return start;
  let was = -1;
  let change = '';
  await setChanges(batchId, groupId, (list) => {
    was = at(list, clean(text));
    change = list[was] ?? '';
    return list.filter((_, i) => i !== was);
  });
  if (was < 0) return start;
  const r = await inTurn(groupId, () => makeChanges(batchId, groupId));
  if (!r.ok)
    await setChanges(batchId, groupId, (list) =>
      at(list, change) >= 0 ? list : [...list.slice(0, was), change, ...list.slice(was)],
    );
  return r;
}
