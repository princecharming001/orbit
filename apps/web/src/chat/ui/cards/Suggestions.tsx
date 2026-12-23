/**
 * What to do next, as pills under an answer. A card no longer draws its own steps: it hands them to the turn it is
 * in, and the turn shows one row of pills (the model's own suggestions first, then the cards' steps) just above the
 * copy and retry row. A step pill does what the step always did (sends a message, runs in place, opens beside the
 * chat) and says so once done. A card drawn outside a turn (the side panel, a preview) keeps its pills at its foot.
 */
import { Check, Loader2 } from 'lucide-react';
import { createContext, useContext, useId, useLayoutEffect, useRef } from 'react';
import { cx } from '../../../ui';
import type { ChoiceOption, ResultEnvelope, StepRun } from '../../types';
import { CHOICE_PILL } from './Choices';
import { type NextStep, StepRunnerContext } from './parts';
import { useStepGo } from './stepGo';

type Send = (text: string) => Promise<void> | void;
type Runner = {
  origin?: string;
  run?: (step: { label: string; run: StepRun }) => Promise<ResultEnvelope>;
};

/** The steps one card offers its turn, with what a tap needs to run them as the card would. */
export interface StepOffer {
  id: string;
  /** the card's tool_use id: where it sits in the turn, and what a run is recorded against */
  origin?: string;
  steps: NextStep[];
  send: Send;
  runner: Runner;
}

export interface SuggestionCollector {
  offer: (o: StepOffer) => void;
  withdraw: (id: string) => void;
  /**
   * Whether a card is one of the turn's own. A card drawn inside another (what a button under one person on a routes
   * card wrote) is about that row: its steps stay with it.
   */
  owns: (origin?: string) => boolean;
}

/** Provided by each assistant turn; without one a card keeps its steps at its own foot. */
export const TurnSuggestionsContext = createContext<SuggestionCollector | null>(null);

/**
 * Hands a card's steps to the turn it is drawn in. True when a turn took them, so the card draws none itself.
 */
export function useOfferSteps(steps: NextStep[], send: Send): boolean {
  const collector = useContext(TurnSuggestionsContext);
  const runner = useContext(StepRunnerContext);
  const id = useId();
  const latest = useRef({ steps, send, runner });
  latest.current = { steps, send, runner };
  // the steps are rebuilt on every draw: only a change in what they are is told to the turn
  const signature = steps
    .map((s) => [s.label, s.message, s.open ?? '', s.run ? JSON.stringify(s.run) : ''].join('\u0001'))
    .join('\u0002');
  const origin = runner.origin;
  const canRun = !!runner.run;
  const handed = !!collector && collector.owns(origin);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the steps
  useLayoutEffect(() => {
    if (!collector || !handed || !signature) return;
    collector.offer({
      id,
      origin,
      steps: latest.current.steps,
      send: (text) => latest.current.send(text),
      runner: canRun ? { origin, run: (step) => latest.current.runner.run!(step) } : {},
    });
    return () => collector.withdraw(id);
  }, [collector, handed, id, signature, origin, canRun]);
  return handed;
}

/** One pill of a turn's row: the model's own suggestion, or a card's step with the card it came from. */
export interface Suggestion<C = unknown> {
  label: string;
  message: string;
  step?: NextStep;
  card?: C;
}

/** The most pills one turn shows: three, the most a person takes in at a glance (docs/SUGGESTIONS.md). */
export const SUGGESTIONS_MAX = 3;
/** With a card's own step to show, the model keeps this many of its suggestions, so the step has a place. */
const CHOICES_BESIDE_STEPS = 2;
/** The most steps one card adds, as a card always showed. */
const CARD_STEPS_MAX = 3;

/** Words as they compare: case, accents and punctuation aside. */
export const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * What a suggestion does, in broad strokes: an intro ask, prep, routes, adding something, or writing to someone
 * ("Write to", "Draft to", "Send ... note", "Follow up with", "Thank" are all one message to that person).
 */
const ACTIONS: [string, RegExp][] = [
  ['intro', /\bintro(?:s|duce|duction)?\b/i],
  ['prep', /\bprep(?:are)?\b/i],
  ['routes', /\b(?:routes?|way in(?:to)?|path)\b/i],
  ['add', /\b(?:add|track)\b/i],
  [
    'reach',
    /\b(?:write|draft|message|email|note|send|reach out|text|follow[ -]?up|nudge|check in|reply|thank|congratulate|report back|propose)\b/i,
  ],
];
const actionOf = (text: string) => ACTIONS.find(([, re]) => re.test(text))?.[0];

/** Capitalised words that are not somebody's name. */
const NOT_NAMES = new Set(['i', 'linkedin', 'instagram', 'gmail', 'orbit', 'people', 'drafts', 'map', 'x']);

/** Who or what a suggestion names: the first run of capitalised words after its opening word, in lower case. */
function namedIn(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const run: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!.replace(/^[("“]+|[)",.:;?”]+$/g, '').replace(/[’']s$/u, '');
    const name = /^\p{Lu}[\p{L}\p{M}'’.-]*$/u.test(w) && !NOT_NAMES.has(w.toLowerCase());
    if (name) run.push(plain(w));
    else if (run.length) break;
  }
  return run;
}

interface About {
  action: string;
  who: string[];
}

/** The action and who it is for, read from the pill's words, then from its message where the words name nobody. */
function aboutOf(label: string, message: string): About | undefined {
  const action = actionOf(label) ?? actionOf(message);
  if (!action) return undefined;
  const inLabel = namedIn(label);
  const inMessage = namedIn(message);
  // a step's pill says "Robert", its message "Robert Bly": the fuller name is the one to compare
  const who =
    !inLabel.length || (inMessage.length > inLabel.length && inMessage[0] === inLabel[0])
      ? inMessage
      : inLabel;
  return who.length ? { action, who } : undefined;
}

/** "robert" and "robert b" are one person; "robert b" and "robert k" are two. */
function sameWho(a: string[], b: string[]): boolean {
  if (a[0] !== b[0]) return false;
  if (a.length < 2 || b.length < 2) return true;
  return a[1]!.startsWith(b[1]!) || b[1]!.startsWith(a[1]!);
}

/**
 * The one row of pills for a turn: the model's own suggestions first, then each card's steps (`cards` in the order
 * they should count, the last card first), at most `max` in all. A pill that says the same as one already in the row
 * is left out: the same words or the same message (case and punctuation aside), or, between the model and a card or
 * between two cards, the same action for the same person ("Write to Robert" beside "Draft to Robert B"). What came
 * first stays, so the model's wording wins.
 */
export function mergeSuggestions<C extends { steps: NextStep[] }>(
  choices: ChoiceOption[],
  cards: C[],
  max = SUGGESTIONS_MAX,
): Suggestion<C>[] {
  const kept: { s: Suggestion<C>; from: number; label: string; message: string; about?: About }[] = [];
  const add = (s: Suggestion<C>, from: number) => {
    if (kept.length >= max) return;
    const label = plain(s.label);
    const message = plain(s.message);
    if (!label) return;
    const about = aboutOf(s.label, s.message);
    const twice = kept.some(
      (k) =>
        k.label === label ||
        (!!message && k.message === message) ||
        (k.from !== from &&
          !!about &&
          !!k.about &&
          k.about.action === about.action &&
          sameWho(k.about.who, about.who)),
    );
    if (!twice) kept.push({ s, from, label, message, about });
  };
  for (const c of choices) add({ label: c.label, message: c.message }, -1);
  cards.forEach((card, i) => {
    for (const step of card.steps.slice(0, CARD_STEPS_MAX))
      add({ label: step.label, message: step.message, step, card }, i);
  });
  return kept.map((k) => k.s);
}

/**
 * What a turn knows that decides its suggestions (ui/suggestFacts.ts reads it from the thread). The rules, and where
 * each comes from, are in docs/SUGGESTIONS.md.
 */
export interface TurnFacts {
  /** the answer did not finish (an error, a lost connection): the way on is Retry or Continue, nothing else */
  failed?: boolean;
  /** an approval is waiting on a card: Approve or Cancel is the one thing to press */
  awaiting?: boolean;
  /** a card asks which one was meant: its own options are the answer */
  clarifying?: boolean;
  /** the reply ends by asking the student something */
  asked?: boolean;
  /** who has a draft open in this turn: nothing offers to write to them again */
  drafting?: { id?: string; name?: string }[];
  /** pills the answers just before showed, by their plain words, and for how many answers in a row */
  passed?: ReadonlyMap<string, number>;
}

/** A way back ("Undo", "Show again") is always offered: it is the only place it lives. */
const TAKES_BACK = /^(?:undo|show again)\b/i;

/** Writing to someone whose draft is already open in this turn. */
function draftOpenFor(s: Suggestion, drafting: NonNullable<TurnFacts['drafting']>): boolean {
  if (!drafting.length) return false;
  const run = s.step?.run;
  if (run?.tool === 'create_draft') {
    const id = (run.input as { personId?: unknown }).personId;
    if (typeof id === 'string' && drafting.some((d) => d.id === id)) return true;
  }
  const about = aboutOf(s.label, s.message);
  if (about?.action !== 'reach') return false;
  return drafting.some((d) => {
    const who = d.name ? plain(d.name).split(' ').filter(Boolean) : [];
    return who.length > 0 && sameWho(about.who, who);
  });
}

/**
 * The suggestions a turn shows, or none: the one set of rules for the row of pills.
 *
 * 1. None when the answer failed, an approval is waiting, or a card is asking which one was meant.
 * 2. A reply that ends in a question shows the answers to it (the model's or the router's options) and nothing else.
 * 3. Otherwise next steps, most likely first: the model's own, then the last card's steps, then earlier cards'. A
 *    card's step keeps a place beside the model's (it acts on what is on screen, in one tap).
 * 4. One pill per thing to do (mergeSuggestions), and never what the turn already shows: no "Write to Maya" under
 *    Maya's open draft.
 * 5. A pill the last answer showed and the student passed over goes to the back; passed over twice in a row, it is
 *    not offered a third time. A way back (Undo) is exempt, and a turn that is only options keeps them.
 * 6. Three at most.
 */
export function planSuggestions<C extends { steps: NextStep[] }>(
  choices: ChoiceOption[],
  cards: C[],
  facts: TurnFacts = {},
  max = SUGGESTIONS_MAX,
): Suggestion<C>[] {
  if (facts.failed || facts.awaiting || facts.clarifying) return [];
  if (facts.asked && choices.length) return mergeSuggestions(choices, [], max);
  const hasSteps = cards.some((c) => c.steps.length > 0);
  const all = mergeSuggestions(
    hasSteps ? choices.slice(0, CHOICES_BESIDE_STEPS) : choices,
    cards,
    Number.POSITIVE_INFINITY,
  ).filter((s) => !draftOpenFor(s, facts.drafting ?? []));
  const streak = (s: Suggestion<C>) =>
    TAKES_BACK.test(s.label) ? 0 : (facts.passed?.get(plain(s.label)) ?? 0);
  const ranked = [...all.filter((s) => streak(s) === 0), ...all.filter((s) => streak(s) === 1)];
  // a turn that is only options (Orbit did not follow, and says "tap one") never ends up with none to tap
  if (!ranked.length && !hasSteps) return all.slice(0, max);
  return ranked.slice(0, max);
}

const ROW = 'flex flex-wrap gap-2';

/**
 * A card's step as a suggestion pill, the same look as the model's own. It waits while a turn runs. Once done it
 * says what it did: a result beside the chat opens again from the pill, and a step that ran in place is plain words
 * with a tick, no longer a button.
 */
export function StepSuggestion({ step, send }: { step: NextStep; send: Send }) {
  const g = useStepGo(step, send);
  const done = g.state === 'done';
  const reopens = done && (g.mode === 'panel' || g.mode === 'open');
  if (done && g.mode === 'place')
    return (
      <span
        className="type-chip inline-flex min-h-10 max-w-full items-center gap-1.5 px-1 text-ink-3"
        data-testid="next-step"
        data-suggestion="step"
        data-state="done"
        data-mode={g.mode}
        aria-live="polite"
      >
        <Check size={13} strokeWidth={2.5} aria-hidden className="shrink-0 text-accent" />
        {g.doneLabel}
      </span>
    );
  return (
    <span className="inline-flex max-w-full flex-col">
      <button
        type="button"
        className={cx(CHOICE_PILL, 'inline-flex items-center gap-1.5')}
        disabled={g.blocked || (g.state === 'running' && g.mode !== 'panel')}
        aria-busy={g.state === 'running'}
        title={g.mode === 'panel' || g.mode === 'open' ? 'Opens beside the chat' : step.message}
        data-testid="next-step"
        data-suggestion="step"
        data-state={g.state}
        data-mode={g.mode}
        onClick={g.go}
      >
        {g.state === 'running' && <Loader2 size={13} aria-hidden className="shrink-0 animate-spin" />}
        {done && g.mode !== 'send' ? g.doneLabel : step.label}
        {reopens && <span className="text-ink-3">Open</span>}
      </button>
      {g.state === 'failed' && g.error && (
        <span className="px-1 pt-1 text-[12.5px] text-bad" data-testid="next-step-error">
          {g.error}
        </span>
      )}
    </span>
  );
}

/** A card's steps at its own foot, for a card drawn outside a turn: the same pills, no heading, no rules. */
export function CardSuggestions({ steps, send }: { steps: NextStep[]; send: Send }) {
  const list = steps.slice(0, CARD_STEPS_MAX);
  if (!list.length) return null;
  return (
    <div className={cx(ROW, 'mt-3')} role="group" aria-label="Suggestions" data-testid="next-steps">
      {list.map((s) => (
        <StepSuggestion key={s.label} step={s} send={send} />
      ))}
    </div>
  );
}

/** What a step of an older turn left behind: nothing, unless it was done ("Added to targets", a draft to open). */
function StepTrace({ step, send }: { step: NextStep; send: Send }) {
  const g = useStepGo(step, send);
  if (g.state !== 'done' || g.mode === 'send' || g.mode === 'open') return null;
  const words = (
    <>
      <Check size={13} aria-hidden className="shrink-0" />
      {g.doneLabel}
    </>
  );
  if (g.mode === 'place')
    return (
      <span
        className="inline-flex items-center gap-1.5"
        data-testid="next-step"
        data-suggestion="step"
        data-state="done"
        data-mode={g.mode}
      >
        {words}
      </span>
    );
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 rounded-[4px] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      title="Opens beside the chat"
      data-testid="next-step"
      data-suggestion="step"
      data-state="done"
      data-mode={g.mode}
      onClick={g.go}
    >
      {words}
      <span className="underline decoration-[#cfcdc9] underline-offset-4">Open</span>
    </button>
  );
}

/**
 * The row of suggestions under an assistant turn. Live only on the newest answer: once the student has moved on the
 * pills are gone, the one they tapped stays as a quiet "You chose" line, and a step that was done stays as a quiet
 * word, so an old turn never keeps a wall of buttons.
 */
export function TurnSuggestions({
  choices,
  offers,
  send,
  running,
  live,
  laterUserText,
  facts,
}: {
  /** the model's own suggestions for this turn */
  choices: ChoiceOption[];
  /** the cards' steps, the last card first */
  offers: StepOffer[];
  send: Send;
  /** a turn is running: a pill that sends a message waits */
  running: boolean;
  /** this is the newest answer and the student has not said anything since */
  live: boolean;
  /** the first thing the student said after this turn */
  laterUserText?: string;
  /** what the turn knows that decides its live pills (the newest answer only) */
  facts?: TurnFacts;
}) {
  // a second tap before the thread reports "running" must not send twice
  const sent = useRef(false);
  // an older turn shows what was chosen or done, from everything it offered; the newest shows what the rules allow
  const list = live
    ? planSuggestions(choices, offers, facts)
    : mergeSuggestions(choices, offers, Number.POSITIVE_INFINITY);
  if (!list.length) return null;
  const asStep = (s: Suggestion<StepOffer>, trace?: boolean) => (
    <StepRunnerContext.Provider key={s.label} value={s.card!.runner}>
      {trace ? (
        <StepTrace step={s.step!} send={s.card!.send} />
      ) : (
        <StepSuggestion step={s.step!} send={s.card!.send} />
      )}
    </StepRunnerContext.Provider>
  );
  if (!live) {
    const said = laterUserText?.trim();
    const chosen = said === undefined ? undefined : list.find((s) => s.message.trim() === said);
    return (
      <>
        {chosen && (
          <div
            className="mt-2 flex items-center gap-1.5 text-[12.5px] text-ink-3 fade-up"
            data-testid="result-choices"
            data-state="answered"
          >
            <Check size={13} aria-hidden /> You chose: {chosen.label}
          </div>
        )}
        <div
          className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3 empty:hidden"
          data-testid="turn-steps-done"
        >
          {list.filter((s) => s.step).map((s) => asStep(s, true))}
        </div>
      </>
    );
  }
  return (
    <div
      className={cx(ROW, 'mt-3 mb-1')}
      role="group"
      aria-label="Suggestions"
      data-testid="result-choices"
      data-state="open"
    >
      {list.map((s) =>
        s.step ? (
          asStep(s)
        ) : (
          <button
            key={s.label}
            type="button"
            className={CHOICE_PILL}
            disabled={running}
            data-testid="choice-pill"
            data-suggestion="choice"
            onClick={() => {
              if (sent.current || running) return;
              sent.current = true;
              void Promise.resolve(send(s.message)).finally(() => {
                sent.current = false;
              });
            }}
          >
            {s.label}
          </button>
        ),
      )}
    </div>
  );
}
