/**
 * The marks for the chat's three modes, as pixel art: each is an 8 by 8 grid drawn at 16 pixels (every square is
 * exactly 2 by 2, so the edges stay crisp), in the text's own colour. They match the pixel game that plays while
 * Orbit works. Gravity is a planet in its orbit with a moon, Nova a four-point burst, Comet a star with three tails.
 */
import type { ChatMode } from './prefs';

const GRIDS: Record<ChatMode, string[]> = {
  // a planet, its orbit, and a moon on the orbit at the lower right
  auto: ['..####..', '.#....#.', '#..##..#', '#.####.#', '#.####.#', '#..##..#', '.#....##', '..###.##'],
  // a four-point burst
  smart: ['...#....', '...#....', '..###...', '#######.', '..###...', '...#....', '...#....', '........'],
  // a star with three tails trailing up and to the left
  quick: ['#..#....', '.#..#...', '..#..#..', '#..#..#.', '.#..###.', '..######', '...#####', '....###.'],
};

export function PixelIcon({
  grid,
  size = 16,
  className,
}: {
  grid: string[];
  size?: number;
  className?: string;
}) {
  const h = grid.length;
  const w = grid[0]?.length ?? 0;
  const cells: { x: number; y: number }[] = [];
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '#') cells.push({ x, y });
  });
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${w} ${h}`}
      fill="currentColor"
      shapeRendering="crispEdges"
      className={className}
      aria-hidden
      data-testid="pixel-icon"
    >
      {cells.map(({ x, y }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />
      ))}
    </svg>
  );
}

export function ModeIcon({
  mode,
  size = 16,
  className,
}: {
  mode: ChatMode;
  size?: number;
  className?: string;
}) {
  return <PixelIcon grid={GRIDS[mode]} size={size} className={className} />;
}

export const MODE_GRIDS = GRIDS;
