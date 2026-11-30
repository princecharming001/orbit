/**
 * People at an open role's company, found on LinkedIn, for the pane: a thin wrapper over the shared lookup
 * (engine/companyFinds.ts, through findPeopleAt and keptFindsAt in engine/rolesWayIn.ts), so the pane, the Company
 * page, the Map and the chat share one kept answer per company, one daily budget and one ranking.
 *
 * `auto` is whether to look by itself as the pane opens: true when the student has no way in there (nobody they
 * know, no alumni, no intro), false when they do (then the pane's "More people at X" asks), undefined while that is
 * still being read. A look made in the last week (from any list of people there) shows at once and searches nothing.
 */
import type { RoleMatch, User } from '@orbit/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FindStop } from '../../engine/companyFinds';
import { findPeopleAt, keptFindsAt, type RoleFind } from '../../engine/rolesWayIn';

export type PeopleLook =
  | { phase: 'idle' | 'looking' }
  | { phase: 'done'; people: RoleFind[]; again?: boolean }
  | { phase: 'failed'; reason: FindStop };

export function useRolePeople(
  user: User,
  match: RoleMatch,
  auto: boolean | undefined,
): { look: PeopleLook; find: () => void; again: () => void } {
  const company = match.job.companyName;
  const [look, setLook] = useState<PeopleLook>({ phase: 'idle' });
  // the company the answers are for: a look that comes back after the student moved on is dropped
  const at = useRef(company);
  const [checked, setChecked] = useState<string>();
  const run = useCallback(
    (again: boolean) => {
      const asked = company;
      setLook({ phase: 'looking' });
      void findPeopleAt(user, match, new Date(), { again }).then((r) => {
        if (at.current !== asked) return;
        setLook(r.ok ? { phase: 'done', people: r.people, again } : { phase: 'failed', reason: r.reason });
      });
    },
    [user, match, company],
  );
  useEffect(() => {
    at.current = company;
    setLook({ phase: 'idle' });
    setChecked(undefined);
    let live = true;
    void keptFindsAt(user, match)
      .catch(() => undefined)
      .then((r) => {
        if (!live) return;
        if (r?.ok) setLook({ phase: 'done', people: r.people });
        setChecked(company);
      });
    return () => {
      live = false;
    };
    // the kept answer is per student and company
  }, [user.id, company]);
  // nothing kept, and no way in: look now, with no click
  useEffect(() => {
    if (auto && checked === company && look.phase === 'idle') run(false);
  }, [auto, checked, company, look.phase, run]);
  return { look, find: () => run(false), again: () => run(true) };
}
