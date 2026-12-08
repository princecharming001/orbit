import type { Person } from '@orbit/core';
import { Building2, GraduationCap, Sparkles, UserSearch, Users } from 'lucide-react';
import { cx } from '../../ui';

/** Places that name no company: nobody asks "who do I know at Independent". */
const NOT_A_COMPANY =
  /^(independent|stealth|self[- ]?employed|freelanc|student|unemployed|retired|n\/?a|none|other)/i;

/** The companies the student knows the most people at, most first: the examples are about their own network. */
export function topCompanies(people: readonly Person[], limit = 3): string[] {
  const count = new Map<string, { label: string; n: number }>();
  for (const p of people) {
    const raw = p.currentOrganizationRaw?.trim();
    if (!raw || raw.length < 2 || NOT_A_COMPANY.test(raw)) continue;
    const key = raw.toLowerCase();
    const row = count.get(key);
    if (row) row.n++;
    else count.set(key, { label: raw, n: 1 });
  }
  return [...count.values()]
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((r) => r.label);
}

/** The searches offered, each said the way a person would type it, from the student's own companies and school. */
export function exampleQueries(
  companies: readonly string[],
  school?: string,
): { text: string; icon: 'company' | 'role' | 'school' }[] {
  const [a, b, c] = companies;
  const out: { text: string; icon: 'company' | 'role' | 'school' }[] = [];
  if (a) out.push({ text: `People at ${a}`, icon: 'company' });
  if (b) out.push({ text: `Engineers at ${b}`, icon: 'role' });
  const last = c ?? b ?? a;
  if (last)
    out.push({ text: school ? `${school} alumni at ${last}` : `Recruiters at ${last}`, icon: 'school' });
  return out;
}

const ICON = { company: Building2, role: Users, school: GraduationCap } as const;

/**
 * Under the empty Map search: a way to see how it works without knowing what to type. Searches from the student's own
 * network to tap, and one prompt to type someone they know and watch the warm path to them appear.
 */
export function MapExamples({
  queries,
  onTry,
  onName,
  className,
}: {
  queries: { text: string; icon: 'company' | 'role' | 'school' }[];
  onTry: (q: string) => void;
  /** the "someone you know" prompt: the search box takes focus */
  onName: () => void;
  className?: string;
}) {
  return (
    <section
      className={cx('rounded-[16px] border border-line bg-canvas-2/60 p-3.5', className)}
      aria-label="Try the map"
      data-testid="map-examples"
    >
      <p className="label-mono flex items-center gap-1.5">
        <Sparkles size={12} aria-hidden /> Try it
      </p>
      <p className="mt-1.5 text-[13.5px] leading-[1.5] text-ink-2">
        Tap a search to see it work, or type someone you know and Orbit shows who can introduce you.
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {queries.map((q) => {
          const Icon = ICON[q.icon];
          return (
            <button
              key={q.text}
              type="button"
              onClick={() => onTry(q.text)}
              className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-line bg-canvas px-3 text-[12.5px] text-ink-2 transition-colors hover:border-[#bdbab5] hover:text-ink pointer-coarse:h-11 pointer-coarse:text-[13px]"
              data-testid="map-example"
            >
              <Icon size={13} className="shrink-0 text-ink-3" aria-hidden />
              <span className="truncate">{q.text}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={onName}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-dashed border-[#bdbab5] px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-canvas pointer-coarse:h-11 pointer-coarse:text-[13px]"
          data-testid="map-example-name"
        >
          <UserSearch size={13} aria-hidden /> Someone you know
        </button>
      </div>
    </section>
  );
}
