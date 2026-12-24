/**
 * Orbit's loader: the logo's moon flying a lap, beside a line of words, and the same comet crossing a box's top edge. Both are
 * drawn in the page, take a set box (nothing moves when they appear), and stand still under reduced motion (the
 * stylesheet's part, checked here by reading it).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Logo } from '../components/Logo';
import { CometEdge, CometLoader } from './CometLoader';

const html = (node: React.ReactElement) => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(node);
  return host;
};

describe('CometLoader', () => {
  it('is an inline drawing in a set square, and decoration unless it is given words', () => {
    const svg = html(<CometLoader testId="c" />).querySelector('svg')!;
    expect(svg.getAttribute('data-testid')).toBe('c');
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('height')).toBe('24');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('role')).toBeNull();
    // no image and nothing fetched: only lines drawn in the page
    expect(svg.querySelector('image, use, foreignObject')).toBeNull();

    const sized = html(<CometLoader size={40} label="Searching" />).querySelector('svg')!;
    expect(sized.getAttribute('width')).toBe('40');
    expect(sized.getAttribute('height')).toBe('40');
    expect(sized.getAttribute('role')).toBe('img');
    expect(sized.getAttribute('aria-label')).toBe('Searching');
    expect(sized.getAttribute('aria-hidden')).toBeNull();
  });

  it("is the logo: its planet, its orbit's shape and tilt, and its moon's place", () => {
    const logo = html(<Logo />).querySelector('svg')!;
    const svg = html(<CometLoader />).querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe(logo.getAttribute('viewBox'));
    const planet = logo.querySelectorAll('circle')[0]!;
    for (const at of ['cx', 'cy', 'r'])
      expect(svg.querySelector('.lap-planet')!.getAttribute(at)).toBe(planet.getAttribute(at));
    const orbit = logo.querySelector('ellipse')!;
    const line = svg.querySelector('.lap-line')!;
    expect(line.getAttribute('d')).toContain(`A${orbit.getAttribute('rx')} ${orbit.getAttribute('ry')} `);
    expect(line.getAttribute('stroke-width')).toBe(orbit.getAttribute('stroke-width'));
    expect(line.parentElement!.getAttribute('transform')).toBe(orbit.getAttribute('transform'));
    // the moon rests half way along the line, within a hair of the logo's moon, which is drawn just off the line
    const [x, y] = line.getAttribute('d')!.split(' 0 0 1 ')[1]!.split(' ').map(Number) as [number, number];
    const turn = (-25 * Math.PI) / 180;
    const moon = logo.querySelectorAll('circle')[1]!;
    const dx = 16 + (x - 16) * Math.cos(turn) - (y - 16) * Math.sin(turn) - Number(moon.getAttribute('cx'));
    const dy = 16 + (x - 16) * Math.sin(turn) + (y - 16) * Math.cos(turn) - Number(moon.getAttribute('cy'));
    expect(Math.hypot(dx, dy)).toBeLessThan(0.5);
    expect(Number(svg.querySelector('.lap-moon')!.getAttribute('stroke-width'))).toBe(
      2 * Number(moon.getAttribute('r')),
    );
  });

  it('flies a green tail that tapers behind an ink moon, all on the same line and with no seam', () => {
    const svg = html(<CometLoader />).querySelector('svg')!;
    const flying = [...svg.querySelectorAll('.lap-fly')];
    const orbit = svg.querySelector('.lap-line')!.getAttribute('d');
    expect(flying.every((l) => l.getAttribute('d') === orbit)).toBe(true);
    const tail = flying.slice(0, -1);
    const moon = flying.at(-1)!;
    expect(tail.length).toBeGreaterThanOrEqual(4);
    expect(tail.every((l) => l.getAttribute('stroke') === 'var(--color-good)')).toBe(true);
    // the moon is drawn last, over the tail
    expect(moon.getAttribute('stroke')).toBe('var(--color-ink)');
    expect(moon.getAttribute('class')).toContain('lap-moon');
    const dashes = flying.map((l) => l.getAttribute('stroke-dasharray')!.split(' ').map(Number));
    // a dash and its gap are one lap, so it comes round without a jump
    for (const [dash, gap] of dashes) expect(dash! + gap!).toBeCloseTo(100);
    // longest and thinnest first: the tail tapers away from the moon
    const lengths = dashes.slice(0, -1).map((d) => d[0]!);
    const widths = tail.map((l) => Number(l.getAttribute('stroke-width')));
    expect([...lengths].sort((a, b) => b - a)).toEqual(lengths);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
    // each piece of the tail starts ending where the moon starts, so they stay together
    for (const [i, l] of tail.entries())
      expect(l.getAttribute('style')).toContain(`--lap-from:${lengths[i]! - 50}px`);
    expect(moon.getAttribute('style')).toContain('--lap-from:-50px');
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
  it('stands still: the stylesheet stops every animation and leaves the logo with its tail out', () => {
    const css = readFileSync(resolve(__dirname, '../styles/index.css'), 'utf8');
    const from = css.indexOf("/* Orbit's loader");
    expect(from).toBeGreaterThan(-1);
    const own = css.slice(from);
    expect(own).toMatch(/\.lap-fly\s*\{[^}]*animation:\s*lap-fly/);
    expect(own).toMatch(/\.comet-edge-run\s*\{[^}]*animation:\s*comet-cross/);
    const reduced = own.slice(own.indexOf('@media (prefers-reduced-motion: reduce)'));
    for (const part of ['fly', 'moon', 'tail', 'line', 'planet', 'ring'])
      expect(reduced).toMatch(new RegExp(`\\.lap-${part}\\b[^{}]*\\{[^}]*animation:\\s*none;`));
    expect(reduced).toMatch(/\.comet-edge-run\s*\{[^}]*animation:\s*none;[^}]*transform:/);
  });
});
