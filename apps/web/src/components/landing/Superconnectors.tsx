import { demoFace } from '../../engine/demoFaces';
import { FadeImg } from './FadeImg';
import { SideScroller } from './FeatureReel';
import { SUPERCONNECTORS } from './superconnectors';

/**
 * The people in a network who know the most others: one card each, with three of the people they can introduce. They
 * are the sample network's made-up people, and the page says so. A card's button searches the map for them.
 */
export function Superconnectors({ onPick }: { onPick: (name: string) => void }) {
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
        <a
          href="#try-map"
          className="hidden h-12 shrink-0 items-center rounded-full border border-black/[0.06] bg-[#f1f0ee] px-6 text-[15px] font-medium tracking-[-0.02em] text-ink transition-colors hover:bg-[#e6e5e3] sm:inline-flex"
        >
          Open the sample map
        </a>
      </div>
      <SideScroller className="mt-8" band="h-[104px] sm:h-[111px]" gap={24} testId="lp-superconnectors-row">
        {SUPERCONNECTORS.map((s) => {
          const first = s.name.split(' ')[0]!;
          return (
            <li
              key={s.name}
              className="group w-[208px] shrink-0 overflow-hidden rounded-[16px] border border-black/[0.08] bg-white sm:w-[224px]"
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
                <img
                  src={demoFace(first)}
                  alt=""
                  loading="lazy"
                  className="-mt-8 h-16 w-16 rounded-full border-4 border-white bg-[#f1f0ee] object-cover"
                />
                <p className="mt-2 w-full truncate text-[20px] leading-[23px] font-medium tracking-[-0.02em] text-ink">
                  {s.name}
                </p>
                <p className="mt-1 w-full truncate text-[14px] leading-[20px] tracking-[-0.02em] text-ink-3">
                  {s.at} · knows {s.knows} here
                </p>
                <button
                  type="button"
                  onClick={() => onPick(s.name)}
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
