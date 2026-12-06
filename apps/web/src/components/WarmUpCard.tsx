/**
 * A chat's LinkedIn warm-up on the person's page: where it stands in one line, the bar, and the same timeline the
 * pipeline card opens (WarmUpTimeline.tsx): each step with its time, the words of the connection note and of the
 * follow-up (the student's to change until the request goes), and Send request now, Stop and Write instead.
 *
 * A warm-up Orbit runs asks nothing of the student. A by-hand one (the local copy, or LinkedIn not connected) lists
 * the steps as theirs, with "Run it" when Orbit can run it and "Connect LinkedIn and Orbit runs this for you" when
 * it cannot yet.
 */
import type { CoffeeChat, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { autoWarmUpMode, demoRunNextStep, stopWarmUp } from '../engine/warmupAuto';
import { followUpAfterRequest } from '../engine/warmupSend';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { Card, useToast } from '../ui';
import { WarmUpProgress, warmUpProgressSteps } from './WarmUpProgress';
import { WarmUpTimeline, warmUpStatusLine } from './WarmUpTimeline';

/** Whether Orbit can run warm-ups for this student right now (asked once per mount; false until known). */
export function useAutoWarmUp(user: Pick<User, 'id'> | undefined): boolean {
  const [on, setOn] = useState(false);
  const id = user?.id;
  useEffect(() => {
    let alive = true;
    if (!id) return;
    void autoWarmUpMode({ id })
      .then((m) => alive && setOn(!!m))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  return on;
}

/** How long "Stop warm-up" waits, with an Undo, before it stops anything (a stop on LinkedIn cannot be taken back). */
export const STOP_WARMUP_GRACE_MS = 6000;
/** Warm-ups with a stop on its way, by chat: a second tap on the same one does nothing. */
const stopsOnTheWay = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Stop a warm-up from anywhere it is listed. Nothing is stopped for the first few seconds: the toast says so and has
 * Undo, because a warm-up Orbit runs cannot be started again where it left off. Then it is stopped and the toast says
 * what happened.
 */
export function useStopWarmUp(user: Pick<User, 'id'> | undefined) {
  const toast = useToast();
  const [stopping, setStopping] = useState<string>();
  const stop = (chat: Pick<CoffeeChat, 'id'>, firstName: string) => {
    if (!user || stopsOnTheWay.has(chat.id)) return;
    setStopping(chat.id);
    const timer = setTimeout(() => {
      stopsOnTheWay.delete(chat.id);
      void (async () => {
        try {
          const r = await stopWarmUp(user, chat.id);
          // the countdown toast ("Stopping...") is replaced by this one, never left beside it with its Undo (PL-23)
          const about = `warmup-stop:${chat.id}`;
          toast.push(
            r.ok
              ? {
                  text: `Stopped the warm-up for ${firstName}. Nothing more will be done on LinkedIn.`,
                  tone: 'good',
                  about,
                }
              : { text: r.message, tone: 'bad', about },
          );
        } finally {
          setStopping((id) => (id === chat.id ? undefined : id));
        }
      })();
    }, STOP_WARMUP_GRACE_MS);
    stopsOnTheWay.set(chat.id, timer);
    toast.push({
      text: `Stopping the warm-up for ${firstName}.`,
      about: `warmup-stop:${chat.id}`,
      ttl: STOP_WARMUP_GRACE_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          clearTimeout(timer);
          stopsOnTheWay.delete(chat.id);
          setStopping((id) => (id === chat.id ? undefined : id));
        },
      },
    });
  };
  return { stop, stopping };
}

export function WarmUpCard({
  user,
  person,
  chat,
  now = new Date(),
}: {
  user: User;
  person: Person;
  chat: CoffeeChat;
  now?: Date;
}) {
  const canAuto = useAutoWarmUp(user);
  const kept = useLiveQuery(async () => (await followUpAfterRequest(person.id)) ?? null, [person.id]);
  const plan = chat.warmUp;
  if (!plan) return null;
  const auto = plan.auto;
  return (
    <Card data-testid="warmup-card">
      {/* who runs it, for a test and for a style: Orbit (running, done, stopped) or the student (manual) */}
      <div
        className="mb-2 flex flex-wrap items-baseline gap-x-2"
        data-testid="warmup-state"
        data-auto={auto?.status ?? 'manual'}
      >
        <span className="font-medium">LinkedIn warm-up</span>
        <span className="text-[12.5px] text-ink-3" data-testid="warmup-line">
          {warmUpStatusLine({ chat, person, now, tz: user.timezone, followUp: kept })}
        </span>
      </div>
      <WarmUpProgress
        steps={warmUpProgressSteps({ plan, firstName: person.firstName, now, tz: user.timezone })}
        auto={!!auto && auto.status !== 'stopped'}
        plain
        className="mb-3"
      />
      <WarmUpTimeline
        user={user}
        person={person}
        chat={chat}
        now={now}
        canAuto={canAuto}
        onProfile
        className="text-[13px]"
      />
      {auto?.status === 'running' && usesMockConnectors(user.id) && (
        <button
          type="button"
          className="mt-2 text-[12px] text-ink-3 underline"
          onClick={() => void demoRunNextStep(user, auto.runId)}
          data-testid="warmup-demo-next"
        >
          Sample student: run the next step now
        </button>
      )}
    </Card>
  );
}
