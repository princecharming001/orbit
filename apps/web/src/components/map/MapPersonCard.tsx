import type { Person, ReachPath } from '@orbit/core';
import { STAGE_LABELS, TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { Link } from 'react-router-dom';
import { lastTouch } from '../../engine/search';
import { Avatar, Chip, cx } from '../../ui';
import { LogoText } from '../CompanyLogo';
import { strengthSteps } from '../people/shared';

/** A tie's last word is old after this many days. */
export const QUIET_AFTER_DAYS = 90;

/**
 * A recency word for a tie whose last real exchange is old: "quiet 7 months", so one that was close is not read as one
 * the student is keeping up. Nothing when they were in touch lately, or never
 * recorded.
 */
export function quietWord(iso: string | undefined, now = Date.now()): string | undefined {
  if (!iso) return undefined;
  const days = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  if (!(days >= QUIET_AFTER_DAYS)) return undefined;
  if (days >= 365) return days >= 730 ? `quiet ${Math.round(days / 365)} years` : 'quiet over a year';
  return `quiet ${Math.round(days / 30)} months`;
}

/**
 * What a route says about the hovered person: how the one before them knows them, and who they can introduce the
 * student to next. Nothing when they are not on the route.
 */
export function routeRole(
  id: string,
  route: ReachPath | undefined,
  nameOf: (id: string) => string,
): { into?: string; next?: string } | undefined {
  if (!route) return undefined;
  const k = route.hops.findIndex((h) => h.toId === id);
  if (k < 0) return undefined;
  const nextHop = route.hops[k + 1];
  return { into: route.hops[k]!.text || undefined, next: nextHop ? nameOf(nextHop.toId) : undefined };
}

/** How close the student is to them, as one bar in four steps. The word is there for a screen reader and on hover. */
function ClosenessBar({ v, word }: { v: number; word: string }) {
  const n = strengthSteps(v);
  return (
    <span
      className="inline-flex w-28 gap-1"
      role="img"
      aria-label={`How well you know them: ${word}`}
      title={word}
      data-testid="map-card-closeness"
      data-steps={n}
    >
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className={cx('h-1.5 flex-1 rounded-full', i < n ? 'bg-accent' : 'bg-line')} />
      ))}
    </span>
  );
}

/**
 * The card a dot on the map shows on hover or focus: who they are (title, company, LinkedIn headline), how close the
 * student is to them, their stage, and, on a warm path, what their step on it is.
 */
export function MapPersonCard({
  person,
  stage,
  route,
  nameOf,
  touch,
  now = Date.now(),
}: {
  person: Person;
  stage?: string;
  route?: ReachPath;
  nameOf: (id: string) => string;
  touch: boolean;
  now?: number;
}) {
  const score = person.tieScore ?? Math.round(person.strength * 100);
  const last = lastTouch(person);
  const quiet = quietWord(last, now);
  const band = person.tieBand ?? tieBand(score);
  // the headline is worth a line only when it says more than the title already does
  const headline =
    person.headline &&
    !(person.currentTitle && person.headline.toLowerCase().startsWith(person.currentTitle.toLowerCase()))
      ? person.headline
      : undefined;
  const role = routeRole(person.id, route, nameOf);
  return (
    <div data-testid="map-person-card">
      <div className="flex items-start gap-2.5">
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={36} />
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate">{person.displayName}</div>
          {/* the company on a line of its own, so a long title never cuts it off */}
          {person.currentTitle && (
            <div className="text-[12px] text-ink-3 truncate">{person.currentTitle}</div>
          )}
          {person.currentOrganizationRaw && (
            <LogoText person={person} className="text-[12px] text-ink-2">
              <span data-testid="map-tooltip-company">{person.currentOrganizationRaw}</span>
            </LogoText>
          )}
        </div>
        <Link
          to={`/people/${person.id}`}
          className={cx(
            'text-[12px] text-accent shrink-0 pointer-events-auto',
            // a thumb-sized target that does not make the card any taller
            touch
              ? 'inline-flex items-center justify-center min-h-11 min-w-11 -my-2 -mr-2 px-2'
              : '@[40rem]:hidden',
          )}
          data-testid="map-open-person"
        >
          Open
        </Link>
      </div>
      {headline && (
        <p className="mt-2 text-[12px] text-ink-2 leading-snug line-clamp-2" data-testid="map-card-headline">
          {headline}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
        <ClosenessBar v={person.strength} word={TIE_BAND_LABELS[band]} />
        {/* "Staying in touch" of someone not heard from for months is not true, so it is left out */}
        {stage && !(quiet && stage === 'nurturing') ? (
          <Chip>{STAGE_LABELS[stage as keyof typeof STAGE_LABELS] ?? stage}</Chip>
        ) : null}
      </div>
      {role && (
        <div className="mt-2 pt-2 border-t border-line text-[12px] text-ink-2" data-testid="map-card-route">
          {role.into && <div className="line-clamp-2">{role.into}</div>}
          {role.next && <div className="text-ink-3">Can introduce you to {role.next}</div>}
        </div>
      )}
    </div>
  );
}
