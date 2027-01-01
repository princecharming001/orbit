/**
 * A person nobody the student knows can introduce them to yet, in the Map's one format: the person first, as a dashed
 * card with the way to start (ColdCard), then the people the student can reach at the same company, in the same cards a
 * company's ways in use. When LinkedIn could not be asked who knows them, one line says why under the cards.
 */
import { type Person, type User, warmUpPressLabel } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { reachCompany, type WarmPool } from '../../engine/graph';
import { showMore, strongestWaysIn, type WayIn, waysList } from '../../engine/waysIn';
import { cx } from '../../ui';
import { useWarmUpFits } from '../StartWarmUp';
import { type WayActs, WayCard } from './BestWaysIn';
import { ColdCard, degreeOf } from './ColdCard';
import { ColdActions } from './ColdPeople';
import { QUIET, TAP } from './quiet';
import { MutualsNote, useTargetMutuals } from './ReachMutuals';

/** The ways in to the other people at the target's company, strongest first. */
function useColleagues(userId: string, target: Person, pool: WarmPool): { list: WayIn[]; first: number } {
  const [found, setFound] = useState<{ key: string; list: WayIn[]; first: number }>();
  const company = target.currentOrganizationId ?? target.currentOrganizationRaw?.trim();
  const key = `${target.id}|${company ?? ''}|${pool}`;
  useEffect(() => {
    if (!company) return;
    let live = true;
    void reachCompany(userId, company, undefined, { pool })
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
  warming,
  onWriteTarget,
  writingTarget,
  ...act
}: WayActs & {
  user: User;
  target: Person;
  pool: WarmPool;
  /** a warm-up to them is already on */
  warming: boolean;
  onWriteTarget: () => void;
  writingTarget: boolean;
}) {
  const mutuals = useTargetMutuals(user, target);
  const fits = useWarmUpFits(user.id, target.id, warming);
  const { list, first } = useColleagues(user.id, target, pool);
  const [open, setOpen] = useState(0);
  const [asked, setAsked] = useState(0);
  const count = Math.min(Math.max(first, asked), list.length);
  const where = target.currentOrganizationRaw?.trim();
  const shared = (mutuals.result?.mutuals.length ?? 0) > 0;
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
            action={
              <ColdActions
                person={target}
                warmUp={fits && !warming && warmUpPressLabel(target) === 'Warm up'}
                onWrite={onWriteTarget}
                writing={writingTarget}
              />
            }
            testId="cold-target"
          />
        </li>
        {list.slice(0, count).map((w, i) => (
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
              also={`Also at ${where}`}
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
    </div>
  );
}
