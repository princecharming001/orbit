/**
 * Needs you in the chat (plan 29 §B2.3): the student's answer to a question someone asked in a reply. Orbit drafts the
 * reply around the answer; nothing is sent until the student sends it.
 */
import { db } from '../../db/schema';
import { answerReply } from '../../engine/answerReply';
import { listReplies } from '../../engine/replies';
import { isServerUser } from '../../integrations/orbitApi';
import { z } from '../../zod';
import { type AnyTool, defineTool, ok, toModel, wrapped } from './_shared';

export const answerReplyTool = defineTool({
  name: 'answer_reply',
  kind: 'write',
  description:
    'Call this when the student answers a question someone asked in a reply ("answer Dan: yes, applied Monday", "tell Priya I am a junior"). Give the person\'s name or the messageId from list_replies, and the answer in the student\'s words. Orbit drafts the reply around the answer; nothing is sent until they approve it. Only for replies under Needs you.',
  input: z.object({
    personName: z.string().optional().describe('Who asked (as the student says it).'),
    messageId: z.string().optional().describe('The reply (from list_replies).'),
    answer: z.string().min(1).max(600).describe("The student's answer, in their words."),
  }),
  capabilities: ['reply_answer'],
  progress: 'Drafting the reply around your answer',
  async execute(input, ctx) {
    const cards = await db.suggestions
      .where('userId')
      .equals(ctx.user.id)
      .filter((s) => s.kind === 'needs_you' && s.status === 'pending' && !s.payload.closed)
      .toArray();
    const want = (input.personName ?? '').toLowerCase().trim();
    // "Dan" names Daniel: a word of the name that starts with the word said, or the other way round
    const named = (name: string) =>
      !!want &&
      name
        .toLowerCase()
        .split(/\s+/)
        .some((w) => want.split(/\s+/).some((v) => v.length >= 3 && (w.startsWith(v) || v.startsWith(w))));
    const card =
      cards.find((s) => input.messageId && s.payload.messageId === input.messageId) ??
      cards.find((s) => named(String(s.payload.personName ?? ''))) ??
      (cards.length === 1 && !want && !input.messageId ? cards[0] : undefined);
    // the card's own message wins over an id the model passed: a wrong id would answer nothing
    let messageId = (card?.payload.messageId as string | undefined) ?? input.messageId;
    if (!card && isServerUser(ctx.user.id)) {
      // the card may not have reached this browser yet: the server's replies know the question
      const known = await listReplies(ctx.user);
      const open = known.ok ? known.replies.filter((x) => x.replyClass === 'question' && !x.answer) : [];
      const hit =
        open.find((x) => !!messageId && x.messageId === messageId) ??
        open.find((x) => named(x.personName)) ??
        (open.length === 1 ? open[0] : undefined);
      messageId = hit?.messageId;
    }
    if (!card && !messageId) {
      const waiting = cards.map((c) => String(c.payload.personName ?? 'someone'));
      const text = waiting.length
        ? `Which one? Waiting on you: ${waiting.join(', ')}.`
        : 'Nothing is waiting on an answer from you right now.';
      return ok('text', { waiting }, { waiting, answered: false }, text, '/inbox');
    }
    const r = await answerReply(
      ctx.user,
      { suggestionId: card?.id, messageId, answer: input.answer },
      ctx.now,
    );
    if (!r.ok) throw new Error(r.message);
    const name = String(card?.payload.personName ?? input.personName ?? 'them');
    const first = name.split(' ')[0];
    const body = r.local ? r.draft.bodyDraft : r.draft.body;
    const personId = r.local ? r.draft.personId : r.draft.personId;
    const data = {
      draftId: r.draft.id,
      person: name,
      body: wrapped(ctx, 'draft', body, 1500),
      textToPaste: body,
      answer: input.answer,
      sent: false,
      status: r.local ? r.draft.status : r.draft.status,
    };
    const summary = `Drafted the reply to ${first} around your answer. Nothing is sent until you approve it${r.local ? ' in Drafts' : ' in Drafts, Replies'}.`;
    // the draft itself goes in the thread, so the student reads what it says before approving; the server's copy is
    // in this browser by now (keepServerDraft), under the same id
    const saved = await db.outbound.get(r.draft.id);
    const person = personId ? await db.people.get(personId) : undefined;
    if (saved)
      return ok(
        'draft',
        { ...data, draft: saved, person },
        { ...data, body: wrapped(ctx, 'draft', body, 1500), shownAsCard: true },
        summary,
        `/inbox?draft=${saved.id}`,
      );
    return ok(
      'text',
      data,
      { ...data, body: wrapped(ctx, 'draft', body, 1500) },
      `${summary}\n\n${body}`,
      personId ? `/people/${personId}?tab=messages` : '/inbox',
    );
  },
  toModel,
});

export const needsYouTools: AnyTool[] = [answerReplyTool];
