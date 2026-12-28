/**
 * The screenshots being added to a message, or to a "/fb": picked, pasted, or dropped. While `on`, the whole page
 * takes a drop, so there is nothing to aim at; otherwise only what is dropped on `zone` counts (Orbi, where a picture
 * can only be feedback).
 */

import type { FeedbackShot } from '@orbit/core';
import { type ClipboardEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { FOR_CHAT, isPicture, MAX_SHOTS, prepareShot, type Sent } from '../../engine/feedbackShots';

export interface Tile {
  id: number;
  url: string;
  /** taken out already; still on screen while it shrinks away */
  gone?: boolean;
}
interface Held extends Tile {
  file: File;
  ready: Promise<FeedbackShot | undefined>;
}

let made = 0;
/** as long as the shrinking takes (shots.css) */
const GONE_MS = 170;
const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

export interface Shots {
  tiles: Tile[];
  /** how many are going with the note */
  count: number;
  /** a file is over the page and would be taken */
  over: boolean;
  add(files: Iterable<File>): void;
  remove(id: number): void;
  clear(): void;
  /** all of them, on their way out: the strip is empty after this. undefined when there are none. */
  take(to: 'feedback' | 'chat'): Sent | undefined;
  onPaste(e: ClipboardEvent): void;
}

export function useShots(opts: {
  on: boolean;
  zone?: RefObject<HTMLElement | null>;
  /** each message being written keeps its own */
  of?: string;
  /** the first picture came in some other way than after "/fb" */
  onStart?: () => void;
  /** what is being written cannot take pictures: why, said instead of adding one */
  refuse?: string;
  /** some were added: writing goes on */
  onAdded?: () => void;
  /** why one was not added */
  onProblem: (why: string) => void;
}): Shots {
  const [tiles, setTiles] = useState<Held[]>([]);
  const [over, setOver] = useState(false);
  const held = useRef<Held[]>([]);
  const o = useRef(opts);
  o.current = opts;
  const put = useCallback((next: Held[]) => {
    held.current = next;
    setTiles(next);
  }, []);
  const remove = useCallback(
    (id: number) => {
      const gone = held.current.find((t) => t.id === id);
      if (!gone) return;
      // out of the note at once, whatever the eye still sees
      held.current = held.current.filter((t) => t.id !== id);
      setTiles((was) => was.map((t) => (t.id === id ? { ...t, gone: true } : t)));
      setTimeout(() => {
        URL.revokeObjectURL(gone.url);
        setTiles((was) => was.filter((t) => t.id !== id));
      }, GONE_MS);
    },
    [put],
  );
  const clear = useCallback(() => {
    for (const t of held.current) URL.revokeObjectURL(t.url);
    put([]);
  }, [put]);
  const add = useCallback(
    (files: Iterable<File>) => {
      const all = [...files];
      if (!all.length) return;
      if (o.current.refuse) return o.current.onProblem(o.current.refuse);
      const pictures = all.filter(isPicture);
      const room = MAX_SHOTS - held.current.length;
      if (!pictures.length) return o.current.onProblem('I can only take pictures here.');
      if (pictures.length > room) o.current.onProblem(`${MAX_SHOTS} is the most I can take at once.`);
      if (room <= 0) return;
      if (!o.current.on) o.current.onStart?.();
      const next = pictures.slice(0, room).map((f): Held => {
        const id = ++made;
        const ready = prepareShot(f).then((s) => {
          if (!s && held.current.some((t) => t.id === id)) {
            remove(id);
            o.current.onProblem("I can't open that one. A PNG or JPG works.");
          }
          return s;
        });
        return { id, file: f, url: URL.createObjectURL(f), ready };
      });
      put([...held.current, ...next]);
      o.current.onAdded?.();
    },
    [put, remove],
  );
  const take = useCallback(
    (to: 'feedback' | 'chat'): Sent | undefined => {
      const going = held.current;
      if (!going.length) return undefined;
      // their addresses stay good: the bubble that shows them in the talk still uses them
      put([]);
      return {
        urls: going.map((t) => t.url),
        shots: Promise.all(going.map((t) => (to === 'chat' ? prepareShot(t.file, FOR_CHAT) : t.ready))).then(
          (all) => all.filter((s) => s !== undefined),
        ),
      };
    },
    [put],
  );

  const kept = useRef(new Map<string, Held[]>());
  const of = useRef(opts.of);
  useEffect(() => {
    if (of.current === opts.of) return;
    kept.current.set(of.current ?? '', held.current);
    of.current = opts.of;
    put(kept.current.get(opts.of ?? '') ?? []);
    kept.current.delete(opts.of ?? '');
  }, [opts.of, put]);

  const listens = opts.on || !!opts.zone;
  useEffect(() => {
    if (!listens) return;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const off = () => {
      clearTimeout(quiet);
      setOver(false);
    };
    const mine = (e: DragEvent) =>
      hasFiles(e) &&
      !e.defaultPrevented &&
      (o.current.on || !!o.current.zone?.current?.contains(e.target as Node | null));
    const drag = (e: DragEvent) => {
      if (!mine(e)) return off();
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setOver(!o.current.refuse);
      // a drag that is given up says nothing when it leaves by the edge of the window: it only stops
      clearTimeout(quiet);
      quiet = setTimeout(off, 700);
    };
    const drop = (e: DragEvent) => {
      off();
      if (!mine(e)) return;
      e.preventDefault();
      add([...(e.dataTransfer?.files ?? [])]);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && off();
    // Orbi, open over the chat, is asked before the chat's own box
    const first = !!o.current.zone;
    window.addEventListener('dragover', drag, first);
    window.addEventListener('drop', drop, first);
    window.addEventListener('dragleave', leave);
    return () => {
      off();
      window.removeEventListener('dragover', drag, first);
      window.removeEventListener('drop', drop, first);
      window.removeEventListener('dragleave', leave);
    };
  }, [listens, add]);

  const onPaste = useCallback(
    (e: ClipboardEvent) => {
      const files = [...e.clipboardData.files].filter(isPicture);
      if (!files.length) return;
      // cells or a paragraph copied from an office app come with a picture of themselves: the words are what was meant
      if (e.clipboardData.getData('text/plain').trim()) return;
      if (!o.current.on && !o.current.zone) return;
      e.preventDefault();
      add(files);
    },
    [add],
  );
  const count = tiles.filter((t) => !t.gone).length;
  return { tiles, count, over, add, remove, clear, take, onPaste };
}
