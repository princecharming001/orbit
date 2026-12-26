import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { FadeImg } from './FadeImg';
import { SideScroller } from './FeatureReel';
import { SUPERCONNECTORS } from './superconnectorsData';

/**
 * The people in a network who know the most others: one card each, with where they work
 * across the top. They are the sample network's made-up people, and the page says so. Following one starts with an account.
 */
export function Superconnectors({ onFollow }: { onFollow: () => void }) {
  return (
    <section className="pt-24 lg:pt-32" data-testid="lp-superconnectors">
      <div className="flex items-end justify-between gap-6 px-4 sm:pl-[10vw]">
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
          const cover = `${import.meta.env.BASE_URL}covers/${s.at.toLowerCase()}`;
          return (
            <li
              key={s.name}
              className="group isolate w-[224px] shrink-0 grow overflow-hidden rounded-[16px] border border-black/[0.08] bg-white"
              data-testid="lp-superconnector"
            >
              <div
                className="grid h-[104px] grid-cols-[1fr_1.5fr_1fr] gap-0.5 bg-white sm:h-[111px]"
                aria-hidden
              >
                <Photo src={`${cover}-1.webp`} />
                <span className={cx('flex flex-col items-center gap-1.5 overflow-hidden pt-3.5', s.plate)}>
                  <img
                    src={`${import.meta.env.BASE_URL}logos/${s.at.toLowerCase()}.png`}
                    alt=""
                    loading="lazy"
                    className="h-6 w-6 rounded-[6px] bg-white object-contain"
                  />
                  <span className="text-[16px] leading-[18px] font-semibold tracking-[-0.03em]">{s.at}</span>
                </span>
                <Photo src={`${cover}-2.webp`} wait={80} />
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
                  {s.at} · {s.connections}K connections
                </p>
                <button
                  type="button"
                  onClick={onFollow}
                  aria-label={`Follow ${s.name}`}
                  className="mt-4 inline-flex h-10 w-full items-center justify-center rounded-full bg-ink text-[14px] font-medium tracking-[-0.02em] text-white transition-colors hover:bg-[#2a2a2a]"
                >
                  Follow
                </button>
              </div>
            </li>
          );
        })}
      </SideScroller>
    </section>
  );
}

function Photo({ src, wait }: { src: string; wait?: number }) {
  return (
    <span className="overflow-hidden bg-[#f1f0ee]">
      <FadeImg
        src={src}
        wait={wait}
        loading="lazy"
        className="h-full w-full object-cover group-hover:scale-110"
      />
    </span>
  );
}
