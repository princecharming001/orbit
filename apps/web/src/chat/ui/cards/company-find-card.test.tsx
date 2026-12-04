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
  it('each name opens the profile, and a small link goes to the map', async () => {
    await render(company({}));
    const links = $$('[data-testid="company-person-link"]');
    expect(links.map((a) => a.textContent)).toEqual(['Sofia Rossi', 'Kai Ito']);
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/people/p1', '/people/p2']);
    const ways = $$('[data-testid="company-ways-in"]');
    expect(ways.map((a) => a.getAttribute('href'))).toEqual(['/map?reach=p1', '/map?reach=p2']);
    expect(ways[0]!.getAttribute('aria-label')).toBe('The ways to Sofia Rossi');
    // the numbers are there for the usual card
    expect($('[data-testid="company-stats"]')).not.toBeNull();
  });
});

describe('everyone known only slightly (F-21)', () => {
  const faint = (id: string, name: string, strength = 0.1) => ({
    ...person(id, name, 'Software Engineer'),
    strength,
  });

  it('keeps the bars on each row and the word off them: the card says it once above', async () => {
    await render(
      company(
        {
          waysIn: 'weak',
          thereNow: [faint('p1', 'Priya Natarajan'), faint('p2', 'Ines Garcia'), faint('p3', 'Sam Lee')],
        },
        'Google: you know 3 people there.',
      ),
    );
    expect($$('[data-testid="closeness-signal"]')).toHaveLength(3);
    expect(host.textContent).not.toContain('Barely');
  });

  it('an ask for a way in says it once, in the answer line, with no repeat on the rows', async () => {
    const ways = ['Sofia Rossi', 'Kai Ito', 'Mei Chen'].map((n, i) => ({
      ...faint(`p${i + 1}`, n),
      route: 'direct',
      how: `You know ${n.split(' ')[0]} only slightly`,
    }));
    await render(
      company(
        { focus: 'intro', bestWaysIn: ways, waysIn: 'weak', longShots: ['You know all three only slightly'] },
        'You know all three only slightly. Start with Sofia Rossi: Sofia recruits at Jane Street.',
      ),
    );
    expect(host.textContent?.match(/only slightly/g)).toHaveLength(1);
    expect($$('[data-testid="company-ways"] li')).toHaveLength(3);
    expect($$('[data-testid="company-way-how"]')).toHaveLength(0);
    expect($('[data-testid="company-intro-line"]')?.textContent).toMatch(
      /^You know all three only slightly\./,
    );
  });

  it('a way in that is not faint keeps its line', async () => {
    const ways = [
      { ...faint('p1', 'Sofia Rossi', 0.7), route: 'direct', how: 'You know Sofia well' },
      { ...faint('p2', 'Kai Ito'), route: 'direct', how: 'You know Kai only slightly' },
    ];
    await render(
      company(
        { focus: 'intro', bestWaysIn: ways },
        'You know 2 people at Jane Street. The warmest way in is Sofia Rossi: write to Sofia first.',
      ),
    );
    expect($$('[data-testid="company-way-how"]').map((n) => n.textContent)).toEqual([
      'You know Sofia well',
      'You know Kai only slightly',
    ]);
  });

  it('a card where someone is known better keeps each row its own word', async () => {
    await render(
      company(
        {
          waysIn: 'weak',
          thereNow: [faint('p1', 'Priya Natarajan'), faint('p2', 'Ines Garcia', 0.7)],
        },
        'Google: you know 2 people there.',
      ),
    );
    expect($$('[data-testid="closeness-signal"]').map((s) => s.textContent)).toEqual(['Barely', 'Close']);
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

  it('leads with the answer and the ways in, each name a profile link, the stats left out', async () => {
    const env = company(
      { focus: 'intro', bestWaysIn: ways },
      'You know 2 people at Jane Street. The warmest way in is Sofia Rossi: write to Sofia first.',
    );
    await render(env);
    expect($('[data-testid="company-intro-line"]')?.textContent).toContain(
      'The warmest way in is Sofia Rossi',
    );
    const rows = $$('[data-testid="company-ways"] li');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('a[href="/people/p1"]')).not.toBeNull();
    expect(rows[1]!.querySelector('a[href="/people/p3"]')).not.toBeNull();
    // through whom: the introducer is a profile link too
    expect(rows[1]!.querySelector('a[href="/people/p9"]')).not.toBeNull();
    expect($('[data-testid="company-stats"]')).toBeNull();
  });

  it('the steps are to write to the person known, or to ask the one who can introduce', () => {
    const steps = cardSteps(
      'find_routes',
      company({ focus: 'intro', bestWaysIn: ways }, 'Jane Street ways in.'),
    );
    expect(steps.map((s) => s.label)).toEqual([
      expect.stringContaining('Sofia'),
      expect.stringContaining('Maya'),
      'Add Jane Street to targets',
    ]);
  });
});

describe('a company Orbit has nothing on', () => {
  const env = company(
    { company: 'Zorptech', thereNow: [], known: false },
    'Orbit does not know a company called Zorptech. Nobody you know works there and it is not one of your targets. Check the spelling.',
  );

  it('says so and shows no numbers or people', async () => {
    await render(env);
    expect($('[data-testid="company-unknown"]')?.textContent).toMatch(
      /does not know a company called Zorptech/,
    );
    expect($('[data-testid="company-stats"]')).toBeNull();
    expect($$('[data-testid="company-person-link"]')).toHaveLength(0);
  });

  it('offers no step: a slip would never become a target company', () => {
    expect(cardSteps('find_routes', env)).toEqual([]);
  });
});
