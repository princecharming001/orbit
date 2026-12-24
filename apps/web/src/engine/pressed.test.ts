import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { student } from '../test/outreachWorld';
import { type LateNotice, onLateNotice } from './lateNotice';
import { readNoteDraft, writeNoteDraft } from './noteDraft';
import * as notes from './notes';
import { finishPressed, keepPressed, type Pressed, resumePressed } from './pressed';

const AT = '2026-10-06T15:00:00.000Z';
const NOW = new Date('2026-10-06T15:01:00.000Z');
const user = { ...student, id: 'u1', onboardingCompletedAt: '2026-10-01T12:00:00.000Z' };
const sarah = {
  id: 'p1',
  userId: 'u1',
  displayName: 'Sarah Lin',
  firstName: 'Sarah',
  lastName: 'Lin',
  nameNormalized: 'sarah lin',
  emails: [],
  sources: ['manual'],
  isHuman: true,
  createdAt: AT,
  updatedAt: AT,
} as unknown as Person;
const press: Pressed = {
  kind: 'note',
  id: 'n_press',
  userId: 'u1',
  at: AT,
  who: 'Sarah',
  input: {
    text: 'Coffee chat with Sarah Lin at the career fair. She suggested I practice paper LBOs.',
    source: 'manual',
    personIds: ['p1'],
    occurredAt: AT,
  },
};
const kept = () => db.kv.where('key').startsWith('pressed:').count();

let said: LateNotice[];
beforeEach(async () => {
  await wipeDatabase();
  writeNoteDraft('');
  await db.users.put(user);
  await db.people.put(sarah);
  said = [];
  const stop = onLateNotice((n) => said.push(n));
  return () => {
    stop();
    vi.restoreAllMocks();
  };
});

describe('a press whose page went away in the middle', () => {
  it('a note is finished at the next start, with its thank-you, and only once', async () => {
    await keepPressed(press);
    await resumePressed(user, NOW);
    expect(await db.notes.toArray()).toMatchObject([{ id: 'n_press', personIds: ['p1'] }]);
    expect(await db.suggestions.where('personId').equals('p1').toArray()).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'thank_you', status: 'pending' })]),
    );
    expect(await kept()).toBe(0);
    expect(said.map((n) => n.text)).toEqual(['Your note on Sarah is saved.']);
    await resumePressed(user, NOW);
    expect(await db.notes.count()).toBe(1);
  });

  it('a note cut short after it was written is not written twice', async () => {
    await notes.ingestNote(user, { ...press.input, id: press.id }, new Date(AT));
    const once = {
      facts: await db.facts.count(),
      touch: await db.touchpoints.count(),
      chats: await db.chats.count(),
      todo: await db.actionItems.count(),
    };
    await keepPressed(press);
    await resumePressed(user, NOW);
    expect(await db.notes.count()).toBe(1);
    expect({
      facts: await db.facts.count(),
      touch: await db.touchpoints.count(),
      chats: await db.chats.count(),
      todo: await db.actionItems.count(),
    }).toEqual(once);
  });

  it('one that cannot be finished gives its words back, after what was typed since', async () => {
    vi.spyOn(db.notes, 'put').mockRejectedValue(new Error('no room'));
    writeNoteDraft('Another note');
    await keepPressed(press);
    await resumePressed(user, NOW);
    expect(readNoteDraft()).toBe(`Another note\n\n${press.input.text}`);
    expect(said[0]).toMatchObject({ tone: 'bad', link: { to: '/notes/new' } });
  });

  it('a press this tab is still working on is left alone', async () => {
    await keepPressed(press);
    let end = () => {};
    const work = finishPressed(press, () => new Promise<void>((r) => (end = r)));
    await resumePressed(user, NOW);
    expect(await db.notes.count()).toBe(0);
    expect(await kept()).toBe(1);
    end();
    await work;
    expect(await kept()).toBe(0);
  });

  it('a warm-up pressed long ago is not started late on its own: the student is told', async () => {
    await keepPressed({
      kind: 'warmup',
      id: 'warmup:p1',
      userId: 'u1',
      at: AT,
      who: 'Sarah',
      personId: 'p1',
      source: 'manual',
    });
    await resumePressed(user, new Date('2026-10-06T18:00:00.000Z'));
    await expect.poll(() => said.length).toBe(1);
    expect(await kept()).toBe(0);
    expect(said[0]!.text).toContain('before the warm-up with Sarah started');
  });
});
