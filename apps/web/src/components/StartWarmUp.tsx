/**
 * The one-click warm-up start for any button (engine/warmupOneClick.ts): `start` runs it while the caller's button
 * shows its working state in place, then says what happened in a toast with its one next step (See plan, Connect,
 * Turn on, Retry). A run already under way opens its plan instead. Nothing opens before the warm-up starts.
 */
import { type CoffeeChat, warmUpPressLabel } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { orbitRunsWarmUp } from '../engine/warmupAuto';
import { type NoticeAction, type OneClickResult, startWarmUpOneClick } from '../engine/warmupOneClick';
import { useSession } from '../state/session';
import { openWarmUpPlan } from '../state/warmUpPlan';
import { Button, useToast } from '../ui';

export function useStartWarmUp() {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState<readonly string[]>([]);
  const running = useRef(new Set<string>());

  const start = async (
    personId: string,
    source: CoffeeChat['source'] = 'manual',
    opts: { onStarted?: (chat: CoffeeChat) => void } = {},
  ): Promise<OneClickResult | undefined> => {
    // a second click while the first is on its way does nothing more
    if (!user || running.current.has(personId)) return undefined;
    running.current.add(personId);
    setBusy([...running.current]);
    try {
      const r = await startWarmUpOneClick(user, personId, source);
      const chatId = r.kind !== 'refused' ? r.chat?.id : undefined;
      if (r.kind === 'started' && r.already) {
        openWarmUpPlan({ chatId: r.chat.id });
      } else {
        const act: Record<NoticeAction, (() => void) | undefined> = {
          see_plan: chatId ? () => openWarmUpPlan({ chatId }) : undefined,
          connect: () => nav('/settings/integrations'),
          turn_on: () => nav('/settings/warm-ups'),
          retry: () => void start(personId, source, opts),
        };
        const label: Record<NoticeAction, string> = {
          see_plan: 'See plan',
          connect: 'Connect',
          turn_on: 'Turn on',
          retry: 'Retry',
        };
        const a = r.notice.action;
        const onClick = a ? act[a] : undefined;
        toast.push({
          text: r.notice.text,
          tone: r.notice.tone,
          ttl: 7000,
          ...(a && onClick ? { action: { label: label[a], onClick } } : {}),
        });
      }
      if (r.kind !== 'refused' && r.chat) opts.onStarted?.(r.chat);
      return r;
    } finally {
      running.current.delete(personId);
      setBusy([...running.current]);
    }
  };
  const isBusy = (personId: string) => busy.includes(personId);
  return { start, isBusy };
}

/** A real button that starts a warm-up in one click, with its working state in place. */
export function StartWarmUpButton({
  personId,
  source = 'manual',
  label = 'Warm up',
  variant = 'secondary',
  size = 'sm',
  className,
  onStarted,
  'data-testid': testId,
}: {
  personId: string;
  source?: CoffeeChat['source'];
  label?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md';
  className?: string;
  onStarted?: (chat: CoffeeChat) => void;
  'data-testid'?: string;
}) {
  const { start, isBusy } = useStartWarmUp();
  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      loading={isBusy(personId)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void start(personId, source, { onStarted });
      }}
      data-testid={testId}
    >
      {label}
    </Button>
  );
}

/**
 * "Warm up" beside Write on a person's page, for someone a first message should start with a warm-up (known only
 * from LinkedIn, never talked to) when Orbit can run it: one press and it is under way. Nothing shows for someone
 * Orbit knows is not active on LinkedIn (core `warmUpPressLabel` says "Connect" for them): a warm-up is not worth it,
 * and the page's own Connect button (components/ConnectComposer.tsx) sends that request, so there is one Connect and
 * never two. Nothing shows for anyone else either, or once a warm-up is on.
 */
export function StartWarmUpOffer({
  personId,
  chat,
}: {
  personId: string;
  chat?: Pick<CoffeeChat, 'stage' | 'warmUp'> | null;
}) {
  const { user } = useSession();
  const [fits, setFits] = useState(false);
  const person = useLiveQuery(() => db.people.get(personId), [personId]);
  const on = !!chat?.warmUp && chat.stage === 'warming';
  const userId = user?.id;
  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    setFits(false);
    if (!userId || on) return;
    // asked again a little later while the answer is no: LinkedIn's status may not have come from Orbit's server yet
    // when the page opens (it is asked again at most every 20 seconds)
    const ask = (left: number[]) =>
      void orbitRunsWarmUp({ id: userId }, personId)
        .then((v) => {
          if (!alive) return;
          setFits(v);
          if (!v && left.length) timers.push(setTimeout(() => ask(left.slice(1)), left[0]));
        })
        .catch(() => undefined);
    ask([2_000, 5_000, 21_000]);
    return () => {
      alive = false;
      for (const t of timers) clearTimeout(t);
    };
  }, [userId, personId, on]);
  if (!fits || on || warmUpPressLabel(person) !== 'Warm up') return null;
  return <StartWarmUpButton personId={personId} source="manual" data-testid="person-start-warmup" />;
}
