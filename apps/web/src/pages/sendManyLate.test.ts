/**
 * Send to many opens before Find people's slow work is done: who joins the list late, and whose row is read again.
 */
import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { type LateRow, lateChanges } from './sendManyLate';

const person = (id: string, email?: string) =>
  ({
    id,
    userId: 'u1',
    displayName: id,
    emails: email ? [email] : [],
    primaryEmail: email,
  }) as unknown as Person;
const row = (p: Person, state: string, draftId?: string): LateRow =>
  ({ person: p, state: { state } as LateRow['state'], channel: 'gmail', draftId }) as LateRow;

describe('late recipients', () => {
  it('someone saved after the page opened joins it', () => {
    const a = person('a', 'a@x.com');
    const b = person('b', 'b@x.com');
    const { join, again } = lateChanges([row(a, 'ready')], [a, b]);
    expect(join.map((p) => p.id)).toEqual(['b']);
    expect(again).toEqual([]);
  });

  it('someone the student left out is not brought back', () => {
    const a = person('a', 'a@x.com');
    const b = person('b', 'b@x.com');
    expect(lateChanges([row(a, 'ready')], [a, b], new Set(['a', 'b'])).join).toEqual([]);
  });

  it('a row set aside for no address is read again once an address is found, and only then', () => {
    const before = person('a');
    const after = person('a', 'a@x.com');
    expect(lateChanges([row(before, 'no_email')], [before]).again).toEqual([]);
    expect(lateChanges([row(before, 'no_email')], [after]).again.map((p) => p.id)).toEqual(['a']);
    // a row with a message written already, or one that was never set aside, stays as it is
    expect(lateChanges([row(before, 'no_email', 'd1')], [after]).again).toEqual([]);
    expect(lateChanges([row(before, 'ready')], [after]).again).toEqual([]);
  });

  it('a person not in this browser yet is skipped', () => {
    expect(lateChanges([], [undefined])).toEqual({ join: [], again: [] });
  });
});
