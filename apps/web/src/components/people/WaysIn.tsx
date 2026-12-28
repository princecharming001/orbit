/** History before there is any: who could introduce the student, then what to open with. */
import type { Person, User } from '@orbit/core';
import { StepDrawers } from '../DraftDrawer';
import { useWarmIntros } from '../WarmIntrosPanel';
import { IntroRows } from './PersonIntros';
import { needsNoIntro } from './PersonManage';

export function GoodWaysIn({ title = 'Good ways in', points }: { title?: string; points: string[] }) {
  return (
    <section data-testid="person-ways-in">
      <h2 className="section-title mb-3">{title}</h2>
      <ul className="divide-y divide-line-2 text-[14.5px] leading-snug">
        {points.map((t) => (
          <li key={t} className="py-3 first:pt-0 last:pb-0">
            {t}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WaysIn({ user, person, points }: { user: User; person: Person; points?: string[] }) {
  const intros = useWarmIntros(user, person);
  const best = needsNoIntro(person) ? undefined : intros?.[0];
  return (
    <>
      {best && (
        <div className="border-b border-line-2 pb-3" data-testid="person-best-intro">
          <StepDrawers />
          <IntroRows user={user} person={person} intros={[best]} />
        </div>
      )}
      {!!points?.length && <GoodWaysIn points={points} />}
    </>
  );
}
