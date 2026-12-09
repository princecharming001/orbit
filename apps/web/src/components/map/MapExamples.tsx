import type { Person } from '@orbit/core';
import { ArrowRight, Building2, GraduationCap, UserSearch, Users } from 'lucide-react';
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

/** "University of California, Berkeley" is "Berkeley" in a search a person would type. */
export function shortSchool(school: string): string {
  const after = school.includes(',') ? school.split(',').at(-1)!.trim() : '';
  return after.length >= 3 ? after : school.replace(/^the\s+/i, '').trim();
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
    out.push({
      text: school ? `${shortSchool(school)} alumni at ${last}` : `Recruiters at ${last}`,
      icon: 'school',
    });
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
  const row =
    'group flex w-full items-center gap-3 border-t border-line py-2.5 text-left text-[14px] text-ink-2 transition-colors hover:text-ink pointer-coarse:min-h-11';
  return (
    <section className={cx('', className)} aria-label="Try the map" data-testid="map-examples">
      <p className="text-[13px] text-ink-3">
        Try a search, or name someone you know and see who can introduce you.
      </p>
      <div className="mt-2.5">
        {queries.map((q) => {
          const Icon = ICON[q.icon];
          return (
            <button
              key={q.text}
              type="button"
              onClick={() => onTry(q.text)}
              className={row}
              data-testid="map-example"
            >
              <Icon size={15} className="shrink-0 text-ink-3 group-hover:text-ink-2" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{q.text}</span>
              <ArrowRight
                size={14}
                className="shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100"
                aria-hidden
              />
            </button>
          );
        })}
        <button
          type="button"
          onClick={onName}
          className={cx(row, 'border-b font-medium text-ink')}
          data-testid="map-example-name"
        >
          <UserSearch size={15} className="shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">Someone you know</span>
          <ArrowRight size={14} className="shrink-0 text-ink-3" aria-hidden />
        </button>
      </div>
    </section>
  );
}
