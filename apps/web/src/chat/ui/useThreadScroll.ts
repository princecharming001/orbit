/**
 * Where the thread sits as it grows (CH-14, CH-29).
 *
 * Sending a message puts that question near the top of the window and leaves it there while the answer fills in
 * under it, so the answer is read from its first line. The thread used to follow its newest line instead: a tall card
 * ended with its header and the question above the fold and the student looking at "Next steps". An answer short
 * enough to fit still ends at the bottom. Sending again lands on the new question from wherever the student had
 * scrolled to (it used to stay put, with only a small pill to say there was more). Scrolling by hand takes over:
 * up leaves the thread alone and offers "Latest", down to the end follows the end again.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** A little air above the question, so it does not sit against the top edge. */
export const ASK_GAP = 8;
/** Closer to the end than this counts as at the end. */
export const END_SLACK = 80;

/**
 * The scrollTop that shows the question at the top, or the end when the thread is shorter than that. `askTop` is the
 * question's distance from the top of the scrolled content; `end` is the largest scrollTop there is.
 */
export function scrollTarget(end: number, askTop: number | undefined): number {
  if (askTop === undefined) return Math.max(0, end);
  return Math.max(0, Math.min(end, askTop - ASK_GAP));
}

/** The newest thing the student said: the question the thread lands on. */
export function lastAsk(turns: readonly { id: string; role: string }[]): string | undefined {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i]!.role === 'user') return turns[i]!.id;
  return undefined;
}

export function useThreadScroll(turns: unknown, running: boolean, askId: string | undefined) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const observer = useRef<ResizeObserver | undefined>(undefined);
  /** following the thread (the end, or the question while it is anchored) as it grows */
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  /** more thread below the window than the student can see, and a reason to say so */
  const [more, setMore] = useState(false);
  /** the question the thread is held on, from the moment a run starts until the student scrolls */
  const anchor = useRef<string | undefined>(undefined);
  /** the scrollTop this hook just set and whose scroll event is still to come, so it is not taken for the student's */
  const ours = useRef<number | undefined>(undefined);
  const lastTop = useRef(0);
  const mounted = useRef<HTMLElement | null>(null);
  const runningRef = useRef(running);
  runningRef.current = running;

  /** Moves the thread. A move that changes nothing makes no scroll event, so nothing is waited for. */
  const setTop = useCallback((el: HTMLElement, to: number) => {
    const before = el.scrollTop;
    el.scrollTop = to;
    if (el.scrollTop !== before) ours.current = el.scrollTop;
    lastTop.current = el.scrollTop;
  }, []);

  const measure = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    setMore(gap > END_SLACK && (!pinnedRef.current || runningRef.current));
  }, []);

  /** The student scrolled: up leaves the thread alone, the end follows the end, and a held question is let go. */
  const takeOver = useCallback(
    (el: HTMLElement) => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < END_SLACK;
      // content that grows under a pinned thread (a card's live data landing) is not the student scrolling away:
      // only a move up unpins it
      const movedUp = el.scrollTop < lastTop.current - 4;
      lastTop.current = el.scrollTop;
      let next: boolean;
      if (anchor.current) {
        // the student took over from the question: at the end they follow the end, anywhere else they are reading
        anchor.current = undefined;
        next = atBottom;
      } else {
        next = atBottom || (pinnedRef.current && !movedUp);
      }
      pinnedRef.current = next;
      setPinned(next);
      if (next && !atBottom) setTop(el, el.scrollHeight);
      measure();
    },
    [measure, setTop],
  );

  /**
   * A scroll event comes a frame after the scroll. When the thread moves in between (an answer landing), the student's
   * scroll is already in `scrollTop` and its event is not here yet: it is taken as theirs now, before the thread
   * puts itself back where it was.
   */
  const catchUp = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const mine = ours.current;
    if (mine !== undefined && Math.abs(el.scrollTop - mine) < 2) return;
    if (Math.abs(el.scrollTop - lastTop.current) < 2) return;
    // the thread got shorter and the browser pulled the window up with it: nobody scrolled
    if (lastTop.current > el.scrollHeight - el.clientHeight) {
      lastTop.current = el.scrollTop;
      return;
    }
    takeOver(el);
  }, [takeOver]);

  const place = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    catchUp();
    if (pinnedRef.current) {
      const ask = anchor.current
        ? [...el.querySelectorAll<HTMLElement>('[data-turn-id]')].find(
            (n) => n.dataset.turnId === anchor.current,
          )
        : undefined;
      const askTop = ask
        ? ask.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
        : undefined;
      setTop(el, scrollTarget(el.scrollHeight - el.clientHeight, askTop));
    }
    measure();
  }, [measure, setTop]);

  // the scroller mounts with the first turn; cards keep growing after their events (an editor sizing itself, a live
  // query landing), so the column's size is watched, not only the turns
  const scrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      observer.current?.disconnect();
      elRef.current = el;
      // a scroller that is not the last one starts from where it is, not from where the other one was left
      if (el && el !== mounted.current) lastTop.current = el.scrollTop;
      if (el) mounted.current = el;
      if (!el || typeof ResizeObserver === 'undefined') return;
      observer.current = new ResizeObserver(place);
      if (el.firstElementChild) observer.current.observe(el.firstElementChild);
    },
    [place],
  );

  const onScroll = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    // the scroll this hook made itself (once: the student coming back to the same place later is the student)
    const mine = ours.current;
    ours.current = undefined;
    if (mine !== undefined && Math.abs(el.scrollTop - mine) < 2) {
      lastTop.current = el.scrollTop;
      measure();
      return;
    }
    takeOver(el);
  }, [measure, takeOver]);

  const wasRunning = useRef(false);
  // a layout effect: the question is in place before the first paint of the new turn, not a frame after
  useLayoutEffect(() => {
    // a scroll just made is the student's, before this run's question is held
    catchUp();
    // this run's question: held at the top, from wherever the student was
    if (running && !wasRunning.current && askId) {
      anchor.current = askId;
      pinnedRef.current = true;
      setPinned(true);
    } else if (!running && anchor.current && askId !== anchor.current) {
      // another chat was opened
      anchor.current = undefined;
    }
    wasRunning.current = running;
    // `turns` is what moves the thread; it is read through the DOM
    void turns;
    place();
  }, [turns, running, askId, place, catchUp]);

  useEffect(
    () => () => {
      observer.current?.disconnect();
    },
    [],
  );

  const jump = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    anchor.current = undefined;
    pinnedRef.current = true;
    setPinned(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, []);

  return { scrollRef, onScroll, pinned, more, jump };
}
