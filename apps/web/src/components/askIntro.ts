import type { ReachPath, User } from '@orbit/core';
import { useCallback } from 'react';
import { db } from '../db/schema';
import { requestIntro } from '../engine/drafts';
import { chainWhyFor } from '../engine/warmIntros';
import { useToast, useWorking } from '../ui';
import { useOpenNextStep } from './people/NextStep';

/** The `busy` key of one intro request, so the button for that pair (and only that one) shows the spinner. */
export function askIntroKey(connectorId: string, targetId: string): string {
  return `intro:${connectorId}:${targetId}`;
}

/**
 * "Ask X for an intro": drafts the request (or finds the one already drafted) and opens it in a panel over the page
 * the student is on (the page renders StepDrawers), where it is read and sent. They stay with the route or the list
 * they were choosing from. Never a click that seems to do nothing: Claude takes a few
 * seconds to write it, so a working toast shows at once, the pair's button spins (`isAsking`), and a failure says so.
 * A page with other slow buttons passes its own `useWorking()` so one click at a time runs across all of them.
 */
export function useAskIntro(user: User | null | undefined, working?: ReturnType<typeof useWorking>) {
  const openStep = useOpenNextStep();
  const toast = useToast();
  const own = useWorking();
  const { busy, run } = working ?? own;
  const ask = useCallback(
    async (
      connectorId: string,
      targetId: string,
      score: number,
      hops?: ReachPath['hops'],
      /** one more sentence for the ask: the other people one ask to this person is also about */
      also?: string,
    ) => {
      if (!user) return;
      await run(askIntroKey(connectorId, targetId), 'Writing your intro request…', async () => {
        // a route of three hops or more: the person asked does not know the target, so the ask says who does
        const why = [await chainWhyFor(hops, targetId), also].filter(Boolean).join(' ');
        const r = await requestIntro(user, connectorId, targetId, {
          path: { score, hops },
          ...(why ? { why } : {}),
        });
        if (!r) {
          toast.push({ text: `Orbit couldn't find one of them to draft the intro request.`, tone: 'bad' });
          return;
        }
        const [connector, target] = await Promise.all([db.people.get(connectorId), db.people.get(targetId)]);
        const who = connector?.firstName ?? 'them';
        const to = target?.firstName ?? 'them';
        // already asked and sent: there is nothing to open, so say so
        if (r.existed && r.suggestion.status !== 'pending') {
          toast.push({ text: `You already asked ${who} for an intro to ${to}.`, ttl: 6000 });
          return;
        }
        openStep(r.suggestion.id);
        // the panel shows the draft itself; a line is only needed when it was written before
        if (r.existed)
          toast.push({
            text: `You already have a request to ${who} for an intro to ${to}. Here it is.`,
            ttl: 6000,
          });
      });
    },
    [user, run, openStep, toast],
  );
  const isAsking = useCallback(
    (connectorId: string, targetId: string) => busy === askIntroKey(connectorId, targetId),
    [busy],
  );
  return { ask, isAsking, busy };
}
