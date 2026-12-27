/**
 * What the shell keeps ready over any page and the first page never needs: the queue that sends messages, and the
 * cards that open over a page (Prep, the warm-up plan, the morning brief, the week's review, the tour). AppShell
 * downloads this once the first page is up, or at once when the address asks for one of them (`?prep=`). They are
 * mounted one after another, each in an idle moment, so they never add up to one long freeze.
 */
import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { idle } from '../lib/afterOpen';
import { RatePrompt } from './account/RatePrompt';
import { LinkedInProgressBanner } from './LinkedInProgressBanner';
import { MorningBrief } from './MorningBrief';
import { OutboxScheduler } from './OutboxScheduler';
import { PrepHost } from './people/PrepHost';
import { TourHost } from './tour/Tour';
import { WarmUpPlanSheet } from './WarmUpPlanView';
import { WeekReviewLauncher } from './WeekReview';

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

/** the new walkthrough, tried out on this computer only (`/walkthrough` starts it) */
const Walk = import.meta.env.DEV ? lazy(() => import('./walk/Walk')) : undefined;
const walking = () => {
  try {
    return !!sessionStorage.getItem('orbit:walk');
  } catch {
    return false;
  }
};

export default function ShellHosts({ shortcut }: { shortcut: string }) {
  // during the walkthrough nothing opens over the page by itself (the morning brief, the week's review, the old tour, the
  // rating ask): it would cover the step and leave nothing to press. Prep stays, a lesson opens it
  if (Walk && walking())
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
      {Walk && walking() && (
        <Suspense fallback={null}>
          <Walk />
        </Suspense>
      )}
      <OneByOne>
        {[
          // a card asked for in the address first, then messages waiting out their undo window
          <PrepHost key="prep" />,
          <OutboxScheduler key="outbox" />,
          <WarmUpPlanSheet key="plan" />,
          <LinkedInProgressBanner key="linkedin" />,
          <MorningBrief key="morning" />,
          <TourHost key="tour" shortcut={shortcut} />,
          <WeekReviewLauncher key="week" />,
          <RatePrompt key="rate" />,
        ]}
      </OneByOne>
    </>
  );
}
