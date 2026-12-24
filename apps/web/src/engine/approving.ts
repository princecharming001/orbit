import type { DraftWrite, OutboundStatus } from '@orbit/core';
import { db } from '../db/schema';

/**
 * Emails the student has pressed Send on whose approval is still on its way to the server. The page already reads as
 * sent; this is what finishes the job whatever happens next: kept in this browser until the server has answered, so a
 * tab closed in the middle picks it up at the next start (`resumeApprovals` in send.ts), and an Undo pressed in the
 * middle is carried out once there is something to stop. The server approves a draft once however often it is asked
 * (its id is the key), so asking again never sends it twice.
 */
export interface Approving {
  id: string;
  userId: string;
  personId: string;
  serverId: string;
  /** when the student pressed Send */
  at: string;
  /** `cancel`: they pressed Undo before the server had answered, so it has to be told to stop */
  step: 'approve' | 'cancel';
  /** the words as they go, with the note under an intro ask */
  body: string;
  /** the words as the student left them */
  typed: string;
  subject?: string;
  undoMs: number;
  /** the time they picked (Schedule send) */
  sendAt?: string;
  write?: DraftWrite;
  /** they chose, on this press, to go past the safe daily amount */
  pastSafe?: boolean;
  /** their first name, for what is said when it does not go */
  who: string;
  /** what the draft was before, to put back when the server refuses */
  was: { status: OutboundStatus; approvedAt?: string };
}

const keyOf = (userId: string, id: string) => `approving:${userId}:${id}`;

export const keepApproving = (a: Approving) => db.kv.put({ key: keyOf(a.userId, a.id), value: a });
export const forgetApproving = (a: Pick<Approving, 'userId' | 'id'>) => db.kv.delete(keyOf(a.userId, a.id));
export async function keptApprovals(userId: string): Promise<Approving[]> {
  const rows = await db.kv.where('key').startsWith(`approving:${userId}:`).toArray();
  return rows.map((r) => r.value as Approving);
}

export interface ApprovalJob {
  /** the student pressed Undo: nothing the server answers may bring it back */
  undone: boolean;
  /** the server has answered, so an Undo goes the usual way */
  landed: boolean;
  done: Promise<void>;
}
/** The ones this tab is working on, by draft id. */
export const approvalJobs = new Map<string, ApprovalJob>();

/**
 * A pull that read the draft before the press reached the server says what the student has already changed: the row
 * here stays as they left it until the server has heard.
 */
export function staysAsPressed(id: string, serverStatus: unknown): boolean {
  const job = approvalJobs.get(id);
  if (!job) return false;
  if (job.undone) return serverStatus === 'approved' || serverStatus === 'scheduled';
  return !job.landed && ['draft', 'failed', 'cancelled'].includes(String(serverStatus));
}

const locks = (): LockManager | undefined =>
  (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
const lockOf = (id: string) => `orbit-approving:${id}`;

/** One tab at a time works on a draft's approval. */
export function holdApproval<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const l = locks();
  return l?.request ? (l.request(lockOf(id), fn) as Promise<T>) : fn();
}

/** Another tab is still at it. */
export async function heldElsewhere(id: string): Promise<boolean> {
  const l = locks();
  if (!l?.request) return false;
  return (await l.request(lockOf(id), { ifAvailable: true }, async (got) => !got)) as boolean;
}
