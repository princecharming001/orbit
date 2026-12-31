/**
 * One dot for every person who has come in, on rings around the minutes left. Someone new flies in from outside and
 * takes a place; the ones the student has talked with take a color while messages are read.
 *
 * A dot's place comes from its number alone (a sequence that fills evenly however many there are), so nobody moves when
 * more arrive and no total has to be known.
 */
const HUES = ['#2f6fdb', '#d8453b', '#e0a016', '#7a55d6', '#1f9d63', '#e2679c'];
const INK = '#0f3d2e';
const RINGS = 9;
const TAU = Math.PI * 2;
/** more than this many are not told apart on a screen: the rest are in the count */
export const MOST = 8000;
/** the places waiting to be taken, faint, until people come */
const EMPTY = 420;

const part = (n: number) => n - Math.floor(n);

/** The order rings are given out in: each as often as its size, well mixed, over and over. */
const ORDER = Array.from({ length: RINGS }, (_, k) => Array.from({ length: k + 7 }, (_, n) => ({ k, n })))
  .flat()
  .map((x) => ({ ...x, at: part(Math.sin((x.k * 31 + x.n) * 78.233 + 1) * 43758.5453) }))
  .sort((a, b) => a.at - b.at);
const NTH = ORDER.map(({ k }, i) => ORDER.slice(0, i).filter((o) => o.k === k).length);

/** Where dot `i` belongs: its ring, its angle, and a little unevenness. */
export function placeOf(i: number): { ring: number; angle: number; off: number } {
  const slot = i % ORDER.length;
  const ring = ORDER[slot]!.k;
  // the how-manyth on its ring; turning by the golden angle each time fills a ring evenly at every count
  const nth = Math.floor(i / ORDER.length) * (ring + 7) + NTH[slot]!;
  return {
    ring,
    angle: part(nth * 0.618033988749895 + ring * 0.37) * TAU,
    off: part(Math.sin(i * 12.9898) * 43758.5453) - 0.5,
  };
}
/** Whether dot `i` is colored while `talked` of `people` are: spread out, and one colored once stays so. */
const rank = (i: number) => part((i + 1) * 0.618033988749895);

export interface DotsNow {
  people: number;
  talked: number;
}

/** Draws on `canvas` until stopped. `still`: no movement (reduced motion), drawn again only when something changes. */
export function drawPeople(canvas: HTMLCanvasElement, now: () => DotsNow, still: boolean): () => void {
  const g = canvas.getContext('2d');
  if (!g) return () => undefined;
  const places: ReturnType<typeof placeOf>[] = [];
  let shown = still ? now().people : 0;
  let share = 0;
  let raf = 0;
  let last = 0;
  const born = new Float64Array(MOST);
  let from = 0;

  const frame = (t: number) => {
    raf = still ? 0 : requestAnimationFrame(frame);
    // 40 frames a second is plenty for dots this slow
    if (!still && t - last < 24) return;
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
    last = t;
    const { people, talked } = now();
    const want = Math.min(MOST, people);
    // they come in batches of a hundred: let them in over a few seconds instead of all at once
    shown = still
      ? want
      : shown < want
        ? Math.min(want, shown + Math.max(8, (want - shown) * 0.45) * dt)
        : want;
    const goal = people ? Math.min(0.6, talked / people) : 0;
    share = still ? goal : share + (goal - share) * Math.min(1, dt * 0.6);

    const w = canvas.clientWidth;
    if (!w) return;
    const d = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * d)) canvas.width = canvas.height = Math.round(w * d);
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, w);
    const c = w / 2;
    const inner = c * 0.47;
    const gap = c * 0.058;
    const n = Math.floor(shown);
    // smaller when there are many, so a network of 5,000 is still dots and not a ring of ink
    const size = (w < 480 ? 1.15 : 1.9) * Math.min(1, Math.max(0.5, Math.sqrt(1500 / Math.max(1, n))));
    const s = still ? 0 : t / 1000;
    for (; from < n; from++) born[from] = still ? -1e9 : t;
    if (from > n) from = n;

    // the settled ones of one color are one shape, which is what keeps thousands of them smooth
    const paths = [INK, ...HUES].map(() => new Path2D());
    const put = (p: Path2D, x: number, y: number, r: number) => {
      p.moveTo(x + r, y);
      p.arc(x, y, r, 0, TAU);
    };
    const at = (i: number, late: number) => {
      const q = (places[i] ??= placeOf(i));
      const a = q.angle + s * (0.05 - 0.004 * q.ring) * (q.ring % 2 ? 1 : 0.8) + late * 1.1;
      const r = inner + q.ring * gap + q.off * 3 + late * c * 0.5;
      return [c + Math.cos(a) * r, c + Math.sin(a) * r] as const;
    };
    const waiting = Math.max(0, 1 - n / EMPTY);
    if (waiting > 0) {
      const p = new Path2D();
      for (let i = n; i < EMPTY; i++) put(p, ...at(i, 0), size);
      g.globalAlpha = 0.13 * Math.min(1, waiting * 3);
      g.fillStyle = INK;
      g.fill(p);
    }
    for (let i = 0; i < n; i++) {
      const e = still ? 1 : 1 - (1 - Math.min(1, (t - born[i]!) / 1400)) ** 3;
      const [x, y] = at(i, 1 - e);
      const colored = rank(i) < share;
      const color = colored ? 1 + (i % HUES.length) : 0;
      if (e >= 1) put(paths[color]!, x, y, colored ? size * 1.9 : size);
      else {
        g.globalAlpha = e * 0.6;
        g.fillStyle = color ? HUES[color - 1]! : INK;
        g.beginPath();
        g.arc(x, y, size, 0, TAU);
        g.fill();
      }
    }
    paths.forEach((p, k) => {
      g.globalAlpha = k ? 0.95 : 0.6;
      g.fillStyle = k ? HUES[k - 1]! : INK;
      g.fill(p);
    });
    g.globalAlpha = 1;
  };
  if (!still) {
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }
  const again = () => frame(performance.now());
  again();
  const t = setInterval(again, 2000);
  window.addEventListener('resize', again);
  return () => {
    clearInterval(t);
    window.removeEventListener('resize', again);
  };
}
