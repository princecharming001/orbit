import { normalizeCompany, type TargetCompany, type User } from '@orbit/core';
import { Building2, Check, Plus, Search } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { linkedInLookupReady } from '../../engine/linkedinSearch';
import { type Guess, tidyCompany } from '../../engine/mapSearch';
import { addTargetCompanies } from '../../engine/targets';
import { isServerUser } from '../../integrations/orbitApi';
import { Button, ButtonLink, cx } from '../../ui';
import { CompanyPeopleFound } from '../CompanyPeopleFound';

/** What the search box takes, said once: the placeholder and every empty answer use these words. */
export const SEARCH_HINT = 'A name, a company, or a role like “engineer at Stripe”.';

/** The one answer to a search that found no one, in the panel. */
export type MissView =
  | { kind: 'company'; q: string; guesses: Guess[] }
  | { kind: 'person'; q: string; guesses: Guess[] }
  /** a description of people ("math majors at berkeley", "engineer at Stripe") that matched no one */
  | {
      kind: 'ask';
      q: string;
      reading: string;
      /** said as a group of people: "No Berkeley math majors in your people yet" */
      empty?: string;
      /** the people it could not settle: "4 people went to Berkeley, but their major is not on file." */
      unsure?: string;
    };

/** The card's frame: a small mark, a title, the words under it, and what can be done below. */
function Box({
  icon,
  title,
  children,
  actions,
  more,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  more?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="fade-up min-w-0 rounded-[12px] border border-line bg-canvas p-3.5"
      data-testid="map-no-match"
    >
      <div className="flex items-start gap-2.5">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-canvas-2 text-ink-2">
          {icon}
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-[14px] font-medium leading-snug">{title}</p>
          {children}
        </div>
      </div>
      {actions}
      {more}
    </div>
  );
}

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
  onShowUnsure,
}: {
  view: MissView;
  user: Pick<User, 'id'>;
  tcs: TargetCompany[];
  /** the Roles page is on for this student (it is hidden in the public demo) */
  roles: boolean;
  onGuess: (g: Guess) => void;
  onDropTarget: (t: TargetCompany) => void;
  /** lists the people a description could not settle (`view.unsure`) */
  onShowUnsure?: () => void;
}) {
  const guesses = view.kind === 'ask' ? [] : view.guesses;
  if (guesses.length) {
    const link = (g: Guess) => (
      <button
        type="button"
        onClick={() => onGuess(g)}
        className="-mx-1 inline-flex min-h-7 items-center rounded px-1 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink pointer-coarse:min-h-11"
        data-testid="map-guess"
      >
        {g.label}
      </button>
    );
    return (
      <Box icon={<Search size={14} aria-hidden />} title={`No one matches “${view.q}”`}>
        <div className="mt-1 text-[13px] text-ink-2" data-testid="map-did-you-mean">
          {guesses.length === 1 ? (
            <>Did you mean {link(guesses[0]!)}?</>
          ) : (
            <>
              Did you mean
              <ul className="mt-0.5">
                {guesses.map((g) => (
                  <li key={`${g.kind}:${g.id}`}>{link(g)}?</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Box>
    );
  }
  if (view.kind === 'ask') {
    // Find people (Discover) reads the same sentence and searches past the student's own people; it needs an account
    const find = isServerUser(user.id);
    return (
      <Box
        icon={<Search size={14} aria-hidden />}
        title={view.empty ?? `No one you know matches “${view.q}”`}
        actions={
          find && (
            <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="map-no-match-actions">
              <ButtonLink
                to={`/discover?tab=find&q=${encodeURIComponent(view.q)}`}
                size="sm"
                variant="primary"
                className="pointer-coarse:min-h-11"
                data-testid="map-no-match-find"
              >
                <Search size={12} aria-hidden /> Find {view.empty ? view.reading : 'people like this'}
              </ButtonLink>
            </div>
          )
        }
        more={!find && <ConnectLinkedIn user={user} className="mt-2" />}
      >
        {view.empty ? null : (
          <p className="mt-1 text-[13px] text-ink-2">
            Read as {view.reading}. {SEARCH_HINT}
          </p>
        )}
        {view.unsure && (
          <p className="mt-1 text-[13px] text-ink-2" data-testid="map-no-match-unsure">
            {view.unsure}{' '}
            {onShowUnsure && (
              <button
                type="button"
                onClick={onShowUnsure}
                className="-mx-1 inline-flex min-h-7 items-center rounded px-1 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink pointer-coarse:min-h-11"
                data-testid="map-no-match-show-unsure"
              >
                Show them
              </button>
            )}
          </p>
        )}
      </Box>
    );
  }
  if (view.kind === 'person')
    return (
      <Box icon={<Search size={14} aria-hidden />} title={`No one named “${view.q}” in your network yet`}>
        <p className="mt-1 text-[13px] text-ink-2">{SEARCH_HINT}</p>
        <ConnectLinkedIn user={user} />
      </Box>
    );
  const name = tidyCompany(view.q);
  const norm = normalizeCompany(name);
  const target = tcs.find((t) => !!norm && normalizeCompany(t.nameRaw) === norm);
  return (
    <Box
      icon={<Building2 size={14} aria-hidden />}
      title={`You do not know anyone at ${name} yet`}
      actions={
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="map-no-match-actions">
          {target ? (
            <Button
              size="sm"
              className="pointer-coarse:min-h-11"
              onClick={() => onDropTarget(target)}
              aria-pressed
              data-testid="map-no-match-target"
            >
              <Check size={12} aria-hidden /> On your targets
            </Button>
          ) : (
            <AddToTargets userId={user.id} name={name} />
          )}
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
      // Connect LinkedIn when it is not, or Find people there when it is: the lookup is the student's to start
      more={
        <CompanyPeopleFound company={name} search={false} className="mt-3" testId="map-no-match-people" />
      }
    />
  );
}

/** "Add to targets": the company joins the list, and the button then says so. */
function AddToTargets({ userId, name }: { userId: string; name: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="primary"
      className="pointer-coarse:min-h-11"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await addTargetCompanies(userId, name);
        } finally {
          setBusy(false);
        }
      }}
      data-testid="map-no-match-target"
    >
      <Plus size={12} aria-hidden /> Add to targets
    </Button>
  );
}

/** "Connect LinkedIn to search everyone", only when LinkedIn is not connected. */
function ConnectLinkedIn({ user, className }: { user: Pick<User, 'id'>; className?: string }) {
  const [ready, setReady] = useState<boolean>();
  const id = user.id;
  useEffect(() => {
    let live = true;
    void linkedInLookupReady({ id })
      .catch(() => false)
      .then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, [id]);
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
