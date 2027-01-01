import { useEffect, useRef } from 'react';
import { COL, createSnow, type LedgeAt, type Rect } from './snow';

/** How deep the snow gets on the message box, and on a button under it, in px. */
const BOX_DEEPEST = 22;
const CHIP_DEEPEST = 7;
/** A flake this close to words or a button, in px, has started to fade; at their edge it is gone. */
const FADE = 12;
/** What is on the page moves without changing its size (a line fading in): looked at this often, in ms. */
const LOOK_EVERY = 1000;

/** Snow on the chat home. It fills the element it is put in, which has to be its own stacking context. */
export function HomeSnow() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const page = canvas?.parentElement;
    if (!canvas || !page || typeof ResizeObserver === 'undefined') return;
    const pen = canvas.getContext('2d');
    if (!pen) return;
    const snow = createSnow();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let quiet: Rect[] = [];
    let size = { w: 0, h: 0, dpr: 0 };
    let ink = '';
    let opened = false;
    let frame = 0;
    let last = 0;
    let looked = 0;
    let mouseX: number | undefined;

    const measure = () => {
      const from = page.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (from.width !== size.w || from.height !== size.h || dpr !== size.dpr) {
        size = { w: from.width, h: from.height, dpr };
        canvas.width = Math.round(from.width * dpr);
        canvas.height = Math.round(from.height * dpr);
        snow.resize(from.width, from.height);
      }
      ink = getComputedStyle(canvas).color;
      const here = (r: DOMRect): Rect => ({
        left: r.left - from.left,
        right: r.right - from.left,
        top: r.top - from.top,
        bottom: r.bottom - from.top,
      });
      const ledge = (el: HTMLElement, key: string, deepest: number): LedgeAt => {
        const r = here(el.getBoundingClientRect());
        const radius = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        const most = Math.min(r.right - r.left, r.bottom - r.top) / 2;
        return { key, x: r.left, y: r.top, width: r.right - r.left, radius: Math.min(radius, most), deepest };
      };
      const box = page.querySelector<HTMLElement>('[data-testid="composer"]');
      const ledges = [...page.querySelectorAll<HTMLElement>('[data-testid="chips"] button')].map((el) =>
        ledge(el, el.dataset.testid ?? '', CHIP_DEEPEST),
      );
      if (box) ledges.unshift(ledge(box, 'composer', BOX_DEEPEST));
      snow.setLedges(ledges);
      snow.settle(0.5);
      quiet = [...wordsAndButtons(page, box)].map(here);
      if (box) {
        const r = here(box.getBoundingClientRect());
        quiet.push({ left: r.left + 4, right: r.right - 4, top: r.top + FADE, bottom: r.bottom - 4 });
      }
    };

    const dot = (x: number, y: number, radius: number, alpha: number) => {
      pen.globalAlpha = alpha;
      pen.beginPath();
      pen.arc(x, y, radius, 0, Math.PI * 2);
      pen.fill();
    };
    const draw = () => {
      pen.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      pen.clearRect(0, 0, size.w, size.h);
      pen.fillStyle = ink;
      for (const { x, y, radius } of snow.flakes()) {
        let seen = 0.9;
        for (const r of quiet) {
          const away = Math.max(r.left - x, x - r.right, r.top - y, y - r.bottom);
          if (away < FADE) seen = Math.min(seen, (0.9 * Math.max(0, away)) / FADE);
        }
        if (seen > 0.02) dot(x, y, radius, seen);
      }
      for (const g of snow.loose()) dot(g.x, g.y, g.radius, g.alpha);
      pen.globalAlpha = 1;
      for (const pile of snow.piles()) drawPile(pen, pile);
    };

    const look = () => {
      measure();
      if (!opened) {
        for (let i = 0; i < 240; i++) snow.step(1 / 60);
        opened = true;
      }
      draw();
    };
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - looked > LOOK_EVERY) {
        looked = now;
        measure();
      }
      snow.step(last ? (now - last) / 1000 : 0);
      last = now;
      draw();
    };
    const run = () => {
      cancelAnimationFrame(frame);
      last = 0;
      frame = document.hidden || still.matches ? 0 : requestAnimationFrame(tick);
    };
    const onMouse = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !frame) return;
      const from = canvas.getBoundingClientRect();
      const x = e.clientX - from.left;
      const y = e.clientY - from.top;
      const was = mouseX ?? x;
      mouseX = x;
      // a quick move skips along the page: brushed at every few px between, so it leaves no bumps
      const across = Math.max(-14, Math.min(14, x - was));
      const stops = Math.min(12, Math.max(1, Math.ceil(Math.abs(x - was) / 8)));
      for (let i = 1; i <= stops; i++) snow.brush(was + ((x - was) * i) / stops, y, across);
    };
    const onLeave = () => {
      mouseX = undefined;
    };

    const watch = new ResizeObserver(look);
    watch.observe(page);
    for (const child of page.children) if (child !== canvas) watch.observe(child);
    run();
    document.addEventListener('visibilitychange', run);
    still.addEventListener('change', run);
    page.addEventListener('pointermove', onMouse, { passive: true });
    page.addEventListener('pointerleave', onLeave);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', run);
      still.removeEventListener('change', run);
      page.removeEventListener('pointermove', onMouse);
      page.removeEventListener('pointerleave', onLeave);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      // over the message box, so a pile covers its top edge; menus and the page's own controls open above it
      className="absolute inset-0 z-[1] size-full pointer-events-none text-flake fade-in"
      aria-hidden
      data-testid="home-snow"
    />
  );
}

type Pile = ReturnType<ReturnType<typeof createSnow>['piles']>[number];

/** A white drift with a soft grey line along its top: on a white page the line is what shows it. */
function drawPile(pen: CanvasRenderingContext2D, { x, y, deepest, top, edge }: Pile) {
  const n = top.length;
  const along = (bare: boolean) => {
    pen.moveTo(x, top[0]!);
    for (let i = 2; i < n; i += 2)
      if (bare && edge[i]! - top[i]! < 0.35) pen.moveTo(x + i * COL, top[i]!);
      else pen.quadraticCurveTo(x + (i - 1) * COL, top[i - 1]!, x + i * COL, top[i]!);
  };
  const fill = pen.createLinearGradient(0, y - deepest, 0, y + 2);
  fill.addColorStop(0, '#ffffff');
  fill.addColorStop(1, '#f1f0ee');
  pen.beginPath();
  along(false);
  for (let i = n - 1; i >= 0; i--) pen.lineTo(x + i * COL, edge[i]! + (edge[i]! - top[i]! > 0.35 ? 1.2 : 0));
  pen.closePath();
  pen.fillStyle = fill;
  pen.fill();
  pen.beginPath();
  along(true);
  // the line comes in and goes out softly where the pile runs out on a rounded corner
  const wide = (n - 1) * COL;
  const line = pen.createLinearGradient(x, 0, x + wide, 0);
  const soft = Math.min(0.5, 36 / Math.max(1, wide));
  line.addColorStop(0, '#bdbab300');
  line.addColorStop(soft, '#bdbab3');
  line.addColorStop(1 - soft, '#bdbab3');
  line.addColorStop(1, '#bdbab300');
  pen.strokeStyle = line;
  pen.lineWidth = 1.1;
  pen.stroke();
}

/** Where the page has words or a button, outside the message box: no flake is drawn over those. */
function* wordsAndButtons(page: HTMLElement, box: HTMLElement | null): Generator<DOMRect> {
  for (const el of page.querySelectorAll('button, .glass'))
    if (!box?.contains(el)) yield el.getBoundingClientRect();
  const words = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (words.nextNode()) {
    const node = words.currentNode;
    if (!node.textContent?.trim() || box?.contains(node)) continue;
    range.selectNodeContents(node);
    yield* range.getClientRects();
  }
}
