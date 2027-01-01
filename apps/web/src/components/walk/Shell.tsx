/** What is round the notes: the hello and the goodbye on glass, Orbi, and the way out. */
import '@fontsource-variable/shantell-sans';
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { inWalkFrame, orbiStays, tellPage } from '../../walkFrame';
import { Body } from '../mascot/Body';
import { setGuiding } from '../mascot/guiding';
import { useMotion } from '../mascot/useMotion';
import { onStartTour } from '../tour/startTour';
import { setWalking } from './walking';
import './walk.css';

type Phase = 'hello' | 'on' | 'end' | 'away';
export interface Inside {
  /** where Orbi stands while the notes are up */
  orbi: RefObject<HTMLSpanElement | null>;
  end: () => void;
  stop: () => void;
}
/** The hand the notes are written in. */
export const writing = () => document.fonts.load('500 17px "Shantell Sans Variable"', 'a');

export function Shell({ children }: { children: (p: Inside) => ReactNode }) {
  const nav = useNavigate();
  const [phase, setPhase] = useState<Phase>('hello');
  const bot = useRef<HTMLSpanElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const none = useRef<HTMLDivElement>(null);
  const mid = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const motion = useMotion({ bot, lines, float: none }, { guide: true });
  const gone = phase === 'away';
  const big = phase !== 'on';

  // put away on the server that shows only this, the made-up student stays to look around in
  useEffect(() => {
    if (gone) return onStartTour(() => nav('/walkthrough'));
    setGuiding(true);
    setWalking(true);
    return () => {
      setGuiding(false);
      setWalking(false);
    };
  }, [gone, nav]);
  // up and drawn: the page it lies over can show it. The hand is fetched while the hello is read
  useEffect(() => {
    void writing().catch(() => undefined);
    const t = setTimeout(() => tellPage('ready'), 60);
    return () => clearTimeout(t);
  }, []);
  // before and after there is nothing to use on the made-up student's page
  useEffect(() => {
    if (!inWalkFrame || !big) return;
    const page = document.getElementById('root');
    page?.toggleAttribute('inert', true);
    return () => void page?.toggleAttribute('inert', false);
  }, [big]);
  useEffect(() => {
    if (gone) return;
    let frame = 0;
    // it glides to where it stands next: the hello, the strip, the goodbye
    let at: { x: number; y: number; s: number } | undefined;
    let was = performance.now();
    const tick = (t: number) => {
      frame = requestAnimationFrame(tick);
      const r = (big ? mid : bar).current?.getBoundingClientRect();
      if (!r) return;
      const to = { x: r.left + r.width / 2, y: r.top + r.height / 2, s: big ? 1.5 : 0.62 };
      const k = at ? 1 - Math.exp(-(t - was) / 110) : 1;
      was = t;
      at = at
        ? { x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k, s: at.s + (to.s - at.s) * k }
        : to;
      motion.carry(at, at.s);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [big, gone, motion]);

  const end = useCallback(() => {
    nav('/');
    setPhase('end');
  }, [nav]);
  const stop = useCallback(() => {
    if (inWalkFrame) return tellPage('skipped');
    setPhase('away');
  }, []);
  const hello = phase === 'hello';
  const go = useCallback(() => {
    if (hello) return setPhase('on');
    if (inWalkFrame) return tellPage('done');
    setPhase('away');
  }, [hello]);
  useEffect(() => {
    if (!big || gone) return;
    const onKey = (e: KeyboardEvent) => {
      const own = (e.target as HTMLElement | null)?.closest?.('.walk button');
      if (e.key === 'Escape') (hello ? stop : go)();
      else if (e.key === 'Enter' && !own) go();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [big, gone, hello, stop, go]);

  if (gone) return null;
  return createPortal(
    <div className="walk" data-mascot data-testid="walk" data-phase={phase}>
      {/* nothing on the page is pressed by accident while it is shown */}
      <div className="walk-block" onMouseDown={(e) => e.preventDefault()} aria-hidden />
      {big ? (
        <>
          <div className="walk-back" aria-hidden />
          <div className="walk-mid mascot-glass" data-testid={`walk-${phase}`}>
            <span ref={mid} className="walk-perch" aria-hidden />
            <h2>{hello ? 'Hi, I’m Orbi' : 'That’s Orbit'}</h2>
            <p>
              {hello
                ? 'I wrote a few notes on Orbit for you. The people are made up and nothing gets sent.'
                : !inWalkFrame || orbiStays
                  ? 'I’ll be asleep in the corner. Tap me to ask something, or to have me do it for you.'
                  : 'Now try it with your own people.'}
            </p>
            <div className="walk-acts">
              <button
                type="button"
                className="walk-next"
                data-testid={hello ? 'walk-start' : 'walk-leave'}
                onClick={go}
              >
                {hello ? 'Start' : inWalkFrame ? 'Go to my Orbit' : 'Look around'}
              </button>
              <button
                type="button"
                className="walk-quiet"
                data-testid={hello ? 'walk-later' : 'walk-again'}
                onClick={() => (hello ? stop() : nav('/walkthrough'))}
              >
                {hello ? 'Not now' : 'Play it again'}
              </button>
            </div>
          </div>
        </>
      ) : (
        children({ orbi: bar, end, stop })
      )}
      <div className="mascot-root" data-guide data-up="true">
        <svg ref={lines} className="mascot-lines" aria-hidden />
        <div ref={none} />
        <Body ref={bot} mood={phase === 'end' ? 'happy' : 'idle'} id="walk-orbi" />
      </div>
    </div>,
    document.body,
  );
}
