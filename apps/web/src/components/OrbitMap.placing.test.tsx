/**
 * NU-21: a big network's layout takes seconds and blocks the page. The first layout waits two frames, so the page and a
 * line that says what is going on ("Placing 1,700 people...") are painted first. A small network is placed at once and
 * shows no line. While the network is still loading the layout is not worked out at all.
 */
import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const layoutCalls: number[] = [];

vi.mock('@orbit/core', async (orig) => {
  const real = await orig<typeof import('@orbit/core')>();
  return {
    ...real,
    orbitLayout: (people: unknown[], ...rest: unknown[]) => {
      layoutCalls.push(people.length);
      return (real.orbitLayout as (...a: unknown[]) => unknown)(people, ...rest);
    },
  };
});

// the canvas scene is not what is tested here: every method is a no-op
vi.mock('./orbitScene', () => ({
  // `new OrbitScene()` gives an object whose every method does nothing
  OrbitScene: function OrbitScene() {
    return new Proxy({}, { get: () => () => undefined });
  },
}));

import { OrbitMap, PLACE_LATER_FROM } from './OrbitMap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  layoutCalls.length = 0;
  vi.useFakeTimers();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  vi.useRealTimers();
});

const crowd = (n: number): Person[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    userId: 'u1',
    displayName: `Person ${i}`,
    isHuman: true,
  })) as Person[];

function draw(people: Person[], loading = false) {
  host ??= document.createElement('div');
  document.body.append(host);
  root ??= createRoot(host);
  act(() =>
    root!.render(
      <OrbitMap
        people={people}
        orgs={new Map()}
        stages={new Map()}
        pending={new Set()}
        loading={loading}
        onSelect={() => {}}
      />,
    ),
  );
}

const line = () => host!.querySelector<HTMLElement>('[data-testid="map-placing"]');
const tick = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
};

describe('placing a big network', () => {
  it('says "Placing 1,700 people..." first and works the layout out only after two frames', async () => {
    draw(crowd(1700));
    expect(line()?.textContent).toBe('Placing 1,700 people...');
    expect(line()?.getAttribute('role')).toBe('status');
    // nothing has been laid out for the people yet
    expect(layoutCalls.every((n) => n === 0)).toBe(true);
    await tick();
    expect(line()).toBeNull();
    expect(layoutCalls).toContain(1700);
  });

  it('places a small network at once, with no line', () => {
    draw(crowd(PLACE_LATER_FROM - 1));
    expect(line()).toBeNull();
    expect(layoutCalls).toContain(PLACE_LATER_FROM - 1);
  });

  it('does not lay anyone out, or say "Placing", while the network is still loading', async () => {
    draw(crowd(1700), true);
    await tick();
    expect(line()).toBeNull();
    expect(layoutCalls.every((n) => n === 0)).toBe(true);
  });
});
