import { type ChatStage, canTransition } from '@orbit/core';
import { ensureChat } from '../../../../supabase/functions/_shared/sourcing/run.ts';
import { HttpError } from '../db.ts';
import { findPerson, nameOf } from '../network/find.ts';
import { clean, joined, line } from '../text.ts';
import { tool } from '../tool.ts';
import { readTime, timeZoneOf } from '../when.ts';

/** The longest notes the app itself saves. */
const MAX_NOTES = 20_000;

/** The board's columns as the student sees them. */
const STAGES = {
  to_contact: 'identified',
  reached_out: 'outreach_sent',
  replied: 'replied',
  scheduling: 'scheduling',
  scheduled: 'scheduled',
  talked: 'completed',
  followed_up: 'followed_up',
  staying_in_touch: 'nurturing',
  declined: 'declined',
  no_response: 'no_response',
  archived: 'archived',
} as const satisfies Record<string, ChatStage>;

const KNOWN_AS = [
  'recruiter',
  'alumni',
  'peer',
  'mentor',
  'professor',
  'family_friend',
  'colleague',
  'other',
];

interface Args {
  person: string;
  add_note?: string;
  meeting_notes?: { text: string; title?: string; date?: string };
  stage?: keyof typeof STAGES;
  closeness?: number;
  known_as?: string;
  tags?: string[];
  talked?: boolean;
  do_not_contact?: boolean;
  hidden?: boolean;
}

export const updatePerson = tool<Args>({
  name: 'update_person',
  title: 'Update a person',
  description:
    'Change what Orbit keeps about one person when the student says so: add a note, save notes from a call, move them to another stage, how close they are, tags, whether they have talked, or not to contact them.',
  input: {
    type: 'object',
    properties: {
      person: { type: 'string', maxLength: 120, description: 'Name or id.' },
      add_note: { type: 'string', maxLength: 4000, description: 'Added below the notes already there.' },
      meeting_notes: {
        type: 'object',
        description: 'Notes from a call or meeting with them.',
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 50_000 },
          title: { type: 'string', maxLength: 300 },
          date: { type: 'string', maxLength: 30, description: 'When it was (2026-12-20). Default today.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      stage: { type: 'string', enum: Object.keys(STAGES) },
      closeness: {
        type: 'integer',
        minimum: 1,
        maximum: 5,
        description: "The student's own rating: 1 barely know them, 5 very close.",
      },
      known_as: { type: 'string', enum: KNOWN_AS, description: 'How the student knows them.' },
      tags: {
        type: 'array',
        maxItems: 50,
        items: { type: 'string', maxLength: 60 },
        description: 'Replaces their tags.',
      },
      talked: { type: 'boolean', description: 'Whether they have really talked (a call Orbit cannot see).' },
      do_not_contact: { type: 'boolean', description: 'true: Orbit never writes to them.' },
      hidden: {
        type: 'boolean',
        description: 'true: hide them everywhere in Orbit. false: show them again.',
      },
    },
    required: ['person'],
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, destructive: true, idempotent: false },
  async run(c, a) {
    const { person: p } = await findPerson(c, a.person);
    const now = c.now();
    const at = now.toISOString();
    const did: string[] = [];
    const [row] = await c.db.sql<{ display_name: string; notes: number }>`
      select display_name, coalesce(length(notes), 0) as notes from orbit.people where id = ${p.id}::uuid and user_id = ${c.userId}::uuid`;
    const person: Record<string, unknown> = {};
    const changes: { table: string; id: string; row: Record<string, unknown> }[] = [];
    if (a.add_note?.trim()) {
      const note = clean(a.add_note).trim();
      // the same note saved twice is one note
      if (Number(row!.notes) + note.length >= MAX_NOTES)
        throw new HttpError(
          400,
          'too_long',
          'Their notes are full. Shorten them on their page in Orbit first.',
        );
      // added in the database itself, so two notes at the same moment both stay
      await c.db.sql`
        update orbit.people set notes = concat_ws(E'\\n', nullif(btrim(notes), ''), ${note}::text)
         where id = ${p.id}::uuid and user_id = ${c.userId}::uuid
           and strpos(coalesce(notes, ''), ${note}::text) = 0`;
      did.push('note added');
    }
    if (a.known_as) {
      person.relationshipType = a.known_as;
      did.push(`known as ${a.known_as.replace(/_/g, ' ')}`);
    }
    if (a.tags) {
      person.tags = [...new Set(a.tags.map((t) => line(t, 60)).filter(Boolean))];
      did.push('tags saved');
    }
    if (a.talked !== undefined) {
      person.contactMark = { verdict: a.talked ? 'talked' : 'not', by: 'student', at };
      did.push(a.talked ? 'marked as talked to' : 'marked as not talked to');
    }
    if (a.do_not_contact !== undefined) {
      person.doNotContact = a.do_not_contact;
      did.push(a.do_not_contact ? 'Orbit will not write to them' : 'Orbit may write to them again');
    }
    if (a.hidden !== undefined) {
      person.hiddenAt = a.hidden ? at : null;
      did.push(a.hidden ? 'hidden' : 'shown again');
    }
    if (Object.keys(person).length)
      changes.push({ table: 'people', id: p.id, row: { displayName: row!.display_name, ...person } });
    if (a.closeness) {
      changes.push({ table: 'tie_labels', id: p.id, row: { closeness: a.closeness } });
      did.push(`closeness ${a.closeness} of 5`);
    }
    if (a.meeting_notes) {
      const when = a.meeting_notes.date ? readTime(a.meeting_notes.date, await timeZoneOf(c)) : now;
      changes.push({
        table: 'notes',
        id: crypto.randomUUID(),
        row: {
          personIds: [p.id],
          source: 'manual',
          title: line(a.meeting_notes.title, 300) || `Notes with ${nameOf(p)}`,
          occurredAt: when.toISOString(),
          rawText: clean(a.meeting_notes.text).trim(),
        },
      });
      did.push('call notes saved');
    }
    if (a.stage) {
      const to: ChatStage = STAGES[a.stage];
      const chatId = await openChat(c.db, c.userId, p.id, now);
      const [chat] = await c.db.sql<{
        stage: ChatStage;
        stage_entered_at: Date;
        data: Record<string, unknown> | null;
      }>`
        select stage, stage_entered_at, data from orbit.chats where id = ${chatId}::uuid`;
      if (chat && chat.stage !== to) {
        if (!canTransition(chat.stage, to, 'user'))
          throw new HttpError(
            409,
            'bad_stage',
            `They cannot move from ${chat.stage.replace(/_/g, ' ')} to ${a.stage}.`,
          );
        const data = { ...(chat.data ?? {}) };
        if (to === 'completed' && !data.completedAt) data.completedAt = at;
        if (to === 'followed_up' && !data.followedUpAt) data.followedUpAt = at;
        changes.push(
          {
            table: 'chats',
            id: chatId,
            row: {
              personId: p.id,
              stage: to,
              stageEnteredAt: at,
              data,
              archivedAt: to === 'archived' ? at : null,
            },
          },
          {
            table: 'stage_events',
            id: crypto.randomUUID(),
            row: {
              chatId,
              fromStage: chat.stage,
              toStage: to,
              status: 'applied',
              actor: 'user',
              reason: 'user:assistant',
              confidence: 1,
              decidedAt: at,
            },
          },
        );
      }
      did.push(`stage is ${a.stage.replace(/_/g, ' ')}`);
    }
    if (!did.length) throw new HttpError(400, 'bad_request', 'Say what to change.');
    if (changes.length) await c.save(changes);
    return { text: joined(`${nameOf(p)} (id ${p.id}): ${did.join(', ')}.`) };
  },
});

async function openChat(db: Parameters<typeof ensureChat>[0], userId: string, personId: string, now: Date) {
  const [open] = await db.sql<{ id: string }>`
    select id from orbit.chats where user_id = ${userId}::uuid and person_id = ${personId}::uuid
     order by (archived_at is null) desc, created_at desc limit 1`;
  return open?.id ?? ensureChat(db, userId, personId, null, now, { source: 'manual', reason: 'assistant' });
}
