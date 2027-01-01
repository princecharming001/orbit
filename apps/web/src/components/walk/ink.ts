/** Where a note is written and how its arrow runs: in the emptiest place near the thing, never over what is there. */
import { type Box, shared } from '../mascot/geometry';

export interface Placed {
  x: number;
  y: number;
  /** the arrow, and its head */
  line: string;
  head: string;
}
const mid = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const near = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Whether something else lies over the middle of it: the page behind an open draft is not there to be read. */
function hidden(el: HTMLElement, r: DOMRect): boolean {
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
  for (const over of document.elementsFromPoint(x, y)) {
    if (over.contains(el) || el.contains(over)) return false;
    // what can be seen through (the press area laid over a card) hides nothing
    if (
      !over.closest('.walk') &&
      !/^transparent$|, 0(\.\d+)?\)$/.test(getComputedStyle(over).backgroundColor)
    )
      return true;
  }
  return false;
}
let pen: CanvasRenderingContext2D | null | undefined;
/** The lines of what is written in a field, as long as each is: a field does not say where its words are. */
function typed(el: HTMLTextAreaElement): DOMRect[] {
  const r = el.getBoundingClientRect();
  pen ??= document.createElement('canvas').getContext('2d');
  const css = getComputedStyle(el);
  const tall = Number.parseFloat(css.lineHeight);
  if (!pen || !el.value || !tall) return [r];
  pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
  const left = r.left + Number.parseFloat(css.paddingLeft);
  const room = el.clientWidth - Number.parseFloat(css.paddingLeft) - Number.parseFloat(css.paddingRight);
  const long: number[] = [];
  for (const line of el.value.split('\n')) {
    let sofar = '';
    for (const word of line.split(' ')) {
      const more = sofar ? `${sofar} ${word}` : word;
      if (sofar && pen.measureText(more).width > room) {
        long.push(pen.measureText(sofar).width);
        sofar = word;
      } else sofar = more;
    }
    long.push(pen.measureText(sofar).width);
  }
  const top = r.top + Number.parseFloat(css.paddingTop) - el.scrollTop;
  return long.map((w, k) => new DOMRect(left, top + k * tall, w, tall));
}

/** Everything on the page that can be read or pressed, as boxes. */
export function inked(view: Box): Box[] {
  const out: Box[] = [];
  const root = document.getElementById('root');
  for (const el of root?.querySelectorAll<HTMLElement>('*') ?? []) {
    const says = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
    if (!says && !/^(IMG|svg|INPUT|TEXTAREA|BUTTON)$/.test(el.tagName)) continue;
    let lines = el instanceof HTMLTextAreaElement ? typed(el) : [el.getBoundingClientRect()];
    if (says && !/^(BUTTON|INPUT|TEXTAREA)$/.test(el.tagName)) {
      // line by line: there is room to write beside a short one
      const range = document.createRange();
      range.selectNodeContents(el);
      lines = [...range.getClientRects()];
    }
    for (const r of lines) {
      if (r.width < 3 || r.height < 3 || r.width * r.height > view.w * view.h * 0.3) continue;
      if (r.right < view.x || r.bottom < view.y || r.left > view.x + view.w || r.top > view.y + view.h)
        continue;
      if (hidden(el, r)) continue;
      out.push({ x: r.left - 4, y: r.top - 3, w: r.width + 8, h: r.height + 6 });
    }
  }
  return out;
}

/** From the edge of the note to the edge of the thing, a little bent, as drawn by hand. */
function arrow(
  note: Box,
  thing: Box,
  seed: number,
): { line: string; head: string; from: { x: number; y: number }; to: { x: number; y: number } } {
  const n = mid(note);
  const t = mid(thing);
  // to the nearest part of something long, not always its middle
  const aim = {
    x: near(n.x, thing.x + Math.min(24, thing.w / 2), thing.x + thing.w - Math.min(24, thing.w / 2)),
    y: near(n.y, thing.y + Math.min(14, thing.h / 2), thing.y + thing.h - Math.min(14, thing.h / 2)),
  };
  const from = {
    x: near(aim.x, note.x + 18, note.x + note.w - 18),
    y: near(aim.y, note.y + 8, note.y + note.h - 8),
  };
  const side = Math.abs(aim.x - n.x) / (note.w + thing.w) > Math.abs(aim.y - n.y) / (note.h + thing.h);
  if (side) from.x = aim.x > n.x ? note.x + note.w + 6 : note.x - 6;
  else from.y = aim.y > n.y ? note.y + note.h + 4 : note.y - 4;
  const to = side
    ? { x: t.x > n.x ? thing.x - 9 : thing.x + thing.w + 9, y: aim.y }
    : { x: aim.x, y: t.y > n.y ? thing.y - 9 : thing.y + thing.h + 9 };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const bend = near(len * 0.22, 8, 34) * (seed % 2 ? 1 : -1);
  const c = { x: from.x + dx * 0.55 - (dy / len) * bend, y: from.y + dy * 0.55 + (dx / len) * bend };
  const a = Math.atan2(to.y - c.y, to.x - c.x);
  const wing = (by: number, l: number) =>
    `${(to.x - Math.cos(a + by) * l).toFixed(1)} ${(to.y - Math.sin(a + by) * l).toFixed(1)}`;
  return {
    line: `M${from.x.toFixed(1)} ${from.y.toFixed(1)}Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`,
    head: `M${wing(0.55, 12)}L${to.x.toFixed(1)} ${to.y.toFixed(1)}L${wing(-0.48, 13)}`,
    from,
    to,
  };
}

/** A loose ring round something small, its ends not quite meeting. */
export function loop(b: Box): string {
  const { x, y } = mid(b);
  const rx = b.w / 2 + Math.min(11, 5 + b.w * 0.08);
  const ry = b.h / 2 + 7;
  const p = (deg: number, k: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(x + Math.cos(a) * rx * k).toFixed(1)} ${(y + Math.sin(a) * ry * k).toFixed(1)}`;
  };
  const pts = [-70, -20, 35, 90, 145, 200, 250, 300, 318].map((d, i) =>
    p(d, 1 + ((i * 7) % 5) * 0.018 + (i > 6 ? 0.07 : 0)),
  );
  let d = `M${pts[0]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!.split(' ').map(Number) as [number, number];
    const [x1, y1] = pts[i]!.split(' ').map(Number) as [number, number];
    // the control point is pushed out from the middle, so the pieces read as one round stroke
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    d += `Q${(x + (mx - x) * 1.13).toFixed(1)} ${(y + (my - y) * 1.13).toFixed(1)} ${x1} ${y1}`;
  }
  return d;
}

export function write(
  things: { box: Box; w: number; h: number }[],
  taken: Box[],
  view: Box,
  keep: Box[],
): Placed[] {
  const done: { note: Box; from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
  const out: Placed[] = [];
  for (const [i, t] of things.entries()) {
    let best: Placed | undefined;
    let made: (typeof done)[number] | undefined;
    let least = Number.POSITIVE_INFINITY;
    const m = mid(t.box);
    // where the note's middle may be: rings of places round the thing, wider and wider
    for (const far of [34, 40, 64, 100, 150, 210, 280, 360])
      for (let a = 0; a < 24; a++) {
        const ang = (a / 24) * Math.PI * 2;
        const cx = m.x + Math.cos(ang) * (t.box.w / 2 + t.w / 2 + far);
        const cy = m.y + Math.sin(ang) * (t.box.h / 2 + t.h / 2 + far);
        const note = {
          x: near(cx - t.w / 2, view.x, view.x + view.w - t.w),
          y: near(cy - t.h / 2, view.y, view.y + view.h - t.h),
          w: t.w,
          h: t.h,
        };
        const roomy = { x: note.x - 6, y: note.y - 4, w: note.w + 12, h: note.h + 8 };
        const ar = arrow(note, t.box, i);
        const len = Math.hypot(ar.to.x - ar.from.x, ar.to.y - ar.from.y);
        let cost = Math.abs(len - 62) * 0.4 + Math.max(0, len - 130) * 0.8 + (len < 20 ? 260 : 0);
        for (const b of taken) cost += shared(roomy, b) * 0.22;
        for (const o of things) cost += shared(roomy, o.box) * 0.12;
        for (const k of keep) cost += shared(roomy, k) * 2;
        for (const d of done) cost += shared(roomy, { ...d.note, x: d.note.x - 14, w: d.note.w + 28 }) * 2;
        // the arrow runs over as little as it can, and over no other note
        for (let s = 1; s < 10; s++) {
          const p = {
            x: ar.from.x + ((ar.to.x - ar.from.x) * s) / 10,
            y: ar.from.y + ((ar.to.y - ar.from.y) * s) / 10,
            w: 1,
            h: 1,
          };
          if (taken.some((b) => shared(p, b) > 0)) cost += 5;
          if (done.some((d) => shared(p, d.note) > 0)) cost += 260;
          if (things.some((o, j) => j !== i && o.box.w < 300 && shared(p, o.box) > 0)) cost += 30;
        }
        if (cost < least) {
          least = cost;
          best = { x: note.x, y: note.y, line: ar.line, head: ar.head };
          made = { note, from: ar.from, to: ar.to };
        }
      }
    out.push(best!);
    done.push(made!);
  }
  return out;
}
