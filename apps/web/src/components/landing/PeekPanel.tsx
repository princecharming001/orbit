import { ArrowRight, UserRound } from 'lucide-react';
import { CompanyLogo } from '../CompanyLogo';
import type { PeekView } from './peek';

/** What the count line says: how many, or that these are only near. */
function headline(v: PeekView): string {
  if (!v.total) return 'Nobody like that yet';
  if (!v.exact) return 'Closest matches';
  return `${v.total}${v.more ? '+' : ''} ${v.total === 1 ? 'person' : 'people'} within reach`;
}

/**
 * The answers under the hero's search box: a job, a company and how many ways in, on one flat sheet. It never says who
 * the person is or who knows them; pressing one is how a visitor finds out, by joining.
 */
export function PeekPanel({ view, onJoin }: { view: PeekView; onJoin: () => void }) {
  return (
    <div
      className="lp-peek absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-[28px] border border-black/[0.12] bg-white text-left shadow-[0_24px_60px_-20px_rgba(0,0,0,0.18)]"
      data-testid="lp-peek"
      // a press on the sheet keeps the box in focus, so the sheet stays
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="flex items-baseline justify-between gap-3 px-5 pt-4 pb-2 text-[13px] text-ink-3 sm:px-6">
        <p role="status" data-testid="lp-peek-count">
          {headline(view)}
        </p>
        {view.sample && <p>Sample network</p>}
      </div>
      {view.people.length > 0 && (
        <ul>
          {view.people.map((p, i) => (
            <li key={`${p.title}|${p.company}|${i}`} className="border-line border-t first:border-t-0">
              <button
                type="button"
                onClick={onJoin}
                className="flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-canvas-2 focus-visible:bg-canvas-2 focus-visible:outline-none sm:px-6"
                data-testid="lp-peek-row"
              >
                <CompanyLogo
                  name={p.company}
                  domain={p.domain ?? undefined}
                  size={32}
                  decorative
                  className="shrink-0 rounded-[9px]"
                />
                <span className="min-w-0 flex-1 tracking-[-0.015em]">
                  <span className="block truncate text-[15px] font-medium text-ink">{p.title}</span>
                  <span className="block truncate text-[13px] text-ink-3">{p.company}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-[13px] text-ink-2">
                  {/* someone who can introduce you, kept faceless */}
                  <span className="hidden sm:flex" aria-hidden>
                    {Array.from({ length: Math.min(3, p.ways) }, (_, k) => (
                      <span
                        key={k}
                        className="-ml-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-[#eceae7] text-[#9a9590] first:ml-0"
                      >
                        <UserRound size={12} strokeWidth={2.2} />
                      </span>
                    ))}
                  </span>
                  <span className="tabular-nums">
                    {p.ways} {p.ways === 1 ? 'way' : 'ways'} in
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={onJoin}
        className="flex w-full items-center justify-between gap-3 border-line border-t px-5 py-3.5 text-left text-[14px] font-medium tracking-[-0.015em] text-ink transition-colors hover:bg-canvas-2 focus-visible:bg-canvas-2 focus-visible:outline-none sm:px-6"
        data-testid="lp-peek-join"
      >
        {view.total ? 'See who can introduce you' : 'Search your own network'}
        <ArrowRight size={17} strokeWidth={1.9} aria-hidden />
      </button>
    </div>
  );
}
