import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { avatarBackground } from './index';

const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');

/** WCAG 2.x: relative luminance and contrast ratio. */
const linear = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: number[]) => 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const hex = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
function hsl(h: number, s: number, l: number): number[] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [r!, g!, b!].map((v) => Math.round((v + m) * 255));
}
const token = (name: string) => {
  const m = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`no --color-${name} token`);
  return hex(m[1]!);
};

const WHITE = [255, 255, 255];
const PAGE = hex('#fdfcfc');
const CANVAS_2 = hex('#f6f5f3');
// the tinted stage behind the landing page's prep deck
const MINT = [234, 241, 237];

describe('contrast (WCAG AA, 4.5:1 for text)', () => {
  it('white initials on every avatar colour', () => {
    const worst = Math.min(
      ...Array.from({ length: 360 }, (_, hue) => {
        const m = avatarBackground(hue).match(/^hsl\((\d+) (\d+)% (\d+)%\)$/)!;
        return ratio(hsl(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100), WHITE);
      }),
    );
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });

  it('the quiet grey text on white, the page and the tinted surfaces', () => {
    const grey = token('ink-3');
    for (const [name, bg] of [
      ['white', WHITE],
      ['page', PAGE],
      ['canvas-2', CANVAS_2],
      ['mint stage', MINT],
    ] as const)
      expect(ratio(grey, bg), name).toBeGreaterThanOrEqual(4.5);
  });

  it('the hint and placeholder grey on white and the page', () => {
    const hint = token('hint');
    expect(ratio(hint, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hint, PAGE)).toBeGreaterThanOrEqual(4.5);
    // the old hint grey, #a59f97, was 2.6:1: it is no longer what a hex written inline turns into
    expect(ratio(hex('#a59f97'), WHITE)).toBeLessThan(3);
    expect(css).toMatch(
      /\.placeholder\\:text-\\\[\\#a59f97\\\]::placeholder\s*\{\s*color: var\(--color-hint\)/,
    );
  });
});
