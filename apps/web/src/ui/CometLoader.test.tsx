/**
 * Orbit's loader: a comet on an arc beside a line of words, and the same comet crossing a box's top edge. Both are
 * drawn in the page, take a set box (nothing moves when they appear), and stand still under reduced motion (the
 * stylesheet's part, checked here by reading it).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CometEdge, CometLoader } from './CometLoader';

const html = (node: React.ReactElement) => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(node);
  return host;
};

describe('CometLoader', () => {
  it('is an inline drawing with a set size, twice as wide as tall, and decoration unless it is given words', () => {
    const svg = html(<CometLoader testId="c" />).querySelector('svg')!;
    expect(svg.getAttribute('data-testid')).toBe('c');
    expect(svg.getAttribute('width')).toBe('28');
    expect(svg.getAttribute('height')).toBe('14');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('role')).toBeNull();
    // no image and nothing fetched: only lines drawn in the page
    expect(svg.querySelector('image, use, foreignObject')).toBeNull();

    const sized = html(<CometLoader size={40} label="Searching" />).querySelector('svg')!;
    expect(sized.getAttribute('width')).toBe('40');
    expect(sized.getAttribute('height')).toBe('20');
    expect(sized.getAttribute('role')).toBe('img');
    expect(sized.getAttribute('aria-label')).toBe('Searching');
    expect(sized.getAttribute('aria-hidden')).toBeNull();
  });

  it('draws a thin arc, a green tail that fades out behind, and an ink head, all on the same arc', () => {
    const svg = html(<CometLoader />).querySelector('svg')!;
    const lines = [...svg.querySelectorAll('path')];
    const arc = lines[0]!.getAttribute('d');
    expect(lines.every((l) => l.getAttribute('d') === arc)).toBe(true);
    // the track does not move; the tail and the head do
    expect(lines[0]!.getAttribute('class')).toBeNull();
    expect(lines[0]!.getAttribute('stroke')).toBe('var(--color-line)');
    const moving = lines.slice(1);
    expect(moving.every((l) => l.getAttribute('class') === 'comet-arc')).toBe(true);
    const tail = moving.filter((l) => l.getAttribute('stroke') === 'var(--color-good)');
    const head = moving.filter((l) => l.getAttribute('stroke') === 'var(--color-ink)');
    expect(tail.length).toBeGreaterThanOrEqual(3);
    expect(head).toHaveLength(1);
    // the head is drawn last, over the tail
    expect(moving.at(-1)).toBe(head[0]);
    // longest and faintest first: the tail fades away from the head
    const lengths = tail.map((l) => Number(l.getAttribute('stroke-dasharray')!.split(' ')[0]));
    const opacities = tail.map((l) => Number(l.getAttribute('stroke-opacity')));
    expect([...lengths].sort((a, b) => b - a)).toEqual(lengths);
    expect([...opacities].sort((a, b) => a - b)).toEqual(opacities);
    // each piece of the tail starts ending where the head starts, so they stay together
    for (const [i, l] of tail.entries())
      expect(l.getAttribute('style')).toContain(`--comet-from:${lengths[i]}px`);
    expect(head[0]!.getAttribute('style')).toContain('--comet-from:0px');
  });
});

describe('CometEdge', () => {
  it('lies over the top edge of its box, takes no room, and is decoration', () => {
    const edge = html(<CometEdge testId="e" />).firstElementChild as HTMLElement;
    expect(edge.getAttribute('data-testid')).toBe('e');
    expect(edge.getAttribute('aria-hidden')).toBe('true');
    expect(edge.className).toContain('comet-edge');
    expect(edge.className).toContain('absolute');
    expect(edge.className).toContain('pointer-events-none');
    expect(edge.querySelector('.comet-edge-run .comet-edge-tail')).not.toBeNull();
    expect(edge.querySelector('.comet-edge-run .comet-edge-head')).not.toBeNull();
  });
});

describe('the comet under reduced motion', () => {
  it('stands still: the stylesheet stops both animations and leaves the comet part of the way along', () => {
    const css = readFileSync(resolve(__dirname, '../styles/index.css'), 'utf8');
    const from = css.indexOf("/* Orbit's loader");
    expect(from).toBeGreaterThan(-1);
    const own = css.slice(from);
    expect(own).toMatch(/\.comet-arc\s*\{[^}]*animation:\s*comet-arc/);
    expect(own).toMatch(/\.comet-edge-run\s*\{[^}]*animation:\s*comet-cross/);
    const reduced = own.slice(own.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/\.comet-arc\s*\{[^}]*animation:\s*none;[^}]*stroke-dashoffset:/);
    expect(reduced).toMatch(/\.comet-edge-run\s*\{[^}]*animation:\s*none;[^}]*transform:/);
  });
});
