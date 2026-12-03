import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WarmReachPath } from '../../engine/graph';
import { RouteCard, reasonAbout } from './RouteCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (id: string, displayName: string, strength = 0) =>
  ({
    id,
    displayName,
    firstName: displayName.split(' ')[0],
    strength,
  }) as unknown as Person;

const harris = person('p_harris', 'Harris Stolzenberg', 0.82);
const priya = person('p_priya', 'Priya Shah', 0.4);
const naomi = person('p_naomi', 'Naomi Rajput');
const people = new Map([harris, priya, naomi].map((p) => [p.id, p]));

const twoHops: WarmReachPath = {
  score: 0.71,
  band: 'strong',
  hops: [
    {
      fromId: 'user',
      toId: harris.id,
      weight: 0.82,
      type: 'strength',
      text: "You've had 12 emails with Harris",
    },
    {
      fromId: harris.id,
      toId: naomi.id,
      weight: 0.4,
      type: 'linkedin_mutual',
      text: 'Harris is connected to Naomi on LinkedIn',
      band: 'connected',
    },
  ],
};

/** The Map's route card: the picked route as a timeline, the others one line each. */
describe('RouteCard', () => {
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

  const show = async (path: WarmReachPath, selected: boolean, onSelect = () => {}) =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <RouteCard
            path={path}
            index={0}
            selected={selected}
            onSelect={onSelect}
            target={naomi}
            named={(id) => people.get(id)}
            reasons={false}
            reading={() => false}
            action={<button type="button">Ask Harris for an intro</button>}
          />
        </MemoryRouter>,
      ),
    );
  const rows = () => [...host.querySelectorAll('[data-testid="reach-timeline"] > li')] as HTMLElement[];

  it('draws the picked route as a timeline: You, then each person by full name with how they know the one before', async () => {
    await show(twoHops, true);
    const list = rows();
    expect(list).toHaveLength(3);
    expect(list[0]!.textContent).toBe('You');
    const names = [...host.querySelectorAll('[data-testid="reach-hop-name"]')] as HTMLAnchorElement[];
    expect(names.map((n) => n.textContent)).toEqual(['Harris Stolzenberg', 'Naomi Rajput']);
    expect(names.map((n) => n.getAttribute('href'))).toEqual(['/people/p_harris', '/people/p_naomi']);
    expect(host.querySelector('[data-testid="reach-hop-tie"]')!.textContent).toBe('Your close tie');
    const reason = host.querySelector('[data-testid="reach-hop-band"]')!;
    expect(reason.textContent).toBe('Connected to Harris on LinkedIn');
    expect(reason.getAttribute('title')).toBe('How well they know each other: 40 of 100');
    // the action under the list, the ring the control that picks the route
    expect(host.textContent).toContain('Ask Harris for an intro');
    expect(host.querySelector('[data-route-pick]')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).not.toMatch(/[!—]/);
  });

  it('joins the photos with a line that starts under one and ends over the next, never on the first or last', async () => {
    await show(twoHops, true);
    const list = rows();
    const seg = (li: HTMLElement, which: 'in' | 'out') => li.querySelector(`[data-line="${which}"]`)!;
    expect(seg(list[0]!, 'in').className).toContain('invisible');
    expect(seg(list[0]!, 'out').className).toContain('bg-line');
    expect(seg(list[1]!, 'in').className).toContain('bg-line');
    expect(seg(list[2]!, 'out').className).toContain('invisible');
    // the line keeps its distance from the photos on either side
    expect(seg(list[1]!, 'in').className).toContain('mb-1');
    expect(seg(list[1]!, 'out').className).toContain('mt-1');
  });

  it('a longer route adds a row per person; a direct one is You and the person', async () => {
    await show(
      {
        ...twoHops,
        hops: [
          twoHops.hops[0]!,
          {
            fromId: harris.id,
            toId: priya.id,
            weight: 0.6,
            type: 'co_tenure',
            text: 'Harris worked with Priya at Ramp (2021 to 2023)',
            band: 'know',
          },
          {
            fromId: priya.id,
            toId: naomi.id,
            weight: 0.5,
            type: 'linkedin_mutual',
            text: 'Priya is connected to Naomi on LinkedIn',
            band: 'connected',
          },
        ],
      },
      true,
    );
    expect(rows()).toHaveLength(4);
    expect([...host.querySelectorAll('[data-testid="reach-hop-band"]')].map((n) => n.textContent)).toEqual([
      'Worked with Harris at Ramp, 2021 to 2023',
      'Connected to Priya on LinkedIn',
    ]);

    await show(
      { score: 0.8, band: 'strong', hops: [{ ...twoHops.hops[0]!, toId: naomi.id, weight: 0.8 }] },
      true,
    );
    expect(rows()).toHaveLength(2);
    expect(rows()[1]!.textContent).toContain('Naomi Rajput');
  });

  it('keeps a route that is not picked to one line, and picks it on a click', async () => {
    const onSelect = vi.fn();
    await show(twoHops, false, onSelect);
    expect(host.querySelector('[data-testid="reach-timeline"]')).toBeNull();
    expect(host.textContent).not.toContain('Ask Harris for an intro');
    expect([...host.querySelectorAll('[data-testid="reach-hop-name"]')].map((n) => n.textContent)).toEqual([
      'Harris',
      'Naomi',
    ]);
    act(() => (host.querySelector('[data-testid="reach-path"]') as HTMLElement).click());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('reasonAbout', () => {
  it('says the evidence about the far person, with the one before as the other name', () => {
    expect(reasonAbout('Harris is connected to Naomi on LinkedIn', 'Harris', 'Naomi')).toBe(
      'Connected to Harris on LinkedIn',
    );
    expect(reasonAbout('Harris met Naomi (Mar 2024)', 'Harris', 'Naomi')).toBe('Met Harris, Mar 2024');
    expect(
      reasonAbout(
        'Jai is connected to Arlan on LinkedIn, and trades comments with Arlan on LinkedIn',
        'Jai',
        'Arlan',
      ),
    ).toBe('Connected to Jai on LinkedIn, and trades comments with Jai on LinkedIn');
  });

  it('keeps evidence that only reads one way round as it is', () => {
    expect(reasonAbout('Harris recommended Naomi on LinkedIn', 'Harris', 'Naomi')).toBe(
      'Harris recommended Naomi on LinkedIn',
    );
    expect(reasonAbout('Something else entirely', 'Harris', 'Naomi')).toBe('Something else entirely');
  });
});
