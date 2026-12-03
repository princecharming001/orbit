/** Notes: save what was said in a conversation, and say who an unmatched note was with. */
import { type ChatStage, type Person, STAGE_LABELS } from '@orbit/core';
import { db } from '../../db/schema';
import { ingestNote, mentionedPeople, noteSaysMet, rematchNote } from '../../engine/notes';
import { z } from '../../zod';
import {
  type AnyTool,
  defineTool,
  fmtWhen,
  ok,
  personRef,
  plural,
  requirePerson,
  toModel,
  wrapped,
} from './_shared';

const SOURCES = ['manual', 'wispr_capture', 'granola_email', 'upload'] as const;

/** Stages where "we talked" changes something: the chat is not yet done. */
const BEFORE_TALK: ReadonlySet<ChatStage> = new Set([
  'identified',
  'warming',
  'outreach_sent',
  'replied',
  'scheduling',
  'scheduled',
]);

/** "that Priya is training for a marathon" -> "Priya is training for a marathon". */
export function withoutLeadingThat(text: string): string {
  const t = text.trim().replace(/^that\s+(?=\S)/i, '');
  return t.charAt(0).toUpperCase() === t.charAt(0) ? t : t.charAt(0).toUpperCase() + t.slice(1);
}

const NOTE_PREFIX =
  /^\s*(?:(?:from|about|on|re)\s+(?:(?:my|our|the)\s+)?(?:(?:coffee |phone |video |zoom |quick |intro )?(?:chat|call|meeting|conversation|talk|catch[- ]?up)\s+with\s+)?|(?:my|our|the)\s+(?:(?:coffee |phone |video |zoom |quick |intro )?(?:chat|call|meeting|conversation|talk|catch[- ]?up))\s+with\s+)(.{2,50}?)\s*:\s*([\s\S]+)$/i;

/**
 * "from my chat with Lena: she leads approvals" is a command's leftover, not part of the note: the person it names
 * (when exactly one person has that name) is who the note is about, and the note is what follows the colon.
 */
export function splitNotePrefix(
  text: string,
  people: Person[],
): { text: string; person?: Person } | undefined {
  const m = NOTE_PREFIX.exec(text);
  if (!m) return undefined;
  const name = m[1]!.trim();
  const humans = people.filter((p) => p.isHuman && !p.hiddenAt);
  const exact = humans.filter(
    (p) =>
      p.displayName.toLowerCase() === name.toLowerCase() || p.firstName.toLowerCase() === name.toLowerCase(),
  );
  const hits = exact.length ? exact : mentionedPeople(name, humans).full;
  if (hits.length !== 1) return undefined;
  return { text: m[2]!.trim(), person: hits[0] };
}

async function stageOf(personId?: string) {
  if (!personId) return undefined;
  return (await db.chats.where('personId').equals(personId).toArray()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )[0]?.stage;
}

/** The one sentence after a note: what was saved, what Orbit took from it, what moved, and what is still open. */
interface NoteWords {
  who?: Person;
  matched: boolean;
  facts: number;
  promises: number;
  moved: string;
  thanks: boolean;
  askTalked: boolean;
}
function noteSentence(w: NoteWords): string {
  if (!w.who) return 'Saved, but not filed to anyone yet. Who was it with?';
  if (!w.matched)
    return `Saved in your notes, not on a person yet. Is it about ${w.who.displayName}? Say yes and I will put it on ${w.who.firstName}'s page.`;
  const found = [
    w.facts ? `${plural(w.facts, 'thing')} to remember` : '',
    w.promises ? `${plural(w.promises, 'promise')} you made` : '',
  ].filter(Boolean);
  return [
    `Saved on ${w.who.displayName}'s page.`,
    found.length ? `Orbit noted ${found.join(' and ')}.` : '',
    w.moved,
    w.thanks ? 'Your thank-you draft is ready.' : '',
    w.askTalked ? `Did you two talk? Say yes and I will move the chat on and draft a thank-you.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export const addNote = defineTool({
  name: 'add_note',
  kind: 'write',
  description:
    'Call this when the student gives notes from a conversation ("add a note from my chat with Priya: she leads payments onboarding, offered to refer me, I will send my resume by Friday"), dictates them, pastes a notetaker summary, attaches a notes file, or jots a fact about someone ("note about Mei: likes jazz"). Pass personId when they named the person; otherwise call preview_note_match first and ask if it returns several. Orbit extracts facts and promises. It moves the chat to Completed and drafts the thank-you only when the note says they talked (or talked is true); a note that is just about the person only saves what it says, and the reply asks "Did you two talk?". Orbit raises a match card when it cannot tell who the note was with.',
  input: z.object({
    text: z.string().min(1).describe('The notes, as given.'),
    source: z
      .enum(SOURCES)
      .optional()
      .describe(
        'manual (typed, default), wispr_capture (dictated), granola_email (a notetaker app summary), upload (a file).',
      ),
    personId: z.string().optional().describe('Who the conversation was with, when known.'),
    talked: z
      .boolean()
      .optional()
      .describe(
        'true only when the student says they talked or met this person (it moves the chat to Completed and drafts a thank-you). Leave out for a note that is just about the person, like a fact or something to remember.',
      ),
    when: z
      .string()
      .optional()
      .describe(
        'When the conversation happened, ISO 8601; default now. A note dated before a booked chat does not complete that chat.',
      ),
    title: z.string().optional().describe('A title for the note, optional.'),
  }),
  capabilities: ['note_save', 'note_upload_file', 'person_add_note', 'note_clear_draft'],
  progress: 'Saving your notes',
  async execute(input, ctx) {
    const everyone = await db.people.where('userId').equals(ctx.user.id).toArray();
    // "from my chat with Lena: ..." is the command's leftover: the name picks the person, the rest is the note
    const split = splitNotePrefix(input.text, everyone);
    const said = split?.text ?? input.text;
    const text = withoutLeadingThat(said);
    if (text.length < 2) throw new Error('What should the note say?');
    const person =
      input.personId || split?.person
        ? await requirePerson(ctx, (input.personId ?? split?.person?.id)!)
        : undefined;
    const when = input.when ? new Date(input.when) : ctx.now;
    if (Number.isNaN(when.getTime())) throw new Error('Orbit could not read that date. Give it as ISO 8601.');
    const before = await stageOf(person?.id);
    // a note moves the chat on only when it says they talked (or the student says so): naming the person is not that
    const talked = input.talked ?? noteSaysMet(input.text);
    const n = await ingestNote(
      ctx.user,
      {
        text,
        source: input.source ?? 'manual',
        personIds: person ? [person.id] : undefined,
        occurredAt: when.toISOString(),
        title: input.title,
        talked,
      },
      ctx.now,
    );
    const [facts, promises] = await Promise.all([
      db.facts
        .where('userId')
        .equals(ctx.user.id)
        .filter((f) => f.sourceId === n.id && !f.deletedAt)
        .toArray(),
      db.actionItems
        .where('userId')
        .equals(ctx.user.id)
        .filter((a) => a.sourceId === n.id)
        .toArray(),
    ]);
    const who = n.personIds[0] ? await db.people.get(n.personIds[0]) : undefined;
    const thanks = who
      ? await db.suggestions
          .where('userId')
          .equals(ctx.user.id)
          .filter((x) => x.status === 'pending' && x.kind === 'thank_you' && x.personId === who.id)
          .first()
      : undefined;
    const thankDraft = thanks?.outboundMessageId
      ? await db.outbound.get(thanks.outboundMessageId)
      : undefined;
    const after = await stageOf(who?.id);
    const moved = after && after !== before && who ? `Moved ${who.firstName} to ${STAGE_LABELS[after]}.` : '';
    const matched = n.matchStatus !== 'unmatched';
    // a note that is only about someone, with a chat still open: ask before moving anything
    const askTalked = matched && n.noteKind === 'mention' && !!after && BEFORE_TALK.has(after);
    const out = {
      noteId: n.id,
      matchStatus: n.matchStatus,
      noteKind: n.noteKind,
      askTalked,
      person: who ? personRef(who) : undefined,
      when: fmtWhen(n.occurredAt, ctx),
      summary: wrapped(ctx, 'note', n.summary, 400),
      facts: facts.map((f) => ({ id: f.id, type: f.type, text: wrapped(ctx, 'fact', f.text, 200) })),
      promises: promises.map((a) => ({
        actionItemId: a.id,
        text: wrapped(ctx, 'promise', a.text, 200),
        dueAt: a.dueAt,
      })),
      stage: after ? STAGE_LABELS[after] : undefined,
      thankYou: thanks
        ? {
            cardId: thanks.id,
            draftId: thanks.outboundMessageId,
            firstLine: thankDraft
              ? wrapped(ctx, 'draft', (thankDraft.bodyFinal ?? thankDraft.bodyDraft).split('\n')[0], 160)
              : undefined,
          }
        : undefined,
    };
    const summary = noteSentence({
      who,
      matched,
      facts: facts.length,
      promises: promises.length,
      moved,
      thanks: !!thanks,
      askTalked,
    });
    if (!matched) return ok('note', out, out, summary, `/notes/new?note=${n.id}`);
    return ok(
      'note',
      out,
      out,
      summary,
      who ? `/people/${who.id}${facts.length && !thanks ? '?tab=facts' : ''}` : '/inbox',
    );
  },
  toModel,
});

export const rematchNoteTool = defineTool({
  name: 'rematch_note',
  kind: 'write',
  description:
    'Call this when the student says who a note was with that Orbit could not match ("that note from Tuesday was with Priya"), when they confirm a guess ("yes, it was about Priya"), when they say they did talk with the person a note was only about ("yes we talked": talked true, so the chat moves to Completed and the thank-you is drafted), or that it was with nobody they track (no personId). Whatever a wrong guess wrote from the note is undone, and the note is processed for the chosen person.',
  input: z.object({
    noteId: z.string().describe('The note id (from the match card or list_notes).'),
    personId: z.string().optional().describe('Who it was with; leave out for "nobody I track".'),
    talked: z
      .boolean()
      .optional()
      .describe('true when the student says they talked with this person (not just a note about them).'),
  }),
  capabilities: ['note_rematch', 'card_note_match_pick'],
  progress: 'Filing the note',
  async execute(input, ctx) {
    const note = await db.notes.get(input.noteId);
    if (!note || note.userId !== ctx.user.id) throw new Error('Orbit has no note with that id.');
    const person = input.personId ? await requirePerson(ctx, input.personId) : undefined;
    const before = await stageOf(person?.id);
    await rematchNote(ctx.user, note.id, person?.id, ctx.now, { talked: input.talked });
    const fresh = (await db.notes.get(note.id))!;
    const after = await stageOf(person?.id);
    const thanks = person
      ? await db.suggestions
          .where('userId')
          .equals(ctx.user.id)
          .filter((x) => x.status === 'pending' && x.kind === 'thank_you' && x.personId === person.id)
          .first()
      : undefined;
    const out = {
      noteId: fresh.id,
      matchStatus: fresh.matchStatus,
      noteKind: fresh.noteKind,
      person: person ? personRef(person) : undefined,
      thankYou: thanks ? { cardId: thanks.id, draftId: thanks.outboundMessageId } : undefined,
    };
    const moved =
      after && after !== before && person ? ` Moved ${person.firstName} to ${STAGE_LABELS[after]}.` : '';
    return ok(
      'note',
      out,
      out,
      person
        ? input.talked
          ? `Saved on ${person.displayName}'s page.${moved}${thanks ? ' Your thank-you draft is ready.' : ''}`
          : `Saved on ${person.displayName}'s page.`
        : 'Saved without a person.',
      person ? `/people/${person.id}?tab=facts` : '/inbox',
    );
  },
  toModel,
});

export const noteTools: AnyTool[] = [addNote, rematchNoteTool];
