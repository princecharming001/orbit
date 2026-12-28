/**
 * People > Companies: a card for each company with everyone there on it, and an empty view that says where closed chats
 * went when Show closed is off (PP-13).
 */
import type { ChatStage, CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { CARD_PEOPLE, CompaniesView, type CompanySort, companiesSummary, companyPath } from './CompaniesView';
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

const draw = async (
  rows: ChatRow[],
  closedHidden = 0,
  more: { sort?: CompanySort; onShowClosed?: () => void } = {},
) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <CompaniesView rows={rows} targetNames={new Set()} closedHidden={closedHidden} {...more} />
      </MemoryRouter>,
    ),
  );
};

const names = () => [...document.querySelectorAll('[data-testid="company-link"]')].map((l) => l.textContent);

describe('the Companies view', () => {
  it('has a card for each company with its people on it and how far each chat has got', async () => {
    await draw([
      row(1, 'Figma', 'identified'),
      row(2, 'Figma', 'outreach_sent'),
      row(3, 'Stripe', 'replied'),
    ]);
    const cards = [...document.querySelectorAll('[data-testid="company-row"]')];
    expect(cards).toHaveLength(2);
    // the furthest along is first, and a message sent reads in one word
    expect(cards[0]!.querySelector('[data-testid="company-people"]')!.textContent).toMatch(
      /Person 2Sent.*Person 1/,
    );
    expect(cards[1]!.textContent).toContain('Replied');
  });

  it('the line beside the title counts the companies', () => {
    const rows = [row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Stripe', 'identified')];
    expect(companiesSummary(rows)).toBe('2 companies');
    expect(companiesSummary([rows[0]!])).toBe('1 company');
    expect(companiesSummary([])).toBe('0 companies');
  });

  it('is in the order asked for, with the people who have no company always last', async () => {
    const none = row(9, '', 'identified');
    none.person.currentOrganizationRaw = undefined;
    const rows = [
      none,
      row(1, 'Stripe', 'identified'),
      row(2, 'Stripe', 'identified'),
      row(3, 'Asana', 'replied'),
    ];
    await draw(rows);
    expect(names()).toEqual(['Stripe', 'Asana']);
    act(() => root!.unmount());
    host!.remove();
    await draw(rows, 0, { sort: 'name' });
    expect(names()).toEqual(['Asana', 'Stripe']);
    const cards = [...document.querySelectorAll('[data-testid="company-row"]')];
    expect(cards.at(-1)!.textContent).toContain('No company');
  });

  it('a big company shows its first people, and the rest on a press', async () => {
    await draw(Array.from({ length: CARD_PEOPLE + 4 }, (_, i) => row(i, 'Google', 'identified')));
    const people = () => document.querySelectorAll('[data-testid="company-people"] > li').length;
    expect(people()).toBe(CARD_PEOPLE);
    const more = document.querySelector<HTMLButtonElement>('[data-testid="company-more-people"]')!;
    expect(more.textContent).toBe('Show 4 more');
    await act(async () => more.click());
    expect(people()).toBe(CARD_PEOPLE + 4);
    expect(document.querySelector('[data-testid="company-more-people"]')).toBeNull();
  });

  it('with only closed chats hidden, an empty view brings them back', async () => {
    let shown = 0;
    await draw([], 3, { onShowClosed: () => shown++ });
    const show = document.querySelector<HTMLButtonElement>('[data-testid="companies-show-closed"]')!;
    await act(async () => show.click());
    expect(shown).toBe(1);
  });

  it('with nothing at all it just says there are no companies yet', async () => {
    await draw([], 0);
    expect(document.body.textContent).toContain('No companies yet');
    expect(document.body.textContent).not.toContain('Show closed');
  });
});

describe('a company in the Companies view is a link (PL-29)', () => {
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
});

describe('one company is one card, whatever the headline written after it', () => {
  it('Amazon with a school or a degree after a bar is still Amazon', async () => {
    const rows = [
      row(1, 'Amazon | MBA Candidate At U.C. Berkeley Haas School of Business', 'identified'),
      row(2, 'Amazon | UC Berkeley', 'identified'),
      row(3, 'Amazon | Stanford MS MS&E | UC Berkeley M.E.T', 'replied'),
      row(4, 'Amazon', 'identified'),
    ];
    expect(companiesSummary(rows)).toBe('1 company');
    await draw(rows);
    expect(names()).toEqual(['Amazon']);
  });
});
