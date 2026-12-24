import 'fake-indexeddb/auto';
import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';

const api = vi.hoisted(() => ({ callApi: vi.fn(), server: false }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  callApi: api.callApi,
  isServerUser: () => api.server,
}));

import { bringEmptyBack, onlyActiveRows, setAsideEmptyProfiles } from './emptyProfiles';
import type { ResultRow } from './peopleSearch';

const NOW = new Date('2026-12-23T12:00:00Z');
const person = (id: string, o: Partial<Person> = {}): Person =>
  ({
    id,
    userId: 'u1',
    displayName: id,
    firstName: id,
    emails: [],
    tags: [],
    sources: ['linkedin'],
    isHuman: true,
    relationshipType: 'unknown',
    linkedinMemberId: `m-${id}`,
    linkedinConnectedOn: '2026-01-01',
    headline: '--',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...o,
  }) as unknown as Person;
const hidden = async () =>
  (await db.people.toArray())
    .filter((p) => p.hiddenAt)
    .map((p) => p.id)
    .sort();

beforeEach(async () => {
  await Promise.all([db.people.clear(), db.settings.clear(), db.touchpoints.clear()]);
  api.callApi.mockReset();
  api.server = false;
  await db.settings.put({ userId: 'u1' } as never);
});

describe('an account kept in this browser', () => {
  it('hides a bare profile and nobody the student deals with; off brings them back', async () => {
    await db.people.bulkPut([
      person('bare'),
      person('full', { headline: 'Analyst at Evercore', photoUrl: 'x.jpg' }),
      person('typed', { linkedinMemberId: undefined }),
      person('tagged', { tags: ['club'] }),
      person('mail', { primaryEmail: 'a@b.com' }),
      person('talked'),
      person('called', { contactMark: { verdict: 'talked', by: 'student', at: NOW.toISOString() } }),
      person('kept', { hiddenReason: 'kept' }),
    ]);
    await db.touchpoints.put({ id: 't', userId: 'u1', personId: 'talked', kind: 'linkedin_in' } as never);
    expect(await setAsideEmptyProfiles('u1', NOW)).toBe(1);
    expect(await hidden()).toEqual(['bare']);
    expect((await db.people.get('bare'))!.linkedinProfile!.verdict).toBe('empty');
    expect(await setAsideEmptyProfiles('u1', NOW)).toBe(0);
    await bringEmptyBack('u1');
    expect(await hidden()).toEqual([]);
  });

  it('one the student brought back stays; one whose profile filled in comes back', async () => {
    await db.people.bulkPut([person('a'), person('b')]);
    await setAsideEmptyProfiles('u1', NOW);
    await db.people.update('a', { hiddenAt: undefined });
    await db.people.update('b', { headline: 'Founder at Acme', photoUrl: 'x.jpg' });
    await setAsideEmptyProfiles('u1', NOW);
    expect(await hidden()).toEqual([]);
    expect((await db.people.get('a'))!.hiddenReason).toBe('kept');
    expect((await db.people.get('b'))!.linkedinProfile).toBeUndefined();
  });

  it('does nothing when the setting is off, or when the server keeps the account', async () => {
    await db.people.put(person('a'));
    await db.settings.update('u1', { hideEmptyProfiles: false });
    expect(await setAsideEmptyProfiles('u1', NOW)).toBe(0);
    await db.settings.update('u1', { hideEmptyProfiles: true });
    api.server = true;
    expect(await setAsideEmptyProfiles('u1', NOW)).toBe(0);
    expect(await hidden()).toEqual([]);
  });
});

describe('only people active on LinkedIn', () => {
  const row = (o: Partial<ResultRow>): ResultRow =>
    ({
      key: 'k',
      name: 'n',
      match: 1,
      checks: [],
      linkedinUrl: 'https://linkedin.com/in/x',
      ...o,
    }) as ResultRow;
  const rows = [row({ key: 'p:1', personId: 'p1' }), row({ key: 'r:1', recommendationId: 'r1' })];

  it('asks nothing unless it is on, then drops who is quiet, and keeps everyone when it cannot tell', async () => {
    api.server = true;
    expect(await onlyActiveRows('u1', rows)).toEqual({ rows, quiet: 0 });
    expect(api.callApi).not.toHaveBeenCalled();
    await db.settings.update('u1', { onlyActiveOnLinkedIn: true });
    api.callApi.mockResolvedValue({ ok: true, value: { quiet: ['r1'], unread: 0 } });
    expect(await onlyActiveRows('u1', rows)).toEqual({ rows: [rows[0]], quiet: 1 });
    expect(api.callApi).toHaveBeenCalledWith('/source/active', {
      personIds: ['p1'],
      recommendationIds: ['r1'],
    });
    api.callApi.mockResolvedValue({ ok: false, message: 'down' });
    expect(await onlyActiveRows('u1', rows)).toEqual({ rows, quiet: 0 });
  });
});
