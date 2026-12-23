/**
 * The company card in the finding half of the chat: who the student knows there (each name opens the profile, with a
 * small way to the map), the ways in when a way in was asked for, and a company Orbit has nothing on (CA-18, CA-20,
 * CA-26).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';
import { cardSteps } from './steps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

async function render(env: ResultEnvelope) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 't1',
    toolName: 'find_routes',
    envelope: env,
    status: 'done',
  };
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard
          block={block}
          actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
        />
      </MemoryRouter>,
    );
  });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

const person = (id: string, displayName: string, title: string) => ({
  id,
  displayName,
  firstName: displayName.split(' ')[0],
  lastName: displayName.split(' ').slice(1).join(' '),
  currentTitle: title,
});

const THERE = [person('p1', 'Sofia Rossi', 'Trader'), person('p2', 'Kai Ito', 'Analyst')];

const company = (
  extra: Record<string, unknown>,
  summary = 'Jane Street: you know 2 people there.',
): ResultEnvelope => ({
  kind: 'company',
  data: {
    ui: {
      company: 'Jane Street',
      thereNow: THERE,
      former: [],
      savedToContact: [],
      target: false,
      known: true,
      ...extra,
    },
    forModel: {},
  },
  summary,
  href: '/map?reach=1&company=Jane%20Street',
});

describe('who the student knows at a company', () => {
  it('each name opens the profile, with their title here and how the student reaches them', async () => {
    await render(company({}));
    const links = $$('[data-testid="company-person-link"]');
    expect(links.map((a) => a.textContent)).toEqual(['Sofia Rossi', 'Kai Ito']);
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/people/p1', '/people/p2']);
    expect($$('[data-testid="company-known-line"]')[0]!.textContent).toMatch(/ at Jane Street$/);
    expect($('[data-testid="company-count"]')!.textContent).toBe('2 you know');
    expect($('[data-testid="company-stats"]')).toBeNull();
    // two people fit: no "more" line
    expect($('[data-testid="company-more"]')).toBeNull();
  });

  it('shows three, the rest as faces that open the whole list, with the map beside them', async () => {
    await render(
      company({
        thereNow: ['Ana Diaz', 'Ben Ode', 'Cy Lam', 'Di Fox', 'Ed Poe'].map((n, i) =>
          person(`p${i + 1}`, n, 'Trader'),
        ),
      }),
    );
    expect($$('[data-testid="company-known"]')).toHaveLength(3);
    const more = $('[data-testid="company-more"]')!;
    expect(more.textContent).toContain('2 more you can reach');
    await act(async () => more.click());
    expect($$('[data-testid="company-known"]')).toHaveLength(5);
    expect($('[data-testid="company-see-all"]')!.getAttribute('href')).toBe(
      '/map?reach=1&company=Jane%20Street',
    );
  });
});

describe('a way in to a company', () => {
  const ways = [
    {
      ...person('p1', 'Sofia Rossi', 'Trader'),
      route: 'direct',
      how: 'You know Sofia well',
    },
    {
      ...person('p3', 'Alex Moreno', 'Researcher'),
      route: 'warm',
      how: 'Maya Chen can introduce you',
      via: { id: 'p9', name: 'Maya Chen' },
    },
  ];

  it('keeps the strongest first and says who each path goes through, both names profile links', async () => {
    const env = company(
      { focus: 'intro', bestWaysIn: ways },
      'You know 2 people at Jane Street. The warmest way in is Sofia Rossi: write to Sofia first.',
    );
    await render(env);
    const rows = $$('[data-testid="company-people"] li');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('You know them');
    // "via", their face (initials without a photo), their first name
    expect(rows[1]!.querySelector('[data-testid="company-through"]')!.textContent).toMatch(/^via.*Maya$/);
    expect(rows[1]!.querySelector('a[href="/people/p9"]')).not.toBeNull();
    expect($('[data-testid="company-count"]')!.textContent).toBe('2 ways in');
    // the card says it: no sentence about it above the rows
    expect($('[data-testid="company-intro-line"]')).toBeNull();
  });
});
