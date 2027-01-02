/** People to meet: who each can be reached through sits on the right, and several spread apart when pointed at. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';
import { readPeople } from './shapes';
import { restCount } from './ViaFaces';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

const who = (...names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name: `${name} Park` }));
const rec = (id: string, name: string, via: unknown, more = {}) => ({
  recommendationId: `r-${id}`,
  id,
  name,
  title: 'Engineer',
  company: 'Ramp',
  why: `You both know someone who knows ${name}.`,
  via,
  ...more,
});
const list = (rows: unknown[]): ResultEnvelope => ({
  kind: 'people',
  summary: `${rows.length} recommendations on Discover.`,
  href: '/discover',
  data: { ui: { title: 'People to meet', recommendations: rows }, forModel: {} },
});

async function render(env: ResultEnvelope) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 't1',
    toolName: 'list_recommendations',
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

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
});

const $ = (sel: string, at: ParentNode = host) => at.querySelector<HTMLElement>(sel);
const $$ = (sel: string, at: ParentNode = host) => [...at.querySelectorAll<HTMLElement>(sel)];
const rows = () => $$('[data-testid="known-person"]');
const named = (row: HTMLElement) => $('[data-testid="via-name"]', row)?.textContent;
const shownFaces = (row: HTMLElement) =>
  $$('[data-testid="via-face"]', row).filter((f) => f.style.opacity !== '0').length;
// React hears pointerenter and pointerleave through pointerover and pointerout; moving between two elements of the
// page, it listens to the pointerout of the one being left
const point = (el: Element, type: 'pointerover' | 'pointerout', relatedTarget: Element = document.body) =>
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }));
  });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const tap = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

describe('people to meet', () => {
  it('each row: the job under the name, and the strongest way in on the right', async () => {
    await render(
      list([rec('a', 'Ravi Fischer', who('Ines', 'Rhea')), rec('b', 'Amara Hassan', who('Lena'))]),
    );
    expect(host.textContent).toContain('People to meet');
    expect(rows().map((r) => $('[data-testid="known-person-line"]', r)?.textContent)).toEqual([
      'Engineer at Ramp',
      'Engineer at Ramp',
    ]);
    expect(rows().map(named)).toEqual(['Ines', 'Lena']);
    // the sentence is not a second line: it is on hover
    expect(host.textContent).not.toContain('You both know someone');
    expect($('[data-testid="known-person-line"]')?.title).toContain('You both know someone');
  });

  it('nothing on the right when there is no way in', async () => {
    await render(list([rec('a', 'Ravi Fischer', []), rec('b', 'Amara Hassan', who('Lena'))]));
    expect($('[data-testid="via"]', rows()[0]!)).toBeNull();
    expect($('[data-testid="closeness-signal"]')).toBeNull();
  });

  it('pointed at, the photos spread and the name follows; leaving folds them back', async () => {
    await render(list([rec('a', 'Jordan Fischer', who('Zara', 'Priya', 'Hannah', 'Diego', 'Maya'))]));
    const row = rows()[0]!;
    const via = $('[data-testid="via"]', row)!;
    expect(shownFaces(row)).toBe(3);
    expect($('[data-testid="via-more"]', row)?.textContent).toBe('+2');
    point(via, 'pointerover');
    wait(60);
    expect(via.dataset.open).toBe('true');
    expect(shownFaces(row)).toBe(5);
    const hannah = $('[data-via="2"]', row)!;
    // still moving: a photo sliding under the pointer does not change the name
    point(via, 'pointerout', hannah);
    expect(named(row)).toBe('Zara');
    wait(400);
    point(hannah, 'pointerout', via);
    point(via, 'pointerout', hannah);
    expect(named(row)).toBe('Hannah');
    point(via, 'pointerout');
    wait(200);
    expect(via.dataset.open).toBe('false');
    expect(named(row)).toBe('Zara');
  });

  it('on a touch screen the first tap spreads them, the next says who, and only then does it open them', async () => {
    await render(list([rec('a', 'Jordan Fischer', who('Zara', 'Priya'))]));
    const row = rows()[0]!;
    const priya = $('[data-via="1"]', row)!;
    const closedTo = () => $('a', priya)!.className.includes('pointer-events-none');
    tap(priya);
    expect($('[data-testid="via"]', row)?.dataset.open).toBe('true');
    expect(closedTo()).toBe(true);
    tap(priya);
    expect(named(row)).toBe('Priya');
    expect(closedTo()).toBe(false);
    expect($('a', priya)?.getAttribute('href')).toBe('/people/priya');
  });

  it('a long list folds at six under "4 more to meet"', async () => {
    await render(list(Array.from({ length: 10 }, (_, i) => rec(`p${i}`, `Person ${i}`, who('Lena')))));
    expect(rows()).toHaveLength(6);
    const more = $('[data-testid="show-all"]')!;
    expect(more.textContent).toContain('4 more to meet');
    tap(more);
    expect(rows()).toHaveLength(10);
    expect(more.textContent).toBe('Show fewer');
  });

  it('two picked people can be written to together', async () => {
    await render(list([rec('a', 'Ravi Fischer', who('Ines')), rec('b', 'Amara Hassan', who('Lena'))]));
    for (const c of $$('[data-testid="pick-person"]')) tap(c);
    expect($('[data-testid="selection-count"]')?.textContent).toBe('2 picked');
  });
});

describe('what the list reads', () => {
  it('one more than three is shown, never counted as "+1"', () => {
    expect([1, 2, 3, 4, 5, 9].map(restCount)).toEqual([1, 2, 3, 4, 3, 3]);
  });

  it('a list saved before the photos still names who would introduce them', () => {
    const [a, b, c] = readPeople({
      recommendations: [
        rec('a', 'Ravi Fischer', undefined, { introducer: 'Ines Park', introducerId: 'ines' }),
        rec('b', 'Amara Hassan', undefined),
        { id: 'c', name: 'Lena Novak' },
      ],
    });
    expect(a!.via).toEqual([{ id: 'ines', name: 'Ines Park' }]);
    expect(b!.via).toEqual([]);
    // someone the student already has: no way in to draw, how close instead
    expect(c!.via).toBeUndefined();
  });
});
