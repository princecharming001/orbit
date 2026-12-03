/**
 * "Where did you meet Jordan?" "At the career fair": the answer is saved as a note on Jordan and nothing else. It
 * does not move the chat to Completed or write a thank-you for a talk that did not happen (audit NU-3).
 */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { addPersonByHand } from '../../engine/people';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { makeCtx, NOW } from './helpers';

let user: User;
beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

const stageOf = async (personId: string) =>
  (await db.chats.where('personId').equals(personId).toArray()).map((c) => c.stage).sort();

describe('a "where we met" note is a fact, not a chat', () => {
  it('saves on the person, keeps their stage, and writes no thank-you', async () => {
    // added by hand, as add_person does once the student approves
    const jordan = (await addPersonByHand(user.id, { name: 'Jordan Lee', company: 'Figma' }, user.school))!
      .person;
    const before = await stageOf(jordan.id);
    const env = await execute(
      'add_note',
      { personId: jordan.id, text: 'Where we met: at the career fair', source: 'manual', talked: false },
      makeCtx(user),
    );
    expect(env.kind, env.summary).toBe('note');
    expect(env.summary).not.toMatch(/Completed|thank-you/i);
    expect(await stageOf(jordan.id)).toEqual(before);
    const thanks = (await db.suggestions.where('userId').equals(user.id).toArray()).filter(
      (s) => s.kind === 'thank_you' && s.personId === jordan.id,
    );
    expect(thanks).toEqual([]);
    const notes = (await db.notes.where('userId').equals(user.id).toArray()).filter((n) =>
      n.personIds.includes(jordan.id),
    );
    expect(notes.map((n) => n.noteKind)).toEqual(['mention']);
  });

  it('a note that says they met still moves the chat when the caller does not say otherwise', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const ethan = people.find((p) => p.displayName === 'Ethan Park')!;
    const env = await execute(
      'add_note',
      {
        personId: ethan.id,
        text: 'We talked about the platform team and he offered to refer me',
        source: 'manual',
      },
      makeCtx(user),
    );
    expect(env.kind, env.summary).toBe('note');
    const notes = (await db.notes.where('userId').equals(user.id).toArray()).filter((n) =>
      n.personIds.includes(ethan.id),
    );
    expect(notes.some((n) => n.noteKind === 'meeting')).toBe(true);
  });
});
