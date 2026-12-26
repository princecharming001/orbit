import { type RefObject, useEffect, useRef, useState } from 'react';

/** Whether the student asked their device for less motion: moving parts then start still. */
export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

/** True while the element is on screen and motion is welcome, so nothing plays (or costs anything) out of sight. */
export function usePlaying<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) return;
    const io = new IntersectionObserver(([e]) => setOn(!!e?.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, on];
}

/** A looping counter, 0 to `steps - 1`, one step every `ms` while playing. Stopped, it rests on `rest`: a whole picture. */
export function useBeat(on: boolean, steps: number, ms: number, rest: number): number {
  const [i, setI] = useState(rest);
  useEffect(() => {
    if (!on) return setI(rest);
    setI(0);
    const t = setInterval(() => setI((v) => (v + 1) % steps), ms);
    return () => clearInterval(t);
  }, [on, steps, ms, rest]);
  return i;
}
