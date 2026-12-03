/** Two records that may be one person (audit NU-12): each name goes to that person's page, LinkedIn is a separate mark. */
import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { MergePair } from './MergePair';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});

const person = (id: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: 'u',
    displayName: 'Priya Patel',
    firstName: 'Priya',
    lastName: 'Patel',
    nameNormalized: 'priya patel',
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as Person;

describe('MergePair names', () => {
  it('a name always opens the person in Orbit, with LinkedIn as its own small link', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <MergePair
            a={person('a', { linkedinUrl: 'https://www.linkedin.com/in/priya-patel' })}
            b={person('b', { primaryEmail: 'priya@figma.com' })}
          />
        </MemoryRouter>,
      );
    });
    const names = [...host.querySelectorAll<HTMLAnchorElement>('[data-testid="merge-record-name"]')];
    expect(names.map((n) => n.getAttribute('href'))).toEqual(['/people/a', '/people/b']);
    expect(names.every((n) => !n.getAttribute('target'))).toBe(true);
    // the profile is a separate link beside the first name, and there is no second "Open in Orbit"
    const outside = [...host.querySelectorAll<HTMLAnchorElement>('a[href*="linkedin.com"]')];
    expect(outside).toHaveLength(1);
    expect(host.querySelector('[data-testid="merge-record-open"]')).toBeNull();
  });
});
