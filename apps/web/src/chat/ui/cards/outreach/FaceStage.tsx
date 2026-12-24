/**
 * Faces that glide to where they go. When people change groups (a group added, a split, a move, Undo) each photo
 * travels from the row it was in to the row it is in now, one shortly after another, and the ones that stay close
 * ranks. Someone whose photo is not on show in the new row flies in and settles under the others, so every person who
 * moved is seen moving.
 *
 * It measures right before React changes the page and right after (a class, because only getSnapshotBeforeUpdate runs
 * at that moment), then plays the difference with the browser's own animations: nothing here holds layout, and a
 * change made halfway starts from where the photos are. With reduced motion everything is simply in its place.
 *
 * Marks it reads: `data-face="<person>"` on a photo (`data-list` too when it is a row of an open group),
 * `data-stack="<group>"` around a group's photos, `data-member="<person>"` on a row of an open group.
 */
import { Component, createRef, type ReactNode } from 'react';
import { Avatar } from '../../../../ui';

const GLIDE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const GLIDE_MS = 620;
/** Between one photo leaving and the next. */
const STEP_MS = 45;
/** At most this many wait their turn; the rest leave with the last. */
const STEPS_MAX = 9;
/** At most this many are drawn flying when they are not on show at either end. */
const GHOSTS_MAX = 8;
const GHOST_SIZE = 24;

interface Box {
  x: number;
  y: number;
  size: number;
}
interface Snapshot {
  faces: Map<string, Box>;
  listed: Map<string, Box>;
  stacks: Map<string, Box>;
  members: Map<string, number>;
  height: number;
}
interface Ghost {
  id: string;
  name: string;
  src?: string;
  from: Box;
  to: Box;
  delay: number;
}

export interface Face {
  id: string;
  name: string;
  src?: string;
}

interface Props {
  /** person id → group id, as the page shows it now */
  where: Readonly<Record<string, string>>;
  faces: ReadonlyMap<string, Face>;
  children: ReactNode;
  className?: string;
}

const still = () =>
  typeof window === 'undefined' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Where the next photo of a row would sit: after the ones on show. */
function endOf(stack: HTMLElement): Box {
  const last = [...stack.querySelectorAll<HTMLElement>('[data-face]')].at(-1);
  const r = (last ?? stack).getBoundingClientRect();
  return { x: r.left, y: last ? r.top : r.top + (r.height - GHOST_SIZE) / 2, size: GHOST_SIZE };
}

function measure(root: HTMLElement): Snapshot {
  const out: Snapshot = {
    faces: new Map(),
    listed: new Map(),
    stacks: new Map(),
    members: new Map(),
    height: root.getBoundingClientRect().height,
  };
  for (const el of root.querySelectorAll<HTMLElement>('[data-face]')) {
    const r = el.getBoundingClientRect();
    (el.dataset.list === undefined ? out.faces : out.listed).set(el.dataset.face!, {
      x: r.left,
      y: r.top,
      size: r.width,
    });
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-stack]'))
    out.stacks.set(el.dataset.stack!, endOf(el));
  for (const el of root.querySelectorAll<HTMLElement>('[data-member]'))
    out.members.set(el.dataset.member!, el.getBoundingClientRect().top);
  return out;
}

/** One photo from `from` to where it now sits: it lifts a little, bows to the side on the way, and settles. */
function glide(el: HTMLElement, from: Box, to: Box, delay: number, leave = false) {
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return undefined;
  const far = Math.min(1, Math.abs(dy) / 160);
  // an earlier glide of the same photo is over: this one starts from where it was measured
  for (const a of el.getAnimations?.() ?? []) a.cancel();
  const time = { duration: GLIDE_MS + far * 160, delay, fill: 'backwards' as const };
  const start = from.size / (to.size || from.size);
  el.style.zIndex = '20';
  const main = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
    ...time,
    easing: GLIDE,
  });
  // to the left, over the card's own margin, so a photo never crosses a group's name
  el.animate(
    [
      { transform: 'translateX(0)' },
      { transform: `translateX(${-7 * far}px)` },
      { transform: 'translateX(0)' },
    ],
    { ...time, easing: 'ease-in-out' },
  );
  el.animate(
    [
      { scale: start },
      { scale: Math.max(1, start) + 0.14 * far, offset: 0.35 },
      { scale: 1, offset: 0.9 },
      { scale: 1 },
    ],
    { ...time, easing: 'ease-out' },
  );
  if (leave)
    el.animate([{ opacity: 1 }, { opacity: 1, offset: 0.72 }, { opacity: 0 }], {
      ...time,
      fill: 'both',
      easing: 'linear',
    });
  const rest = () => {
    el.style.zIndex = '';
  };
  main.onfinish = rest;
  main.oncancel = rest;
  return main;
}

function GhostFace({ g, root, onDone }: { g: Ghost; root: HTMLElement; onDone: (id: string) => void }) {
  const at = root.getBoundingClientRect();
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute z-20 flex rounded-full ring-2 ring-canvas"
      style={{ left: g.to.x - at.left, top: g.to.y - at.top }}
      ref={(el) => {
        if (!el || el.dataset.flying) return;
        el.dataset.flying = 'true';
        const a = glide(el, g.from, g.to, g.delay, true);
        if (a) a.addEventListener('finish', () => onDone(g.id));
        else onDone(g.id);
      }}
    >
      <Avatar name={g.name} src={g.src} id={g.id} size={GHOST_SIZE} />
    </span>
  );
}

export class FaceStage extends Component<Props, { ghosts: Ghost[] }> {
  override state = { ghosts: [] as Ghost[] };
  private root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(prev: Props): Snapshot | null {
    const moved = Object.keys({ ...prev.where, ...this.props.where }).some(
      (id) => prev.where[id] !== this.props.where[id],
    );
    // no element.animate in a test's page: everything is simply in its place
    if (!moved || !this.root.current || typeof this.root.current.animate !== 'function' || still())
      return null;
    return measure(this.root.current);
  }

  override componentDidUpdate(prev: Props, _state: unknown, was: Snapshot | null) {
    const root = this.root.current;
    if (!was || !root) return;
    // a change made while the last one is still easing: its height is let go before the new one is read
    this.easing?.cancel();
    const now = measure(root);
    const { where, faces } = this.props;
    const movers = Object.keys(where).filter((id) => prev.where[id] && prev.where[id] !== where[id]);
    const turn = new Map(movers.map((id, i) => [id, Math.min(i, STEPS_MAX) * STEP_MS]));
    this.ease(root, was.height, now.height, Math.max(0, ...turn.values()));
    /** where someone was seen last: their row in the open group, their photo, or the end of their group's photos */
    const wasAt = (id: string) =>
      (turn.has(id) ? was.listed.get(id) : undefined) ??
      was.faces.get(id) ??
      (turn.has(id) ? was.stacks.get(prev.where[id]!) : undefined);

    const landed = new Set<string>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-face]:not([data-list])')) {
      const id = el.dataset.face!;
      const to = now.faces.get(id);
      if (!to) continue;
      landed.add(id);
      const from = wasAt(id);
      if (from) glide(el, from, to, turn.get(id) ?? 0);
      // someone who was behind the others: they come forward as the room opens
      else
        el.animate(
          [
            { opacity: 0, scale: 0.6 },
            { opacity: 1, scale: 1 },
          ],
          { duration: 260, delay: 160, easing: 'ease-out', fill: 'backwards' },
        );
    }
    // the rows of an open group close up behind whoever left
    for (const el of root.querySelectorAll<HTMLElement>('[data-member]')) {
      const from = was.members.get(el.dataset.member!);
      const to = now.members.get(el.dataset.member!);
      if (from !== undefined && to !== undefined && Math.abs(from - to) > 0.5)
        el.animate([{ translate: `0 ${from - to}px` }, { translate: '0 0' }], {
          duration: GLIDE_MS - 140,
          easing: GLIDE,
        });
    }
    const ghosts = movers
      .filter((id) => !landed.has(id))
      .slice(0, GHOSTS_MAX)
      .flatMap((id): Ghost[] => {
        const from = wasAt(id);
        const to = now.stacks.get(where[id]!);
        const face = faces.get(id);
        return from && to && face ? [{ ...face, from: { ...from }, to, delay: turn.get(id) ?? 0 }] : [];
      });
    if (ghosts.length || this.state.ghosts.length) this.setState({ ghosts });
  }

  /**
   * The rows open and close with the photos: growing, the room is there before a photo reaches it; shrinking, it closes
   * behind the last one, so no photo crosses what stands under the groups.
   */
  private easing?: Animation;
  private ease(root: HTMLElement, from: number, to: number, last: number) {
    if (Math.abs(from - to) < 1) return;
    const grows = to > from;
    this.easing = root.animate(
      [
        { height: `${from}px`, ...(grows ? { overflow: 'clip' } : {}) },
        { height: `${to}px`, ...(grows ? { overflow: 'clip' } : {}) },
      ],
      grows
        ? { duration: 380, easing: GLIDE }
        : { duration: 520, delay: 40 + last, easing: GLIDE, fill: 'backwards' },
    );
  }

  private done = (id: string) => this.setState((s) => ({ ghosts: s.ghosts.filter((g) => g.id !== id) }));

  override render() {
    return (
      <div ref={this.root} className={`relative ${this.props.className ?? ''}`}>
        {this.props.children}
        {this.root.current &&
          this.state.ghosts.map((g) => (
            <GhostFace key={g.id} g={g} root={this.root.current!} onDone={this.done} />
          ))}
      </div>
    );
  }
}
