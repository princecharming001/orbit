/**
 * The way back from Hidden in the People list (audit PL-35): a hidden person has Bring back on a laptop (even when they
 * have a chat, which used to show a stage picker instead) and on a phone, beside the row and not inside its link.
 */
import type { CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../CompanyLogo', () => ({
  LogoText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
const unhide = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../engine/people', async (orig) => ({
  ...(await orig<typeof import('../../engine/people')>()),
  unhidePerson: unhide,
}));

import { PeopleList } from './PeopleList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let width = 1000;
const at = '2026-11-24T12:00:00.000Z';
const person = (id: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: 'u1',
    displayName: `Person ${id}`,
    firstName: 'Person',
    lastName: id,
    nameNormalized: `person ${id}`,
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['linkedin_csv'],
    isHuman: true,
    strength: 0.1,
    interactionCount: 1,
    createdAt: at,
    updatedAt: at,
    ...over,
  }) as Person;
const chat = { id: 'c1', userId: 'u1', personId: 'hid', stage: 'identified' } as CoffeeChat;

beforeEach(() => {
  unhide.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, height: 100, top: 0, left: 0, right: width, bottom: 100, x: 0, y: 0 }) as DOMRect,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  host.remove();
});

async function show(list: Person[], chatFor: (id: string) => CoffeeChat | undefined = () => undefined) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <PeopleList people={list} chatFor={chatFor} nextFor={() => undefined} move={() => {}} />
      </MemoryRouter>,
    ),
  );
}

describe('Bring back', () => {
  it('on a laptop a hidden person with a chat has Bring back, not a stage picker', async () => {
    width = 1000;
    await show([person('hid', { hiddenAt: at }), person('seen')], (id) => (id === 'hid' ? chat : undefined));
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows[0]!.querySelector('[data-testid="list-bring-back"]')).not.toBeNull();
    expect(rows[0]!.querySelector('[data-testid="list-stage"]')).toBeNull();
    expect(rows[1]!.querySelector('[data-testid="list-bring-back"]')).toBeNull();
    await act(async () => rows[0]!.querySelector<HTMLElement>('[data-testid="list-bring-back"]')!.click());
    expect(unhide).toHaveBeenCalledWith('hid');
  });

  it('on a phone it sits beside the row, 44 px tall, outside the link, and brings them back', async () => {
    width = 600;
    await show([person('hid', { hiddenAt: at }), person('seen')]);
    const items = [...host.querySelectorAll('[data-testid="people-list"] > li')];
    const btn = items[0]!.querySelector<HTMLElement>('[data-testid="list-bring-back"]')!;
    expect(btn).not.toBeNull();
    expect(btn.closest('a')).toBeNull();
    expect(btn.className).toContain('h-11');
    expect(btn.getAttribute('aria-label')).toBe('Bring back Person hid');
    expect(items[1]!.querySelector('[data-testid="list-bring-back"]')).toBeNull();
    await act(async () => btn.click());
    expect(unhide).toHaveBeenCalledWith('hid');
    expect(host.textContent).not.toMatch(/[—–!]/);
  });
});
