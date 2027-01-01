/**
 * "via [faces] Ines": the people someone can be reached through, strongest first. At rest the photos overlap with the
 * strongest on top beside their name; pointed at (or tapped, or reached with the keyboard) they slide apart and the name
 * beside them is the one under the pointer. One person stands still.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, cx } from '../../../ui';
import type { ViaPerson } from './shapes';

const SIZE = 28;
/** photos at rest; one more than this is shown rather than counted */
const REST = 3;
/** photos once they spread: past this the count stays */
const MOST = 6;
const OVERLAP = -9;
const SPREAD_MS = 320;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MOVE = ['margin-left', 'width', 'opacity', 'transform']
  .map((p) => `${p} ${SPREAD_MS}ms ${EASE}`)
  .join(', ');

const firstOf = (name: string) => name.split(' ')[0] || name;

/** How many photos show at rest: three, or all four when there are four ("+1" takes the room of the one it hides). */
export const restCount = (n: number) => (n <= REST + 1 ? n : REST);

export function ViaFaces({ people }: { people: ViaPerson[] }) {
  const box = useRef<HTMLDivElement>(null);
  const names = useRef<(HTMLSpanElement | null)[]>([]);
  const pointer = useRef({ x: 0, y: 0 });
  const timers = useRef<{ open?: number; close?: number; settle?: number }>({});
  // the photos move while they spread: who is pointed at is read once they have stopped, or the name would flicker
  const settled = useRef(false);
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(0);
  const [gap, setGap] = useState(6);
  const [nameWidth, setNameWidth] = useState<number>();

  const faces = people.slice(0, MOST);
  const many = faces.length > 1;
  const rest = restCount(people.length);
  const counted = people.length - (open ? faces.length : rest);
  const said = faces.map((p) => p.name).join('|');

  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      if (!live) return;
      const w = names.current.slice(0, faces.length).map((n) => n?.offsetWidth ?? 0);
      // spread, the room fits the longest name, so the photos never move as the name changes
      const next = open ? Math.max(...w) : (w[0] ?? 0);
      if (next) setNameWidth(next);
    };
    measure();
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
    };
  }, [said, open]);

  useEffect(() => {
    const t = timers.current;
    return () => {
      for (const id of Object.values(t)) window.clearTimeout(id);
    };
  }, []);

  const spread = () => {
    window.clearTimeout(timers.current.close);
    if (open || !many) return;
    // a narrow chat: the photos spread only as far as the row has room, the person's own name keeping its place
    const row = box.current?.closest('li')?.clientWidth ?? 0;
    const longest = Math.max(...names.current.map((n) => n?.offsetWidth ?? 0));
    const slots = faces.length + (people.length > faces.length ? 1 : 0);
    const room = row - 72 - 110 - 32 - longest - slots * SIZE;
    setGap(row ? Math.max(OVERLAP, Math.min(6, Math.floor(room / (slots - 1)))) : 6);
    setOpen(true);
    settled.current = false;
    window.clearTimeout(timers.current.settle);
    timers.current.settle = window.setTimeout(() => {
      settled.current = true;
      const under = document
        .elementFromPoint?.(pointer.current.x, pointer.current.y)
        ?.closest<HTMLElement>('[data-via]');
      if (under && box.current?.contains(under)) setOn(Number(under.dataset.via));
    }, SPREAD_MS + 20);
  };
  const fold = () => {
    window.clearTimeout(timers.current.open);
    window.clearTimeout(timers.current.settle);
    settled.current = false;
    setOpen(false);
    setOn(0);
  };

  // a tap anywhere else folds them (a touch screen has no pointer leaving)
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        settled.current = false;
        setOpen(false);
        setOn(0);
      }
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  if (!faces.length) return null;
  return (
    <div
      ref={box}
      className="relative z-10 flex shrink-0 items-center py-2 pl-2 text-[13.5px]"
      data-testid="via"
      data-open={open}
      onPointerMove={(e) => {
        pointer.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch' || !many) return;
        pointer.current = { x: e.clientX, y: e.clientY };
        window.clearTimeout(timers.current.close);
        timers.current.open = window.setTimeout(spread, 50);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'touch') return;
        window.clearTimeout(timers.current.open);
        timers.current.close = window.setTimeout(fold, 140);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) fold();
      }}
    >
      <span className="mr-2 text-ink-3">via</span>
      <span className="flex items-center">
        {people.length > rest && (
          <span
            className="flex h-7 items-center overflow-hidden rounded-full bg-canvas-2 text-[11px] font-medium text-ink-2 ring-2 ring-canvas motion-reduce:!transition-none"
            style={{
              width: counted ? SIZE : 0,
              opacity: counted ? 1 : 0,
              // the next photo covers its right side: the number sits in the part that shows
              paddingLeft: counted ? 4 : 0,
              transition: MOVE,
            }}
            data-testid="via-more"
            aria-hidden
          >
            +{counted || people.length - rest}
          </span>
        )}
        {faces
          .map((p, i) => ({ p, i }))
          .reverse()
          .map(({ p, i }, at) => {
            const hidden = !open && i >= rest;
            const first = at === 0 && people.length <= rest;
            const lit = open && on === i;
            return (
              <span
                key={p.id}
                className="relative flex h-7 shrink-0 rounded-full ring-2 ring-canvas motion-reduce:!transition-none"
                style={{
                  width: hidden ? 0 : SIZE,
                  opacity: hidden ? 0 : 1,
                  marginLeft: first || hidden || (open && at === 0 && !counted) ? 0 : open ? gap : OVERLAP,
                  transform: lit ? 'scale(1.14)' : hidden ? 'scale(0.5)' : undefined,
                  zIndex: lit ? 20 : 10 - i,
                  transition: MOVE,
                }}
                data-via={i}
                data-testid="via-face"
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch' && settled.current) setOn(i);
                }}
                onClick={() => {
                  if (!many) return;
                  if (open) setOn(i);
                  else spread();
                }}
              >
                <span
                  className={cx('flex transition-opacity duration-200', open && !lit && 'opacity-60')}
                  aria-hidden
                >
                  <Avatar name={p.name} id={p.id} size={SIZE} />
                </span>
                {/* only the one named can be opened, so a first tap says who it is. It reaches a little past the photo,
                    so there is no dead strip between two of them */}
                <Link
                  to={`/people/${p.id}`}
                  className={cx(
                    'absolute -inset-x-[3px] -inset-y-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                    many && !lit && 'pointer-events-none',
                  )}
                  aria-label={`Through ${p.name}`}
                  tabIndex={hidden ? -1 : undefined}
                  onFocus={(e) => {
                    if (!many || !e.currentTarget.matches(':focus-visible')) return;
                    spread();
                    setOn(i);
                  }}
                />
              </span>
            );
          })}
      </span>
      <span
        className="ml-2 grid overflow-hidden motion-reduce:!transition-none"
        style={{ width: nameWidth, transition: MOVE }}
        aria-hidden
      >
        {faces.map((p, i) => (
          <span
            key={p.id}
            ref={(el) => {
              names.current[i] = el;
            }}
            className={cx(
              'col-start-1 row-start-1 max-w-24 justify-self-start truncate font-medium transition duration-200',
              on === i ? 'opacity-100' : 'translate-y-1 opacity-0',
            )}
            data-testid={on === i ? 'via-name' : undefined}
          >
            {firstOf(p.name)}
          </span>
        ))}
      </span>
    </div>
  );
}
