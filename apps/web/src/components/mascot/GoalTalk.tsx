/**
 * The questions Orbi asks once: taps, one thing on screen at a time, in the same window it always talks in. They
 * follow from why somebody is here (orbiPaths.ts), so a founder and a student after an internship are asked
 * different things, and both end at a day Orbi suggests with a number to nudge on each line. Every answer is kept as
 * it is given, so closing it half way loses nothing.
 */
import {
  ArrowUpRight,
  Bookmark,
  Briefcase,
  CalendarDays,
  Check,
  Clock,
  Coffee,
  Compass,
  CornerUpLeft,
  Eye,
  GraduationCap,
  HelpCircle,
  MessageCircle,
  Minus,
  Pencil,
  Plus,
  Rocket,
  Users,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BLOCKS,
  cycleChoices,
  DAY_NAMES,
  type DailyGoal,
  daysWords,
  inStep,
  likelyCycle,
} from '../../engine/orbiGoals';
import {
  ABOUT,
  type ActIcon,
  actsFor,
  asksWhen,
  asksWho,
  keepActs,
  MOST_A_DAY,
  MOST_COUNTED,
  ONGOING,
  PICKS_FIELDS,
  REASON_KEYS,
  REASONS,
  type Reason,
  toggleAct,
  WHO,
  whenChoices,
} from '../../engine/orbiPaths';
import { cx, FunctionPicker } from '../../ui';
import { reduced } from './useMotion';

const FILL_MS = 280;
export const GOAL_STEPS = ['why', 'who', 'when', 'day', 'days', 'blocks', 'goal'] as const;
type Step = (typeof GOAL_STEPS)[number];

const picked = (g: DailyGoal): Reason[] => REASON_KEYS.filter((r) => g.reasons?.includes(r));
/** The questions this person gets: who and when are left out where nothing they picked has one. */
export function stepsOf(g: DailyGoal): Step[] {
  const r = picked(g);
  return GOAL_STEPS.filter((s) => (s === 'who' ? r.some(asksWho) : s === 'when' ? r.some(asksWhen) : true));
}
/** The first thing not answered yet. */
export function stepOf(g: DailyGoal): Step {
  if (!g.reasons?.length) return 'why';
  const steps = stepsOf(g);
  const at = steps.find((s) => s === g.at);
  return at ?? steps[1]!;
}

const WHY_ICON: Record<Reason, typeof Briefcase> = {
  work: Briefcase,
  explore: Compass,
  build: Rocket,
  research: GraduationCap,
  people: Users,
  look: Eye,
  other: Plus,
};
const ACT_ICON: Record<ActIcon, typeof Briefcase> = {
  write: Pencil,
  talk: MessageCircle,
  answer: CornerUpLeft,
  due: Clock,
  call: CalendarDays,
  save: Bookmark,
  catch: Coffee,
  ask: HelpCircle,
  reach: ArrowUpRight,
};
/** A reason in a word, in front of its date. */
const TAG: Record<Reason, string> = {
  work: 'Job',
  explore: 'Exploring',
  build: 'Building',
  research: 'Research',
  people: 'People',
  look: 'Looking',
  other: 'Yours',
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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

/** The ring as it will fill: a stretch for each piece of the day. */
function DayRing({ pieces }: { pieces: number }) {
  const n = Math.max(pieces, 1);
  const round = 2 * Math.PI * 24;
  const gap = n > 1 ? 9 : 0;
  const len = round / n - gap;
  return (
    <svg className="goal-ring" viewBox="0 0 60 60" aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <circle
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces have no other name here
          key={i}
          cx="30"
          cy="30"
          r="24"
          strokeDasharray={`${len} ${round - len}`}
          strokeDashoffset={-(i * (round / n)) - gap / 2}
          style={{ '--i': i, opacity: 1 - (i / n) * 0.62 } as CSSProperties}
        />
      ))}
    </svg>
  );
}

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
  const steps = stepsOf(goal);
  const [step, setStep] = useState<Step>(steps.includes(from) ? from : 'why');
  const [back, setBack] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now] = useState(() => new Date());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** each answer, with what the rest of Orbit reads kept in step */
  const put = (patch: Partial<DailyGoal>) => {
    const next = { ...goal, ...patch };
    const acts = keepActs(next.acts, next);
    onGoal({ ...patch, acts, ...inStep({ ...next, acts }) });
  };

  const at = Math.max(steps.indexOf(step), 0);
  const go = (by: 1 | -1) => {
    clearTimeout(timer.current);
    const to = steps[at + by];
    if (!to) return;
    setBack(by < 0);
    setStep(to);
    onStep(to);
    put({ at: to });
  };

  const reasons = picked(goal);
  const cycles = cycleChoices(now, gradYear).map((c) => c.label);
  const other = reasons.includes('other');
  const acts = actsFor(goal);
  const chosen = goal.acts ?? [];
  const counted = chosen.filter((p) => acts.find((a) => a.k === p.k)?.counted).length;
  /** what is picked when the card comes up: the season that fits them for work, going on for the rest */
  const whenOf = (r: Reason): string =>
    goal.when?.[r] ??
    (r === 'work' ? likelyCycle(cycleChoices(now, gradYear), savedCycle, goal.hope) : ONGOING);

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
  }, [step]);

  const ask = (words: string, body: ReactNode, next: { on: boolean; run?: () => void; label?: string }) => (
    <>
      <div className="goal-far" aria-hidden>
        {steps.map((s, i) => (
          <i key={s} data-at={i < at ? 'done' : i === at ? 'now' : undefined} />
        ))}
      </div>
      <h2 ref={title} id="goal-question" tabIndex={-1} data-testid="goal-question">
        {words}
      </h2>
      {body && (
        <div role="group" aria-labelledby="goal-question">
          {body}
        </div>
      )}
      <div className="goal-foot">
        <button
          type="button"
          className="mascot-go"
          disabled={!next.on || saving}
          onClick={next.run ?? (() => go(1))}
          data-testid="goal-next"
        >
          {next.label ?? 'Next'}
        </button>
        {at > 0 && (
          <button type="button" className="goal-quiet" onClick={() => go(-1)} data-testid="goal-back">
            Back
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

  /** one reason's choices under its own name, the name left out when it is the only one */
  const under = (r: Reason, many: boolean, inside: ReactNode) => (
    <section key={r} className="goal-about">
      {many && <h3>{r === 'other' && goal.hopeWords?.trim() ? cap(goal.hopeWords.trim()) : ABOUT[r]}</h3>}
      {inside}
    </section>
  );

  const body = () => {
    switch (step) {
      case 'why':
        return ask(
          'Yo, what brings you to Orbit?',
          <div className="goal-tiles">
            {REASONS.map(([k, l]) => {
              const Icon = WHY_ICON[k];
              const on = reasons.includes(k);
              return (
                <button
                  key={k}
                  type="button"
                  className="goal-tile"
                  data-wide={k === 'other' || undefined}
                  aria-pressed={on}
                  onClick={() => put({ reasons: on ? reasons.filter((r) => r !== k) : [...reasons, k] })}
                  data-testid={`goal-${k}`}
                >
                  <span>
                    <Icon size={16} strokeWidth={1.7} aria-hidden />
                  </span>
                  {l}
                </button>
              );
            })}
            {other && (
              <input
                // biome-ignore lint/a11y/noAutofocus: opened by the student's own press on "Something else"
                autoFocus
                className="goal-words"
                value={goal.hopeWords ?? ''}
                maxLength={200}
                placeholder="Like what?"
                aria-label="What brings you here"
                onChange={(e) => put({ hopeWords: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && go(1)}
                data-testid="goal-words"
              />
            )}
          </div>,
          { on: reasons.length > 0 && (!other || !!goal.hopeWords?.trim() || reasons.length > 1) },
        );
      case 'who': {
        // the short lists first: a long list of fields under them never hides one
        const asked = [...reasons.filter(asksWho)].sort(
          (a, b) => Number(PICKS_FIELDS.includes(a)) - Number(PICKS_FIELDS.includes(b)),
        );
        const many = asked.length > 1;
        return ask(
          !many && asked[0] === 'work'
            ? 'What kind of work are you going for?'
            : !many && asked[0] === 'explore'
              ? 'What are you curious about?'
              : 'Who do you wanna reach?',
          <div className="goal-field">
            {asked.map((r) =>
              under(
                r,
                many,
                PICKS_FIELDS.includes(r) ? (
                  <FunctionPicker
                    value={r === 'work' ? functions : (goal.who?.[r] ?? [])}
                    onChange={r === 'work' ? onFunctions : (next) => put({ who: { ...goal.who, [r]: next } })}
                    testIdPrefix={`goal-fn-${r}`}
                    variant="pill"
                  />
                ) : (
                  <div className="goal-pills">
                    {WHO[r]!.map(([k, l]) => {
                      const had = goal.who?.[r] ?? [];
                      const on = had.includes(k);
                      return (
                        <Pill
                          key={k}
                          id={`who-${k}`}
                          on={on}
                          onClick={() =>
                            put({ who: { ...goal.who, [r]: on ? had.filter((x) => x !== k) : [...had, k] } })
                          }
                        >
                          {l}
                        </Pill>
                      );
                    })}
                  </div>
                ),
              ),
            )}
          </div>,
          { on: true },
        );
      }
      case 'when': {
        const asked = reasons.filter(asksWhen);
        return ask(
          'By when?',
          asked.map((r) =>
            under(
              r,
              asked.length > 1,
              <div className="goal-seg" role="radiogroup" aria-label={ABOUT[r]}>
                {whenChoices(r, now, cycles).map((w) => (
                  // biome-ignore lint/a11y/useSemanticElements: one of a few to tap, drawn as a track
                  <button
                    key={w}
                    type="button"
                    role="radio"
                    aria-checked={whenOf(r) === w}
                    onClick={() => put({ when: { ...goal.when, [r]: w } })}
                    data-testid={`goal-when-${r}-${w}`}
                  >
                    {w}
                  </button>
                ))}
              </div>,
            ),
          ),
          {
            on: true,
            run: () => {
              put({ when: Object.fromEntries(asked.map((r) => [r, whenOf(r)])) });
              go(1);
            },
          },
        );
      }
      case 'day':
        return ask(
          'What would you wanna get done on a normal day?',
          <div className="goal-rows">
            {acts.map((a) => {
              const Icon = ACT_ICON[a.icon];
              const on = chosen.some((p) => p.k === a.k);
              const full = !on && a.counted && counted >= MOST_COUNTED;
              return (
                <button
                  key={a.k}
                  type="button"
                  className="goal-row"
                  aria-pressed={on}
                  aria-disabled={full || undefined}
                  onClick={() => !full && put({ acts: toggleAct(chosen, a.k, goal) })}
                  data-testid={`goal-act-${a.k}`}
                >
                  <span>
                    <Icon size={16} strokeWidth={1.7} aria-hidden />
                  </span>
                  <b>{a.label}</b>
                  <i>{on && <Check size={13} strokeWidth={3} aria-hidden />}</i>
                </button>
              );
            })}
          </div>,
          { on: chosen.length > 0 },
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
                  put({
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
          'What usually gets in the way?',
          <div className="goal-pills">
            {BLOCKS.map(([k, l]) => (
              <Pill
                key={k}
                id={k}
                on={goal.blocks.includes(k)}
                onClick={() =>
                  put({
                    blocks: goal.blocks.includes(k)
                      ? goal.blocks.filter((x) => x !== k)
                      : BLOCKS.map(([b]) => b).filter((b) => b === k || goal.blocks.includes(b)),
                  })
                }
              >
                {l}
              </Pill>
            ))}
            <Pill id="nothing" on={false} onClick={() => (put({ blocks: [] }), go(1))}>
              Nothing really
            </Pill>
          </div>,
          { on: goal.blocks.length > 0 },
        );
      case 'goal': {
        const lines = acts.flatMap((a) => {
          const p = chosen.find((x) => x.k === a.k);
          return p ? [{ a, n: p.n }] : [];
        });
        const set = (k: string, n: number) =>
          put({
            acts: chosen.map((p) => (p.k === k ? { ...p, n: Math.min(Math.max(n, 1), MOST_A_DAY) } : p)),
          });
        const dated = reasons.filter(asksWhen);
        return ask(
          "Okay so, here's a day I think you can actually do. That right?",
          <>
            <div className="goal-lines">
              <DayRing pieces={lines.length} />
              <ul>
                {lines.map(({ a, n }) => (
                  <li key={a.k}>
                    <span>{a.label}</span>
                    {a.counted ? (
                      <span className="goal-count" role="group" aria-label={a.label}>
                        <button
                          type="button"
                          aria-label="One less"
                          disabled={n <= 1}
                          onClick={() => set(a.k, n - 1)}
                          data-testid={`goal-less-${a.k}`}
                        >
                          <Minus size={14} strokeWidth={2.2} aria-hidden />
                        </button>
                        <b key={n} aria-live="polite" data-testid={`goal-n-${a.k}`}>
                          {n}
                        </b>
                        <button
                          type="button"
                          aria-label="One more"
                          disabled={n >= MOST_A_DAY}
                          onClick={() => set(a.k, n + 1)}
                          data-testid={`goal-more-${a.k}`}
                        >
                          <Plus size={14} strokeWidth={2.2} aria-hidden />
                        </button>
                      </span>
                    ) : (
                      <em>{a.whenever}</em>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div className="goal-when">
              <span>{cap(daysWords(goal.days).replace(/([A-Z][a-z]{2})[a-z]*day/g, '$1'))}</span>
              {dated.map((r) => {
                const w = whenOf(r) === ONGOING ? 'ongoing' : whenOf(r);
                return <span key={r}>{dated.length > 1 ? `${TAG[r]}: ${w}` : cap(w)}</span>;
              })}
            </div>
            {failed && (
              <p className="goal-failed" role="alert">
                That didn't save. Try again?
              </p>
            )}
          </>,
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
        <div key={step} className={cx('goal-step', back && 'goal-step-back')}>
          {body()}
        </div>
      </div>
    </div>
  );
}
