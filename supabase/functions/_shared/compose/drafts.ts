/**
 * orbit.drafts rows as the API returns them (ServerDraft), and the lookups the draft routes share.
 */
import type { ServerDraft } from '@orbit/core/server/api';
import type { MessageKind } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { iso } from '../rows.ts';
import { askUserMarkers } from './prompts.ts';

export type DraftRow = Record<string, unknown> & {
  id: string;
  user_id: string;
  person_id: string;
  chat_id: string | null;
  goal_id: string | null;
  channel: 'gmail' | 'linkedin';
  kind: string;
  subject: string | null;
  body: string;
  /** plan 29 §B2.4: the body as Orbit composed it; a different body at approval is the student's edit */
  body_original?: string | null;
  status: ServerDraft['status'];
  ask: DraftMeta | null;
  hooks: { text: string; sourceId: string }[];
  via: Record<string, unknown> | null;
  thread_external_id: string | null;
  in_reply_to: string | null;
  autonomy_level: number;
  send_at: Date | string | null;
  sent_at: Date | string | null;
  provider_message_id: string | null;
  error: string | null;
  cancel_reason: string | null;
  validator: ServerDraft['validator'];
  generated_by: string;
  prompt_version: string | null;
  /** plan 29 §B3: not sent before this (the evening review), which rung sent it on its own, how it ended */
  review_until: Date | string | null;
  auto_rung: string | null;
  outcome: string | null;
  /** plan 29 §B2.3: the slot starts this draft offered, and what only the student can fill in before it goes */
  offered_slots: unknown[] | null;
  needs: string[] | null;
  created_at: Date | string;
  updated_at: Date | string;
};

/** What drafts.ask holds: the ask, plus what the send path needs to know about how the draft came to be. */
export interface DraftMeta {
  kind: string;
  /** plan 43 §4: shown in the draft box before it goes (an Instagram message that lands in their requests) */
  note?: string;
  text: string;
  /** the inbound message a reply answers */
  replyToMessageId?: string;
  /** slot starts offered in the message (a time beyond these is a new commitment, §14.6) */
  slots?: string[];
  /** why cadence drafted it */
  reason?: string;
  /** the compliance footer added to a sales first touch (§7.7) */
  footer?: string;
  /** a mass outreach message (plan 47 §0): never a sales first touch, so it needs no address or footer to go */
  outreach?: true;
  /** what they asked that Orbit holds no answer to: the draft is whole and leaves it open */
  question?: string;
  /** the student's answer the reply was drafted around (plan 29 §B2.3) */
  answer?: string;
  /** the booked time this reply confirms (plan 29 §B2.3) */
  confirms?: { start: string; label: string };
  /**
   * 'student': approved for a send time the student picked themselves (Schedule send). 'after_accept': a LinkedIn
   * follow-up approved with its connection request, due a few minutes after the person accepted (accepted_at)
   */
  send_time?: 'student' | 'after_accept';
  /** the press that sent the connection request approved these words to go once they accept (core linkedin/afterAccept) */
  after_accept?: { hash: string; approved_at: string };
  /** when Orbit saw the person accept the request this message follows */
  accepted_at?: string;
}

export function toServerDraft(r: DraftRow): ServerDraft {
  return {
    id: r.id,
    personId: r.person_id,
    chatId: r.chat_id ?? null,
    goalId: r.goal_id ?? null,
    channel: r.channel,
    kind: r.kind as MessageKind,
    subject: r.subject ?? null,
    body: r.body,
    status: r.status,
    sendAt: iso(r.send_at),
    sentAt: iso(r.sent_at),
    error: r.error ?? null,
    ...(r.status === 'cancelled' && r.cancel_reason ? { cancelReason: r.cancel_reason } : {}),
    validator: r.validator ?? null,
    generatedBy: r.generated_by === 'llm' ? 'llm' : 'template',
    hooks: Array.isArray(r.hooks) ? r.hooks : [],
    // the column says what is missing; a marker still in the body (an older draft) says the same
    needsInput: [
      ...new Set([
        ...askUserMarkers(`${r.subject ?? ''}\n${r.body}`),
        ...(Array.isArray(r.needs) && r.needs.length && r.ask?.question ? [r.ask.question] : []),
      ]),
    ],
    ...(Array.isArray(r.attachments) && r.attachments.length
      ? { attachments: r.attachments as NonNullable<ServerDraft['attachments']> }
      : {}),
    // plan 43 §4: what the draft box says first (an Instagram message to someone who does not follow the student)
    ...(typeof r.ask?.note === 'string' ? { note: r.ask.note } : {}),
    // approved for a time the student picked themselves (Schedule send)
    ...(r.status === 'approved' && r.ask?.send_time === 'student' ? { pickedTime: true } : {}),
    // a LinkedIn follow-up approved with its connection request, and when they accepted (core linkedin/afterAccept)
    ...(r.ask?.after_accept?.hash
      ? { afterAccept: { hash: r.ask.after_accept.hash, approvedAt: r.ask.after_accept.approved_at } }
      : {}),
    ...(typeof r.ask?.accepted_at === 'string' ? { acceptedAt: r.ask.accepted_at } : {}),
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

export async function loadDraft(db: Db, userId: string, draftId: unknown): Promise<DraftRow> {
  if (typeof draftId !== 'string' || !/^[0-9a-f-]{36}$/i.test(draftId))
    throw new HttpError(400, 'bad_request', 'draftId is required');
  const [r] = await db.sql<DraftRow>`
    select * from orbit.drafts where id = ${draftId}::uuid and user_id = ${userId}::uuid`;
  if (!r) throw new HttpError(404, 'not_found', 'no such draft');
  return r;
}

export async function draftById(db: Db, draftId: string): Promise<DraftRow | undefined> {
  const [r] = await db.sql<DraftRow>`select * from orbit.drafts where id = ${draftId}::uuid`;
  return r;
}
