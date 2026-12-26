import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { openStrings } from './circlesGl';
import { type Box, fit, moment, place, RIDERS, STILL, strands, UNITS } from './circlesLayout';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';

/** a frame this long (ms), on average, means the device cannot keep up */
const TOO_SLOW = 40;
const LOOK_AT = 40;
/** under this width the circles go round the headline only, with the box and the button below them */
const NARROW = 640;

/**
 * Circles of colored string going round the headline, with people riding on them. Only something to look at: hidden
 * from screen readers, never in the way of a press, and not there at all when this browser cannot draw it. It stands
 * still for anyone who asked for less motion and on a device that would struggle, and stops while off the screen.
 *
 * `section` holds the words; each part marked `data-around` is kept clear of the strings. `lift` is how far the words
 * have moved up to make room for the answers, which the circles follow, and `behind` steps them back under the sheet.
 */
export function Circles({
  section,
  lift,
  behind,
}: {
  section: RefObject<HTMLElement | null>;
  lift: number;
  behind: boolean;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const faces = useRef<(HTMLSpanElement | null)[]>([]);
  const [on, setOn] = useState(false);
  const up = useRef(lift);
  const again = useRef<() => void>(undefined);
  const strings = useMemo(strands, []);

  useEffect(() => {
    up.current = lift;
    again.current?.();
  }, [lift]);

  useEffect(() => {
    const box = layer.current;
    const words = section.current;
    if (!box || !words) return;
    // its own canvas each time: one whose drawing has been closed cannot be opened again
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    const gl = openStrings(canvas, strings);
    if (!gl) return;
    box.prepend(canvas);
    setOn(true);

    const still = gl.slow || prefersReducedMotion();
    let sharp = Math.min(2, window.devicePixelRatio || 1);
    let where = { x: 0, y: 0, radius: 0, count: 0, gap: 0, face: 0 };
    let size = { width: 0, height: 0 };
    let lifted = up.current;
    let clock = still ? STILL : 0;
    let frame = 0;
    let last = 0;
    let seen = false;
    let moving = !still;
    let long = 0;
    let count = 0;

    const paint = () => {
      if (!where.radius) return;
      const unit = where.radius / UNITS;
      const now = moment(clock, { count: where.count, gap: where.gap / unit });
      const y = where.y - lifted;
      gl.draw({
        width: Math.round(size.width * sharp),
        height: Math.round(size.height * sharp),
        x: where.x * sharp,
        y: y * sharp,
        unit: unit * sharp,
        ...now,
      });
      const wide = where.face;
      RIDERS.forEach((r, i) => {
        const el = faces.current[i];
        if (!el) return;
        // a circle there is no room for has nobody on it
        el.hidden = r.ring >= where.count;
        if (el.hidden) return;
        const [dx, dy] = place(r, now.rings);
        el.style.width = el.style.height = `${wide}px`;
        el.style.transform = `translate(${where.x + dx * unit - wide / 2}px,${y + dy * unit - wide / 2}px) scale(${0.5 + now.faces / 2})`;
        el.style.opacity = `${Math.min(1, now.faces * 3)}`;
      });
    };
    const step = (at: number) => {
      const took = last ? at - last : 16;
      last = at;
      clock += Math.min(50, took) / 1000;
      lifted += (up.current - lifted) * (1 - Math.exp(-took / 80));
      paint();
      // once it has settled: a device that cannot keep up draws it less sharply, and after that stands still
      if (clock > 3 && took < 250) {
        long += took;
        if (++count === LOOK_AT) {
          if (long / count > TOO_SLOW) {
            if (sharp > 1) sharp = 1;
            else moving = false;
          }
          long = count = 0;
        }
      }
      frame = seen && moving ? requestAnimationFrame(step) : 0;
    };
    const go = () => {
      if (frame || !seen || !moving) return;
      last = 0;
      frame = requestAnimationFrame(step);
    };
    // standing still, it is drawn again only when something moved
    const repaint = () => {
      if (moving) return go();
      lifted = up.current;
      paint();
    };
    again.current = repaint;

    const measure = () => {
      size = { width: box.clientWidth, height: box.clientHeight };
      // where each stands before any lift: offsets are not moved by a transform
      const at = (el: HTMLElement): Box => {
        let left = -box.offsetLeft;
        let top = -box.offsetTop;
        for (let e: HTMLElement | null = el; e && e !== words; e = e.offsetParent as HTMLElement | null) {
          left += e.offsetLeft;
          top += e.offsetTop;
        }
        return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
      };
      const headline = words.querySelector('h1');
      const narrow = size.width < NARROW;
      const parts = [
        ...(narrow && headline ? headline : words).querySelectorAll<HTMLElement>('[data-around]'),
      ].filter((el) => el.offsetWidth);
      if (!size.width || !parts.length) return;
      where = fit(
        parts.map(at),
        narrow && headline
          ? { ...at(headline), left: 6, right: size.width - 6 }
          : // from just under the bar's words to the end of the section
            { left: 8, right: size.width - 8, top: -box.offsetTop - 18, bottom: size.height - 12 },
      );
      paint();
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(words);
    for (const el of words.querySelectorAll('[data-around]')) sizes.observe(el);
    const eyes = new IntersectionObserver(([e]) => {
      seen = !!e?.isIntersecting;
      go();
    });
    eyes.observe(box);
    const lost = () => setOn(false);
    canvas.addEventListener('webglcontextlost', lost);
    return () => {
      canvas.removeEventListener('webglcontextlost', lost);
      again.current = undefined;
      cancelAnimationFrame(frame);
      sizes.disconnect();
      eyes.disconnect();
      gl.close();
      canvas.remove();
    };
  }, [section, strings]);

  // the faces come once there is something to ride on
  useEffect(() => {
    if (on) again.current?.();
  }, [on]);

  return (
    <div
      ref={layer}
      className={cx(
        'pointer-events-none absolute inset-x-0 -top-[68px] bottom-0 overflow-hidden transition-opacity duration-300 motion-reduce:transition-none lg:-top-[92px]',
        behind && 'opacity-40',
        !on && 'invisible',
      )}
      data-testid="lp-circles"
      aria-hidden
    >
      {on &&
        RIDERS.map((r, i) => (
          <span
            key={r.name}
            ref={(el) => {
              faces.current[i] = el;
            }}
            className="absolute top-0 left-0 overflow-hidden rounded-full border-2 border-white bg-[#eceae7] opacity-0 will-change-transform"
          >
            <FadeImg src={demoFace(r.name)} loading="lazy" className="h-full w-full object-cover" />
          </span>
        ))}
    </div>
  );
}
