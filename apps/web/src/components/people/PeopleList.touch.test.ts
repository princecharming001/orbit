/**
 * The People list's "Last touch" says what happened and no more (audit NU-13, PL-24): a LinkedIn connect date is
 * "Connected on LinkedIn in March 2024", never "never" and never a meeting; a warm-up that was stopped after two steps
 * keeps what was done.
 */
import type { CoffeeChat, Person } from '@orbit/core';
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

  it('a stopped warm-up keeps the step that was done', () => {
    const chat = {
      id: 'c1',
      stage: 'identified',
      warmUp: {
        startedAt: '2026-11-20T12:00:00.000Z',
        readyAt: '2026-11-25T12:00:00.000Z',
        actions: [
          {
            id: 'a1',
            kind: 'view_profile',
            label: 'View',
            url: 'x',
            dueAt: at,
            doneAt: '2026-11-21T12:00:00.000Z',
          },
          {
            id: 'a2',
            kind: 'follow',
            label: 'Follow',
            url: 'x',
            dueAt: at,
            doneAt: '2026-11-22T12:00:00.000Z',
          },
        ],
      },
    } as unknown as CoffeeChat;
    const words = lastTouchWords(person(), chat);
    expect(words).toMatch(/^Followed them on LinkedIn /);
    expect(words).not.toMatch(/never/i);
  });
});
