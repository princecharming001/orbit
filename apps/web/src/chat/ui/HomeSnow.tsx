import { useEffect, useRef } from 'react';
import { CELL, createSnow, type Rect, STEP } from './snow';

/** Steps taken before the first drawing, so the page opens with the snow already falling around the message box. */
const WARM_STEPS = 360;

/** Snow behind the chat home. It fills the element it is put in, which has to be its own stacking context. */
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
    let warm = false;
    let steps = 0;
    let timer: number | undefined;

    const measure = () => {
      const from = page.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      if (from.width !== size.w || from.height !== size.h || dpr !== size.dpr) {
        size = { w: from.width, h: from.height, dpr };
        canvas.width = Math.round(from.width * dpr);
        canvas.height = Math.round(from.height * dpr);
        snow.resize(from.width, from.height);
      }
      const here = (r: DOMRect): Rect => ({
        left: r.left - from.left,
        right: r.right - from.left,
        top: r.top - from.top,
        bottom: r.bottom - from.top,
      });
      const box = page.querySelector<HTMLElement>('[data-testid="composer"]');
      const boxRect = box ? here(box.getBoundingClientRect()) : undefined;
      snow.setBox(boxRect, box ? Number.parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0 : 0);
      quiet = [...wordsAndButtons(page, box)].map(here);
      if (boxRect) quiet.push({ ...boxRect, top: boxRect.top + CELL, bottom: boxRect.bottom - CELL });
    };
    const draw = () => {
      pen.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      pen.clearRect(0, 0, size.w, size.h);
      pen.fillStyle = getComputedStyle(canvas).color;
      pen.beginPath();
      for (const { x, y, radius } of snow.flakes()) {
        if (quiet.some((r) => x > r.left - CELL && x < r.right + CELL && y > r.top - 4 && y < r.bottom + 4))
          continue;
        pen.moveTo(x + radius, y);
        pen.arc(x, y, radius, 0, Math.PI * 2);
      }
      pen.fill();
    };
    const look = () => {
      measure();
      if (!warm) for (let i = 0; i < WARM_STEPS; i++) snow.step();
      warm = true;
      draw();
    };
    const tick = () => {
      // what is on the page moves without changing its size (a line fading in): looked at once a second
      if (++steps % 12 === 0) measure();
      snow.step();
      draw();
    };
    const run = () => {
      window.clearInterval(timer);
      timer = document.hidden || still.matches ? undefined : window.setInterval(tick, STEP * 1000);
    };

    const watch = new ResizeObserver(look);
    watch.observe(page);
    for (const child of page.children) if (child !== canvas) watch.observe(child);
    run();
    document.addEventListener('visibilitychange', run);
    still.addEventListener('change', run);
    return () => {
      watch.disconnect();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
      still.removeEventListener('change', run);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      className="absolute inset-0 -z-10 size-full pointer-events-none text-flake fade-in"
      aria-hidden
      data-testid="home-snow"
    />
  );
}

/** Where the page has words or a button, outside the message box: no flake is drawn behind those. */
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
