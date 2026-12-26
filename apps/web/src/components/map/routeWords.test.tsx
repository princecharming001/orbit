import type { Person, ReachPath } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WarmReachPath } from '../../engine/graph';
import { REFER_LEVEL, wayInWords } from '../roles/RoleCards';
import { MapPersonCard, quietWord } from './MapPersonCard';
import { RouteBadge } from './RouteBadge';
import { RouteCard } from './RouteCard';
import { StrengthRing, strengthWord } from './StrengthRing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hop = (toId: string, weight: number) => ({
  fromId: 'user',
  toId,
  weight,
  type: 'strength' as const,
  text: '',
});
/** Writing to someone: the route's score is the student's tie to them. */
const direct = (tie: number): ReachPath => ({ hops: [hop('felix', tie)], score: tie, band: 'possible' });
/** Through someone: the score is the chance the intro happens. */
const through = (score: number, band: ReachPath['band']): ReachPath => ({
  hops: [hop('ines', 0.8), { ...hop('felix', 0.5), fromId: 'ines', type: 'co_tenure' as const }],
  score,
  band,
});

describe('route words match the number (MP-01, MP-22)', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const show = async (node: React.ReactNode) =>
    act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));

  it('a faint tie reads "Faint tie" with its number 12 in the ring, the person page’s word and number, never "Cold tie · 52"', async () => {
    await show(<RouteBadge path={direct(0.12)} />);
    const badge = host.querySelector('[data-testid="route-badge"]')!;
    // a plain grey word and the small ring with the number: no pill
    expect(badge.firstElementChild!.textContent).toBe('Faint tie');
    expect(badge.getAttribute('data-score')).toBe('12');
    expect(badge.querySelector('svg')).not.toBeNull();
    expect(badge.getAttribute('title')).toMatch(/same number as on their page/);
    expect(badge.getAttribute('title')).toMatch(/cold one/);
    expect(host.textContent).not.toMatch(/Cold tie/);
  });

  it('a Warm tie reads "Warm tie · 44", a Close one "Close tie · 89"', async () => {
    await show(<RouteBadge path={direct(0.44)} />);
    expect(host.textContent).toBe('Warm tie44');
    await show(<RouteBadge path={direct(0.89)} />);
    expect(host.textContent).toBe('Close tie89');
    expect(host.querySelector('[data-testid="route-badge"]')!.getAttribute('title')).not.toMatch(/cold/);
  });

  it('a route through someone reads on a stated scale: 43 is possible, 55 strong, 12 a long shot', async () => {
    await show(<RouteBadge path={through(0.43, 'possible')} />);
    expect(host.textContent).toBe('Possible route43');
    expect(host.querySelector('[data-testid="route-badge"]')!.getAttribute('title')).toMatch(
      /50 and up is strong, 25 to 49 possible, under 25 a long shot/,
    );
    await show(<RouteBadge path={through(0.55, 'strong')} />);
    expect(host.textContent).toBe('Strong route55');
    await show(<RouteBadge path={through(0.12, 'long_shot')} />);
    expect(host.textContent).toBe('Long shot12');
  });

  it('the ring carries the same word and number, and says them to a screen reader', async () => {
    expect(strengthWord(direct(0.12))).toBe('Faint tie');
    expect(strengthWord(direct(0.44))).toBe('Warm tie');
    expect(strengthWord(through(0.43, 'possible'))).toBe('Possible route');
    expect(strengthWord({ ...through(0.3, 'possible'), weak: true } as WarmReachPath)).toBe('Weaker route');
    await show(<StrengthRing path={direct(0.12)} />);
    const ring = host.querySelector('[data-testid="reach-path-score"]')!;
    expect(ring.getAttribute('data-score')).toBe('12');
    expect(ring.getAttribute('data-word')).toBe('Faint tie');
    expect(ring.getAttribute('title')).toMatch(/^Faint tie: 12 of 100\./);
  });

  it('the card says Other ways in once, above the first route that follows a tie written to first', async () => {
    const people = new Map<string, Person>(
      ['felix', 'ines'].map((id) => [
        id,
        { id, displayName: id, firstName: id, strength: 0.5 } as unknown as Person,
      ]),
    );
    const card = (path: WarmReachPath, index: number) => (
      <RouteCard
        key={index}
        path={path}
        index={index}
        selected={false}
        onSelect={() => {}}
        target={people.get('felix')!}
        named={(id) => people.get(id)}
        reasons={false}
        reading={() => false}
        action={<button type="button">Ask</button>}
      />
    );
    await show(
      <>
        {card(direct(0.89), 0)}
        {card({ ...through(0.8, 'strong'), other: 'first' }, 1)}
        {card({ ...through(0.6, 'strong'), other: 'more' }, 2)}
      </>,
    );
    const headings = host.querySelectorAll('[data-testid="reach-other-ways"]');
    expect(headings).toHaveLength(1);
    expect(headings[0]!.textContent).toBe('Other ways in');
    // the heading sits between the direct route and the first of the others
    const order = [
      ...host.querySelectorAll('[data-testid="reach-path"], [data-testid="reach-other-ways"]'),
    ].map((e) => e.getAttribute('data-testid'));
    expect(order).toEqual(['reach-path', 'reach-other-ways', 'reach-path', 'reach-path']);
    const aria = host.querySelector('[data-route-pick]')!.getAttribute('aria-label')!;
    expect(aria).toBe('Route 1 · 1 hop, close tie, 89 of 100. Show it on the map');
  });
});

describe('the hover card gives a recency word with the tie (MP-24)', () => {
  const NOW = new Date('2026-10-06T10:00:00').getTime();
  const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();
  const zara = (lastInteractionAt: string) =>
    ({
      id: 'zara',
      displayName: 'Zara Fischer',
      firstName: 'Zara',
      strength: 0.89,
      tieScore: 89,
      tieBand: 'close',
      relationshipType: 'unknown',
      lastInteractionAt,
    }) as unknown as Person;

  it('says how long it has been quiet for an old tie, and nothing for a recent one', () => {
    expect(quietWord(iso(10), NOW)).toBeUndefined();
    expect(quietWord(iso(89), NOW)).toBeUndefined();
    expect(quietWord(iso(210), NOW)).toBe('quiet 7 months');
    expect(quietWord(iso(400), NOW)).toBe('quiet over a year');
    expect(quietWord(undefined, NOW)).toBeUndefined();
  });

  it('"Close" for someone last talked to seven months ago reads "Close · quiet 7 months" (no number), with no "Staying in touch"', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        <MemoryRouter>
          <MapPersonCard
            person={zara(iso(210))}
            stage="nurturing"
            nameOf={() => 'them'}
            touch={false}
            now={NOW}
          />
        </MemoryRouter>,
      ),
    );
    const line = host.querySelector('[data-testid="map-card-closeness"]')!.textContent!;
    expect(line).toContain('Close');
    // the 0 to 100 number is gone from the card on purpose: the word says it
    expect(line).not.toContain('/100');
    expect(line).toContain('quiet 7 months');
    expect(host.textContent).not.toContain('Staying in touch');
    // dates stay on the person's own page: the card is a glance
    expect(host.textContent).not.toMatch(/LinkedIn since|last talked/);
    // recent: the stage stays, nothing is said quiet
    act(() =>
      root.render(
        <MemoryRouter>
          <MapPersonCard
            person={zara(iso(12))}
            stage="nurturing"
            nameOf={() => 'them'}
            touch={false}
            now={NOW}
          />
        </MemoryRouter>,
      ),
    );
    expect(host.textContent).toContain('Staying in touch');
    expect(host.querySelector('[data-testid="map-card-quiet"]')).toBeNull();
    act(() => root.unmount());
    host.remove();
  });
});

describe('Roles: only a Warm tie or closer can refer you (MP-09)', () => {
  const known = (name: string, level: number) => ({ id: name, name: `${name} Lee`, level });
  it('says "can refer you" for Warm and closer, and "work there" for the faint ones', () => {
    expect(REFER_LEVEL).toBe(2);
    const twelve = Array.from({ length: 12 }, (_, i) => known(`Faint${i}`, 1));
    // a faint LinkedIn connection is not someone who can refer you
    expect(wayInWords({ known: twelve, alumni: [], level: 1 })!.words).toBe('Faint0 and 11 more work there');
    expect(wayInWords({ known: [known('Dan', 1)], alumni: [], level: 1 })!.words).toBe(
      'You know Dan there, a little',
    );
    // one Warm tie among the faint ones: only they can refer, and only they are counted
    const mixed = [known('Maya', 3), ...twelve];
    expect(wayInWords({ known: mixed, alumni: [], level: 3 }, undefined, 'Stripe')!.words).toBe(
      'Maya at Stripe can refer you',
    );
    expect(wayInWords({ known: [known('Maya', 3), known('Ana', 2)], alumni: [], level: 3 })!.words).toBe(
      'Maya and 1 more can refer you',
    );
  });
});
