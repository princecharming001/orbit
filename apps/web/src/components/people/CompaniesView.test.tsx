/**
 * People > Companies: a company's count says what it counts (audit PP-12), and an empty view says where closed chats
 * went when Show closed is off (PP-13).
 */
import type { ChatStage, CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { CompaniesView, companiesSummary, companyCount } from './CompaniesView';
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
    expect(companyCount(5)).toBe('5 in your pipeline');
    await draw([row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Stripe', 'identified')]);
    const rows = [...document.querySelectorAll('[data-testid="company-row"]')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Figma');
    expect(rows[0]!.textContent).toContain('2 in your pipeline');
    expect(rows[1]!.textContent).toContain('1 in your pipeline');
  });

  it('the line under the title says how many chats at how many companies (PP-26)', () => {
    const rows = [row(1, 'Figma', 'identified'), row(2, 'Figma', 'replied'), row(3, 'Stripe', 'identified')];
    expect(companiesSummary(rows)).toBe('3 in your pipeline at 2 companies');
    expect(companiesSummary([rows[0]!])).toBe('1 in your pipeline at 1 company');
    expect(companiesSummary([])).toBe('0 in your pipeline at 0 companies');
    const none = {
      ...row(4, '', 'identified'),
      person: { ...row(4, '', 'identified').person, currentOrganizationRaw: undefined },
    };
    expect(companiesSummary([none])).toBe('1 in your pipeline at 0 companies');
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
