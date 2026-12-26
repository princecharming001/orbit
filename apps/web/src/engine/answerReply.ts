/**
 * Needs you (plan 29 §B2.3): a reply asked something only the student knows, and their one line answers it. An
 * account sends the line to the server, which drafts the reply around it; local mode writes the reply itself from the
 * answer, as a draft in the chat's thread. The Needs you card is done either way. Nothing is sent: the draft waits
 * for the student to send it.
 */
import type { OutboundMessage, ServerDraft, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { pendingSuggestions } from '../db/reads';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { mailAddress } from './mailAddress';
import { keepServerDraft } from './serverSync';

type Fail = { ok: false; message: string };

export type AnswerResult =
  | { ok: true; draft: ServerDraft; local: false }
  | { ok: true; draft: OutboundMessage; local: true }
  | Fail;

/** The student's one line answers what a reply asked: the reply drafted around it, waiting for their Send. */
export async function answerReply(
  user: User,
  req: { draftId?: string; messageId?: string; suggestionId?: string; answer: string },
  now = new Date(),
): Promise<AnswerResult> {
  const answer = req.answer.replace(/\s+/g, ' ').trim();
  if (!answer) return { ok: false, message: 'Say what the answer is, in a line.' };
  const card = req.suggestionId
    ? await db.suggestions.get(req.suggestionId)
    : (await pendingSuggestions(user.id)).find(
        (s) =>
          s.kind === 'needs_you' &&
          ((!!req.messageId && s.payload.messageId === req.messageId) ||
            (!!req.draftId && (s.payload.draftId === req.draftId || s.outboundMessageId === req.draftId))),
      );
  const messageId = req.messageId ?? (card?.payload.messageId as string | undefined);
  const draftId = req.draftId ?? (card?.payload.draftId as string | undefined);
  if (isServerUser(user.id)) {
    if (!draftId && !messageId)
      return { ok: false, message: 'Orbit does not know which reply this answers.' };
    const r = await callApi('/replies/answer', {
      ...(draftId && !messageId ? { draftId } : {}),
      ...(messageId ? { messageId } : {}),
      answer,
    });
    if (!r.ok) return { ok: false, message: r.message };
    if (card) await db.suggestions.update(card.id, { status: 'done', decidedAt: now.toISOString() });
    if (card) await settleOlderAsks(card, now);
    await keepServerDraft(r.value.draft, user.id);
    return { ok: true, draft: r.value.draft, local: false };
  }
  if (!card?.personId) return { ok: false, message: 'Orbit does not know which reply this answers.' };
  const person = await db.people.get(card.personId);
  if (!person) return { ok: false, message: 'Orbit no longer has that person.' };
  const chat = card.chatId ? await db.chats.get(card.chatId) : undefined;
  // the answer goes back where the question was asked
  const asked = messageId ? await db.messages.get(messageId) : undefined;
  const onLinkedIn = asked?.channel === 'linkedin';
  const first = person.firstName || person.displayName.split(' ')[0];
  const said = `${answer.replace(/[.!?]*$/, '')}. Happy to say more whenever works for you.`;
  const body = onLinkedIn
    ? `Hi ${first}, thanks for asking. ${said}`
    : [`Hi ${first},`, `Thanks for asking. ${said}`, `Best,\n${user.firstName ?? ''}`.trim()].join('\n\n');
  const draft: OutboundMessage = {
    id: newId('out'),
    userId: user.id,
    personId: person.id,
    chatId: chat?.id,
    suggestionId: card.id,
    goalId: chat?.goalId,
    ...(onLinkedIn
      ? { channel: 'linkedin' as const, toLinkedinUrl: person.linkedinUrl }
      : {
          channel: 'gmail' as const,
          externalThreadId: chat?.threadId
            ? (await db.threads.get(chat.threadId))?.externalThreadId
            : undefined,
          toEmail: mailAddress(person),
        }),
    kind: 'reply',
    bodyDraft: body,
    status: 'draft',
    generatedBy: 'template',
    draftedAt: now.toISOString(),
    createdAt: now.toISOString(),
  };
  await db.outbound.add(draft);
  await db.suggestions.update(card.id, {
    status: 'done',
    decidedAt: now.toISOString(),
    outboundMessageId: draft.id,
    payload: { ...card.payload, answer },
  });
  await settleOlderAsks(card, now);
  return { ok: true, draft, local: true };
}

/**
 * The person's other open questions are answered with this one: the brief shows one row per person (their newest
 * question, today.ts `oneAskPerPerson`), so an older one must not come up as a new row once it is answered.
 */
async function settleOlderAsks(
  card: { id: string; userId: string; personId?: string },
  now: Date,
): Promise<void> {
  if (!card.personId) return;
  await db.suggestions
    .where('personId')
    .equals(card.personId)
    .filter(
      (s) =>
        s.id !== card.id &&
        s.userId === card.userId &&
        s.kind === 'needs_you' &&
        s.status === 'pending' &&
        !s.payload.closed,
    )
    .modify({ status: 'done', decidedAt: now.toISOString() });
}
