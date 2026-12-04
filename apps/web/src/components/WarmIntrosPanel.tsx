/**
 * Map panels: intro paths from the Warm-intro service (the sample student's from the demo graph) above Orbit's own
 * routes, each with how far it goes in plain words, the hops, and an "Ask X for an intro" action. They are intros the
 * student could ask for, not intros that will happen, and they are not "warm" people (the Map's warm count is people the
 * student knows: engine/warmWord.ts). Shows nothing when there are none, so the local routes stand alone.
 */
import type { Person, ReachPath, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import type { WarmPool } from '../engine/graph';
import { introChainNote, introWay, type WarmIntro, warmIntrosFor } from '../engine/warmIntros';
import { Button, cx } from '../ui';
import { askLabel, useIntroAsks } from './DraftDrawer';

/**
 * Warm intro paths to a person or a company (undefined while they load; empty when warm intros are off), through close
 * ties unless `pool` is `all` (the Map's toggle).
 */
export function useWarmIntros(
  user: User | undefined,
  target?: Person,
  company?: string,
  pool: WarmPool = 'close',
): WarmIntro[] | undefined {
  const [intros, setIntros] = useState<WarmIntro[]>();
  const key = target ? `p:${target.id}:${pool}` : company ? `c:${company}:${pool}` : '';
  useEffect(() => {
    if (!key || !user) return;
    setIntros(undefined);
    const ctrl = new AbortController();
    let live = true;
    warmIntrosFor(user, target ? { person: target } : { company }, { signal: ctrl.signal, pool })
      .then((r) => live && setIntros(r))
      .catch(() => live && setIntros([]));
    return () => {
      live = false;
      ctrl.abort();
    };
    // the target object changes on every live read; only who it is matters here
  }, [key, user?.id]);
  return intros;
}

export function WarmIntrosPanel({
  user,
  target,
  company,
  onAsk,
  isAsking,
  className,
  pool,
}: {
  user: User;
  target?: Person;
  company?: string;
  /** the Map's toggle: close ties only (the default), or all connections */
  pool?: WarmPool;
  /**
   * draft an intro request from this person to that one (the map's own "Ask X for an intro"); `also` is what the ask
   * says about the rest of a longer chain, so it is honest that the first person does not know the target
   */
  onAsk: (
    connectorId: string,
    targetId: string,
    warmth: number,
    hops?: ReachPath['hops'],
    also?: string,
  ) => void;
  /** that request is being drafted: its button spins */
  isAsking?: (connectorId: string, targetId: string) => boolean;
  className?: string;
}) {
  const intros = useWarmIntros(user, target, company, pool);
  const asks = useIntroAsks(user.id);
  if (!intros?.length) return null;
  return (
    <div className={cx('space-y-1.5', className)} data-testid="map-warm-intros">
      {/* the number counts the service's finds, which Orbit's own routes do not: said where it is read */}
      <div className="text-[12.5px]">
        <div className="flex items-baseline gap-1.5">
          <span className="font-medium text-ink-2">Intros you could ask for</span>
          <span className="text-ink-3 tabular">{intros.length}</span>
        </div>
        <div
          className="text-[12px] text-ink-3"
          title="Found by the Warm-intro service, which knows connections your own email and LinkedIn do not show"
          data-testid="map-warm-intros-source"
        >
          From the Warm-intro service
        </div>
      </div>
      <ul className="space-y-2">
        {intros.map((w) => {
          const first = w.introducer.name.split(' ')[0] ?? w.introducer.name;
          const canAsk =
            !!w.introducer.personId && !!w.targetPersonId && w.introducer.personId !== w.targetPersonId;
          return (
            <li
              key={`${w.introducer.name}:${w.hops.join('>')}`}
              className="border border-line rounded-[12px] p-3 text-[13px]"
              data-testid="map-warm-intro"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium truncate">{w.introducer.name}</span>
                <span className="shrink-0 text-[12px] text-ink-3" data-testid="map-warm-intro-way">
                  {introWay(w, !target)}
                </span>
              </div>
              {w.hops.length > 1 && <div className="mt-1 text-ink-2">{w.hops.join(' → ')}</div>}
              {w.note && <div className="text-[12px] text-ink-3">{w.note}</div>}
              {canAsk && (
                <Button
                  size="sm"
                  className="mt-2"
                  onClick={() =>
                    onAsk(
                      w.introducer.personId!,
                      w.targetPersonId!,
                      w.warmth,
                      undefined,
                      introChainNote(w, !target),
                    )
                  }
                  loading={isAsking?.(w.introducer.personId!, w.targetPersonId!)}
                  data-testid="map-warm-intro-ask"
                >
                  {askLabel(asks.get(`${w.introducer.personId}:${w.targetPersonId}`), first)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
