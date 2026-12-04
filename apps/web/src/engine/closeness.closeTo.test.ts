/**
 * Who a person is close to, with ids and full names, for the person page's links (closeness.ts `closeToLocal`, and
 * `explainScore` carrying the server's list). The same people the daily rescore names in "Close with people you're
 * close to (...)": the ones the person is known to know, in People, not hidden, with a score above zero, best first.
 */
import 'fake-indexeddb/auto';
import type { Edge, EdgeType, Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { createLocalUser } from './account';
import { closeToLocal, explainScore } from './closeness';

let user: User;

const put = (id: string, displayName: string, over: Partial<Person> = {}) => {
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
    strength: 0.5,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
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

afterEach(async () => {
  await leaveFakeApi();
});

describe('closeToLocal', () => {
  beforeEach(async () => {
    await wipeDatabase();
    user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
    await put('dana', 'Dana Ortiz');
  });

  it('is empty for someone with no ties, and for a person who is not there', async () => {
    expect(await closeToLocal('dana')).toEqual([]);
    expect(await closeToLocal('nobody')).toEqual([]);
  });

  it('lists full display names with ids, the strongest first, at most three', async () => {
    await put('a', 'Ann Lee', { strength: 0.4 });
    await put('b', 'Ben Cho', { strength: 0.9 });
    await put('c', 'Cy Ray', { strength: 0.7 });
    await put('d', 'Di Fox', { strength: 0.6 });
    await db.edges.bulkAdd([tie('dana', 'a'), tie('b', 'dana'), tie('dana', 'c'), tie('dana', 'd')]);
    expect(await closeToLocal('dana')).toEqual([
      { id: 'b', name: 'Ben Cho' },
      { id: 'c', name: 'Cy Ray' },
      { id: 'd', name: 'Di Fox' },
    ]);
    expect(await closeToLocal('dana', 2)).toHaveLength(2);
    // the same pair seen from the other side
    expect((await closeToLocal('b')).map((p) => p.id)).toEqual(['dana']);
  });

  it('breaks a tie in score by name, and counts a name once however many ties join the pair', async () => {
    await put('x', 'Zoe Hall', { strength: 0.5 });
    await put('y', 'Abe Hall', { strength: 0.5 });
    await db.edges.bulkAdd([
      tie('dana', 'x'),
      tie('dana', 'x', 'meeting_coattendee'),
      tie('dana', 'x', 'linkedin_mutual'),
      tie('dana', 'y'),
    ]);
    expect((await closeToLocal('dana')).map((p) => p.name)).toEqual(['Abe Hall', 'Zoe Hall']);
  });

  it('leaves out hidden people, non-people, no score, a tie that is not knowing each other, and people not kept', async () => {
    await put('hid', 'Hana Hidden', { hiddenAt: '2026-01-01T00:00:00.000Z' });
    await put('bot', 'No Reply', { isHuman: false });
    await put('nil', 'Nell Zero', { strength: 0 });
    await put('col', 'Colin Work');
    await put('ok', 'Olive Kim');
    await db.edges.bulkAdd([
      tie('dana', 'hid'),
      tie('dana', 'bot'),
      tie('dana', 'nil'),
      tie('dana', 'col', 'same_current_company'),
      tie('dana', 'gone'),
      tie('dana', 'ok'),
    ]);
    expect(await closeToLocal('dana')).toEqual([{ id: 'ok', name: 'Olive Kim' }]);
  });
});

describe('explainScore carries the list', () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it('on an account: the server list as it came, and none from an older server', async () => {
    const { api, user: u } = await signInToFakeApi();
    user = u;
    await put('dana', 'Dana Ortiz');
    await put('kevin', 'Kevin Wu');
    api.state.scores.set('dana', {
      score: 30,
      band: 'light',
      explanation: ["Close with people you're close to (Kevin)"],
      closeTo: [{ id: 'kevin', name: 'Kevin Wu' }],
    });
    const r = await explainScore(user, 'dana');
    expect(r.ok && r.view.closeTo).toEqual([{ id: 'kevin', name: 'Kevin Wu' }]);
    expect(r.ok && r.view.source).toBe('server');

    api.state.scores.set('dana', {
      score: 30,
      band: 'light',
      explanation: ['3 meetings in the last 2 years'],
    });
    const old = await explainScore(user, 'dana');
    expect(old.ok && old.view.closeTo).toBeUndefined();
  });

  it('on this device: no list on the view (the card reads it live)', async () => {
    user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
    await put('dana', 'Dana Ortiz');
    const r = await explainScore(user, 'dana');
    expect(r.ok && r.view.source).toBe('local');
    expect(r.ok && r.view.closeTo).toBeUndefined();
  });
});
