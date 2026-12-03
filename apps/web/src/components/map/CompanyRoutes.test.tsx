import type { Person, ReachPath } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanyRoutes, type RouteTo } from './CompanyRoutes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (id: string, displayName: string, currentTitle?: string) =>
  ({
    id,
    displayName,
    firstName: displayName.split(' ')[0],
    strength: 0.1,
    currentTitle,
  }) as unknown as Person;

const yash = person('p_yash', 'Yash Mehta');
const ines = person('p_ines', 'Ines Rahman');
const shrey = person('p_shrey', 'Shrey Katyal', 'Software Engineer');
const felix = person('p_felix', 'Felix Garcia');
// the people the Map has on it; the targets come with their routes
const people = new Map([yash, ines].map((p) => [p.id, p]));

const hop = (from: Person | 'user', to: Person, weight: number) => ({
  fromId: from === 'user' ? 'user' : from.id,
  toId: to.id,
  weight,
  type: 'linkedin_mutual',
  text: `${from === 'user' ? 'You know' : `${from.firstName} is connected to`} ${to.firstName} on LinkedIn`,
});

const route = (target: Person, via: Person[], score: number): RouteTo => {
  const stops = [...via, target];
  return {
    target,
    path: {
      score,
      band: score >= 0.5 ? 'strong' : 'possible',
      hops: stops.map((p, i) => hop(i === 0 ? 'user' : stops[i - 1]!, p, 0.6)),
    } as ReachPath,
  };
};

/** The company panel's routes: each one the people in order, their title there, and a ring that opens their reach. */
describe('CompanyRoutes', () => {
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

  const show = async (routes: RouteTo[], onOpen: (id: string) => void = () => {}, why?: string) =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <CompanyRoutes routes={routes} named={(id) => people.get(id)} onOpen={onOpen} why={why} />
        </MemoryRouter>,
      ),
    );
  const rows = () => [...host.querySelectorAll('[data-testid="company-route"]')] as HTMLElement[];
  const names = (row: HTMLElement) =>
    [...row.querySelectorAll('[data-testid="reach-hop-name"]')] as HTMLAnchorElement[];

  it('draws a route as the people in order, You first, with names that link to profiles and no hop count', async () => {
    await show([route(shrey, [yash], 0.71)]);
    const [row] = rows();
    const chain = row!.querySelector('[data-testid="route-chain"]')!;
    // with no picture, a person's initials stand in for their photo, before the name
    expect([...chain.children].map((li) => li.textContent)).toEqual(['You', 'YMYash', 'SKShrey Katyal']);
    expect(names(row!).map((n) => n.textContent)).toEqual(['Yash', 'Shrey Katyal']);
    expect(names(row!).map((n) => n.getAttribute('href'))).toEqual(['/people/p_yash', '/people/p_shrey']);
    // the person the route is to: their whole name, and their title there under the route
    expect(row!.querySelector('[data-testid="company-route-title"]')!.textContent).toBe('Software Engineer');
    expect(host.textContent).not.toMatch(/hops?|via/);
    expect(host.textContent).not.toMatch(/[!—]/);
  });

  it('shows the strength as a ring with the number, and leaves the title line out when Orbit has none', async () => {
    await show([route(felix, [ines, yash], 0.43)]);
    const [row] = rows();
    const ring = row!.querySelector('[data-testid="company-route-score"]')!;
    expect(ring.getAttribute('data-score')).toBe('43');
    expect(ring.textContent).toBe('43');
    expect(names(row!).map((n) => n.textContent)).toEqual(['Ines', 'Yash', 'Felix Garcia']);
    expect(row!.querySelector('[data-testid="company-route-title"]')).toBeNull();
    expect(row!.querySelector('[data-testid="company-route-open"]')!.getAttribute('aria-label')).toBe(
      'Route to Felix Garcia through Ines then Yash, possible route, 43 of 100. Show it on the map',
    );
  });

  it("opens that person's reach on a click on the row or the ring, and not on a name", async () => {
    const onOpen = vi.fn();
    await show([route(shrey, [yash], 0.71)], onOpen);
    const [row] = rows();
    act(() => row!.click());
    expect(onOpen).toHaveBeenLastCalledWith('p_shrey');
    act(() => (row!.querySelector('[data-testid="company-route-open"]') as HTMLElement).click());
    expect(onOpen).toHaveBeenCalledTimes(2);
    // a name is a link to the profile: the row leaves it alone
    act(() => names(row!)[1]!.click());
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('shows three routes, then the rest behind Show all, with the count beside the heading', async () => {
    const targets = ['Ana', 'Ben', 'Cam', 'Dee', 'Eli'].map((n, i) => person(`p_${i}`, `${n} Stone`));
    await show(targets.map((t, i) => route(t, [yash], 0.6 - i * 0.05)));
    expect(host.textContent).toContain('Routes through people you know5');
    expect(rows()).toHaveLength(3);
    const more = host.querySelector('[data-testid="company-routes-show-all"]') as HTMLElement;
    expect(more.textContent).toBe('Show all 5');
    act(() => more.click());
    expect(rows()).toHaveLength(5);
    expect(host.querySelector('[data-testid="company-routes-show-all"]')).toBeNull();
  });

  it('has no Show all for three routes or fewer, shows nothing with none, and says why when asked', async () => {
    await show([route(shrey, [yash], 0.71)], undefined, 'A word from someone who knows them helps.');
    expect(host.querySelector('[data-testid="company-routes-show-all"]')).toBeNull();
    expect(host.querySelector('[data-testid="company-routes-why"]')!.textContent).toBe(
      'A word from someone who knows them helps.',
    );
    await show([]);
    expect(host.textContent).toBe('');
  });
});
