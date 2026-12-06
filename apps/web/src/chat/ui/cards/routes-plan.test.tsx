/**
 * The chat's routes cards drawn with the Map's route cards: the student's own tie first when they know the person, the
 * routes as "Other ways in" (the best opened as a timeline, the rest one line each, one open at a time, three before
 * "N more"), the rings the Map's own numbers and words, and the buttons doing what they did.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { strengthWord } from '../../../components/map/StrengthRing';
import type { WarmReachPath } from '../../../engine/graph';
import { InPanel } from '../../../components/BackLink';
import type { ResultEnvelope, StepRun } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';
import { reachPathOf, routePlan } from './RoutesPlan';
import { readRoutes } from './shapes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let sent: string[] = [];
let ran: { origin: string; step: { label: string; run: StepRun } }[] = [];

async function render(env: ResultEnvelope, opts: { panel?: boolean; runner?: boolean } = {}) {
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
  const card = (
    <ResultCard
      block={block}
      actions={{
        approve: async () => undefined,
        cancel: async () => {},
        send: (text) => {
          sent.push(text);
        },
        ...(opts.runner
          ? {
              runStep: async (origin: string, step: { label: string; run: StepRun }) => {
                ran.push({ origin, step });
                return { kind: 'error' as const, data: undefined, summary: 'Not in this test.' };
              },
            }
          : {}),
      }}
    />
  );
  await act(async () => {
    root!.render(
      <MemoryRouter>{opts.panel ? <InPanel.Provider value>{card}</InPanel.Provider> : card}</MemoryRouter>,
    );
  });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  sent = [];
  ran = [];
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string, from: ParentNode = host) => [...from.querySelectorAll<HTMLElement>(sel)];
const click = (el: HTMLElement | null | undefined) => act(async () => el?.click());

const daniel = { id: 'p1', name: 'Daniel Okafor', title: 'Engineer', company: 'Stripe', href: '/people/p1' };

/** A route as find_routes sends it (pathView): through `via`, then on to the person. */
const route = (via: string, viaId: string, score: number, to = daniel) => ({
  band: score >= 0.5 ? 'strong' : score >= 0.25 ? 'possible' : 'long_shot',
  bandLabel: score >= 0.5 ? 'Strong' : 'Possible',
  score,
  hops: [
    {
      from: 'you',
      to: via,
      toId: viaId,
      tie: 0.8,
      kind: 'strength',
      how: `You've had 12 emails with ${via}`,
    },
    {
      from: via,
      to: to.name,
      toId: to.id,
      tie: 0.5,
      kind: 'linkedin_mutual',
      how: `${via.split(' ')[0]} is connected to ${to.name.split(' ')[0]} on LinkedIn`,
      band: 'connected',
    },
  ],
});

const routesEnv = (ui: Record<string, unknown>): ResultEnvelope => ({
  kind: 'routes',
  data: { ui: { target: daniel, ...ui }, forModel: {} },
  summary: 'Routes to Daniel Okafor.',
  href: '/map?reach=p1',
});

const cards = () => $$('[data-testid="reach-path"]');
const opened = () => cards().filter((c) => c.dataset.selected === 'true');

describe('one person the student knows', () => {
  const env = routesEnv({
    direct: { score: 62 },
    routes: [route('Maya Chen', 'p9', 0.48), route('Lee Park', 'p8', 0.31), route('Ana Ruiz', 'p7', 0.2)],
  });

  it('leads with the tie and Draft message, then the routes as Other ways in, the best opened', async () => {
    await render(env, { panel: true });
    const direct = $('[data-testid="routes-direct"]')!;
    expect(direct.textContent).toContain('You know them');
    // the tie's own number and word, as on the person page and the Map
    const ring = direct.querySelector<HTMLElement>('[data-testid="routes-direct-score"]')!;
    expect(ring.dataset.score).toBe('62');
    expect(ring.dataset.word).toBe('Strong tie');
    expect(direct.querySelector('[data-testid="routes-primary"]')?.textContent).toBe('Draft message');
    expect($('[data-testid="reach-other-ways"]')?.textContent).toBe('Other ways in');
    expect(cards()).toHaveLength(3);
    // the best route open as a timeline with its ask; the others one line each
    expect(opened()).toEqual([cards()[0]]);
    expect(cards()[0]!.querySelector('[data-testid="reach-timeline"]')).not.toBeNull();
    expect(cards()[1]!.querySelector('[data-testid="reach-timeline"]')).toBeNull();
    expect(cards()[1]!.querySelector('[data-testid="route-chain"]')?.textContent).toContain('Lee');
    const ask = cards()[0]!.querySelector<HTMLElement>('[data-role="route-ask"]')!;
    expect(ask.textContent).toBe('Ask Maya for an intro');
    // Draft message is the one primary button; the ask under it is the second choice
    expect(ask.className).not.toBe(
      direct.querySelector<HTMLElement>('[data-testid="routes-primary"]')!.className,
    );
    // the rings read the route's own number in the Map's words
    expect($$('[data-testid="reach-path-score"]').map((r) => [r.dataset.score, r.dataset.word])).toEqual([
      ['48', 'Possible route'],
      ['31', 'Possible route'],
      ['20', 'Long shot'],
    ]);
    // every name opens the person's profile
    const names = $$('[data-testid="reach-hop-name"]', cards()[0]!);
    expect(names.map((n) => n.getAttribute('href'))).toEqual(['/people/p9', '/people/p1']);
    // no old flat lines, no bars
    expect(host.textContent).not.toMatch(/Through Maya|your strong tie|Direct, you know them/);
    expect($('[role="img"][aria-label^="Route strength"]')).toBeNull();
  });

  it('opens one route at a time, on a click anywhere on its card', async () => {
    await render(env, { panel: true });
    await click(cards()[2]);
    expect(opened()).toEqual([cards()[2]]);
    expect(cards()[0]!.querySelector('[data-testid="reach-timeline"]')).toBeNull();
    expect(cards()[2]!.querySelector('[data-role="route-ask"]')?.textContent).toBe('Ask Ana for an intro');
    await click(cards()[1]!.querySelector<HTMLElement>('[data-route-pick]'));
    expect(opened()).toEqual([cards()[1]]);
    // the open one closes on its ring
    await click(cards()[1]!.querySelector<HTMLElement>('[data-route-pick]'));
    expect(opened()).toEqual([]);
  });

  it('the buttons do what they did: a draft to them, or the intro ask to the first person', async () => {
    await render(env, { panel: true, runner: true });
    await click($('[data-testid="routes-primary"]'));
    expect(ran.map((r) => r.step.run)).toEqual([
      expect.objectContaining({ tool: 'create_draft', input: { personId: 'p1' } }),
    ]);
    await click(cards()[0]!.querySelector<HTMLElement>('[data-role="route-ask"]'));
    expect(ran[1]!.step.run).toEqual(
      expect.objectContaining({
        tool: 'create_draft',
        input: { personId: 'p9', kind: 'intro_request', targetPersonId: 'p1' },
      }),
    );
    // written right under the person, where the button is
    expect($('[data-testid="routes-draft"]')?.textContent).toContain('Not in this test.');
  });
});

describe('one person the student does not know', () => {
  it('opens the best route as a timeline with its ask as the primary button', async () => {
    await render(routesEnv({ routes: [route('Lee Park', 'p8', 0.31), route('Maya Chen', 'p9', 0.55)] }));
    expect($('[data-testid="routes-direct"]')).toBeNull();
    expect($('[data-testid="reach-other-ways"]')).toBeNull();
    // best first, whatever order they came in
    expect(cards()).toHaveLength(2);
    expect(opened()).toEqual([cards()[0]]);
    expect(cards()[0]!.querySelector('[data-testid="reach-path-score"]')?.getAttribute('data-score')).toBe(
      '55',
    );
    expect(cards()[0]!.querySelector('[data-testid="reach-path-score"]')?.getAttribute('data-word')).toBe(
      'Strong route',
    );
    // the card in the thread opens its draft beside the chat, as before: a next step, sent as words without a panel
    const ask = cards()[0]!.querySelector<HTMLElement>('[data-role="route-ask"]')!;
    expect(ask.textContent).toBe('Ask Maya for an intro');
    expect(ask.dataset.testid).toBe('next-step');
    await click(ask);
    expect(sent).toEqual(['Draft an intro request to Maya Chen for Daniel Okafor']);
    // the person once at the top: name to the profile, one short line, the Map link
    expect($('[data-testid="routes-person-name"]')?.getAttribute('href')).toBe('/people/p1');
    expect($('[data-testid="routes-many-person"]')?.textContent).toContain('Engineer · Stripe');
    expect($('[data-testid="routes-map"]')?.getAttribute('href')).toBe('/map?reach=p1');
  });

  it('folds after three routes, then shows the rest', async () => {
    await render(
      routesEnv({
        routes: [
          route('Maya Chen', 'p9', 0.6),
          route('Lee Park', 'p8', 0.5),
          route('Ana Ruiz', 'p7', 0.4),
          route('Kai Ito', 'p6', 0.3),
          route('Dana Lee', 'p5', 0.2),
        ],
      }),
      { panel: true },
    );
    expect(cards()).toHaveLength(3);
    const more = $('[data-testid="routes-more"]')!;
    expect(more.textContent).toBe('2 more');
    await click(more);
    expect(cards()).toHaveLength(5);
    expect($('[data-testid="routes-more"]')).toBeNull();
  });

  it('a faint tie of their own is one of the routes, written to directly', async () => {
    await render(
      routesEnv({
        routes: [
          route('Maya Chen', 'p9', 0.3),
          {
            band: 'long_shot',
            cold: true,
            score: 0.18,
            hops: [{ from: 'you', to: 'Daniel Okafor', toId: 'p1', tie: 0.18, how: 'Connected on LinkedIn' }],
          },
        ],
      }),
      { panel: true },
    );
    expect($('[data-testid="routes-direct"]')).toBeNull();
    expect(cards()[1]!.querySelector('[data-testid="reach-path-score"]')?.getAttribute('data-word')).toBe(
      'Faint tie',
    );
    await click(cards()[1]);
    expect(cards()[1]!.querySelector('[data-role="route-write"]')?.textContent).toBe('Draft message');
  });

  it('a tie under Warm that the routes left out (they wrote before) is one route where its number puts it', async () => {
    await render(
      routesEnv({
        direct: { score: 30 },
        routes: [route('Maya Chen', 'p9', 0.36), route('Lee Park', 'p8', 0.26)],
      }),
      { panel: true },
    );
    expect($('[data-testid="routes-direct"]')).toBeNull();
    expect($('[data-testid="reach-other-ways"]')).toBeNull();
    expect($$('[data-testid="reach-path-score"]').map((r) => [r.dataset.score, r.dataset.word])).toEqual([
      ['36', 'Possible route'],
      ['30', 'Light tie'],
      ['26', 'Possible route'],
    ]);
  });
});

describe('routes to several people', () => {
  it('a block each, with its own cards, and a draft for the one without a route', async () => {
    const people = [
      { target: daniel, direct: { score: 45 }, routes: [route('Maya Chen', 'p9', 0.4)] },
      {
        target: { id: 'p2', name: 'Elena Garcia', href: '/people/p2' },
        routes: [route('Lee Park', 'p8', 0.35, { ...daniel, id: 'p2', name: 'Elena Garcia' })],
      },
      { target: { id: 'p3', name: 'Omar Hassan', href: '/people/p3' }, routes: [] },
    ];
    await render({
      kind: 'routes_many',
      data: { ui: { people }, forModel: {} },
      summary: 'Routes to 3 people.',
    });
    expect($('[data-testid="result-routes_many"]')?.textContent).toContain('Warm routes to 3 people');
    const rows = $$('[data-testid="routes-many-person"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector('[data-testid="routes-direct"]')).not.toBeNull();
    expect(rows[0]!.querySelector('[data-testid="routes-primary"]')?.textContent).toBe('Draft message');
    expect($$('[data-testid="reach-path"]', rows[1]!)).toHaveLength(1);
    expect(rows[1]!.querySelector('[data-testid="routes-primary"]')?.textContent).toBe(
      'Ask Lee for an intro',
    );
    expect(rows[2]!.textContent).toContain('No warm route yet');
    expect(rows[2]!.querySelector('[data-testid="routes-primary"]')?.textContent).toBe('Draft message');
    // no runner here (a preview): the buttons say it as a message, as before
    await click(rows[1]!.querySelector<HTMLElement>('[data-testid="routes-primary"]'));
    await click(rows[2]!.querySelector<HTMLElement>('[data-testid="routes-primary"]'));
    expect(sent).toEqual(['Draft an intro request to Lee Park for Elena Garcia', 'Write to Omar Hassan']);
    // each block opens its own route: picking in one leaves the other as it was
    expect($$('[data-selected="true"]', rows[0]!)).toHaveLength(1);
    expect($$('[data-selected="true"]', rows[1]!)).toHaveLength(1);
  });
});

describe('the same numbers as the Map', () => {
  it('a route read back from the tool has the Map route’s number, word and hops', () => {
    const map: WarmReachPath = {
      score: 0.37,
      band: 'possible',
      hops: [
        { fromId: 'user', toId: 'p9', weight: 0.8, type: 'strength', text: 'Emails with Maya' },
        {
          fromId: 'p9',
          toId: 'p1',
          weight: 0.5,
          type: 'linkedin_mutual',
          text: 'Maya is connected to Daniel on LinkedIn',
          band: 'connected',
          fading: true,
        },
      ],
    };
    // as find_routes's pathView writes it
    const ui = {
      target: daniel,
      routes: [
        {
          band: map.band,
          bandLabel: 'Possible',
          score: Math.round(map.score * 100) / 100,
          hops: map.hops.map((h) => ({
            to: h.toId,
            toId: h.toId,
            tie: h.weight,
            kind: h.type,
            how: h.text,
            ...(h.band ? { band: h.band } : {}),
            ...(h.fading ? { fading: true } : {}),
          })),
        },
      ],
    };
    const back = reachPathOf(readRoutes({ ui, forModel: {} }).routes[0]!);
    expect(back).toEqual(map);
    expect(strengthWord(back)).toBe(strengthWord(map));
    // a tie the student has, Warm or better, is the row above: never also a route of its own
    const plan = routePlan(
      readRoutes({
        ui: {
          ...ui,
          direct: { score: 70 },
          routes: [...ui.routes, { score: 0.7, hops: [{ to: 'Daniel', toId: 'p1', tie: 0.7 }] }],
        },
        forModel: {},
      }),
    );
    expect(plan.direct?.score).toBe(0.7);
    expect(plan.routes.map((r) => r.path.hops.length)).toEqual([2]);
    expect(plan.routes[0]!.path.other).toBe('first');
  });
});
