/**
 * People rows are the same height whatever the name, company or title (audit PL-28, NU-36): two lines at most, an
 * ellipsis after them, the whole text on hover, a dash for a title not read yet.
 */
import type { Person } from '@orbit/core';
import { companyDisplayName } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../CompanyLogo', () => ({
  LogoText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

import { PeopleList } from './PeopleList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const at = '2026-11-24T12:00:00.000Z';
const person = (n: number): Person =>
  ({
    id: `p${n}`,
    userId: 'u1',
    displayName: `Person ${n}`,
    firstName: 'Person',
    lastName: String(n),
    nameNormalized: `person ${n}`,
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['linkedin_csv'],
    isHuman: true,
    strength: 0.1,
    interactionCount: 1,
    createdAt: at,
    updatedAt: at,
  }) as Person;

let width = 1000;
beforeEach(() => {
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

describe('a row is the same height whatever the name, company or title (PL-28, NU-36)', () => {
  const long = person(1);
  long.displayName = 'Maximilian Alexander Konstantinopoulos-Featherstonehaugh the Third of Westminster';
  long.currentTitle = 'Senior Staff Machine Learning Infrastructure Platform Engineering Manager';
  long.currentOrganizationRaw = 'The International Brotherhood of Electrical Workers and Allied Trades Union';
  const noTitle = person(2);
  noTitle.currentOrganizationRaw = 'Stripe';
  const nothing = person(3);

  async function show(list: Person[]) {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <PeopleList people={list} chatFor={() => undefined} nextFor={() => undefined} move={() => {}} />
        </MemoryRouter>,
      ),
    );
  }

  it('on a laptop a long name ends in an ellipsis after two lines and the whole name is the hover', async () => {
    width = 1000;
    await show([long]);
    const name = host.querySelector<HTMLElement>('[data-testid="people-table"] [data-testid="person-name"]')!;
    expect(name.className).toContain('line-clamp-2');
    expect(name.getAttribute('title')).toBe(long.displayName);
    // the title and the company each have a column, cut the same way, whole on hover
    const title = host.querySelector<HTMLElement>(
      '[data-testid="people-table"] tbody tr td:nth-child(2) > span',
    )!;
    expect(title.getAttribute('title')).toBe(long.currentTitle!);
    expect(title.className).toContain('line-clamp-2');
    const company = host.querySelector<HTMLElement>(
      '[data-testid="people-table"] tbody tr td:nth-child(3) [data-testid="people-row-company"]',
    )!;
    expect(company.getAttribute('title')).toBe(companyDisplayName(long.currentOrganizationRaw!));
    expect(company.className).toContain('line-clamp-2');
  });

  it('every row of the table has the one height', async () => {
    width = 1000;
    await show([long, noTitle, nothing]);
    const heights = [...host.querySelectorAll('[data-testid="people-table"] tbody tr td:first-child')].map(
      (td) => td.className.match(/\bh-14\b/)?.[0],
    );
    expect(heights).toEqual(['h-14', 'h-14', 'h-14']);
  });

  it('a person with no title yet has a dash, never the company where the title belongs', async () => {
    width = 1000;
    await show([noTitle, nothing]);
    const titles = [...host.querySelectorAll('[data-testid="people-row-title"]')];
    expect(titles).toHaveLength(2);
    // a short rule (no dash character in the text), named for a screen reader
    for (const t of titles) {
      expect(t.textContent).toBe('');
      expect(t.querySelector('[aria-label="No title yet"]')).not.toBeNull();
    }
    expect(host.querySelectorAll('tbody tr')[0]!.textContent).toContain('Stripe');
    expect(host.querySelector('tbody')!.textContent).not.toMatch(/[—–!]/);
  });

  it('on a phone the name takes two lines at most and the role one, each whole on hover', async () => {
    width = 600;
    await show([long]);
    const li = host.querySelector('[data-testid="people-list"] > li')!;
    const name = li.querySelector<HTMLElement>('[data-testid="person-name"]')!;
    expect(name.className).toContain('line-clamp-2');
    expect(name.getAttribute('title')).toBe(long.displayName);
    const role = [...li.querySelectorAll<HTMLElement>('[title]')].find((e) =>
      e.getAttribute('title')?.includes(long.currentTitle!),
    )!;
    expect(role.className).toContain('line-clamp-1');
  });
});
