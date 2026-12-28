/**
 * Who could introduce the student to this person, on the person's own page (the "Who they know" tab). "Find an
 * intro" used to be a trip to the Map and then to Drafts; the people to ask are listed here, best first, and Ask
 * writes the request in the panel over this page. The Map is one link away for the picture.
 */
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { introChainNote, type WarmIntro } from '../../engine/warmIntros';
import { Avatar, Button } from '../../ui';
import { useAskIntro } from '../askIntro';
import { askLabel, StepDrawers, useIntroAsks } from '../DraftDrawer';
import { useWarmIntros } from '../WarmIntrosPanel';

/** One person who could make the intro: why they could, and Ask. */
export function IntroRows({ user, person, intros }: { user: User; person: Person; intros: WarmIntro[] }) {
  const { ask, isAsking } = useAskIntro(user);
  const asks = useIntroAsks(user.id);
  const ids = intros.map((w) => w.introducer.personId ?? '');
  const known = useLiveQuery(() => db.people.bulkGet(ids), [ids.join()]);
  return (
    <ul className="divide-y divide-line-2">
      {intros.map((w, i) => {
        const id = w.introducer.personId;
        const to = w.targetPersonId;
        const first = w.introducer.name.split(' ')[0] ?? w.introducer.name;
        return (
          <li
            key={`${w.introducer.name}:${w.hops.join('>')}`}
            className="flex items-center gap-4 py-4 first:pt-0"
            title={w.hops.length > 1 ? w.hops.join(' → ') : undefined}
            data-testid="map-warm-intro"
          >
            <Avatar
              name={w.introducer.name}
              src={known?.[i]?.photoUrl}
              id={id ?? w.introducer.name}
              size={52}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[16px] font-medium">
                {id ? (
                  <Link to={`/people/${id}`} className="hover:underline">
                    {w.introducer.name}
                  </Link>
                ) : (
                  w.introducer.name
                )}
              </div>
              <div className="text-[14px] text-ink-2">
                {w.note || `Could introduce you to ${person.firstName || 'them'}`}
              </div>
            </div>
            {id && to && id !== to && (
              <Button
                size="sm"
                variant="glass"
                className="shrink-0"
                onClick={() => ask(id, to, w.warmth, undefined, introChainNote(w, false))}
                loading={isAsking(id, to)}
                title={askLabel(asks.get(`${id}:${to}`), first)}
                data-testid="map-warm-intro-ask"
              >
                {/* once asked, the button says so; before that, a word is enough */}
                {asks.get(`${id}:${to}`) ? askLabel(asks.get(`${id}:${to}`), first) : `Ask ${first}`}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function PersonIntros({ user, person }: { user: User; person: Person }) {
  const intros = useWarmIntros(user, person);
  return (
    <div data-testid="person-intros">
      <StepDrawers />
      {!!intros?.length && <IntroRows user={user} person={person} intros={intros} />}
      {intros && intros.length === 0 && (
        <p className="mb-3 text-[14.5px] text-ink-3" data-testid="person-intros-none">
          Nobody you know is close enough to {person.firstName} to introduce you yet.
        </p>
      )}
      <Link
        to={`/map?reach=${person.id}`}
        className="inline-block text-[14px] text-ink-2 underline underline-offset-2 hover:text-ink"
        data-testid="person-intros-map"
      >
        See the routes on the map
      </Link>
    </div>
  );
}
