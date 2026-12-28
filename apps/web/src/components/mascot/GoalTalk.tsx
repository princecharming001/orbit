/**
 * The five questions Orbi asks once: taps, one thing on screen at a time, in the same window it always talks in. What
 * is picked fills, then the next one slides in. Every answer is kept as it is given, so closing it half way loses
 * nothing.
 */
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BLOCKS,
  cycleChoices,
  DAY_NAMES,
  type DailyGoal,
  fieldWords,
  HABITS,
  HOPES,
  likelyCycle,
  NOT_SURE,
  readBack,
  toggleHabit,
} from '../../engine/orbiGoals';
import { cx, FunctionPicker } from '../../ui';
import { reduced } from './useMotion';

const FILL_MS = 280;
export const GOAL_STEPS = ['hope', 'field', 'habits', 'days', 'blocks', 'back'] as const;
type Step = (typeof GOAL_STEPS)[number];

/** The first thing not answered yet. */
export function stepOf(g: DailyGoal): Step {
  if (!g.hope) return 'hope';
  if (!g.cycle) return 'field';
  if (!g.habits.length) return 'habits';
  if (!g.days.length) return 'days';
  if (!g.blocks.length) return 'blocks';
  return 'back';
}

const Pill = ({
  on,
  children,
  onClick,
  id,
}: {
  on: boolean;
  children: ReactNode;
  onClick: () => void;
  id: string;
}) => (
  <button type="button" className="goal-pill" aria-pressed={on} onClick={onClick} data-testid={`goal-${id}`}>
    {children}
  </button>
);

export function GoalTalk({
  goal,
  functions,
  savedCycle,
  gradYear,
  from,
  onGoal,
  onFunctions,
  onDone,
  onLater,
  onStep,
}: {
  goal: DailyGoal;
  functions: string[];
  savedCycle?: string;
  gradYear?: number;
  /** where it opens: the first question to change a goal, the first one not answered otherwise */
  from: Step;
  onGoal: (patch: Partial<DailyGoal>) => void;
  onFunctions: (next: string[]) => void;
  onDone: () => Promise<boolean>;
  /** where it is, so that it comes back there */
  onStep: (step: Step) => void;
  /** put off; without it (changing a goal) there is nothing to put off */
  onLater?: () => void;
}) {
  const [step, setStep] = useState<Step>(from);
  const [back, setBack] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  /** the field is said back; to change it, it is picked first and the cycle asked after, never both in one long list */
  const had = useRef(functions.length > 0);
  const [view, setView] = useState<'said' | 'picking' | 'picked'>(functions.length ? 'said' : 'picking');
  const [now] = useState(() => new Date());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const at = GOAL_STEPS.indexOf(step);
  const go = (by: 1 | -1) => {
    clearTimeout(timer.current);
    setBack(by < 0);
    setStep(GOAL_STEPS[at + by]!);
    onStep(GOAL_STEPS[at + by]!);
  };
  /** the pill is seen to fill before the next question comes */
  const thenNext = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => go(1), reduced() ? 0 : FILL_MS);
  };

  const cycles = cycleChoices(now, gradYear);
  const cycle = goal.cycle ?? likelyCycle(cycles, savedCycle, goal.hope);
  const field = fieldWords({ targetFunctions: functions });
  const other = step === 'hope' && goal.hope === 'other';

  // the window grows and shrinks with the question instead of jumping, and the new question is what has the keys
  const inner = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState<number>();
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const read = () => setTall(el.offsetHeight);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time a question comes up
  useEffect(() => {
    if (first.current) first.current = false;
    else title.current?.focus({ preventScroll: true });
    // on a short screen the window scrolls: a new question starts at its top
    const scroller = inner.current?.closest('.mascot-talk');
    if (scroller) scroller.scrollTop = 0;
  }, [step, view]);

  const turn = (to: typeof view, by: 1 | -1) => {
    setBack(by < 0);
    setView(to);
  };

  const ask = (
    words: string,
    body: ReactNode,
    next?: { on: boolean; run?: () => void; label?: string },
    before: () => void = () => go(-1),
  ) => (
    <>
      <h2 ref={title} id="goal-question" tabIndex={-1} data-testid="goal-question">
        {words}
      </h2>
      {body && (
        <div role="group" aria-labelledby="goal-question">
          {body}
        </div>
      )}
      <div className="goal-foot">
        {next && (
          <button
            type="button"
            className="mascot-go"
            disabled={!next.on || saving}
            onClick={next.run ?? (() => go(1))}
            data-testid="goal-next"
          >
            {next.label ?? 'Next'}
          </button>
        )}
        {at > 0 && (
          <button type="button" className="goal-quiet" onClick={before} data-testid="goal-back">
            {step === 'back' ? 'Change it' : 'Back'}
          </button>
        )}
        {at === 0 && onLater && (
          <button type="button" className="goal-quiet" onClick={onLater} data-testid="goal-later">
            Later
          </button>
        )}
      </div>
    </>
  );

  const body = () => {
    switch (step) {
      case 'hope':
        return ask(
          'What are you hoping this gets you?',
          <>
            <div className="goal-pills">
              {HOPES.map(([k, l]) => (
                <Pill
                  key={k}
                  id={k}
                  on={goal.hope === k}
                  onClick={() => {
                    onGoal({ hope: k });
                    if (k !== 'other') thenNext();
                    else clearTimeout(timer.current);
                  }}
                >
                  {l}
                </Pill>
              ))}
            </div>
            {other && (
              <input
                // biome-ignore lint/a11y/noAutofocus: opened by the student's own press on "Something else"
                autoFocus
                className="goal-words"
                value={goal.hopeWords ?? ''}
                maxLength={200}
                placeholder="Like what?"
                aria-label="What you are hoping for"
                onChange={(e) => onGoal({ hopeWords: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && go(1)}
                data-testid="goal-words"
              />
            )}
          </>,
          other ? { on: true } : undefined,
        );
      case 'field':
        if (view === 'picking')
          return ask(
            'What kind of work are you going for?',
            <div className="goal-field">
              <FunctionPicker
                value={functions}
                onChange={onFunctions}
                testIdPrefix="goal-fn"
                variant="pill"
              />
            </div>,
            { on: true, run: () => turn('picked', 1) },
            had.current ? () => turn('said', -1) : undefined,
          );
        return ask(
          view === 'said' && field ? `You said ${field}. Still right? And which cycle?` : 'And which cycle?',
          <>
            {view === 'said' && field && (
              <div className="goal-pills">
                <Pill id="field-yes" on onClick={() => undefined}>
                  Yes
                </Pill>
                <Pill id="field-change" on={false} onClick={() => turn('picking', 1)}>
                  Change
                </Pill>
              </div>
            )}
            <div
              className="goal-pills"
              data-second={(view === 'said' && !!field) || undefined}
              role="group"
              aria-label="Which cycle"
            >
              {[...cycles.map((c) => c.label), NOT_SURE].map((l) => (
                <Pill key={l} id={`cycle-${l}`} on={cycle === l} onClick={() => onGoal({ cycle: l })}>
                  {l}
                </Pill>
              ))}
            </div>
          </>,
          {
            on: true,
            run: () => {
              onGoal({ cycle });
              go(1);
            },
          },
          view === 'picked' ? () => turn('picking', -1) : undefined,
        );
      case 'habits':
        return ask(
          'What would you wanna accomplish on a normal day?',
          <div className="goal-pills">
            {HABITS.map(([k, l]) => (
              <Pill
                key={k}
                id={k}
                on={goal.habits.includes(k)}
                onClick={() => onGoal({ habits: toggleHabit(goal.habits, k) })}
              >
                {l}
              </Pill>
            ))}
          </div>,
          { on: goal.habits.length > 0 },
        );
      case 'days':
        return ask(
          'Which days?',
          <div className="goal-days">
            {DAY_NAMES.map((d, i) => (
              <button
                key={d}
                type="button"
                className="goal-day"
                aria-label={d}
                aria-pressed={goal.days.includes(i)}
                onClick={() =>
                  onGoal({
                    days: goal.days.includes(i)
                      ? goal.days.filter((x) => x !== i)
                      : [...goal.days, i].sort((a, b) => a - b),
                  })
                }
                data-testid={`goal-day-${i}`}
              >
                {d[0]}
              </button>
            ))}
          </div>,
          { on: goal.days.length > 0 },
        );
      case 'blocks':
        return ask(
          'Biggest problems?',
          <div className="goal-pills">
            {BLOCKS.map(([k, l]) => (
              <Pill
                key={k}
                id={k}
                on={goal.blocks.includes(k)}
                onClick={() =>
                  onGoal({
                    blocks: goal.blocks.includes(k)
                      ? goal.blocks.filter((x) => x !== k)
                      : BLOCKS.map(([b]) => b).filter((b) => b === k || goal.blocks.includes(b)),
                  })
                }
              >
                {l}
              </Pill>
            ))}
          </div>,
          { on: goal.blocks.length > 0 },
        );
      case 'back':
        return ask(
          readBack(goal, field),
          failed ? (
            <p className="goal-failed" role="alert">
              That didn't save. Try again?
            </p>
          ) : null,
          {
            on: true,
            label: "That's right",
            run: () => {
              setSaving(true);
              setFailed(false);
              void onDone()
                .catch(() => false)
                .then((ok) => {
                  setSaving(false);
                  setFailed(!ok);
                });
            },
          },
        );
    }
  };

  return (
    <div
      className="goal-talk"
      style={{ height: tall } as CSSProperties}
      data-testid="goal-talk"
      data-step={step}
    >
      <div ref={inner}>
        <div key={`${step}-${view}`} className={cx('goal-step', back && 'goal-step-back')}>
          {body()}
        </div>
      </div>
    </div>
  );
}
