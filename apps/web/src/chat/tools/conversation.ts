/**
 * show_conversation: what someone actually said. "What did John say", "show my chat with Maya", "what was the last
 * message from Priya" get the last few messages with them in order, both directions, every channel Orbit reads
 * (email and LinkedIn; texts stay counts only), as a thread card: who wrote, the channel, when, and the words
 * themselves, never a paraphrase. The card's main button drafts a reply in the chat, and it links to the whole
 * conversation on their page.
 *
 * The model reads the same messages (wrapped as untrusted text) only to say a one-line gist; the card shows them.
 * Asked about someone by name, a cold pitch is shown like anyone else: Orbit only never raises them on its own.
 */
import type { Person } from '@orbit/core';
import { stripQuotedReply } from '@orbit/core';
import { conversationWith, textInstead } from '../../engine/conversation';
import { z } from '../../zod';
import type { ThreadData, ThreadMessage } from '../ui/cards/ThreadCard';
import { type AnyTool, defineTool, fmtWhen, ok, personRef, requirePerson, toModel, wrapped } from './_shared';

/** messages the card shows by default, and the most it ever holds */
export const THREAD_DEFAULT = 5;
export const THREAD_MAX = 12;
/** what the model reads of each message, for its one-line gist */
const MODEL_CHARS = 600;

/** The words of a message for the card: an email without the quoted thread under it. */
function wordsOf(m: { channel: string; text: string; subject?: string; snippet?: string }): string {
  const text = (m.channel === 'gmail' ? stripQuotedReply(m.text) : m.text).trim();
  return text || textInstead(m as Parameters<typeof textInstead>[0]);
}

/** The person's role under their name: "COO at WellSprings". */
const roleOf = (p: Person) =>
  [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ') || p.headline || undefined;

/** The thread card's data for one person: their last `limit` messages either way, oldest first. */
export async function threadFor(userId: string, person: Person, limit = THREAD_DEFAULT): Promise<ThreadData> {
  const all = (await conversationWith(userId, person.id)).filter((m) => m.channel !== 'text');
  const shown = all.slice(-limit);
  const messages: ThreadMessage[] = shown.map((m) => ({
    id: m.id,
    out: m.out,
    channel: m.channel === 'linkedin' ? 'linkedin' : 'email',
    at: m.at,
    text: wordsOf(m),
    ...(m.subject ? { subject: m.subject } : {}),
    ...(m.pending ? { pending: true } : {}),
  }));
  const last = all.at(-1);
  return {
    personId: person.id,
    name: person.displayName,
    firstName: person.firstName || person.displayName.split(' ')[0] || person.displayName,
    ...(person.photoUrl ? { photoUrl: person.photoUrl } : {}),
    ...(person.linkedinUrl ? { linkedinUrl: person.linkedinUrl } : {}),
    ...(roleOf(person) ? { role: roleOf(person) } : {}),
    messages,
    total: all.length,
    waiting: !!last && !last.out,
    href: `/people/${person.id}`,
    fullHref: `/people/${person.id}?tab=conversation`,
  };
}

export const showConversation = defineTool({
  name: 'show_conversation',
  kind: 'read',
  description:
    'Call this when the student asks what someone said or wrote ("what did John say", "what was the last message from Maya", "show my chat with Priya", "read me her email"), and whenever your answer says someone wrote to the student or is waiting on a reply: the card shows their actual messages, so the student never has to ask. Returns the last few messages with that person in order, both directions, email and LinkedIn, with a Reply button. The card shows the words; you give a one-line gist and never paste the messages again. Needs a personId from search_people or the context.',
  input: z.object({
    personId: z.string().describe('The person id (from search_people or the context).'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(THREAD_MAX)
      .optional()
      .describe(`How many of the latest messages to show (default ${THREAD_DEFAULT}).`),
  }),
  capabilities: ['person_messages_view'],
  progress: 'Reading your messages',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const ui = await threadFor(ctx.user.id, person, input.limit ?? THREAD_DEFAULT);
    const first = ui.firstName;
    const model = {
      person: personRef(person),
      waitingOnYou: ui.waiting,
      shown: ui.messages.length,
      total: ui.total,
      messages: ui.messages.map((m) => ({
        from: m.out ? 'student' : first,
        channel: m.channel === 'linkedin' ? 'LinkedIn' : 'email',
        when: fmtWhen(m.at, ctx),
        subject: m.subject ? wrapped(ctx, 'email', m.subject, 160) : undefined,
        text: wrapped(ctx, m.channel === 'linkedin' ? 'linkedin_message' : 'email', m.text, MODEL_CHARS),
        sending: m.pending || undefined,
      })),
      note: 'The card shows these messages word for word, with a Reply button. Say in one line what they said or asked, in your own words; never paste the messages, never judge them. Draft a reply only when the student asks.',
    };
    const summary = ui.messages.length
      ? ui.waiting
        ? `${person.displayName} wrote last. The card shows ${ui.messages.length === 1 ? 'their message' : `the last ${ui.messages.length} messages`}.`
        : `The last ${ui.messages.length === 1 ? 'message' : `${ui.messages.length} messages`} with ${person.displayName}.`
      : `No email or LinkedIn messages with ${person.displayName} in Orbit yet.`;
    return ok('thread', ui, model, summary, ui.fullHref);
  },
  toModel,
});

export const conversationTools: AnyTool[] = [showConversation];
