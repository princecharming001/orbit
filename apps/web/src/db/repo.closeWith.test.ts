/**
 * The daily rescore keeps the people behind "Close with people you're close to (...)" by their full names ("Kevin Wu"),
 * not first names, so every reader of the stored sentence says who they are; the person page links them from a live
 * list (engine/closeness.ts closeToLocal) and shows this text when it has none.
 */
import 'fake-indexeddb/auto';
import type { Edge, EdgeType, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalUser } from '../engine/account';
import { recomputeAllStrengths } from './repo';
import { db, wipeDatabase } from './schema';

const NOW = new Date('2026-10-05T16:00:00Z');
let user: User;

const put = (id: string, displayName: string, strength: number) => {
  const [firstName = '', ...rest] = displayName.split(' ');
  return db.people.add({
    id,
    userId: user.id,
    displayName,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: displayName.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as Person);
};
const tie = (a: string, b: string, type: EdgeType = 'email_exchange'): Edge => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return {
    id: `${x}|${y}|${type}`,
    userId: user.id,
    personAId: x,
    personBId: y,
    type,
    weight: 0.5,
    evidence: {},
  };
};

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
});

describe('the stored mutuals', () => {
  it('are full names, best first, and the sentence says them in full', async () => {
    await put('dana', 'Dana Ortiz', 0);
    await put('kevin', 'Kevin Wu', 0.8);
    await put('chris', 'Christopher Lee', 0.6);
    await db.edges.bulkAdd([tie('dana', 'kevin'), tie('dana', 'chris', 'meeting_coattendee')]);
    await recomputeAllStrengths(user.id, NOW);
    const dana = (await db.people.get('dana'))!;
    expect(dana.strengthBreakdown?.tieScore?.mutuals).toEqual([
      { name: 'Kevin Wu', score: 80 },
      { name: 'Christopher Lee', score: 60 },
    ]);
    expect(dana.tieExplanation).toContain("Close with people you're close to (Kevin Wu, Christopher Lee)");
  });

  it('use the display name even when a first name is on the record', async () => {
    await put('dana', 'Dana Ortiz', 0);
    await put('kevin', 'Kevin Wu', 0.8);
    await db.people.update('kevin', { firstName: 'Kev' });
    await db.edges.add(tie('dana', 'kevin'));
    await recomputeAllStrengths(user.id, NOW);
    expect((await db.people.get('dana'))!.strengthBreakdown?.tieScore?.mutuals).toEqual([
      { name: 'Kevin Wu', score: 80 },
    ]);
  });
});
