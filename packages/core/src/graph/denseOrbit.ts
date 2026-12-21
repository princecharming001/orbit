import type { Person } from '../types';
import type { OrbitGroup, OrbitLayout, OrbitNode } from './layout';

/**
 * The orbit of a network too big to show everyone: tidy rows instead of dots wherever they fit.
 *
 * - Close ties fill a few concentric rows, each row evenly spaced, with no holes.
 * - Warm ties are beads on the middle ring.
 * - On the outer ring each company is one compact cluster of its strongest people and a "+N" dot, three rows deep and
 *   centred on its wedge, with a clear gap to the next. How many it shows grows with the square root of its size, so
 *   a big company reads as bigger without taking the map over.
 *
 * Companies with a cluster on the outer ring share the circle out between them, and all their people sit inside their
 * wedge, whatever the ring. The many companies where the student only knows a close or warm tie have no cluster to
 * line up with: their people fill the places the others leave (`satellite` groups, whose wedge is just round their
 * own dots), which is what lets the inner rows stay even.
 */

const TAU = Math.PI * 2;
const TOP = -Math.PI / 2;
/** space between two dots in a row, in layout units */
const GAP = 4;
/** the "You" dot and the air round it */
const CLEAR = 56;
/** the inner rows never reach further out than this */
const INNER_EDGE = 216;
const INNER_SIZES = [44, 40, 36, 33, 30, 28, 26];
const INNER_ROWS = 5;
/** up to this many close ties are all shown one by one; past it, fewer, so the middle of the map can breathe */
const INNER_ALL = 100;
const INNER_MAX = 84;
const MID_SIZES = [38, 34, 30];
/** How deep the clusters are and how big their dots: three rows, or more of smaller dots to show nearly everyone. */
export interface Depth {
  rows: number;
  size: number;
  /** fewest people a company needs for a cluster of its own */
  from: number;
}
export const BIG_NETWORK: Depth = { rows: 3, size: 30, from: 3 };
/** tried in order for a network small enough to show almost everyone */
export const SMALL_NETWORK: Depth[] = [
  { rows: 3, size: 30, from: 1 },
  { rows: 4, size: 28, from: 1 },
  { rows: 5, size: 26, from: 1 },
];
/** the dot that stands for everyone at the companies with no cluster of their own */
const OTHER_SIZE = 40;
/** the orbit keeps the size of a small network's while the rings leave each other at least MIN_AIR */
const EXTENT = 456;
const MIN_AIR = 32;
const MAX_AIR = 84;
/** most company clusters round the circle, and the fewest dots a bigger company's cluster shows */
const MAX_CLUSTERS = 24;
const SMALL_CLUSTER = 5;
/** the most dots a cluster shows while there are other companies to show */
const BIG_CLUSTER = 23;
/** air between two clusters, in dots */
const CLUSTER_AIR = 0.45;
/** smallest "+N" worth a dot */
const MIN_HIDDEN = 3;

export interface Company {
  key: string;
  label: string;
  orgId?: string;
  logoUrl?: string;
  strength: number;
  count: number;
  /** its people on each ring, strongest first */
  rings: [Person[], Person[], Person[]];
}

type Previous = readonly Pick<OrbitGroup, 'key' | 'startAngle' | 'endAngle' | 'satellite'>[];

const norm = (a: number) => ((a % TAU) + TAU) % TAU;

/** A steady place on the circle for a company, so one more arriving never moves the others. */
function hashAngle(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return ((h >>> 0) / 2 ** 32) * TAU;
}

interface Cell {
  /** along the row, in dots from the cluster's centre */
  x: number;
  /** which row, 0 the innermost */
  row: number;
}

const shapes = new Map<number, Cell[]>();

/** The most compact cluster of `n` dots in up to `rows` staggered rows, from the middle outwards. */
export function clusterShape(n: number, rows = 3): Cell[] {
  const id = n * 10 + rows;
  const hit = shapes.get(id);
  if (hit) return hit;
  // a small cluster stays three rows deep, or it would be a spoke
  const deep = n > 9 ? rows : Math.min(rows, 3);
  const first = Math.floor((rows - deep) / 2);
  const middle = first + (deep - 1) / 2;
  let best: Cell[] = [];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const shift of [0, 0.5]) {
    const all: Cell[] = [];
    for (let row = first; row < first + deep; row++) {
      const off = (row - first) % 2 ? shift : 0.5 - shift;
      for (let k = -n; k <= n; k++) all.push({ x: k + off, row });
    }
    const far = (c: Cell) => c.x * c.x + (c.row - middle) ** 2;
    all.sort((a, b) => far(a) - far(b) || b.row - a.row || a.x - b.x);
    // three dots or fewer sit round the ring line; more fill the narrowest cluster that holds them
    for (let half = 0; half <= n; half += 0.5) {
      const inside = all.filter((c) => Math.abs(c.x) <= half + 1e-9);
      if (inside.length < n) continue;
      const cells = inside.slice(0, n);
      const spread = cells.reduce((s, c) => s + far(c), 0);
      const score = n > 3 ? half * 1000 + spread : spread;
      if (score < bestScore - 1e-9) {
        bestScore = score;
        best = cells;
      }
      break;
    }
  }
  shapes.set(id, best);
  return best;
}

/** How many dots wide a cluster is: as `clusterShape` would make it, counted rather than built. */
function shapeWidth(n: number, rows: number): number {
  if (n <= 3) return n < 2 ? 1 : 2;
  const deep = n > 9 ? rows : Math.min(rows, 3);
  const even = Math.ceil(deep / 2);
  const odd = deep - even;
  for (let half = 0; ; half += 0.5) {
    const whole = 2 * Math.floor(half) + 1;
    const between = 2 * Math.floor(half + 0.5);
    if (Math.max(even * whole + odd * between, even * between + odd * whole) >= n) return 2 * half + 1;
  }
}

/** Dots a company shows out of `n` when it may take `room`: everyone, unless that hides a real group. */
const shownOf = (n: number, room: number) => (n - room + 1 < MIN_HIDDEN ? n : Math.min(n, room));

interface Rows {
  size: number;
  radii: number[];
}

/** Even rows for `n` close ties: the biggest dots that fit, in as few rows as hold them. */
function innerRows(n: number): Rows {
  for (const size of INNER_SIZES) {
    const pitch = size + GAP;
    for (let rows = 1; rows <= INNER_ROWS; rows++) {
      const half = ((rows - 1) / 2) * pitch;
      const lo = CLEAR + size / 2 + half;
      const hi = INNER_EDGE - size / 2 - half;
      if (hi < lo) break;
      // a little slack, so every row can round its number of dots down
      const need = ((n + rows) * (pitch + 1)) / (TAU * rows);
      if (need > hi) continue;
      const mid = Math.max(lo, need, rows === 1 ? Math.min(160, hi) : 0);
      return { size, radii: Array.from({ length: rows }, (_, i) => mid - half + i * pitch) };
    }
  }
  const size = INNER_SIZES[INNER_SIZES.length - 1]!;
  const pitch = size + GAP;
  const top = INNER_EDGE - size / 2;
  return { size, radii: Array.from({ length: INNER_ROWS }, (_, i) => top - (INNER_ROWS - 1 - i) * pitch) };
}

interface Slot {
  angle: number;
  radius: number;
}

/** `n` places on the rows, each row evenly spaced and holding its share by length, sorted round the circle. */
function lattice(rows: Rows, n: number): Slot[] {
  const total = rows.radii.reduce((s, r) => s + r, 0);
  const share = rows.radii.map((r) => (n * r) / total);
  const counts = share.map(Math.floor);
  let left = n - counts.reduce((s, c) => s + c, 0);
  const order = share
    .map((s, i) => [s - Math.floor(s), i] as const)
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [, i] of order) if (left-- > 0) counts[i]!++;
  const out: Slot[] = [];
  counts.forEach((m, i) => {
    for (let k = 0; k < m; k++)
      out.push({ angle: TOP + ((k + (i % 2 ? 0.5 : 0)) / m) * TAU, radius: rows.radii[i]! });
  });
  return out.sort((a, b) => a.angle - b.angle || a.radius - b.radius);
}

/** Largest first, each next one in the widest space left: big clusters end up opposite each other. */
function balanced<T>(list: T[]): T[] {
  const n = list.length;
  const bits = Math.ceil(Math.log2(Math.max(2, n)));
  const rev = (i: number) => {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    return r;
  };
  return list
    .map((g, i) => ({ g, at: rev(i) }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.g);
}

/**
 * Hands `slots` (sorted round the circle) to companies' dots, in the order the companies want to be round it, turned so
 * that together they move least.
 */
function seat<T extends { want: number }>(dots: T[], slots: Slot[]): Map<T, Slot> {
  const out = new Map<T, Slot>();
  const n = dots.length;
  if (!n) return out;
  const d = [...dots].sort((a, b) => norm(a.want - TOP) - norm(b.want - TOP));
  let shift = 0;
  let least = Number.POSITIVE_INFINITY;
  for (let s = 0; s < n; s++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = norm(slots[(i + s) % n]!.angle - d[i]!.want + Math.PI) - Math.PI;
      sum += x * x;
    }
    if (sum < least - 1e-9) {
      least = sum;
      shift = s;
    }
  }
  d.forEach((x, i) => {
    out.set(x, slots[(i + shift) % n]!);
  });
  return out;
}

/** `n` of the slots, spread over them all. */
const evenly = <T>(list: T[], n: number): T[] =>
  n >= list.length
    ? list
    : Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]!);

/** Undefined when the network has no company worth a cluster: the caller lays it out dot by dot. */
export function denseOrbit(
  companies: Company[],
  otherKey: string,
  /** wedge starts for clusters of these widths, as near as they can be to where the student saw them */
  anchor: (keys: string[], widths: number[]) => number[] | undefined,
  previous?: Previous,
  depth: Depth = BIG_NETWORK,
): OrbitLayout | undefined {
  const before = new Map(previous?.map((g) => [g.key, g]));
  const midOf = (g: { startAngle: number; endAngle: number }) => (g.startAngle + g.endAngle) / 2;
  const strong = companies.reduce((s, c) => s + c.rings[0].length, 0);
  const bySize = companies
    .filter((c) => c.rings[2].length > 0 && c.count >= depth.from)
    .sort((a, b) => b.count - a.count || b.strength - a.strength || (a.key < b.key ? -1 : 1));
  if (!bySize.length) return undefined;

  // ---------- radii: the inner rows, then the middle ring, then the clusters, with even air between ----------
  const showAll = strong <= INNER_ALL;
  const innerWant = showAll ? strong : INNER_MAX;
  // (with a few places to spare while there is room for them: see `spare`)
  const inner = innerRows(Math.max(1, Math.max(innerWant, Math.min(80, Math.ceil(innerWant * 1.12)))));
  const innerEdge = innerWant ? inner.radii[inner.radii.length - 1]! + inner.size / 2 : 120;
  const outerPitch = depth.size + GAP;
  const outerDepth = depth.size + (depth.rows - 1) * outerPitch;
  const warm = companies.reduce((s, c) => s + Math.min(c.rings[1].length, 6), 0);
  const ringFor = (size: number) => {
    const air = Math.min(MAX_AIR, Math.max(MIN_AIR, (EXTENT - innerEdge - size - outerDepth) / 2));
    const radius = innerEdge + air + size / 2;
    /** least angle between two neighbours */
    const step = 2 * Math.asin((size + GAP + 0.5) / (2 * radius));
    return { size, air, radius, step };
  };
  const midOptions = MID_SIZES.map(ringFor);
  const midRing = midOptions.find((o) => TAU / o.step >= warm * 1.1) ?? midOptions[midOptions.length - 1]!;
  const midStep = midRing.step;
  const outerFirst = midRing.radius + midRing.size / 2 + midRing.air + depth.size / 2;
  const outerRadii = Array.from({ length: depth.rows }, (_, k) => outerFirst + k * outerPitch);
  const outerMid = outerFirst + (outerPitch * (depth.rows - 1)) / 2;
  /** the angle one dot of a cluster takes */
  const unit = 2 * Math.asin((outerPitch + 0.5) / (2 * outerFirst));

  // ---------- which companies get a cluster, and how many people each shows ----------
  const need = new Map<string, number>(); // extra width a company needs for its close ties
  let mains: Company[] = [];
  let shown = new Map<string, number>();
  let widths: number[] = [];
  let starts: number[] = [];
  let claims = new Map<string, Slot[]>();
  let innerSlots: Slot[] = [];
  let sats0: Person[] = [];
  const companyOf = new Map<Person, Company>();
  for (const c of companies) for (const r of c.rings) for (const p of r) companyOf.set(p, c);

  const widthOf = (c: Company, n: number) =>
    Math.max(
      (shapeWidth(n, depth.rows) + CLUSTER_AIR) * unit,
      c.rings[1].length ? midStep * 1.05 : 0,
      need.get(c.key) ?? 0,
    );
  const otherWidth = () => Math.max((OTHER_SIZE / depth.size + CLUSTER_AIR) * unit, need.get(otherKey) ?? 0);
  let most = BIG_CLUSTER;
  const choose = () => {
    const room = (list: Company[], a: number) => {
      const m = new Map<string, number>();
      let sum = list.length < companies.length ? otherWidth() : 0;
      for (const c of list) {
        const n = c.rings[2].length;
        let k = shownOf(n, Math.min(most, Math.max(SMALL_CLUSTER, Math.round(a * Math.sqrt(n)))));
        // a wedge made wider by the company's close ties: its cluster fills it
        const wide = need.get(c.key) ?? 0;
        while (k < n && (shapeWidth(k + 1, depth.rows) + CLUSTER_AIR) * unit <= wide) k++;
        m.set(c.key, k);
        sum += widthOf(c, k);
      }
      return { m, sum };
    };
    most = BIG_CLUSTER;
    let count = Math.min(MAX_CLUSTERS, bySize.length);
    while (count > 1 && room(bySize.slice(0, count), 1).sum > TAU) count--;
    mains = bySize.slice(0, count);
    // few companies: bigger clusters rather than an empty stretch of the ring
    for (most = BIG_CLUSTER; most < 200 && room(mains, 64).sum < TAU * 0.9; ) most = Math.round(most * 1.25);
    let lo = 0;
    let hi = 1;
    while (hi < 64 && room(mains, hi).sum <= TAU) {
      lo = hi;
      hi *= 1.5;
    }
    for (let i = 0; i < 12; i++) {
      const a = (lo + hi) / 2;
      if (room(mains, a).sum <= TAU) lo = a;
      else hi = a;
    }
    shown = room(mains, lo).m;
  };

  type Main = { key: string; company?: Company };
  let order: Main[] = [];
  const arrange = () => {
    // clusters the student has seen keep their order; otherwise big ones go opposite each other
    const rank = new Map(previous?.filter((g) => !g.satellite).map((g, i) => [g.key, i]));
    const list: Main[] = mains.map((company) => ({ key: company.key, company }));
    if (mains.length < companies.length) list.push({ key: otherKey });
    const seen = list.filter((m) => rank.has(m.key));
    if (seen.length >= list.length * 0.6) {
      order = seen.sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
      const free = list.filter((m) => !rank.has(m.key));
      // a company that was only a dot opens up where that dot was
      for (const m of free) {
        const at = norm((before.has(m.key) ? midOf(before.get(m.key)!) : hashAngle(m.key)) - TOP);
        let i = order.findIndex((o) => rank.has(o.key) && norm(midOf(before.get(o.key)!) - TOP) > at);
        if (i < 0) i = order.length;
        order.splice(i, 0, m);
      }
    } else order = balanced(list);
    widths = order.map((m) => (m.company ? widthOf(m.company, shown.get(m.key)!) : otherWidth()));
    const sum = widths.reduce((s, w) => s + w, 0);
    if (sum > TAU) widths = widths.map((w) => (w * TAU) / sum);
    const kept =
      seen.length >= list.length * 0.6
        ? anchor(
            order.map((m) => m.key),
            widths,
          )
        : undefined;
    const slack = Math.max(0, TAU - widths.reduce((s, w) => s + w, 0)) / order.length;
    let at = TOP - (widths[0]! + slack) / 2;
    starts =
      kept ??
      widths.map((w) => {
        const s = at;
        at += w + slack;
        return s;
      });
  };
  const span = (i: number): [number, number] => [
    starts[i]!,
    i + 1 < starts.length ? starts[i + 1]! : starts[0]! + TAU,
  ];

  // ---------- the inner rows ----------
  /** empty places in the inner rows, so a company with many close ties keeps to its wedge */
  let spare = 0;
  const places = inner.radii.reduce((s, r) => s + Math.floor((TAU * r) / (inner.size + GAP + 0.5)), 0);
  const fillInner = (): string[] => {
    const isMain = new Set(mains.map((c) => c.key));
    const loose = companies
      .filter((c) => !isMain.has(c.key))
      .flatMap((c) => c.rings[0])
      .sort((a, b) => b.strength - a.strength || (a.id < b.id ? -1 : 1));
    const short: string[] = [];
    const inMains = mains.reduce((s, c) => s + c.rings[0].length, 0);
    const most = Math.min(innerWant, loose.length + inMains);
    for (let n = most; n >= 1; n--) {
      const slots = lattice(inner, n + spare);
      const got = new Map<string, Slot[]>();
      let sum = 0;
      short.length = 0;
      order.forEach((m, i) => {
        const want = m.company?.rings[0].length ?? 0;
        if (!want) return;
        const [a, b] = span(i);
        const pad = Math.min(0.004, (b - a) / 10);
        const c = (a + b) / 2;
        const inside = slots
          .map((s) => ({ s, d: norm(s.angle - c + Math.PI) - Math.PI }))
          .filter((x) => Math.abs(x.d) <= (b - a) / 2 - pad)
          .sort((x, y) => Math.abs(x.d) - Math.abs(y.d) || x.s.radius - y.s.radius);
        let k = Math.min(inside.length, want);
        // a "+2" is no group: hide one more, and someone else takes the place
        if (!showAll && k > 1 && want - k === 1) k--;
        if (k < want) short.push(m.key);
        got.set(
          m.key,
          inside.slice(0, k).map((x) => x.s),
        );
        sum += k;
      });
      if (showAll) {
        claims = got;
        innerSlots = slots;
        sats0 = loose;
        return short;
      }
      // every place taken: people with no cluster take what the companies leave
      const free = n - sum;
      if (free > loose.length) continue;
      claims = got;
      innerSlots = slots;
      sats0 = loose.slice(0, free);
      if (free < loose.length) {
        // those left over are one dot, in the "Other companies" wedge: it takes its place before anyone else
        const i = order.findIndex((m) => m.key === otherKey);
        const [a, b] = span(i);
        const c = (a + b) / 2;
        const used = new Set([...got.values()].flat());
        const at = slots
          .filter((s) => !used.has(s))
          .map((s) => ({ s, d: Math.abs(norm(s.angle - c + Math.PI) - Math.PI) }))
          .filter((x) => x.d <= (b - a) / 2 - Math.min(0.004, (b - a) / 10))
          .sort((x, y) => x.d - y.d || y.s.radius - x.s.radius)[0];
        if (!at) return [otherKey];
        got.set(otherKey, [at.s]);
        sats0 = loose.slice(0, free - 1);
      }
      // two people behind one dot is no group: their company's wedge opens to hold both
      return order
        .filter((m) => m.company?.rings[0].length === 2 && got.get(m.key)!.length === 1)
        .map((m) => m.key);
    }
    claims = new Map();
    innerSlots = [];
    sats0 = [];
    return [];
  };

  for (let pass = 0; pass < 60; pass++) {
    choose();
    arrange();
    const short = fillInner();
    if (!short.length) break;
    // a company with more close ties than its wedge has places for: a somewhat wider wedge, then more places in the
    // rows, and only then as wide a wedge as it takes
    const natural = (key: string) => {
      const c = order.find((m) => m.key === key)?.company;
      if (!c) return Number.POSITIVE_INFINITY;
      return (shapeWidth(Math.min(c.rings[2].length, BIG_CLUSTER), depth.rows) + CLUSTER_AIR) * unit;
    };
    const stuck = short.filter((key) => (need.get(key) ?? 0) >= natural(key) * 1.3);
    if (showAll && stuck.length === short.length && innerWant + spare < places) {
      spare += Math.max(1, Math.min(places - innerWant - spare, Math.round(innerWant * 0.08)));
      continue;
    }
    for (const key of innerWant + spare < places && showAll
      ? short.filter((k) => !stuck.includes(k))
      : short) {
      const i = order.findIndex((m) => m.key === key);
      const [a, b] = span(i);
      need.set(key, Math.max(need.get(key) ?? 0, b - a) + (TAU / Math.max(1, innerSlots.length)) * 0.6);
    }
  }

  // ---------- dots ----------
  const nodes: OrbitNode[] = [];
  let aggregated = 0;
  const isMain = new Set(mains.map((c) => c.key));
  const put = (
    ring: 0 | 1 | 2,
    groupKey: string,
    label: string,
    people: Person[],
    slots: Slot[],
    size: number,
    total = people.length,
  ) => {
    // the "+N" dot takes the outermost place, next to the company's name
    const hidden = total > slots.length ? people.slice(slots.length - 1) : [];
    let countAt = -1;
    if (hidden.length) {
      slots.forEach((s, i) => {
        if (countAt < 0 || s.radius > slots[countAt]!.radius + 0.5) countAt = i;
      });
      aggregated += hidden.length;
    }
    let k = 0;
    slots.forEach((s, i) => {
      if (i === countAt)
        nodes.push({
          id: `cluster:${groupKey}:${ring}`,
          cluster: { count: hidden.length, personIds: hidden.map((p) => p.id), label },
          ring,
          angle: s.angle,
          radius: s.radius,
          size,
          groupKey,
        });
      else {
        const person = people[k++];
        if (person)
          nodes.push({ id: person.id, person, ring, angle: s.angle, radius: s.radius, size, groupKey });
      }
    });
  };
  const byStrength = (a: Person, b: Person) => b.strength - a.strength || (a.id < b.id ? -1 : 1);
  const rest: [Person[], Person[], Person[]] = [[], [], []];
  const satellites = companies.filter((c) => !isMain.has(c.key));
  for (const c of satellites) rest[2].push(...c.rings[2]);
  const wantOf = (c: Company) => (before.has(c.key) ? midOf(before.get(c.key)!) : hashAngle(c.key));

  // the inner rows: each company's people inside its wedge, everyone else in the places left
  const taken = new Set<Slot>();
  for (const m of order) {
    const mine = claims.get(m.key);
    if (!mine?.length) {
      if (m.company?.rings[0].length) rest[0].push(...m.company.rings[0]);
      continue;
    }
    for (const s of mine) taken.add(s);
    if (m.company) put(0, m.key, m.company.label, m.company.rings[0], mine, inner.size);
  }
  const chosen0 = new Set(sats0);
  for (const c of satellites) rest[0].push(...c.rings[0].filter((p) => !chosen0.has(p)));
  const seats0 = seat(
    sats0.map((person) => ({ person, want: wantOf(companyOf.get(person)!) })),
    evenly(
      innerSlots.filter((s) => !taken.has(s)),
      sats0.length,
    ),
  );
  const satAngle = new Map<string, number>();
  for (const [d, s] of seats0) {
    const c = companyOf.get(d.person)!;
    satAngle.set(c.key, s.angle);
    nodes.push({ id: d.person.id, person: d.person, ring: 0, ...s, size: inner.size, groupKey: c.key });
  }

  // the middle ring: each company's warm ties across its wedge, the others in the widest spaces between
  const warmAt: { angle: number; key: string; off?: number; person?: Person; hidden?: Person[] }[] = [];
  order.forEach((m, i) => {
    const people = m.company?.rings[1] ?? [];
    if (!people.length) return;
    const [a, b] = span(i);
    const room = Math.max(1, Math.floor((b - a) / (midStep * 1.04)));
    if (people.length === 2 && room === 1) {
      // side by side would not fit: the two stand one behind the other, across the ring
      const off = (midRing.size + GAP) / 2;
      people.forEach((person, j) => {
        warmAt.push({ angle: (a + b) / 2, key: m.key, off: j ? off : -off, person });
      });
      return;
    }
    let k = Math.min(room, shownOf(people.length, room));
    if (k > 1 && people.length - k === 1) k--;
    const over = people.length > k;
    for (let j = 0; j < k; j++) {
      const angle = a + ((b - a) * (j + 0.5)) / k;
      const last = over && j === k - 1;
      if (last) aggregated += people.length - k + 1;
      warmAt.push(
        last ? { angle, key: m.key, hidden: people.slice(k - 1) } : { angle, key: m.key, person: people[j]! },
      );
    }
  });
  const looseWarm = satellites.flatMap((c) => c.rings[1]).sort(byStrength);
  warmAt.sort((x, y) => norm(x.angle - TOP) - norm(y.angle - TOP));
  // (two one behind the other share an angle: no space between them)
  const gapAfter = (i: number) =>
    warmAt.length === 1 ? TAU : norm(warmAt[(i + 1) % warmAt.length]!.angle - warmAt[i]!.angle);
  const gaps = warmAt.length
    ? warmAt.map((d, i) => ({
        from: d.angle,
        width: gapAfter(i),
        k: 0,
      }))
    : [{ from: TOP, width: TAU, k: 0 }];
  let seatedWarm = 0;
  while (seatedWarm < looseWarm.length) {
    const g = gaps.reduce((x, y) => (y.width / (y.k + 1) > x.width / (x.k + 1) + 1e-9 ? y : x));
    if (g.width / (g.k + 2) < midStep * 1.04) break;
    g.k++;
    seatedWarm++;
  }
  const warmSlots = gaps
    .flatMap((g) =>
      Array.from({ length: g.k }, (_, j) => ({ angle: g.from + (g.width * (j + 1)) / (g.k + 1), radius: 0 })),
    )
    .sort((x, y) => norm(x.angle - TOP) - norm(y.angle - TOP));
  rest[1].push(...looseWarm.slice(seatedWarm));
  const seats1 = seat(
    looseWarm.slice(0, seatedWarm).map((person) => {
      const c = companyOf.get(person)!;
      return { person, want: satAngle.get(c.key) ?? wantOf(c) };
    }),
    warmSlots,
  );
  for (const [d, s] of seats1)
    warmAt.push({ angle: s.angle, key: companyOf.get(d.person)!.key, person: d.person });

  // everyone left over is one dot per ring in the "Other companies" wedge
  const otherAt = order.findIndex((m) => m.key === otherKey);
  if (otherAt >= 0) {
    const [a, b] = span(otherAt);
    const angle = (a + b) / 2;
    const cluster = (ring: 0 | 1 | 2): OrbitNode => ({
      id: `cluster:${otherKey}:${ring}`,
      cluster: { count: rest[ring].length, personIds: rest[ring].map((p) => p.id), label: 'Other companies' },
      ring,
      angle,
      radius: outerMid,
      size: OTHER_SIZE,
      groupKey: otherKey,
    });
    if (rest[2].length) {
      nodes.push(cluster(2));
      aggregated += rest[2].length;
    }
    if (rest[1].length) {
      // make room on the middle ring: whoever sits too near joins them
      for (let i = warmAt.length - 1; i >= 0; i--) {
        const w = warmAt[i]!;
        if (w.person && !isMain.has(w.key) && Math.abs(norm(w.angle - angle + Math.PI) - Math.PI) < midStep) {
          rest[1].push(w.person);
          warmAt.splice(i, 1);
        }
      }
      warmAt.push({ angle, key: otherKey, hidden: rest[1] });
      aggregated += rest[1].length;
    }
    if (rest[0].length) {
      const at = claims.get(otherKey)?.[0];
      if (!at) return undefined;
      nodes.push({ ...cluster(0), ...at, size: inner.size });
      aggregated += rest[0].length;
    }
  } else if (rest.some((r) => r.length)) return undefined;

  for (const d of warmAt) {
    const at = {
      ring: 1 as const,
      angle: d.angle,
      radius: midRing.radius + (d.off ?? 0),
      size: midRing.size,
      groupKey: d.key,
    };
    const label =
      d.key === otherKey ? 'Other companies' : (companies.find((c) => c.key === d.key)?.label ?? '');
    if (d.person) nodes.push({ id: d.person.id, person: d.person, ...at });
    else
      nodes.push({
        id: `cluster:${d.key}:1`,
        cluster: { count: d.hidden!.length, personIds: d.hidden!.map((p) => p.id), label },
        ...at,
      });
  }

  // the clusters
  order.forEach((m, i) => {
    if (!m.company) return;
    const [a, b] = span(i);
    const c = (a + b) / 2;
    const n = shown.get(m.key)!;
    const shape = clusterShape(n, depth.rows);
    // a cluster with room to spare opens up a little rather than leaving a hole beside it
    const loose = Math.min(1.12, (b - a) / ((shapeWidth(n, depth.rows) + CLUSTER_AIR) * unit));
    const xs = shape.map((s) => s.x);
    const centre = (Math.max(...xs) + Math.min(...xs)) / 2;
    const slots = shape.map((s) => ({
      angle: c + (s.x - centre) * unit * Math.max(1, loose),
      radius: outerRadii[s.row]!,
    }));
    put(2, m.key, m.company.label, m.company.rings[2], slots, depth.size);
  });

  // ---------- wedges ----------
  const groups: OrbitGroup[] = order.map((m, i) => {
    const [startAngle, endAngle] = span(i);
    return {
      key: m.key,
      label: m.company?.label ?? 'Other companies',
      orgId: m.company?.orgId,
      startAngle,
      endAngle,
      count: m.company?.count ?? rest.reduce((s, r) => s + r.length, 0),
      logoUrl: m.company?.logoUrl,
    };
  });
  const mine = new Map<string, OrbitNode[]>();
  for (const x of nodes)
    if (!isMain.has(x.groupKey) && x.groupKey !== otherKey) {
      const l = mine.get(x.groupKey) ?? [];
      l.push(x);
      mine.set(x.groupKey, l);
    }
  for (const c of [...satellites].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const l = mine.get(c.key);
    if (!l) continue;
    // the narrowest arc that holds them
    const a = l.map((x) => norm(x.angle)).sort((x, y) => x - y);
    let from = 0;
    let gap = -1;
    a.forEach((x, i) => {
      const g = i + 1 < a.length ? a[i + 1]! - x : a[0]! + TAU - x;
      if (g > gap) {
        gap = g;
        from = (i + 1) % a.length;
      }
    });
    const pad = Math.max(...l.map((x) => x.size / 2 / x.radius)) * 0.9;
    const start = a[from]!;
    groups.push({
      key: c.key,
      label: c.label,
      orgId: c.orgId,
      startAngle: start - pad,
      endAngle: start + (TAU - gap) + pad,
      count: c.count,
      logoUrl: c.logoUrl,
      satellite: true,
    });
  }
  return {
    nodes,
    groups,
    ringRadii: [(inner.radii[0]! + inner.radii[inner.radii.length - 1]!) / 2, midRing.radius, outerMid],
    core: innerWant && inner.radii.length > 1 ? innerEdge + 11 : undefined,
    extent: Math.max(...nodes.map((n) => n.radius + n.size / 2)),
    aggregated,
  };
}
