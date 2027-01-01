/**
 * What the shell keeps ready over any page and the first page never needs: the queue that sends messages, and the
 * cards that open over a page (the first load, Prep, the warm-up plan, the morning brief, the week's review, the walkthrough). AppShell
 * downloads this once the first page is up, or at once when the address asks for one of them (`?prep=`). They are
 * mounted one after another, each in an idle moment, so they never add up to one long freeze.
 */
import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { idle } from '../lib/afterOpen';
import { inWalkFrame } from '../walkFrame';
import { RatePrompt } from './account/RatePrompt';
import { LinkedInProgressBanner } from './LinkedInProgressBanner';
import { MorningBrief } from './MorningBrief';
import { OutboxScheduler } from './OutboxScheduler';
import { PrepHost } from './people/PrepHost';
import { FirstLoadGate } from './sync/FirstLoadGate';
import { WarmUpPlanSheet } from './WarmUpPlanView';
import { WeekReviewLauncher } from './WeekReview';
import { WalkHost } from './walk/WalkHost';

/** Draws the first of its children, then one more at each idle moment. */
export function OneByOne({ children, onDone }: { children: ReactNode[]; onDone?: () => void }) {
  const [shown, setShown] = useState(1);
  const all = shown >= children.length;
  useEffect(() => {
    if (all) {
      onDone?.();
      return;
    }
    let live = true;
    idle(() => live && setShown((n) => n + 1), 1000);
    return () => {
      live = false;
    };
  }, [shown, all, onDone]);
  return <>{children.slice(0, shown)}</>;
}

/** the walkthrough itself: only in its own frame, or on the dev server that shows nothing else */
const Walk = lazy(() => import('./walk/Notes'));
/** Orbi's goal questions for students without Orbi: its window and engine load only here, after the first page */
const GoalAskHost = lazy(() =>
  import('./GoalAskHost')
    .then((m) => ({ default: m.GoalAskHost }))
    // offline when the shell came up: nothing over the page, and the questions are asked on the next open
    .catch(() => ({ default: () => null })),
);
const walking = inWalkFrame || (import.meta.env.DEV && import.meta.env.VITE_ORBIT_WALK === '1');

export default function ShellHosts() {
  // during the walkthrough nothing opens over the page by itself (the morning brief, the week's review, the
  // rating ask): it would cover the step and leave nothing to press. Prep stays, a lesson opens it
  if (walking)
    return (
      <>
        <Suspense fallback={null}>
          <Walk />
        </Suspense>
        <OneByOne>{[<PrepHost key="prep" />, <OutboxScheduler key="outbox" />]}</OneByOne>
      </>
    );
  return (
    <>
      <OneByOne>
        {[
          // a new student's Orbit is covered until everything is in; nothing else opens by itself over it
          <FirstLoadGate key="first-load" />,
          // a card asked for in the address first, then messages waiting out their undo window
          <PrepHost key="prep" />,
          <OutboxScheduler key="outbox" />,
          <WarmUpPlanSheet key="plan" />,
          <LinkedInProgressBanner key="linkedin" />,
          <WalkHost key="tour" />,
          <Suspense key="goals" fallback={null}>
            <GoalAskHost />
          </Suspense>,
          <MorningBrief key="morning" />,
          <WeekReviewLauncher key="week" />,
          <RatePrompt key="rate" />,
        ]}
      </OneByOne>
    </>
  );
}
