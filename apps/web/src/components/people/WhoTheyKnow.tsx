/**
 * "Who they know": who could introduce the student first, then the people both know on LinkedIn, then the others
 * Orbit works out they know, without repeating the ones both know.
 */
import type { Edge, Person, User } from '@orbit/core';
import { Waypoints } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, SkeletonRows, StateCard } from '../../ui';
import { MutualConnections, useMutuals } from '../MutualConnections';
import { PersonIntros } from './PersonIntros';
import { needsNoIntro } from './PersonManage';
import { StrengthDots } from './shared';

export function WhoTheyKnow({
  user,
  person,
  others,
  loading,
}: {
  user: User;
  person: Person;
  others: { edge: Edge; person: Person }[];
  loading: boolean;
}) {
  const mutuals = useMutuals(user, person);
  const listed = new Set(mutuals.result?.mutuals.map((m) => m.personId));
  const rest = others.filter((o) => !listed.has(o.person.id));
  const first = person.firstName || 'they';
  return (
    <div className="space-y-9">
      {/* someone the student already knows well is written to, not introduced */}
      {!needsNoIntro(person) && <PersonIntros user={user} person={person} />}
      <MutualConnections person={person} mutuals={mutuals} />
      {loading && <SkeletonRows rows={4} avatar={38} testId="connections-loading" />}
      {!loading && !others.length && !listed.size && (
        <StateCard
          tone="empty"
          size="inline"
          icon={Waypoints}
          title="No connections found yet"
          body={`People Orbit works out ${first} know${person.firstName ? 's' : ''} show here.`}
          testId="connections-empty"
        />
      )}
      {rest.length > 0 && (
        <section>
          <h2 className="section-title mb-4">
            {listed.size ? 'Others' : 'People'} {first} may know
          </h2>
          <ul className="space-y-1" data-testid="person-knows">
            {rest.map(({ edge, person: other }) => (
              <li key={edge.id}>
                <Link
                  to={`/people/${other.id}`}
                  className="-mx-2 flex items-center gap-3.5 rounded-[12px] px-2 py-2 hover:bg-canvas-2/60"
                >
                  <Avatar name={other.displayName} src={other.photoUrl} id={other.id} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-medium">
                      {other.displayName}
                      {other.currentOrganizationRaw && (
                        <span className="ml-2 font-normal text-ink-3">{other.currentOrganizationRaw}</span>
                      )}
                    </div>
                    {/* why Orbit links them, when it has words for it; never a filler line */}
                    {edge.evidence.text && <div className="text-[14px] text-ink-2">{edge.evidence.text}</div>}
                  </div>
                  <StrengthDots v={edge.weight} label="Tie strength" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
