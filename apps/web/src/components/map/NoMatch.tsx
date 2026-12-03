import type { TargetCompany, User } from '@orbit/core';
import { Building2, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { linkedInLookupReady } from '../../engine/linkedinSearch';
import { type Guess, tidyCompany } from '../../engine/mapSearch';
import { ButtonLink, cx, StateCard } from '../../ui';
import { TargetToggle } from '../AddTargetCompany';
import { CompanyPeopleFound } from '../CompanyPeopleFound';

/** What the search box takes, said once: the placeholder and every empty answer use these words. */
export const SEARCH_HINT = 'A name, a company, or a role like “engineer at Stripe”.';

/** The one answer to a search that found no one, in the panel. */
export type MissView =
  | { kind: 'company'; q: string; guesses: Guess[] }
  | { kind: 'person'; q: string; guesses: Guess[] }
  /** a role or alumni search that matched no one */
  | { kind: 'ask'; q: string; reading: string };

/**
 * A search that found no one: one card, not a line, a toast and a different line while typing. With a misspelling
 * close to someone, it says who. A company the student knows no one at offers what can be done about it (add it to the
 * targets, see its roles when Roles is on, find alumni there, connect LinkedIn); a name that is not in the network
 * says so and says what the box takes.
 */
export function NoMatch({
  view,
  user,
  tcs,
  roles,
  onGuess,
  onDropTarget,
}: {
  view: MissView;
  user: Pick<User, 'id'>;
  tcs: TargetCompany[];
  /** the Roles page is on for this student (it is hidden in the public demo) */
  roles: boolean;
  onGuess: (g: Guess) => void;
  onDropTarget: (t: TargetCompany) => void;
}) {
  const guesses = view.kind === 'ask' ? [] : view.guesses;
  if (guesses.length)
    return (
      <StateCard
        tone="empty"
        size="inline"
        icon={Search}
        framed
        title={`No one matches “${view.q}”`}
        testId="map-no-match"
      >
        <div className="mt-2 text-[13px] text-ink-2" data-testid="map-did-you-mean">
          Did you mean
          <ul className="mt-1 space-y-0.5">
            {guesses.map((g) => (
              <li key={`${g.kind}:${g.id}`}>
                <button
                  type="button"
                  onClick={() => onGuess(g)}
                  className="-mx-1 inline-flex min-h-8 items-center rounded px-1 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink pointer-coarse:min-h-11"
                  data-testid="map-guess"
                >
                  {g.label}
                </button>
                ?
              </li>
            ))}
          </ul>
        </div>
      </StateCard>
    );
  if (view.kind === 'ask')
    return (
      <StateCard
        tone="empty"
        size="inline"
        icon={Search}
        framed
        title={`No one you know matches “${view.q}”`}
        body={`Read as ${view.reading}. Try a name, a company, or a role at a company.`}
        testId="map-no-match"
      />
    );
  if (view.kind === 'person')
    return (
      <StateCard
        tone="empty"
        size="inline"
        icon={Search}
        framed
        title={`No one named “${view.q}” in your network yet`}
        body={SEARCH_HINT}
        testId="map-no-match"
      >
        <ConnectLinkedIn user={user} />
      </StateCard>
    );
  const name = tidyCompany(view.q);
  return (
    <StateCard
      tone="empty"
      size="inline"
      icon={Building2}
      framed
      title={`You do not know anyone at ${name} yet`}
      testId="map-no-match"
      actions={
        <div className="flex flex-wrap items-center gap-2" data-testid="map-no-match-actions">
          <TargetToggle userId={user.id} name={name} tcs={tcs} onDrop={onDropTarget} />
          {roles && (
            <ButtonLink
              to={`/roles?q=${encodeURIComponent(name)}`}
              size="sm"
              className="pointer-coarse:min-h-11"
              data-testid="map-no-match-roles"
            >
              See roles at {name}
            </ButtonLink>
          )}
          <ButtonLink
            to={`/discover?q=${encodeURIComponent(`${name} alumni`)}`}
            size="sm"
            className="pointer-coarse:min-h-11"
            data-testid="map-no-match-alumni"
          >
            Find alumni there
          </ButtonLink>
        </div>
      }
    >
      {/* Connect LinkedIn when it is not, or Find people there when it is: the lookup is the student's to start */}
      <CompanyPeopleFound company={name} search={false} className="mt-3" testId="map-no-match-people" />
    </StateCard>
  );
}

/** "Connect LinkedIn to search everyone", only when LinkedIn is not connected. */
function ConnectLinkedIn({ user, className }: { user: Pick<User, 'id'>; className?: string }) {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void linkedInLookupReady(user)
      .catch(() => false)
      .then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, [user.id]);
  if (ready !== false) return null;
  return (
    <p className={cx('mt-2 text-[13px] text-ink-3', className)} data-testid="map-no-match-connect">
      <Link to="/settings/integrations" className="underline underline-offset-2 hover:text-ink">
        Connect LinkedIn
      </Link>{' '}
      to search everyone.
    </p>
  );
}
