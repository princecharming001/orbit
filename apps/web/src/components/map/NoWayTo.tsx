/**
 * A person nobody the student knows can introduce them to yet, in the Map's one format: the person first, as a dashed
 * card with the way to start (ColdCard), then the people the student can reach at the same company, in the same cards a
 * company's ways in use. When LinkedIn could not be asked who knows them, one line says why under the cards.
 */
import type { Person, User } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MAP_MAX_HOPS, reachCompany, type WarmPool } from '../../engine/graph';
import { showMore, strongestWaysIn, type WayIn, waysList } from '../../engine/waysIn';
import { cx } from '../../ui';
import { type WayActs, WayCard } from './BestWaysIn';
import { ColdCard, degreeOf } from './ColdCard';
import { ColdWrite } from './ColdPeople';
import { QUIET, TAP } from './quiet';
import { MutualsNote, type useTargetMutuals } from './ReachMutuals';

/** The ways in to the other people at the target's company, strongest first. */
function useColleagues(userId: string, target: Person, pool: WarmPool): { list: WayIn[]; first: number } {
  const [found, setFound] = useState<{ key: string; list: WayIn[]; first: number }>();
  const company = target.currentOrganizationId ?? target.currentOrganizationRaw?.trim();
  const key = `${target.id}|${company ?? ''}|${pool}`;
  useEffect(() => {
    if (!company) return;
    let live = true;
    void reachCompany(userId, company, undefined, { pool, maxHops: MAP_MAX_HOPS })
      .then((r) => {
        const people = r.people.filter((c) => c.person.id !== target.id && !!c.route.path);
        if (live) setFound({ key, ...waysList(strongestWaysIn(people)) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [userId, key]);
  return found?.key === key ? found : { list: [], first: 0 };
}

export function NoWayTo({
  user,
  target,
  pool,
  mutuals,
  onWriteTarget,
  writingTarget,
  under,
  ...act
}: WayActs & {
  user: User;
  target: Person;
  pool: WarmPool;
  /** who LinkedIn says knows them, as the page asked it */
  mutuals: ReturnType<typeof useTargetMutuals>;
  onWriteTarget: () => void;
  writingTarget: boolean;
  /** what goes under the cards, told who they already show */
  under?: (shown: string[]) => ReactNode;
}) {
  const { list, first } = useColleagues(user.id, target, pool);
  const [open, setOpen] = useState(0);
  const [asked, setAsked] = useState(0);
  const count = Math.min(Math.max(first, asked), list.length);
  const where = target.currentOrganizationRaw?.trim();
  const shared = (mutuals.result?.mutuals.length ?? 0) > 0;
  const firstName = target.firstName || target.displayName;
  const knows = new Set((mutuals.result?.mutuals ?? []).map((m) => m.personId));
  const beside = list.slice(0, count);
  return (
    <div data-testid="no-way-to">
      <ol className="space-y-2">
        <li className="min-w-0">
          <ColdCard
            personId={target.id}
            name={target.displayName}
            photoUrl={target.photoUrl}
            nameLink={(className) => (
              <Link to={`/people/${target.id}`} className={cx(className, 'hover:underline')}>
                {target.displayName}
              </Link>
            )}
            lines={[target.currentTitle?.trim(), target.isAlumni ? 'Went to your school' : undefined]}
            closedLine={target.currentTitle?.trim() || where}
            degree={shared ? degreeOf(2) : undefined}
            selected={open === 0}
            onSelect={() => setOpen(0)}
            action={<ColdWrite person={target} onWrite={onWriteTarget} writing={writingTarget} />}
            testId="cold-target"
          />
        </li>
        {beside.map((w, i) => (
          <li
            key={w.entry.person.id}
            className="min-w-0"
            data-testid="way-beside"
            data-person={w.entry.person.id}
          >
            <WayCard
              way={w}
              index={i}
              selected={open === i + 1}
              onSelect={() => setOpen(i + 1)}
              also={
                knows.has(w.entry.person.id) ? `Connected to ${firstName} on LinkedIn` : `Also at ${where}`
              }
              {...act}
            />
          </li>
        ))}
      </ol>
      {list.length > count && (
        <button
          type="button"
          className={cx(QUIET, TAP, 'mt-2 inline-flex items-center gap-1')}
          onClick={() => setAsked(showMore(count, list.length))}
          data-testid="beside-more"
        >
          Show more people
          <ChevronDown size={13} className="text-ink-3" aria-hidden />
        </button>
      )}
      <MutualsNote target={target} {...mutuals} />
      {under?.(beside.map((w) => w.entry.person.id))}
    </div>
  );
}
