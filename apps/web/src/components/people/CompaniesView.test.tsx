/**
 * People > Companies: a company's count says what it counts (audit PP-12), and an empty view says where closed chats
 * went when Show closed is off (PP-13).
 */
import type { ChatStage, CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { CompaniesView, companiesSummary, companyCount, companyPath, stageCount } from './CompaniesView';
import type { ChatRow } from './PipelineBoard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const at = '2026-10-06T10:00:00.000Z';
const row = (n: number, company: string, stage: ChatStage): ChatRow => ({
  person: {
    id: `p${n}`,
    userId: 'u1',
    displayName: `Person ${n}`,
    currentOrganizationRaw: company,
    isHuman: true,
  } as Person,
  chat: { id: `c${n}`, personId: `p${n}`, stage, updatedAt: at } as CoffeeChat,
});

const draw = async (rows: ChatRow[], closedHidden = 0) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <CompaniesView rows={rows} targetNames={new Set()} closedHidden={closedHidden} />
      </MemoryRouter>,
    ),
  );
};

describe('the Companies view says what its count counts (PP-12)', () => {
  it('the count is the people on the pipeline, in words that say so', async () => {
    expect(companyCount(5)).toBe('5 people');
    expect(companyCount(1)).toBe('1 person');
    await draw([row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Stripe', 'identified')]);
    const rows = [...document.querySelectorAll('[data-testid="company-row"]')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Figma');
    expect(rows[0]!.textContent).toContain('2 people');
    expect(rows[1]!.textContent).toContain('1 person');
  });

  it('the line under the title says how many chats at how many companies (PP-26)', () => {
    const rows = [row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Stripe', 'identified')];
    expect(companiesSummary(rows)).toBe('3 people at 2 companies');
    expect(companiesSummary([rows[0]!])).toBe('1 person at 1 company');
    expect(companiesSummary([])).toBe('0 people at 0 companies');
    const none = {
      ...row(4, '', 'identified'),
      person: { ...row(4, '', 'identified').person, currentOrganizationRaw: undefined },
    };
    expect(companiesSummary([none])).toBe('1 person at 0 companies');
  });

  it('with only closed chats hidden, an empty view says where they went', async () => {
    await draw([], 3);
    expect(document.body.textContent).toContain('Turn on Show closed to see them.');
  });

  it('with nothing at all it just says there are no companies yet', async () => {
    await draw([], 0);
    expect(document.body.textContent).toContain('No companies yet');
    expect(document.body.textContent).not.toContain('Show closed');
  });
});

describe('a company in the Companies view is a link and its numbers say what they count (PL-29)', () => {
  it('the name links to the company page when Orbit knows the company, else to the map by name', async () => {
    expect(companyPath({ name: 'Figma', orgId: 'org1' })).toBe('/companies/org1');
    expect(companyPath({ name: 'AT&T Labs' })).toBe('/map?reach=1&company=AT%26T%20Labs');
    const a = row(1, 'Figma', 'identified');
    a.person.currentOrganizationId = 'org1';
    await draw([a, row(2, 'Stripe', 'replied')]);
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="company-link"]')];
    expect(links.map((l) => l.textContent)).toEqual(['Figma', 'Stripe']);
    expect(links[0]!.getAttribute('href')).toBe('/companies/org1');
    expect(links[1]!.getAttribute('href')).toBe('/map?reach=1&company=Stripe');
  });

  it('clicking the name leaves the row closed; clicking elsewhere on the row opens its people', async () => {
    await draw([row(1, 'Figma', 'identified')]);
    const link = document.querySelector<HTMLAnchorElement>('[data-testid="company-link"]')!;
    await act(async () => link.click());
    expect(document.querySelector('[data-testid="company-people"]')).toBeNull();
    const toggle = document.querySelector<HTMLButtonElement>('[data-testid="company-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-testid="company-people"]')).not.toBeNull();
    expect(toggle.getAttribute('aria-label')).toBe('Hide the people at Figma');
  });

  it('every number on the stage legend is "N people" after its stage, never a bare number', async () => {
    expect(stageCount(1)).toBe('1 person');
    expect(stageCount(3)).toBe('3 people');
    await draw([row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Figma', 'replied')]);
    const legend = document.querySelector('[data-testid="company-stages"]')!;
    expect(legend.getAttribute('title')).toBe('People at each step');
    const text = legend.textContent ?? '';
    expect(text).toContain('Replied: 2 people');
    expect(text).toMatch(/To contact: 1 person|Identified: 1 person/);
    expect(text).not.toMatch(/[A-Za-z] \d/);
  });
});

describe('one company is one row, whatever the headline written after it', () => {
  it('Amazon with a school or a degree after a bar is still Amazon', async () => {
    const rows = [
      row(1, 'Amazon | MBA Candidate At U.C. Berkeley Haas School of Business', 'identified'),
      row(2, 'Amazon | UC Berkeley', 'identified'),
      row(3, 'Amazon | Stanford MS MS&E | UC Berkeley M.E.T', 'replied'),
      row(4, 'Amazon', 'identified'),
    ];
    expect(companiesSummary(rows)).toBe('4 people at 1 company');
    await draw(rows);
    const names = [...document.querySelectorAll('[data-testid="company-toggle"]')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Show the people at Amazon']);
  });
});
