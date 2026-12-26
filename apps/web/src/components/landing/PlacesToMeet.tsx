import { useEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';
import { middleOf, PLACES_TO_MEET, placeAt } from './placesToMeet';

/** Where each of the three portraits hangs beside the list. */
const HANGS = ['top-[24%] left-0 w-[46%]', 'top-0 right-0 w-[44%]', 'top-[52%] right-0 w-[44%]'];

/**
 * Companies as one big quiet list. The list stays put while the page scrolls past it, and the scroll goes through the
 * names one by one: the lit one gets its logo, and three of the sample people there hang beside the list. Pointing at a
 * name lights it until the next scroll, and pressing it scrolls the page to that name's turn.
 */
export function PlacesToMeet() {
  const ref = useRef<HTMLElement>(null);
  const [turn, setTurn] = useState(0);
  const [held, setHeld] = useState<number>();
  // the pressed name stays lit while the page scrolls to it, so the names in between do not flash past
  const [going, setGoing] = useState<number>();
  useEffect(() => {
    const read = () => {
      const el = ref.current;
      if (!el) return;
      const { top, height } = el.getBoundingClientRect();
      const now = placeAt(-top, height - window.innerHeight);
      setTurn(now);
      setGoing((to) => (to === now ? undefined : to));
    };
    const scrolled = () => {
      setHeld(undefined);
      read();
    };
    // the visitor scrolling somewhere else on the way there takes over
    const letGo = () => setGoing(undefined);
    read();
    window.addEventListener('scroll', scrolled, { passive: true });
    for (const by of ['wheel', 'touchstart', 'keydown'])
      window.addEventListener(by, letGo, { passive: true });
    window.addEventListener('resize', read);
    return () => {
      window.removeEventListener('scroll', scrolled);
      for (const by of ['wheel', 'touchstart', 'keydown']) window.removeEventListener(by, letGo);
      window.removeEventListener('resize', read);
    };
  }, []);
  const goTo = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const { top, height } = el.getBoundingClientRect();
    if (i !== turn) setGoing(i);
    window.scrollTo({
      top: window.scrollY + top + middleOf(i, height - window.innerHeight),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };
  const lit = going ?? held ?? turn;
  return (
    <section
      ref={ref}
      className="h-[calc(100svh+7*40svh)] lg:h-[calc(100svh+7*55svh)]"
      data-testid="lp-places"
    >
      <div className="sticky top-0 mx-auto flex h-svh max-w-[1120px] lg:max-w-[min(1120px,128svh)] flex-col justify-center px-4 pt-[68px] lg:px-8 lg:pt-[120px]">
        <h2 className="text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px]">
          Find people at
        </h2>
        <div className="mt-6 flex justify-between gap-8 lg:mt-8">
          <ul
            className="min-w-0 lg:flex lg:flex-col lg:gap-[clamp(2px,0.9svh,8px)]"
            onPointerLeave={() => setHeld(undefined)}
          >
            {PLACES_TO_MEET.map((p, i) => (
              <li key={p.name}>
                <button
                  type="button"
                  onClick={() => goTo(i)}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && setHeld(i)}
                  onFocus={() => setHeld(i)}
                  onBlur={() => setHeld(undefined)}
                  data-lit={i === lit || undefined}
                  className={cx(
                    'flex h-[clamp(40px,8svh,72px)] max-w-full items-center text-left text-[min(40px,6svh)] leading-none font-bold tracking-[-0.045em] whitespace-nowrap transition-colors duration-200 sm:text-[clamp(32px,8svh,56px)] lg:text-[clamp(36px,8svh,72px)]',
                    i === lit ? 'text-ink' : 'text-[#cfcdcb]',
                  )}
                >
                  <span
                    className={cx(
                      'block shrink-0 overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                      i === lit ? 'w-[1.15em] opacity-100' : 'w-0 opacity-0',
                    )}
                    aria-hidden
                  >
                    <img
                      src={`${import.meta.env.BASE_URL}logos/${p.logo}.png`}
                      alt=""
                      loading="lazy"
                      className="h-[0.89em] w-[0.89em] rounded-[0.2em] border border-black/[0.06] bg-white object-contain"
                    />
                  </span>
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
          <div
            className="relative hidden w-[36%] max-w-[min(400px,44svh)] shrink-0 lg:block"
            data-testid="lp-places-people"
          >
            {PLACES_TO_MEET.map((p, i) =>
              p.people.map(([name, title, nth], k) => (
                <figure
                  key={name}
                  aria-hidden={i !== lit}
                  className={cx(
                    'absolute transition-opacity duration-300 motion-reduce:transition-none',
                    HANGS[k],
                    i === lit ? 'opacity-100' : 'opacity-0',
                  )}
                  style={{ transitionDelay: i === lit ? `${k * 80}ms` : undefined }}
                >
                  <div className="aspect-[4/5] overflow-hidden rounded-[12px] bg-canvas-2">
                    <FadeImg
                      src={demoFace(name.split(' ')[0], nth)}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <figcaption className="mt-2 truncate text-[14px] leading-[18px] tracking-[-0.02em] text-ink-3">
                    <span className="text-ink">{name}</span>
                    <br />
                    {title}
                  </figcaption>
                </figure>
              )),
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
