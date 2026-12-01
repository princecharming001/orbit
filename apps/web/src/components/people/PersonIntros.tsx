/**
 * Who could introduce the student to this person, on the person's own page (the "Who they know" tab). "Find an
 * intro" used to be a trip to the Map and then to Drafts; the routes are listed here, and "Ask X for an intro" writes
 * the request in the panel over this page. The Map is one link away for the picture.
 */
import type { Person, User } from '@orbit/core';
import { Link } from 'react-router-dom';
import { useAskIntro } from '../askIntro';
import { StepDrawers } from '../DraftDrawer';
import { useWarmIntros, WarmIntrosPanel } from '../WarmIntrosPanel';

export function PersonIntros({ user, person }: { user: User; person: Person }) {
  const intros = useWarmIntros(user, person);
  const { ask, isAsking } = useAskIntro(user);
  return (
    <div className="mb-4 space-y-2" data-testid="person-intros">
      <StepDrawers />
      <WarmIntrosPanel user={user} target={person} onAsk={ask} isAsking={isAsking} />
      {intros && intros.length === 0 && (
        <p className="text-[13px] text-ink-3" data-testid="person-intros-none">
          Nobody you know is close enough to {person.firstName} to introduce you yet.
        </p>
      )}
      <Link
        to={`/map?reach=${person.id}`}
        className="inline-block text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink"
        data-testid="person-intros-map"
      >
        See the routes on the map
      </Link>
    </div>
  );
}
