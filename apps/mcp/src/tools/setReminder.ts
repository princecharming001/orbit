import { HttpError, isUuid } from '../db.ts';
import { findPerson, nameOf } from '../network/find.ts';
import { day, line } from '../text.ts';
import { tool } from '../tool.ts';
import { readTime, timeZoneOf } from '../when.ts';

export const setReminder = tool<{
  text?: string;
  due?: string;
  person?: string;
  reminder_id?: string;
  done?: boolean;
}>({
  name: 'set_reminder',
  title: 'Set a reminder',
  description:
    "Add a reminder to the student's Orbit, or change, move or finish one (pass its reminder_id from get_today or get_person). It shows on their Today page.",
  input: {
    type: 'object',
    properties: {
      text: { type: 'string', maxLength: 500, description: 'What to do. Needed for a new one.' },
      due: {
        type: 'string',
        maxLength: 40,
        description: "2027-01-15, or 2027-01-15 14:30, in the student's own time zone.",
      },
      person: { type: 'string', maxLength: 120, description: 'Who it is about: name or id.' },
      reminder_id: { type: 'string', maxLength: 60, description: 'To change one that exists.' },
      done: { type: 'boolean', description: 'true: finished. false: open again.' },
    },
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, idempotent: true },
  async run(c, a) {
    const tz = await timeZoneOf(c);
    const now = c.now();
    const due = a.due ? readTime(a.due, tz) : undefined;
    const who = a.person ? (await findPerson(c, a.person)).person : undefined;
    const text = line(a.text, 500);
    let id = a.reminder_id;
    let kept = false;
    let was: { text: string; due_at: Date | null } | undefined;
    if (id) {
      if (isUuid(id))
        [was] = await c.db.sql<{ text: string; due_at: Date | null }>`
          select text, due_at from orbit.action_items
           where id = ${id}::uuid and user_id = ${c.userId}::uuid and deleted_at is null`;
      if (!was) throw new HttpError(404, 'not_found', 'There is no reminder with that id.');
    } else {
      if (!text) throw new HttpError(400, 'bad_request', 'Say what to be reminded of.');
      const [same] = await c.db.sql<{ id: string }>`
        select id from orbit.action_items
         where user_id = ${c.userId}::uuid and status = 'open' and deleted_at is null and lower(text) = lower(${text})
           and person_id is not distinct from ${who?.id ?? null}::uuid
           and (${due ?? null}::timestamptz is null or due_at is null or due_at = ${due ?? null}::timestamptz) limit 1`;
      if (!same && a.done)
        throw new HttpError(
          404,
          'not_found',
          'There is no open reminder with those words. Pass its reminder_id.',
        );
      id = same?.id ?? crypto.randomUUID();
      kept = !!same;
    }
    await c.save([
      {
        table: 'action_items',
        id,
        row: {
          text: text || was!.text,
          ...(due ? { dueAt: due.toISOString() } : {}),
          ...(who ? { personId: who.id } : {}),
          ...(a.done !== undefined ? { status: a.done ? 'done' : 'open' } : {}),
          ...(was || kept ? {} : { createdAt: now.toISOString() }),
        },
      },
    ]);
    const at = due ?? was?.due_at ?? undefined;
    return {
      text: `${a.done ? 'Finished' : was ? 'Changed' : 'Reminder set'}: ${text || line(was!.text, 200)}${who ? `, about ${nameOf(who)}` : ''}${at && !a.done ? `, ${day(at, now, tz)}` : ''} (reminder id ${id}).`,
    };
  },
});
