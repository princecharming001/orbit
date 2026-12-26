import { demoFace } from '../../engine/demoFaces';
import { FadeImg } from './FadeImg';
import { SideScroller } from './FeatureReel';
import { SUPERCONNECTORS } from './superconnectors';

/**
 * The people in a network who know the most others: one card each, with three of the people they can introduce. They
 * are the sample network's made-up people, and the page says so. A card's button searches for the people where they work.
 */
export function Superconnectors({ onPick }: { onPick: (company: string) => void }) {
  return (
    <section className="pt-24 lg:pt-32" data-testid="lp-superconnectors">
      <div className="flex items-end justify-between gap-6 px-4 lg:px-8">
        <div>
          <h2 className="max-w-[420px] text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px]">
            Meet the superconnectors
          </h2>
          <p className="mt-4 text-[16px] tracking-[-0.02em] text-ink-3">
            The people who can open the most doors. These are sample people.
          </p>
        </div>
      </div>
      <SideScroller className="mt-8" band="h-[104px] sm:h-[111px]" gap={24} testId="lp-superconnectors-row">
        {SUPERCONNECTORS.map((s) => {
          const first = s.name.split(' ')[0]!;
          return (
            <li
              key={s.name}
              className="group isolate w-[208px] shrink-0 overflow-hidden rounded-[16px] border border-black/[0.08] bg-white sm:w-[224px]"
              data-testid="lp-superconnector"
            >
              <div
                className="grid h-[104px] grid-cols-[1fr_2fr_1fr] gap-0.5 bg-white sm:h-[111px]"
                aria-hidden
              >
                {s.faces.map(([name, nth], k) => (
                  <span key={name} className="overflow-hidden bg-[#f1f0ee]">
                    <FadeImg
                      src={demoFace(name, nth)}
                      wait={k * 80}
                      loading="lazy"
                      className="h-full w-full object-cover group-hover:scale-110"
                    />
                  </span>
                ))}
              </div>
              <div className="flex flex-col items-center px-4 pb-4 text-center">
                {/* a layer of its own, or the photos above, which fade in and zoom, are painted over it */}
                <img
                  src={demoFace(first)}
                  alt=""
                  loading="lazy"
                  className="relative z-10 -mt-8 h-16 w-16 rounded-full border-4 border-white bg-[#f1f0ee] object-cover"
                />
                <p className="mt-2 w-full truncate text-[20px] leading-[23px] font-medium tracking-[-0.02em] text-ink">
                  {s.name}
                </p>
                <p className="mt-1 w-full truncate text-[14px] leading-[20px] tracking-[-0.02em] text-ink-3">
                  {s.at} · knows {s.knows} here
                </p>
                <button
                  type="button"
                  onClick={() => onPick(s.at)}
                  className="mt-4 inline-flex h-10 w-full items-center justify-center rounded-full bg-ink text-[14px] font-medium tracking-[-0.02em] text-white transition-colors hover:bg-[#2a2a2a]"
                >
                  See the way in
                </button>
              </div>
            </li>
          );
        })}
      </SideScroller>
    </section>
  );
}
