import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LensList } from './LensList';
import { MAP_LEGEND, MapLegend, useMapLegend } from './MapHelp';
import { WarmPoolToggle } from './WarmPoolToggle';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
const render = (node: React.ReactNode) => act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // no storage here
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Legend() {
  const legend = useMapLegend();
  return <div>{legend.open && <MapLegend onClose={legend.close} />}</div>;
}

describe('the Map legend', () => {
  it('is open on the first visit, says what the marks mean, and stays shut once closed', async () => {
    await render(<Legend />);
    expect(q('map-legend')?.textContent).toContain(MAP_LEGEND);
    expect(MAP_LEGEND).not.toMatch(/[—–!]/);
    await act(async () => (q('map-legend-close') as HTMLButtonElement).click());
    expect(q('map-legend')).toBeNull();
    expect(localStorage.getItem('orbit:map-legend-seen')).toBe('1');
    // a second visit: folded, and nothing on the page opens it again
    act(() => root.unmount());
    root = createRoot(host);
    await render(<Legend />);
    expect(q('map-legend')).toBeNull();
    expect(q('map-help')).toBeNull();
  });
});

describe('the Close ties and All connections choice', () => {
  it('says what the chosen one does to a screen reader and on hover, with no line under the pills', async () => {
    await render(<WarmPoolToggle pool="close" onChange={() => undefined} />);
    expect(q('map-pool-note')?.textContent).toBe(
      'Routes start with people you have talked with, met or worked with.',
    );
    await render(<WarmPoolToggle pool="all" onChange={() => undefined} />);
    expect(q('map-pool-note')?.textContent).toBe(
      'Routes may start with anyone you are connected to on LinkedIn.',
    );
    expect(q('map-pool-note')?.textContent).not.toMatch(/[—–!]/);
    // read out, never drawn: the pills' names are all the page shows
    expect(q('map-pool-note')?.className).toBe('sr-only');
    expect(q('map-pool-all')?.getAttribute('title')).toBe(
      'Routes may start with anyone you are connected to on LinkedIn.',
    );
  });
});

describe('the list of people a search lights', () => {
  const person = (id: string, name: string): Person =>
    ({ id, userId: 'u1', displayName: name, firstName: name.split(' ')[0], isHuman: true }) as Person;

  it('says how the words were read, between the title and the rows', async () => {
    await render(
      <LensList
        title="Matches"
        lead="Read as engineer at Stripe."
        people={[person('a', 'Ana Lopez'), person('b', 'Ben Cho')]}
        empty="No one"
        onPick={() => undefined}
      />,
    );
    const text = q('map-lens-list')!.textContent ?? '';
    expect(text).toContain('Matches · 2');
    expect(text.indexOf('Read as engineer at Stripe.')).toBeGreaterThan(text.indexOf('Matches'));
    expect(text.indexOf('Read as engineer at Stripe.')).toBeLessThan(text.indexOf('Ana Lopez'));
  });
});
