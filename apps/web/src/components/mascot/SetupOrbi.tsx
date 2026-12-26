/**
 * Orbi during setup. It knows nothing about the steps or how they are laid out: it stands by whatever title is up,
 * goes to the field being filled in when there is room beside it, and on the way to the next step stops by the end of
 * the progress line, if the page has one. A redesign of setup needs no change here.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Body } from './Body';
import type { Mood } from './Face';
import { visible } from './find';
import { still } from './flight';
import { lastSeen, reduced, useMotion, viewNow } from './useMotion';
import './mascot.css';

const FIELD =
  'main :is(input:not([type="checkbox"],[type="radio"],[type="file"],[type="hidden"]),textarea,select)';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const title = () => [...document.querySelectorAll<HTMLElement>('main h1')].find(visible);

/** `step` is any value that changes with the step; `hello` is said once, where there is room. */
export default function SetupOrbi({ step, hello }: { step: number | string; hello?: string }) {
  const bot = useRef<HTMLSpanElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const float = useRef<HTMLDivElement>(null);
  const motion = useMotion({ bot, lines, float }, { guide: true, offWords: true });
  const [mood, setMood] = useState<Mood>('happy');
  const [said, setSaid] = useState<string>();
  const first = useRef(true);

  useLayoutEffect(() => {
    const v = viewNow();
    motion.setAwake(true);
    motion.from(lastSeen() ?? still({ x: v.x + v.w + 70, y: v.y + v.h * 0.55 }, 0.8));
  }, [motion]);

  // each step: by the end of the progress line, then to the new title
  useEffect(() => {
    void step;
    let live = true;
    const go = async () => {
      setMood('look');
      const line = document.querySelector<HTMLElement>('[role="progressbar"]');
      const now = Number(line?.getAttribute('aria-valuenow'));
      const most = Number(line?.getAttribute('aria-valuemax'));
      if (!first.current && line && most > 0 && !reduced()) {
        const r = line.getBoundingClientRect();
        const x = r.left + (r.width * now) / most;
        await motion.spot((_, v) => ({ x: Math.min(x, v.x + v.w - 50), y: r.bottom + 34 }), 0.8);
        if (!live) return;
        setMood('happy');
        await wait(260);
      }
      const wasFirst = first.current;
      first.current = false;
      let el = title();
      for (let i = 0; !el && i < 30 && live; i++) {
        await wait(100);
        el = title();
      }
      if (!live || !el) return;
      await motion.to(el, [{ selector: 'main h1' }]);
      if (!live) return;
      setMood('happy');
      if (wasFirst && hello && window.innerWidth >= 900) {
        setSaid(hello);
        setMood('talk');
        await wait(4200);
        if (live) setSaid(undefined);
      } else await wait(1400);
      if (live) setMood('idle');
    };
    void go();
    return () => {
      live = false;
      setSaid(undefined);
    };
  }, [step, hello, motion]);

  // beside the field being filled in, where that covers nothing; on a phone it stays by the title
  useEffect(() => {
    let later: ReturnType<typeof setTimeout> | undefined;
    const follow = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.matches?.(FIELD)) return;
      const r = el.getBoundingClientRect();
      if (window.innerWidth - r.right < 110) return;
      clearTimeout(later);
      later = setTimeout(() => {
        if (!el.isConnected || document.activeElement !== el) return;
        setMood('look');
        void motion.to(el).then(() => setMood('idle'));
      }, 140);
    };
    document.addEventListener('focusin', follow);
    return () => {
      clearTimeout(later);
      document.removeEventListener('focusin', follow);
    };
  }, [motion]);

  return (
    <div className="mascot-root" data-mascot data-testid="setup-orbi">
      <svg ref={lines} className="mascot-lines" aria-hidden />
      <div ref={float} aria-hidden>
        {said && (
          <div className="mascot-glass mascot-say">
            <span className="words">{said}</span>
          </div>
        )}
      </div>
      <Body ref={bot} mood={mood} id="setup-orbi-body" />
    </div>
  );
}
