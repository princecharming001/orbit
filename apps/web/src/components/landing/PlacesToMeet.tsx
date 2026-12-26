import { useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { FadeImg } from './FadeImg';
import { useBeat, usePlaying } from './motion';
import { PLACES_TO_MEET } from './placesToMeet';

/** Where each of the three portraits hangs beside the list. */
const HANGS = ['top-[24%] left-0 w-[42%]', 'top-0 right-0 w-[38%]', 'top-[52%] right-0 w-[38%]'];

/**
 * Companies as one big quiet list. One name at a time is lit, its logo slides in before it, and three of the sample
 * people there hang beside the list; it moves on by itself until the visitor points at a name. A name searches for people there.
 */
export function PlacesToMeet({ onPick }: { onPick: (name: string) => void }) {
  const [ref, on] = usePlaying<HTMLElement>();
  const [held, setHeld] = useState<number>();
  const turn = useBeat(on && held === undefined, PLACES_TO_MEET.length, 2200, 0);
  // letting go of a name leaves it lit until the list moves on
  const lit = held ?? turn;
  return (
    <section ref={ref} className="px-4 pt-24 lg:px-8 lg:pt-32" data-testid="lp-places">
      <h2 className="text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px]">
        Find people at
      </h2>
      <div className="mt-6 flex justify-between gap-8 lg:mt-8">
        <ul className="min-w-0 lg:flex lg:flex-col lg:gap-2" onPointerLeave={() => setHeld(undefined)}>
          {PLACES_TO_MEET.map((p, i) => (
            <li key={p.name}>
              <button
                type="button"
                onClick={() => onPick(p.name)}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setHeld(i)}
                onFocus={() => setHeld(i)}
                onBlur={() => setHeld(undefined)}
                data-lit={i === lit || undefined}
                className={cx(
                  'flex h-14 max-w-full items-center text-left text-[40px] leading-none font-bold tracking-[-0.045em] whitespace-nowrap transition-colors duration-200 sm:text-[56px] lg:h-[72px] lg:text-[72px]',
                  // a phone keeps every name black, as there is no pointer to light them with
                  i === lit ? 'text-ink' : 'text-ink lg:text-[#cfcdcb]',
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
          className="relative hidden w-[34%] max-w-[480px] shrink-0 lg:block"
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
    </section>
  );
}
