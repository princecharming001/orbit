import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';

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

const target = { id: 'p1', name: 'Daniel Okafor', href: '/people/p1' };
const intro = (name: string, warmth: number, warmthWord: string, hops: string[], personId?: string) => ({
  introducer: { name, headline: 'Software Engineer at Stripe', personId },
  warmth,
  warmthWord,
  hops,
  note: 'Worked together at Stripe',
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

describe('the routes card shows warm intros', () => {
  it('next to Orbit routes, with warmth in a word and the hops', async () => {
    const ui = {
      target,
      routes: [
        {
          band: 'possible',
          bandLabel: 'possible',
          score: 0.4,
          hops: [
            { from: 'you', to: 'Maya Chen', toId: 'p9', how: 'Worked together' },
            { from: 'Maya Chen', to: 'Daniel Okafor', toId: 'p1', how: 'Same team' },
          ],
        },
      ],
      warmIntros: [intro('Maya Chen', 0.74, 'warm', ['You', 'Maya Chen', 'Daniel Okafor'], 'p9')],
    };
    await render({
      kind: 'routes',
      data: { ui, forModel: {} },
      summary: '1 route to Daniel Okafor. One warm intro too, the best through Maya Chen (warm).',
      href: '/map?reach=p1',
    });
    const card = $('[data-testid="result-routes"]')!;
    expect(card.querySelector('[data-testid="routes-person-name"]')?.textContent).toBe('Daniel Okafor');
    // the warm intro runs along the same chain as the route: one route card carries both, not two lists saying it twice
    const rows = $$('[data-testid="reach-path"]');
    expect(rows).toHaveLength(1);
    expect($('[data-testid="warm-intros"]')).toBeNull();
    const row = rows[0]!;
    // the route drawn as the Map draws it: You, Maya, Daniel, each name opening their page
    expect(
      [...row.querySelectorAll('[data-testid="reach-hop-name"]')].map((a) => a.getAttribute('href')),
    ).toEqual(['/people/p9', '/people/p1']);
    // how far it goes in plain words, never "warm" or "good" (audit F-15): Maya is one step from Daniel
    expect(row.querySelector('[data-testid="reach-village"]')?.textContent).toContain(
      'Warm-intro service: knows them',
    );
    expect(row.textContent).not.toMatch(/\bwarm\b|\bgood\b/);
    // no raw warmth number is shown: the ring is the route's own number, as on the Map
    expect(card.textContent).not.toMatch(/0\.74|74/);
    expect(row.querySelector('[data-testid="reach-path-score"]')?.getAttribute('data-score')).toBe('40');
    // the ask sits on the route's own card, as one press
    const ask = row.querySelector('[data-role="route-ask"]');
    expect(ask?.textContent).toBe('Ask Maya for an intro');
    expect(ask?.getAttribute('title')).toMatch(/Maya/);
  });

  it('on their own when Orbit has no route (Village found one)', async () => {
    await render({
      kind: 'routes',
      data: {
        ui: {
          target,
          routes: [],
          warmIntros: [
            intro('Lee Park', 0.75, 'warm', ['You', 'Lee Park', 'Daniel Okafor']),
            intro('Ana Ruiz', 0.3, 'a stretch', ['You', 'Ana Ruiz', 'Daniel Okafor']),
          ],
        },
        forModel: {},
      },
      summary:
        'No route to Daniel Okafor through people you know yet. 2 warm intros too, the best through Lee Park (warm).',
    });
    expect($('[data-testid="result-routes"]')).not.toBeNull();
    expect($('[data-testid="result-routes"]')!.textContent).toMatch(/No warm route yet/);
    expect($$('[data-testid="warm-intro"]').map((r) => r.textContent)).toEqual([
      expect.stringContaining('Lee ParkKnows them'),
      expect.stringContaining('Ana RuizKnows them'),
    ]);
  });

  it('on the company card too', async () => {
    await render({
      kind: 'company',
      data: {
        ui: {
          company: 'Stripe',
          thereNow: [{ id: 'p9', name: 'Maya Chen', href: '/people/p9' }],
          former: [],
          warmIntros: [intro('Maya Chen', 0.5, 'good', ['You', 'Maya Chen', 'Priya Ahmed', 'Stripe'], 'p9')],
        },
        forModel: {},
      },
      summary: 'Stripe: 1 person there now. One warm intro too, the best through Maya Chen (good).',
    });
    // the path is drawn hop by hop (faces and arrows), each hop named in order
    const hops = [
      ...document.querySelectorAll(
        '[data-testid="result-company"] [data-testid="warm-intro-path"] > [role="listitem"]',
      ),
    ].map((li) => (li.querySelector('.truncate') ?? li).textContent);
    expect(hops).toEqual(['You', 'Maya Chen', 'Priya Ahmed', 'Stripe']);
    expect($('[data-testid="result-company"] [data-testid="warm-intros-map"]')?.getAttribute('href')).toMatch(
      /\/map\?reach=1&company=Stripe/,
    );
  });
});
