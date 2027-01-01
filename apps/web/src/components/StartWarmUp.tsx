/**
 * The one-click warm-up start for any button (engine/warmupOneClick.ts): `start` runs it while the caller's button
 * shows its working state in place, then says what happened in a toast with its one next step (See plan, Connect,
 * Turn on, Retry). A run already under way opens its plan instead. Nothing opens before the warm-up starts.
 */
import { type CoffeeChat, warmUpPressLabel } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { asksServerForRun, orbitRunsWarmUp } from '../engine/warmupAuto';
import {
  type NoticeAction,
  type OneClickResult,
  startWarmUpOneClick,
  type WarmUpNotice,
  warmUpsStarting,
} from '../engine/warmupOneClick';
import { useSession } from '../state/session';
import { useLive } from '../state/useLive';
import { openWarmUpPlan } from '../state/warmUpPlan';
import { Button, useToast } from '../ui';

/** What a press answers: how the start went, or `starting` when Orbit's server is still planning it behind the page. */
export type StartAnswer = OneClickResult | { kind: 'starting'; notice: WarmUpNotice };

const starting = (personId: string, on: boolean) =>
  warmUpsStarting.set((was) => {
    const next = new Set(was);
    if (on) next.add(personId);
    else next.delete(personId);
    return next;
  });

export function useStartWarmUp() {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const now = useLive(warmUpsStarting);

  /**
   * Resolves as soon as the press has an answer to show: at once ("Warm-up started with Ivy.") when only the server's
   * planning is left, which then goes on behind the page and says the day of the request, or what stopped it.
   */
  const start = async (
    personId: string,
    source: CoffeeChat['source'] = 'manual',
    opts: { onStarted?: (chat: CoffeeChat) => void } = {},
  ): Promise<StartAnswer | undefined> => {
    // a second click while the first is on its way does nothing more
    if (!user || warmUpsStarting.get().has(personId)) return undefined;
    starting(personId, true);
    const about = `warm-up:${personId}`;
    let soon: WarmUpNotice | undefined;
    let first = '';
    const run = async (): Promise<OneClickResult> => {
      try {
        const r = await startWarmUpOneClick(user, personId, source);
        tell(r);
        return r;
      } finally {
        starting(personId, false);
      }
    };
    const tell = (r: OneClickResult) => {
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
          // the page has already said it started: what it says now is that it did not
          text: soon && a === 'retry' ? `The warm-up with ${first} did not start. Try again.` : r.notice.text,
          tone: r.notice.tone,
          about,
          ...(soon && r.kind === 'refused' ? { sticky: true } : { ttl: 7000 }),
          ...(a && onClick ? { action: { label: label[a], onClick } } : {}),
        });
      }
      if (r.kind !== 'refused' && r.chat) opts.onStarted?.(r.chat);
    };
    try {
      if (await asksServerForRun(user, personId)) {
        first = (await db.people.get(personId))?.firstName || 'them';
        soon = { text: `Warm-up started with ${first}.`, tone: 'good' };
      }
    } catch {
      // the start itself says what is wrong
    }
    if (!soon) return run();
    toast.push({ text: soon.text, tone: 'good', about, ttl: 7000 });
    void run().catch(() => undefined);
    return { kind: 'starting', notice: soon };
  };
  /** this person's warm-up is being started */
  const isBusy = (personId: string) => now.has(personId);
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
  variant?: 'primary' | 'secondary' | 'ghost' | 'glass';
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
      disabled={isBusy(personId)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void start(personId, source, { onStarted });
      }}
      data-testid={testId}
    >
      {isBusy(personId) ? 'Warming up' : label}
    </Button>
  );
}

/** Whether Orbit can start this person with a warm-up now; `on`: one is running already, so nothing is asked. */
export function useWarmUpFits(userId: string | undefined, personId: string, on: boolean): boolean {
  const [fits, setFits] = useState(false);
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
  return fits;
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
  const person = useLiveQuery(() => db.people.get(personId), [personId]);
  const on = !!chat?.warmUp && chat.stage === 'warming';
  const fits = useWarmUpFits(user?.id, personId, on);
  if (!fits || on || warmUpPressLabel(person) !== 'Warm up') return null;
  return (
    <StartWarmUpButton
      personId={personId}
      source="manual"
      variant="glass"
      data-testid="person-start-warmup"
    />
  );
}
