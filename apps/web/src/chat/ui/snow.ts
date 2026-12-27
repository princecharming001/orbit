/**
 * The snow behind the chat home. Round flakes in two sizes move cell to cell on a small grid, twelve times a second. A
 * gust blows left about every ten seconds. A flake that meets the message box rests on it and goes; the ones that pass
 * curl in under it. Nothing here touches the page: `HomeSnow` measures it and draws.
 */
export type Rect = { left: number; right: number; top: number; bottom: number };

/** The grid the flakes sit on, in px, and how long one step lasts, in seconds. */
export const CELL = 8.5;
export const STEP = 1 / 12;
/** The share of cells with a flake in it. */
const FILL = 0.0172;
const BIG = { share: 0.235, radius: 1.35 };
const SMALL_RADIUS = 0.75;

type Flake = {
  big: boolean;
  /** in cells */
  x: number;
  y: number;
  /** cells a second, down */
  fall: number;
  swayRate: number;
  swayWidth: number;
  phase: number;
  /** seconds left on the message box */
  rest: number;
};

export type Snow = {
  /** The page's size in px. Flakes already falling stay where they are. */
  resize(width: number, height: number): void;
  /** The message box they land on, and the corner radius it has. */
  setBox(box: Rect | undefined, radius?: number): void;
  step(): void;
  /** Every flake to draw, in px. */
  flakes(): { x: number; y: number; radius: number }[];
};

export function createSnow(random: () => number = Math.random): Snow {
  const between = (a: number, b: number) => a + random() * (b - a);
  let cols = 0;
  let rows = 0;
  let clock = 0;
  let gust = { at: between(3, 5), lasts: 2.5, top: between(3.6, 5.4) };
  let box: (Rect & { radius: number }) | undefined;
  let all: Flake[] = [];

  const born = (y: number): Flake => {
    const big = random() < BIG.share;
    return {
      big,
      x: between(0, cols),
      y,
      fall: big ? between(3.2, 6.4) : between(2.4, 4.7),
      swayRate: between(0.7, 1.3),
      swayWidth: between(0.6, 1.9),
      phase: between(0, 6.28),
      rest: 0,
    };
  };

  /** The top of the message box at this column: lower where its corners round off. */
  const topAt = (b: Rect & { radius: number }, x: number) => {
    const in_ = b.radius - Math.min(x - b.left, b.right - x);
    return in_ > 0 ? b.top + b.radius - Math.sqrt(Math.max(0, b.radius ** 2 - in_ ** 2)) : b.top;
  };

  const move = (q: Flake, wind: number): Flake => {
    if (q.rest > 0) {
      q.rest -= STEP;
      return q.rest > 0 ? q : born(between(-3, 0));
    }
    let across = 0.3 + q.swayWidth * q.swayRate * Math.cos(q.swayRate * clock + q.phase);
    const was = { x: q.x, y: q.y };
    if (box) {
      const dx = q.x - (box.left + box.right) / 2;
      const outside = Math.abs(dx) - (box.right - box.left) / 2;
      const side = Math.sign(dx) || 1;
      const above = box.top - q.y;
      if (outside < 0 && above > 0 && above < 4) {
        // spreads as it nears the box
        across += side * 1.6;
        wind *= 0.35;
      }
      if (q.y > box.bottom) {
        // and is drawn back in beneath it
        const reach = Math.max(0, outside + 8);
        across -=
          side *
          4.4 *
          Math.tanh(Math.abs(dx) / 10) *
          Math.exp(-(reach ** 2) / 800) *
          Math.exp(-(q.y - box.bottom) / 55);
        if (dx < 0 && outside < 6) wind *= 0.6;
      }
    }
    q.x += (across + wind) * STEP;
    q.y += q.fall * STEP;
    if (box && q.x > box.left && q.x < box.right) {
      const top = topAt(box, q.x) - 1;
      if (q.y > top && q.y < box.bottom + 1) {
        if (was.y <= top) {
          q.y = top - 0.01;
          q.rest = 0.15 + Math.min(2.4, -Math.log(1 - random()) * 0.85);
        } else q.x = was.x;
      }
    }
    if (q.x < -0.5) q.x += cols;
    else if (q.x > cols - 0.5) q.x -= cols;
    return q.y > rows ? born(between(-1, 0)) : q;
  };

  return {
    resize(width, height) {
      cols = Math.floor(width / CELL) + 1;
      rows = Math.ceil(height / CELL);
      all = all.filter((q) => q.x < cols && q.y < rows);
      const wanted = Math.round(cols * rows * FILL);
      all.length = Math.min(all.length, wanted);
      while (all.length < wanted) all.push(born(between(0, rows)));
    },
    setBox(next, radius = 0) {
      box = next && {
        left: next.left / CELL,
        right: next.right / CELL,
        top: next.top / CELL,
        bottom: next.bottom / CELL,
        radius: radius / CELL,
      };
    },
    step() {
      clock += STEP;
      if (clock > gust.at + gust.lasts)
        gust = { at: gust.at + between(9.2, 10.5), lasts: between(2.3, 2.8), top: between(3.6, 5.4) };
      const through = (clock - gust.at) / gust.lasts;
      const wind = through > 0 && through < 1 ? -gust.top * Math.sin(Math.PI * through) : 0;
      all = all.map((q) => move(q, wind));
    },
    flakes: () =>
      all.map((q) => ({
        x: Math.round(q.x) * CELL,
        y: Math.round(q.y) * CELL,
        radius: q.big ? BIG.radius : SMALL_RADIUS,
      })),
  };
}
