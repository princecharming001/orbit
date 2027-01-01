/**
 * The People list's "Last touch" says what happened and no more (audit NU-13, PL-24): a LinkedIn connect date is
 * "Connected on LinkedIn in March 2024", never "never" and never a meeting.
 */
import type { Person } from '@orbit/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../CompanyLogo', () => ({ LogoText: ({ text }: { text?: string }) => text }));

import { lastTouchWords } from './PeopleList';

const at = '2026-11-24T12:00:00.000Z';
const person = (over: Partial<Person> = {}): Person =>
  ({
    id: 'p1',
    userId: 'u1',
    displayName: 'Noah Kim',
    firstName: 'Noah',
    lastName: 'Kim',
    nameNormalized: 'noah kim',
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['linkedin_csv'],
    isHuman: true,
    strength: 0.1,
    interactionCount: 0,
    createdAt: at,
    updatedAt: at,
    ...over,
  }) as Person;

describe('Last touch on the People list', () => {
  it('a connection and nothing else says when they connected, not "never"', () => {
    const p = person({ linkedinConnectedOn: '2024-03-27', lastInteractionAt: '2024-03-27T12:00:00.000Z' });
    expect(lastTouchWords(p)).toBe('Connected on LinkedIn in March 2024');
  });

  it('nobody has dealt with them yet: "Not in touch yet", not "never"', () => {
    expect(lastTouchWords(person())).toBe('Not in touch yet');
  });
});
