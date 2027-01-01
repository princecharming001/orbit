/**
 * The guided walkthrough: Orbi's notes, written one after another on Orbit's own pages with a made-up student's people.
 * Nothing is dimmed. The notes come at the pace they are read (pace.ts); Next brings the next one at once, and after the
 * last one the next page, so it is all there is to press. A phone has room for one note at a time.
 */
import { ChevronLeft, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { inSight, measure } from '../mascot/find';
import type { Box } from '../mascot/geometry';
import { viewNow } from '../mascot/useMotion';
import { inked, loop, type Placed, write } from './ink';
import { arrowAfter, readFor, WORD_MS } from './pace';
import { newChat, settled, wait } from './run';
import { type Inside, Shell, writing } from './Shell';
import { type Note, SCENES } from './scenes';

export default function Notes() {
  return <Shell>{(p) => <Pages {...p} />}</Shell>;
}

/** a note, which of the page's it is, what it is about, and where it was put, with its size there */
type Up = { note: Note; k: number; box: Box; put?: Placed & { w: number; h: number } };
const same = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) < 3;
const narrow = () => window.innerWidth < 768;
const there = (n: Note) => n.when?.() !== false && !!n.on();

/** where the strip goes: in the middle, or to the side of something a note is about that is down there too */
function stripAt(el: HTMLElement, things: Box[]): Box & { aside: number } {
  const w = el.offsetWidth;
  const x = (window.innerWidth - w) / 2;
  const at = { x, y: el.offsetTop, w, h: el.offsetHeight };
  const under = narrow()
    ? undefined
    : things.find((b) => b.y + b.h > at.y - 8 && b.h < 80 && b.x < x + w + 16 && b.x + b.w > x - 16);
  if (!under) return { ...at, aside: 0 };
  const left = under.x - 24 - w;
  const aside = Math.round((left > 12 ? left : under.x + under.w + 24) - x);
  return { ...at, x: x + aside, aside };
}

function Pages({ orbi, end, stop }: Inside) {
  const nav = useNavigate();
  const loc = useLocation();
  const path = useRef('');
  path.current = loc.pathname + loc.search;
  const [i, setI] = useState(0);
  const [run, setRun] = useState(0);
  /** the notes there is a place for, written or not */
  const [up, setUp] = useState<Up[]>([]);
  /** how many of the page's notes have been written; on a phone only the last of them is up */
  const [said, setSaid] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  /** when the newest note was written */
  const at = useRef(0);
  /** what is still being done on the page for the student; Next waits for it when the next page goes on from it */
  const busy = useRef(false);
  const onward = useRef(false);
  /** Next was pressed for a note that is about something still to happen */
  const asked = useRef(false);
  const start = useRef<() => void>(() => undefined);
  const scene = SCENES[i]!;
  const count = scene.notes.length;
  const phone = narrow();
  const wanted = useRef(0);
  wanted.current = phone ? Math.max(0, said - 1) : 0;

  useEffect(() => {
    let on = true;
    const live = () => on;
    let timer: ReturnType<typeof setInterval> | undefined;
    const boxes = (): Up[] =>
      scene.notes.flatMap((note, k) => {
        if (narrow() && k !== wanted.current) return [];
        const el = note.when?.() === false ? undefined : note.on();
        if (!el || !partlySeen(el)) return [];
        const seen = note.part?.(measure(el).box) ?? uncovered(el);
        return seen ? [{ note, k, box: seen }] : [];
      });
    const key = (b: Up[]) => b.map((n) => `${n.k}:${Object.values(n.box).map(Math.round).join()}`).join('|');
    let played = false;
    start.current = () => {
      if (played || !scene.play) return;
      played = true;
      void Promise.resolve(scene.play()).catch(() => undefined);
    };
    busy.current = true;
    onward.current = false;
    asked.current = false;
    void (async () => {
      if (scene.at && path.current !== scene.at) nav(scene.at);
      if (scene.at === '/') newChat();
      if (scene.at) await wait(250);
      await scene.enter?.(live);
      busy.current = false;
      if (!on) return;
      if (onward.current) return move.current();
      // a note is measured in its own hand, never in the letters shown until that has loaded
      await Promise.race([writing().catch(() => undefined), wait(3000)]);
      const first = await settled(scene.notes[0]!.on, live);
      if (!on) return;
      if (first) bring(first);
      if (!narrow()) for (const n of scene.notes.slice(1)) if (!n.when) await settled(n.on, live, 1500);
      // placed once everything is where it stays; placed again if the page moves under them
      let last = '';
      let shown = '';
      let sized = '';
      const look = () => {
        const now = boxes();
        const size = `${window.innerWidth} ${window.innerHeight}`;
        const k = `${key(now)} ${size}`;
        if (k === last && k !== shown) {
          shown = k;
          // the ones whose thing has not moved stay where they are written
          setUp((was) =>
            now.map((n) => {
              const old = was.find((w) => w.note === n.note);
              return size === sized && old && same(old.box, n.box) ? old : n;
            }),
          );
          sized = size;
        }
        last = k;
      };
      if (!on) return;
      look();
      timer = setInterval(look, 100);
    })();
    return () => {
      on = false;
      clearInterval(timer);
      scene.leave?.();
    };
  }, [i, run]);

  // measured where nobody sees them, then put in the emptiest places
  useEffect(() => {
    if (!up.length || up.every((n) => n.put)) return;
    const v = viewNow();
    const view = { x: v.x + 12, y: v.y + 12, w: v.w - 24, h: v.h - 24 };
    const el = [...box.current!.querySelectorAll<HTMLElement>('.note')];
    const size = up.map((n, k) => n.put ?? { w: el[k]!.offsetWidth, h: el[k]!.offsetHeight });
    const s = stripAt(
      strip.current!,
      up.map((n) => n.box),
    );
    strip.current!.style.setProperty('--aside', `${s.aside}px`);
    const fresh = up.flatMap((n, k) => (n.put ? [] : [k]));
    const put = write(
      fresh.map((k) => ({
        box: up[k]!.note.circle ? wider(up[k]!.box) : up[k]!.box,
        w: size[k]!.w,
        h: size[k]!.h,
        // (a phone has no room there)
        under: !phone && up[k]!.note.under,
      })),
      inked(v),
      view,
      [{ x: s.x - 12, y: s.y - 12, w: s.w + 24, h: s.h + 24 }],
      up.flatMap((n) => (n.put ? [n.put] : [])),
    );
    setUp(
      up.map((n, k) => {
        const at = put[fresh.indexOf(k)];
        return n.put || !at ? n : { ...n, put: { ...at, w: size[k]!.w, h: size[k]!.h } };
      }),
    );
  }, [up]);

  // one after another, each when the one before it has been read
  const coming = up.find((n) => n.put && n.k >= said);
  const soon = phone && said ? undefined : coming?.k;
  useEffect(() => {
    if (soon === undefined) return;
    const before = said ? scene.notes[said - 1]!.text : undefined;
    const due = before && !asked.current ? at.current + readFor(before) - performance.now() : 0;
    const t = setTimeout(
      () => {
        asked.current = false;
        at.current = performance.now();
        setSaid(soon + 1);
      },
      Math.max(0, due),
    );
    return () => clearTimeout(t);
  }, [soon, said, scene]);
  // what happens on the page by itself waits until the first note has been read. On a phone it takes the thing out of
  // sight, so there it waits for Next
  useEffect(() => {
    if (!said || !scene.play || phone) return;
    const t = setTimeout(() => start.current(), readFor(scene.notes[0]!.text));
    return () => clearTimeout(t);
  }, [said, scene, phone]);

  const go = (to: number) => {
    strip.current?.style.removeProperty('--aside');
    setUp([]);
    setSaid(0);
    setI(to);
    setRun((r) => r + 1);
  };
  /** a phone's next or last note: brought into sight, and written once it is still */
  const turn = (k: number) => {
    asked.current = false;
    const el = scene.notes[k]!.on();
    if (el) bring(el);
    at.current = performance.now();
    setUp([]);
    setSaid(k + 1);
  };
  const on = () => (i + 1 < SCENES.length ? go(i + 1) : end());
  const move = useRef(on);
  move.current = on;
  const next = () => {
    // pressed before the page is ready: it goes on from what is being done there, so as soon as that is done
    if (busy.current && i + 1 < SCENES.length && !SCENES[i + 1]!.at) {
      onward.current = true;
      return;
    }
    if (said && said < count) {
      if (!phone && coming) {
        at.current = performance.now();
        return setSaid(coming.k + 1);
      }
      const k = scene.notes.findIndex((n, k) => k >= said && there(n));
      if (phone && k >= 0) return turn(k);
      // about something that has not happened yet: it happens now
      if (scene.play && !asked.current && scene.notes.slice(said).some((n) => n.when && !n.when())) {
        asked.current = true;
        start.current();
        return;
      }
    }
    on();
  };
  // (a phone's note about it, once it has happened)
  const latest = useRef({ said, turn });
  latest.current = { said, turn };
  useEffect(() => {
    if (!phone) return;
    const t = setInterval(() => {
      const { said, turn } = latest.current;
      const n = scene.notes[said];
      if (asked.current && n && there(n)) turn(said);
    }, 100);
    return () => clearInterval(t);
  }, [phone, scene]);

  const back = () => {
    if (phone && said > 1 && there(scene.notes[said - 2]!)) return turn(said - 2);
    let to = i - 1;
    while (to > 0 && !SCENES[to]!.at) to--;
    if (to >= 0) go(to);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const own = (e.target as HTMLElement | null)?.closest?.('.walk button');
      if (e.key === 'Escape') stop();
      else if (e.key === 'ArrowRight' || (e.key === 'Enter' && !own)) next();
      else if (e.key === 'ArrowLeft') back();
      else if (own || e.key === 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const written = up.filter((n) => n.put && n.k < said);
  const last = i + 1 === SCENES.length && said >= count;
  return (
    <>
      <div
        ref={box}
        data-testid="notes"
        data-at={i}
        data-said={said}
        data-ready={written.length > 0 || undefined}
        aria-live="polite"
      >
        <svg className="note-ink" aria-hidden>
          {written.map((n) => (
            <g
              key={`${run} ${n.k}`}
              style={{ '--after': `${arrowAfter(n.note.text)}ms` } as React.CSSProperties}
            >
              {[n.put!.line, n.put!.head, n.note.circle ? loop(n.box) : undefined].map(
                (d, j) =>
                  d && (
                    <g key={j} data-stroke={j}>
                      <path d={d} pathLength={1} className="note-edge" />
                      <path d={d} pathLength={1} />
                    </g>
                  ),
              )}
            </g>
          ))}
        </svg>
        {up.map((n) => (
          <p
            key={`${run} ${n.k}`}
            className="note"
            data-put={(n.put && n.k < said) || undefined}
            aria-hidden={!(n.put && n.k < said) || undefined}
            style={{ left: n.put?.x ?? 0, top: n.put?.y ?? 0 }}
          >
            {n.note.text.split(' ').map((w, j) => (
              <span key={j} style={{ animationDelay: `${j * WORD_MS}ms` }}>
                {j ? ` ${w}` : w}
              </span>
            ))}
          </p>
        ))}
      </div>
      <div
        className="walk-strip mascot-glass"
        ref={strip}
        data-testid="walk-bar"
        // the field on the page keeps the cursor, and with it the list that is open over it
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span ref={orbi} className="strip-orbi" aria-hidden />
        <b>{scene.part}</b>
        <span className="strip-dots" role="img" aria-label={`${i + 1} of ${SCENES.length}`}>
          {SCENES.map((s, k) => (
            <i key={`${s.part}${s.notes[0]!.text}`} data-on={k <= i || undefined} />
          ))}
        </span>
        <button
          type="button"
          className="strip-icon"
          aria-label="Back"
          disabled={!i && !(phone && said > 1)}
          onClick={back}
        >
          <ChevronLeft size={17} aria-hidden />
        </button>
        <button type="button" className="walk-next" onClick={next} data-testid="walk-next">
          {last ? 'Done' : 'Next'}
        </button>
        <button type="button" className="strip-icon" aria-label="Close" onClick={stop}>
          <X size={16} aria-hidden />
        </button>
      </div>
    </>
  );
}

const wider = (b: Box): Box => ({ x: b.x - 9, y: b.y - 6, w: b.w + 18, h: b.h + 12 });
/** Into sight, when it is not or something that stays put lies over it. */
function bring(el: HTMLElement) {
  if (el.getBoundingClientRect().height > window.innerHeight * 0.6) return;
  const seen = uncovered(el);
  if (!inSight(el) || !seen || seen.h < measure(el).box.h * 0.6)
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
}
/** The part of it nothing lies over (a phone's map stays put while its page moves), if there is enough to point at. */
function uncovered(el: HTMLElement): Box | undefined {
  const b = measure(el).box;
  const x = Math.max(1, Math.min(window.innerWidth - 1, b.x + b.w / 2));
  const N = 9;
  const free = Array.from({ length: N }, (_, k) => b.y + ((k + 0.5) / N) * b.h).filter((y) => {
    const top = document.elementsFromPoint(x, y).find((e) => !e.closest('.walk'));
    return !!top && (el.contains(top) || top.contains(el));
  });
  if (!free.length) return undefined;
  if (free.length === N) return b;
  const y = free[0]! - b.h / N / 2;
  return { ...b, y, h: free.at(-1)! + b.h / N / 2 - y };
}
/** Enough of it on screen to point at. */
const partlySeen = (el: HTMLElement) => {
  const b = measure(el).box;
  return (
    b.w > 3 &&
    b.h > 3 &&
    b.x < window.innerWidth - 8 &&
    b.y < window.innerHeight - 8 &&
    b.x + b.w > 8 &&
    b.y + b.h > 8
  );
};
