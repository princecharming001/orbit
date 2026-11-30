/**
 * The wait game's pixel art, in the style of the chat's mode icons (chat/ui/modeIcons.tsx): small grids of '#' and
 * '.', drawn at 2 by 2 screen pixels a square in the text's own colour, with smoothing off so the edges stay crisp.
 * Orbit's own drawings; the game they live in is adapted from 404game (see ./LICENSE).
 */

/** Screen pixels per grid square. */
export const PX = 2;

export type Grid = readonly string[];

/** A little ship facing right: two fins, a pointed nose and a window. */
export const SHIP: Grid = [
  '#.......',
  '##......',
  '.#####..',
  '###.####',
  '.#####..',
  '##......',
  '#.......',
];

/** A small asteroid with one crater. */
export const ROCK: Grid = ['..##..', '.####.', '###.##', '######', '.####.', '..##..'];

/** A big asteroid with a deep crater. */
export const BOULDER: Grid = [
  '..###...',
  '.######.',
  '###.####',
  '##...###',
  '###.####',
  '######.#',
  '.######.',
  '..####..',
];

/** A satellite: two solar panels on struts, a body and an antenna. */
export const SATELLITE: Grid = ['....#...', '...##...', '##.##.##', '########', '##.##.##', '...##...'];

/** A comet flying left: a round head and three dotted tails. */
export const COMET: Grid = ['.##.#.#.', '###.....', '####.#.#', '###.....', '.##.#.#.'];

/** A 3 by 5 pixel font for the score: the digits, and H and I for the best ("HI"). */
export const GLYPHS: Record<string, Grid> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '..#', '..#'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
};

/** The lit squares of a grid, as [column, row] pairs (worked out once per grid). */
const cellCache = new WeakMap<Grid, [number, number][]>();
export function cells(grid: Grid): [number, number][] {
  const hit = cellCache.get(grid);
  if (hit) return hit;
  const out: [number, number][] = [];
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '#') out.push([x, y]);
  });
  cellCache.set(grid, out);
  return out;
}

export const gridWidth = (g: Grid) => (g[0]?.length ?? 0) * PX;
export const gridHeight = (g: Grid) => g.length * PX;
