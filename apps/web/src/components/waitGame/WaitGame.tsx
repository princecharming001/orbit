/**
 * A small pixel game that keeps a student company while Orbit works: mounted under a working line (a chat reply, a
 * Find people search), it shows once the wait passes about three seconds and goes the moment the parent unmounts it,
 * that is, when the result arrives. If the student played, a toast then says "Done. Score 42."
 *
 * Its slot is held from the start, so nothing moves when the game appears. In the chat (`fill`) it takes the chat's
 * width and most of the window's height, and the game is drawn as big as that allows; elsewhere it is one strip, 90
 * pixels tall and 320 wide (the full width on a phone). The game's code is its own chunk (SpaceGame.tsx), fetched when a wait begins, never on the first page
 * load; if that chunk cannot load, the slot just stays empty. Nothing in it calls the network or sends anything.
 */
import { type ComponentType, lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import { useToast } from '../../ui';
import type { LeftFocus, SpaceGameProps } from './SpaceGame';

const Nothing: ComponentType<SpaceGameProps> = () => null;
const load = (): Promise<{ default: ComponentType<SpaceGameProps> }> =>
  import('./SpaceGame').catch(() => ({ default: Nothing }));
const SpaceGame = lazy(load);

/** How long a wait runs before the game shows. */
export const WAIT_GAME_DELAY_MS = 3000;

// memo: the chat redraws its thread many times a second while it works; the game has no reason to redraw with it
export const WaitGame = memo(function WaitGame({
  delayMs = WAIT_GAME_DELAY_MS,
  fill = false,
  hold = true,
}: {
  delayMs?: number;
  fill?: boolean;
  /**
   * Keep the slot's room from the start (the default), so nothing moves when the game shows. Off, there is no room
   * until the game shows: an answer that arrives in a second never opened a blank window first (the chat holds the
   * question at the top of the thread, so what opens below it moves nothing the student is reading).
   */
  hold?: boolean;
}) {
  const [shown, setShown] = useState(delayMs <= 0);
  const scoreRef = useRef<number | undefined>(undefined);
  const leftRef = useRef<LeftFocus | undefined>(undefined);
  const { push } = useToast();
  const pushRef = useRef(push);
  pushRef.current = push;

  // what starting the wait left focused, so Space plays at once instead of typing there or pressing Stop
  useEffect(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return;
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    leftRef.current = { el, value: field ? el.value : undefined };
  }, []);

  useEffect(() => {
    // fetch the game's chunk now, so it is ready when the box shows
    void load();
    if (delayMs <= 0) return;
    const t = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(t);
  }, [delayMs]);

  // the result arrived (the parent unmounted us): if the student played, one quiet line with the score
  useEffect(
    () => () => {
      const score = scoreRef.current;
      if (score !== undefined) pushRef.current({ text: `Done. Score ${score}.` });
    },
    [],
  );

  if (!hold && !shown) return null;
  return (
    <div
      className={fill ? 'h-[clamp(220px,calc(100dvh-380px),440px)] w-full' : 'h-[90px] w-full sm:w-[320px]'}
      data-testid="wait-game-slot"
    >
      {shown ? (
        <Suspense fallback={null}>
          <SpaceGame scoreRef={scoreRef} leftRef={leftRef} fill={fill} />
        </Suspense>
      ) : null}
    </div>
  );
});
