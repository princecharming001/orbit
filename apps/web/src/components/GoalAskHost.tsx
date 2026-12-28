/**
 * Orbi's few questions about the student's goal, for everyone: where Orbi itself is on screen (the `mascot` switch) it
 * asks them in its own window; everywhere else they come up here, in a plain window, right after the walkthrough (or
 * on the next visit, once the walkthrough is behind them and the questions are not). Closed half way is "Later":
 * nothing else waits on them after that (firstSteps.ts).
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';
import { DEMO_USER_ID } from '../engine/demoUser';
import { useFeature } from '../engine/features';
import { changeGoal, type DailyGoal, readGoal, saveGoal, shouldAsk } from '../engine/orbiGoals';
import { saveGoals } from '../engine/settings';
import { useSession } from '../state/session';
import { Modal } from '../ui';
import { walkSeenKey } from './firstSteps';
import { GoalTalk, stepOf } from './mascot/GoalTalk';
import { onAskGoals } from './mascot/openMascot';
import { goalsHeldBack } from './tour/automated';
import './mascot/mascot.css';

const NO_WORK: string[] = [];

export function GoalAskHost() {
  const { user, userId } = useSession();
  const orbi = useFeature('mascot', userId);
  const [goal, setGoal] = useState<DailyGoal>();
  const [from, setFrom] = useState<ReturnType<typeof stepOf>>('why');
  const targets = useLiveQuery(async () => (userId ? await db.goals.get(userId) : undefined), [userId]);
  const walked = useLiveQuery(
    async () => (userId ? !!(await db.kv.get(walkSeenKey(userId)).catch(() => undefined)) : false),
    [userId],
  );
  const mine = !!userId && userId !== DEMO_USER_ID && !!user?.onboardingCompletedAt && !orbi;
  const start = useRef(() => {});
  start.current = () => {
    if (!mine || !userId || goalsHeldBack() || goal) return;
    const g = readGoal(userId);
    if (!shouldAsk(g)) return;
    setFrom(stepOf(g));
    setGoal(g);
  };
  // asked for by the walkthrough's end
  useEffect(() => onAskGoals(() => start.current()), []);
  // a visit after the walkthrough with the questions never answered nor put off: they come up by themselves, once
  const tried = useRef(false);
  useEffect(() => {
    if (!mine || !walked || tried.current || !userId) return;
    tried.current = true;
    if (readGoal(userId).putOff > 0) return;
    const t = setTimeout(() => {
      if (!document.querySelector('[role="dialog"]')) start.current();
    }, 1500);
    return () => clearTimeout(t);
  }, [mine, walked, userId]);
  if (!goal || !user) return null;
  const later = () => {
    changeGoal(user.id, { putOff: readGoal(user.id).putOff + 1 });
    setGoal(undefined);
  };
  return (
    <Modal open onClose={later} width={480} keepOnBackdrop>
      <div data-testid="goal-ask">
        <GoalTalk
          goal={goal}
          functions={targets?.targetFunctions ?? NO_WORK}
          savedCycle={targets?.cycleLabel}
          gradYear={user.graduationYear}
          from={from}
          onStep={setFrom}
          onGoal={(patch) => setGoal(changeGoal(user.id, patch))}
          onFunctions={(next) => void saveGoals(user.id, { targetFunctions: next })}
          onDone={async () => {
            await saveGoal(user, goal);
            setGoal(undefined);
            return true;
          }}
          onLater={later}
        />
      </div>
    </Modal>
  );
}
