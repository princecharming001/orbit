/**
 * The Map's cards for people at a company nobody connects the student to yet: the ones already saved to contact, then
 * who Orbit finds there on LinkedIn (components/CompanyPeopleFound.tsx, the same lookup every list uses). The same
 * cards a route has (ColdCard), the first one open, with one action and one quiet link.
 */
import type { Person, User } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CompanyFind } from '../../engine/companyFinds';
import { showMore } from '../../engine/waysIn';
import { useCompanyPeople } from '../../state/companyPeople';
import { Button, cx } from '../../ui';
import { bestNextMove, CompanyPeopleBody, useFindSteps } from '../CompanyPeopleFound';
import { useStartWarmUp } from '../StartWarmUp';
import { ColdCard, degreeOf } from './ColdCard';
import { QUIET, TAP } from './quiet';

/** How many cards show before "Show more people". */
const SHOWN = 4;

const line = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;

/** "Warm up" and "Write now" for someone already in Orbit, or only "Write to Theo" when Orbit cannot warm them up. */
export function ColdActions({
  person,
  warmUp,
  onWrite,
  writing,
}: {
  person: Person;
  warmUp: boolean;
  onWrite: () => void;
  writing: boolean;
}) {
  const { start, isBusy } = useStartWarmUp();
  if (!warmUp)
    return (
      <Button
        size="sm"
        variant="primary"
        className={TAP}
        onClick={onWrite}
        loading={writing}
        data-testid="cold-write"
      >
        Write to {person.firstName || person.displayName}
      </Button>
    );
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        className={TAP}
        onClick={() => void start(person.id, 'reach')}
        loading={isBusy(person.id)}
        data-testid="cold-warm-up"
      >
        Warm up
      </Button>
      <button
        type="button"
        className={cx(QUIET, TAP)}
        onClick={onWrite}
        disabled={writing}
        data-testid="cold-write"
      >
        Write now
      </button>
    </>
  );
}

export function ColdPeople({
  user,
  company,
  saved,
  look = true,
  after,
  onWrite,
  writing,
}: {
  user: User;
  company: string;
  /** people there the student saved to contact, with no way to them yet */
  saved: readonly Person[];
  /** false: only the saved ones, with no LinkedIn search (there are ways in above) */
  look?: boolean;
  /** these follow ways in: none of them is open until pressed */
  after?: boolean;
  onWrite: (personId: string) => void;
  writing: (personId: string) => boolean;
}) {
  const found = useCompanyPeople(company, { enabled: look });
  const { pending, start, askThrough } = useFindSteps(user);
  const [open, setOpen] = useState(after ? -1 : 0);
  const [shown, setShown] = useState(SHOWN);
  const bySaved = new Set(saved.map((p) => p.id));
  const all: { key: string; person?: Person; find?: CompanyFind }[] = [
    ...saved.map((p) => ({ key: p.id, person: p, find: found.people.find((f) => f.personId === p.id) })),
    ...found.people
      .filter((f) => !f.personId || !bySaved.has(f.personId))
      .map((f) => ({ key: f.memberId, find: f })),
  ];
  const count = Math.min(look ? shown : all.length, all.length);
  const findAction = (f: CompanyFind): ReactNode => {
    const next = bestNextMove(f, { warmUp: found.warmUp });
    const busy = pending.has(`cf:${f.memberId}`);
    return (
      <>
        <Button
          size="sm"
          variant="primary"
          className={TAP}
          onClick={() => void (next.move === 'ask' ? askThrough(f) : start(f, next.move))}
          loading={busy}
          data-testid="cold-action"
          data-move={next.move}
        >
          {next.label}
        </Button>
        {next.move !== 'write' && (
          <button
            type="button"
            className={cx(QUIET, TAP)}
            onClick={() => void start(f, 'write')}
            disabled={busy}
            data-testid="cold-write"
          >
            Write now
          </button>
        )}
      </>
    );
  };
  const cards = all.length > 0 && (
    <>
      <ol className="space-y-2" data-testid="cold-list">
        {all.slice(0, count).map(({ key, person, find }, i) => {
          const name = person?.displayName ?? find!.name;
          const id = person?.id ?? find?.personId;
          const title = person?.currentTitle?.trim() || find?.title;
          const alum = !!person?.isAlumni || !!find?.alum;
          const through = find?.through?.firstName;
          return (
            <li key={key} className="min-w-0" data-testid="cold-person">
              <ColdCard
                personId={id}
                name={name}
                photoUrl={person?.photoUrl ?? find?.pictureUrl}
                nameLink={(className) =>
                  id ? (
                    <Link to={`/people/${id}`} className={cx(className, 'hover:underline')}>
                      {name}
                    </Link>
                  ) : find?.profileUrl ? (
                    <a
                      href={find.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cx(className, 'hover:underline')}
                      title={`${name} on LinkedIn`}
                    >
                      {name}
                    </a>
                  ) : (
                    <span className={className}>{name}</span>
                  )
                }
                lines={[title, alum && 'Went to your school', through && `Knows ${through}`].map(
                  (l) => l || undefined,
                )}
                closedLine={line(title, alum && 'Alum', through && `through ${through}`) ?? 'On LinkedIn'}
                degree={degreeOf(find?.distance)}
                selected={i === open}
                onSelect={() => setOpen(i)}
                action={
                  person ? (
                    <ColdActions
                      person={person}
                      warmUp={found.warmUp}
                      onWrite={() => onWrite(person.id)}
                      writing={writing(person.id)}
                    />
                  ) : (
                    findAction(find!)
                  )
                }
              />
            </li>
          );
        })}
      </ol>
      {all.length > count && (
        <button
          type="button"
          className={cx(QUIET, TAP, 'mt-2 inline-flex items-center gap-1')}
          onClick={() => setShown(showMore(count, all.length))}
          data-testid="cold-more"
        >
          Show more people
          <ChevronDown size={13} className="text-ink-3" aria-hidden />
        </button>
      )}
    </>
  );
  return (
    <div className="space-y-2" data-testid="map-company-people" data-status={found.status}>
      {/* the people found are in the one list; until then, or with nobody found, what LinkedIn said stands under it */}
      {found.people.length > 0 ? (
        cards
      ) : (
        <>
          {cards}
          {look && <CompanyPeopleBody found={found} />}
        </>
      )}
    </div>
  );
}
