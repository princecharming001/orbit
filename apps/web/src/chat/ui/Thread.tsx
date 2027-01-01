import { dateText } from '@orbit/core';
import {
  Check,
  ChevronDown,
  CircleStop,
  Copy,
  KeyRound,
  ListChecks,
  type LucideIcon,
  MessageCircleOff,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { memo, useMemo, useRef, useState } from 'react';
import { copyText } from '../../components/approve';
import { isStaleChunk } from '../../components/ErrorBoundary';
import { SentShots } from '../../components/feedback/Shots';
import { WaitGame } from '../../components/waitGame/WaitGame';
import { onlyShots, type Sent } from '../../engine/feedbackShots';
import { useEveryWhileVisible } from '../../lib/visibleClock';
import { useSession } from '../../state/session';
import { useShowReasoning } from '../../state/showReasoning';
import { useOnline } from '../../state/useOnline';
import { cx, StateCard, type StateTone, useToast } from '../../ui';
import { CometLoader } from '../../ui/CometLoader';
import { parseSlash } from '../commands';
import { feedbackContext, rateTurn, turnKeyOf, useTurnRating } from '../feedback';
import { answerAsText } from './answerText';
import { COMMAND_LOOK } from './CommandMenu';
import { ChoicesContext } from './cards/Choices';
import { withoutRefs } from './cards/next';
import { DraftOwnersContext, TurnPersonCardsContext } from './cards/parts';
import { type CardActions, editingDraftId, ResultCard } from './cards/ResultCard';
import {
  type StepOffer,
  type SuggestionCollector,
  type TurnFacts,
  TurnSuggestions,
  TurnSuggestionsContext,
} from './cards/Suggestions';
import { readChoices, readCompany, readDraft, readPerson } from './cards/shapes';
import { Markdown } from './Markdown';
import { cardNames, type NamedPerson, namedPeople } from './names';
import { turnFacts } from './suggestFacts';
import type { AssistantTurn, Block, ErrorKind, ToolBlock, Turn } from './threadStore';

export interface ThreadActions extends CardActions {
  retry: (turnId: string) => void;
}

/** The conversation a thread belongs to, for the ratings under its answers. */
export interface ThreadConversation {
  id: string;
  model?: string;
  temporary?: boolean;
}

/** The thread: a Today divider, user bubbles on the right, assistant text and cards on the left. */
/** a message this long is a paste: the bubble shows the start, and "Show more" opens the rest */
export const LONG_MESSAGE = 400;

export function UserBubble({ text: said, sent }: { text: string; sent?: Sent }) {
  // pictures sent by themselves say it by themselves
  const only = sent && onlyShots(sent.urls.length);
  const text = said === only ? '' : said === `/fb ${only}` ? '/fb' : said;
  const long = text.length > LONG_MESSAGE;
  const [open, setOpen] = useState(false);
  const shown = long && !open ? `${text.slice(0, LONG_MESSAGE).trimEnd()}...` : text;
  // a message that ran a command shows its name as the message box did; the words are the same either way
  const name = parseSlash(text) ? (/^\/[a-z]+/i.exec(text)?.[0] ?? '') : '';
  return (
    <div
      className="max-w-[85%] rounded-[8px] px-4 py-2.5 whitespace-pre-wrap break-words bg-[rgba(14,20,36,0.06)]"
      data-testid="turn-user"
    >
      {sent && (
        <div className={cx('mt-1', text ? 'mb-2.5' : 'mb-1')}>
          <SentShots urls={sent.urls} />
        </div>
      )}
      {name && <span className={COMMAND_LOOK}>{name}</span>}
      {shown.slice(name.length)}
      {long && (
        <button
          type="button"
          className="mt-1.5 block text-[12.5px] font-medium text-ink-2 underline decoration-[#cfcdc9] underline-offset-4 hover:text-ink hover:decoration-ink"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          data-testid="turn-user-more"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

/** The same list as last time while it holds the same things, so what is worked out from it is not worked out again. */
function useSameList<T>(list: T[]): T[] {
  const last = useRef(list);
  if (last.current.length !== list.length || last.current.some((x, i) => x !== list[i])) last.current = list;
  return last.current;
}

export function Thread({
  turns,
  actions,
  running,
  conversation,
}: {
  turns: Turn[];
  actions: ThreadActions;
  running: boolean;
  /** where a thumbs up or down is kept; without one the thumbs still mark the answer, for this view only */
  conversation?: ThreadConversation;
}) {
  // each draft's editor lives in the newest card that shows it; older cards for the same draft fold to a line
  // (from the cards alone: a word more of the answer being written changes none of them)
  const tools = useSameList(
    turns.flatMap((t) => (t.role === 'assistant' ? t.blocks.filter((b) => b.type === 'tool') : [])),
  );
  const owners = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of tools) {
      const id = editingDraftId(b);
      if (id) m.set(id, b.toolUseId);
    }
    return m;
  }, [tools]);
  // what decides the newest answer's suggestions (ui/suggestFacts.ts): read once it is in, not on every word
  const lastAnswer = turns.map((t) => t.role).lastIndexOf('assistant');
  const lastTurn = turns[lastAnswer];
  const settled = lastTurn?.role === 'assistant' && lastTurn.status !== 'streaming';
  // biome-ignore lint/correctness/useExhaustiveDependencies: the turns are read when the answer settles
  const facts = useMemo(
    () => (settled ? turnFacts(turns, lastAnswer) : undefined),
    [settled, lastAnswer, lastTurn, turns.length],
  );
  return (
    <DraftOwnersContext.Provider value={owners}>
      <div className="type-body flex-1 flex flex-col" data-testid="thread">
        <ol className="flex-1 flex flex-col space-y-8">
          {turns.map((t, i) => (
            // the newest turn takes the room a short chat leaves, so its suggestions stand by the message box
            <li key={t.id} className="min-w-0 last:flex-1 flex flex-col" data-turn-id={t.id}>
              {/* the day each part of the chat is from: a chat opened days later says so, instead of "Today" */}
              {(i === 0 || dayLabel(turns[i - 1]!.at) !== dayLabel(t.at)) && (
                <div
                  className={cx(
                    'flex items-center gap-3 text-[13px] font-semibold text-ink-2 mb-4',
                    i > 0 && 'mt-8',
                  )}
                  data-testid="thread-day"
                >
                  {dayLabel(t.at)} <span className="flex-1 h-px bg-line" aria-hidden />
                </div>
              )}
              {t.role === 'user' ? (
                <div className="flex justify-end">
                  <UserBubble text={withoutRefs(t.text)} sent={t.sent} />
                </div>
              ) : t.role === 'assistant' ? (
                <Assistant
                  turn={t}
                  actions={actions}
                  running={running}
                  conversation={conversation}
                  ordinal={turns.slice(0, i).filter((x) => x.role === 'assistant').length}
                  last={i === turns.length - 1}
                  laterUserText={turns.slice(i + 1).find((x) => x.role === 'user')?.text}
                  answeredAgain={turns.slice(i + 1).some((x) => x.role === 'assistant')}
                  facts={i === lastAnswer ? facts : undefined}
                  askText={
                    turns
                      .slice(0, i)
                      .reverse()
                      .find((x) => x.role === 'user')?.text
                  }
                />
              ) : (
                <div
                  className={cx(
                    'flex items-center justify-center gap-1.5 text-[12.5px] text-ink-3 py-1',
                    t.role === 'note' && 'text-bad',
                  )}
                  data-testid={`turn-${t.role}`}
                >
                  {t.role === 'decision' ? (
                    <Check size={13} aria-hidden />
                  ) : (
                    <TriangleAlert size={13} aria-hidden />
                  )}{' '}
                  {t.text}
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>
    </DraftOwnersContext.Provider>
  );
}

/**
 * A turn's blocks as they read: everything in the order it came, then the reply chips. The model often offers the
 * chips before it writes its last words; the chips are what to say next, so they always close the answer.
 */
export function inReadingOrder(blocks: Block[]): { b: Block; i: number }[] {
  const all = blocks.map((b, i) => ({ b, i }));
  const chips = ({ b }: { b: Block }) => b.type === 'tool' && b.envelope?.kind === 'choices';
  return [...all.filter((x) => !chips(x)), ...all.filter(chips)];
}

/** The model's own suggestions (offer_choices), once they are in: the turn shows them in its row of pills. */
function isChoices(b: Block): b is ToolBlock & { envelope: NonNullable<ToolBlock['envelope']> } {
  return b.type === 'tool' && b.envelope?.kind === 'choices' && b.status !== 'running';
}

/** Cards the student acts on or came for: never folded away, however much work came before them. */
const OUTCOME_KINDS = new Set([
  'needs_confirmation',
  'choices',
  'setup',
  'draft',
  'drafts',
  'plan',
  'prep',
  'import',
  'outreach',
]);
/** A turn that looked this many things up reads as work, then an answer: the lookups fold into one line. */
export const WORK_FOLD_AT = 3;

/** Cards that show who or what was found: the answer is about them, so the right ones stay out of the fold. */
const SHOWCASE_KINDS = new Set([
  'person',
  'people',
  'people_table',
  'routes',
  'routes_many',
  'company',
  'pipeline',
]);
/** The most found-things cards one folded turn shows beside its answer. */
export const SHOWCASE_MAX = 2;
/** The most companies one answer keeps out of the fold. */
const COMPANIES_MAX = 4;

/** A card of people or companies found: one of SHOWCASE_KINDS, or a list whose rows are people. */
function isShowcase(b: Block): boolean {
  if (b.type !== 'tool' || !b.envelope || b.status === 'pending') return false;
  if (SHOWCASE_KINDS.has(b.envelope.kind)) return true;
  if (b.envelope.kind !== 'list') return false;
  const items = (b.envelope.data as { items?: unknown } | undefined)?.items;
  return Array.isArray(items) && items.some((x) => !!x && typeof x === 'object' && 'person' in x);
}

/**
 * Which found-things cards a folded turn keeps beside its answer: the ones whose people the answer names, most named
 * first, at most SHOWCASE_MAX, in the order they came; when the answer names nobody on any card, the last one. The
 * student came to see who was found, so a search never ends as words alone.
 */
export function showcaseCards(ordered: { b: Block; i: number }[]): Set<number> {
  const cards = ordered.filter(({ b }) => isShowcase(b));
  if (!cards.length) return new Set();
  const said = ordered
    .map(({ b }) => (b.type === 'text' ? b.text : ''))
    .join(' ')
    .toLowerCase();
  const scored = cards
    .map(({ b, i }) => {
      const names = b.type === 'tool' ? cardNames(b.envelope?.data) : new Set<string>();
      let hits = 0;
      for (const n of names) if (said.includes(n)) hits++;
      return { i, hits };
    })
    .filter((c) => c.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.i - a.i)
    .slice(0, SHOWCASE_MAX);
  const shown = new Set(scored.length ? scored.map((c) => c.i) : [cards.at(-1)!.i]);
  // asked about two companies, the student gets two company cards: a company is never folded away (one card each)
  const companies = new Map<string, number>();
  for (const { b, i } of cards)
    if (b.type === 'tool' && b.envelope?.kind === 'company')
      companies.set(readCompany(b.envelope.data).name ?? `${i}`, i);
  for (const i of [...companies.values()].slice(0, COMPANIES_MAX)) shown.add(i);
  return shown;
}

export type TurnPiece =
  | { type: 'block'; b: Block; i: number }
  /** the folded lookups, with the words said between them, in order */
  | { type: 'work'; items: { b: Block; i: number }[] };

/**
 * How a turn reads. A quick answer (a card or two) shows as it came. A turn that looked many things up (a search
 * across the network, several reads) is work, then an answer: the lookups, the reasoning notes and the words said
 * between them fold into one quiet line where the work began, and what stays out is the answer (the words after the
 * last lookup), the cards to act on (a draft, an approval, choices, a setup) and the web's sources.
 */
export function turnLayout(blocks: Block[], streaming = false): TurnPiece[] {
  // a step that failed is for the assistant to work around (it tries another way and says what happened): it is
  // never shown, unless it is all the turn has to say once it is over
  const failed = (b: Block) => b.type === 'tool' && b.envelope?.kind === 'error';
  const said = blocks.some(
    (b) => (b.type === 'text' && !!b.text.trim()) || ((b.type === 'tool' || b.type === 'web') && !failed(b)),
  );
  // a draft the turn shows again further down (written, then shown with its conversation) is shown once, there:
  // the earlier card would only be a header saying "Continued below"
  const lastFor = new Map<string, number>();
  blocks.forEach((b, i) => {
    const id = b.type === 'tool' ? editingDraftId(b) : undefined;
    if (id) lastFor.set(id, i);
  });
  const shownLater = (b: Block, i: number) => {
    const id = b.type === 'tool' ? editingDraftId(b) : undefined;
    return !!id && (lastFor.get(id) ?? i) > i;
  };
  const ordered = inReadingOrder(blocks).filter(
    ({ b, i }) => (!failed(b) || (!said && !streaming)) && !shownLater(b, i),
  );
  const isLookup = (b: Block) =>
    b.type === 'tool' && b.status !== 'pending' && !(b.envelope && OUTCOME_KINDS.has(b.envelope.kind));
  const lookups = ordered.filter(({ b }) => isLookup(b)).length;
  if (lookups < WORK_FOLD_AT) return ordered.map(({ b, i }) => ({ type: 'block', b, i }));
  // the cards of who was found stay beside the answer (they show right after the folded work line)
  const shown = showcaseCards(ordered);
  let lastTool = -1;
  // the answer is what comes after the last lookup: a card the student acts on (pills, a draft, a setup) after the
  // words is not work, so the words before it stay out of the fold
  blocks.forEach((b, i) => {
    if ((b.type === 'tool' && isLookup(b) && !failed(b)) || b.type === 'web') lastTool = i;
  });
  const isWork = ({ b, i }: { b: Block; i: number }) =>
    (isLookup(b) && !shown.has(i)) || b.type === 'progress' || (b.type === 'text' && i < lastTool);
  const out: TurnPiece[] = [];
  let work: { type: 'work'; items: { b: Block; i: number }[] } | undefined;
  const cards = ordered.filter(({ i }) => shown.has(i));
  for (const x of ordered) {
    if (shown.has(x.i)) continue;
    if (!isWork(x)) {
      out.push({ type: 'block', b: x.b, i: x.i });
      continue;
    }
    if (!work) {
      work = { type: 'work', items: [] };
      out.push(work, ...cards.map(({ b, i }) => ({ type: 'block' as const, b, i })));
    }
    work.items.push(x);
  }
  // nothing folded after all: the cards keep their place at the top
  if (!work) out.unshift(...cards.map(({ b, i }) => ({ type: 'block' as const, b, i })));
  return out;
}

/** "Today", "Yesterday", "Monday, Oct 26", with the year once it is not this one: the day a part of a chat is from. */
export function dayLabel(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'Today';
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key(d) === key(now)) return 'Today';
  if (key(d) === key(yesterday)) return 'Yesterday';
  return dateText(d, 'en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function humanTool(name: string): string {
  const s = name.replace(/_/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * A question back reads question first, options under it (plan 37): the model writes its one line after the tool that
 * found two things, so the options move below the words. Everything else keeps the order it streamed in.
 */
export function questionLast(blocks: Block[]): Block[] {
  const ask = blocks.filter((b) => b.type === 'tool' && b.envelope?.kind === 'clarify');
  if (!ask.length) return blocks;
  return [...blocks.filter((b) => !ask.includes(b)), ...ask];
}

/** One answer. The ones already in are not drawn again while the newest is being written. */
const Assistant = memo(function Assistant({
  turn,
  actions,
  running,
  last,
  laterUserText,
  answeredAgain,
  askText,
  conversation,
  ordinal = 0,
  facts,
}: {
  turn: AssistantTurn;
  /** what decides this answer's suggestions; only the newest answer has live ones */
  facts?: TurnFacts;
  actions: ThreadActions;
  running: boolean;
  conversation?: ThreadConversation;
  /** how many answers came before this one in the conversation */
  ordinal?: number;
  /** the newest turn keeps its action row in view; older ones show it on hover or focus */
  last: boolean;
  /** the first thing the student said after this turn: tap-to-answer choices stop once there is one */
  laterUserText?: string;
  /** a newer answer follows this one: its suggestions are no longer live */
  answeredAgain?: boolean;
  /** what the student asked that this turn answers */
  askText?: string;
}) {
  const toast = useToast();
  const online = useOnline();
  // the model's notes to itself before each step stay out of the thread unless the student turned them on
  const showReasoning = useShowReasoning();
  const streaming = turn.status === 'streaming' && running;
  const text = turn.blocks
    .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
  // the people this turn's cards named: the answer's words bold and link them
  // (worked out from the cards, which stay the same while the words come in)
  const tools = useSameList(turn.blocks.filter((b): b is ToolBlock => b.type === 'tool'));
  const people = useMemo(() => namedPeople(tools.map((b) => b.envelope?.data)), [tools]);
  // while the turn works it reads as one status line; the cards and words come in once the answer starts
  const revealedRef = useRef(false);
  if (!streaming || showReasoning || answerStarted(turn.blocks)) revealedRef.current = true;
  const revealed = revealedRef.current;
  const activity = streaming ? currentStep(turn.blocks) : '';
  const personCards = useMemo(
    () =>
      new Set(
        // the people this turn shows a full card for: a person card, or a draft to them (its header names them)
        tools.flatMap((b) => {
          if (!b.envelope) return [];
          const id =
            b.envelope.kind === 'person'
              ? readPerson(b.envelope.data)?.person.id
              : b.envelope.kind === 'draft'
                ? (() => {
                    const r = readDraft(b.envelope.data);
                    const ui = (b.envelope.data as { ui?: { personId?: unknown } } | undefined)?.ui;
                    return (
                      r?.draft?.personId ??
                      r?.person?.id ??
                      (typeof ui?.personId === 'string' ? ui.personId : undefined)
                    );
                  })()
                : undefined;
          return id ? [id] : [];
        }),
      ),
    [tools],
  );
  // the steps this turn's cards offer: each card hands its own over, and the turn shows them as one row of pills
  const [offers, setOffers] = useState<StepOffer[]>([]);
  const blocksRef = useRef(turn.blocks);
  blocksRef.current = turn.blocks;
  const collector = useMemo<SuggestionCollector>(
    () => ({
      offer: (o) => setOffers((cur) => [...cur.filter((x) => x.id !== o.id), o]),
      withdraw: (id) =>
        setOffers((cur) => (cur.some((x) => x.id === id) ? cur.filter((x) => x.id !== id) : cur)),
      // a card of this turn; a card drawn inside another card (under one person on a routes card) keeps its own
      owns: (origin) => !origin || blocksRef.current.some((b) => b.type === 'tool' && b.toolUseId === origin),
    }),
    [],
  );
  // the model's own suggestions (offer_choices) join the same row instead of drawing one of their own
  const choices = useMemo(
    () => tools.flatMap((b) => (isChoices(b) ? readChoices(b.envelope.data) : [])),
    [tools],
  );
  // the last card's steps count first, then the cards before it
  const cardSteps = useMemo(() => {
    const at = (o: StepOffer) => tools.findIndex((b) => !!o.origin && b.toolUseId === o.origin);
    return offers
      .map((o, n) => ({ o, n, i: at(o) }))
      .sort((a, b) => b.i - a.i || a.n - b.n)
      .map((x) => x.o);
  }, [offers, tools]);
  // two tools of one round can ask the same question (find_routes and search_network both found two Triumphs)
  const firstClarify = tools.find((b) => b.envelope?.kind === 'clarify')?.toolUseId;
  const choicesState = useMemo(
    () => ({ running, laterUserText, askText, firstClarify }),
    [running, laterUserText, askText, firstClarify],
  );
  return (
    <div
      className="group min-w-0 flex-1 flex flex-col"
      data-testid="turn-assistant"
      data-status={turn.status}
    >
      <TurnPersonCardsContext.Provider value={personCards}>
        <div aria-live="polite" aria-busy={streaming} className="space-y-4">
          {!revealed && <TurnStatus step={activity} />}
          {!revealed && <WaitGame fill hold={false} />}
          <ChoicesContext.Provider value={choicesState}>
            <TurnSuggestionsContext.Provider value={collector}>
              {(revealed ? turnLayout(questionLast(turn.blocks), streaming) : []).map((piece) =>
                piece.type === 'work' ? (
                  <WorkLog
                    key={`work-${piece.items[0]!.i}`}
                    items={piece.items}
                    live={streaming}
                    showReasoning={showReasoning}
                    actions={actions}
                  />
                ) : isChoices(piece.b) ? null : (
                  <BlockView
                    key={blockKey(piece.b, piece.i)}
                    b={piece.b}
                    i={piece.i}
                    last={turn.blocks.length - 1}
                    streaming={streaming}
                    showReasoning={showReasoning}
                    actions={actions}
                    people={people}
                  />
                ),
              )}
            </TurnSuggestionsContext.Provider>
          </ChoicesContext.Provider>
          {revealed && streaming && <TurnStatus step={activity} quiet />}
        </div>
      </TurnPersonCardsContext.Provider>
      {turn.status === 'stopped' && (
        <p className="text-[12.5px] text-ink-3 mt-1" data-testid="turn-stopped">
          Stopped. What came through is kept.
        </p>
      )}
      {turn.interrupted && !streaming ? (
        // the connection dropped mid-answer: the words that arrived stay, and one quiet line offers the way on
        <p
          className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12.5px] text-ink-3"
          role="status"
          data-testid="turn-interrupted"
        >
          <WifiOff size={13} className="shrink-0" aria-hidden />
          <span>Connection lost.</span>
          {!last ? (
            <span>What came through is kept.</span>
          ) : online ? (
            <button
              type="button"
              onClick={() => actions.retry(turn.id)}
              disabled={running}
              className="font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink disabled:opacity-50"
              data-testid="turn-continue"
            >
              Continue
            </button>
          ) : (
            <span data-testid="turn-continue-later">You can continue when you're back online.</span>
          )}
        </p>
      ) : (
        turn.status === 'error' &&
        turn.error && (
          <ErrorLine
            kind={turn.error.kind}
            message={turn.error.message}
            onRetry={() => actions.retry(turn.id)}
            busy={running}
          />
        )
      )}
      {!streaming && (
        <div
          className={cx(
            'mt-1 -ml-1.5 flex items-center gap-0.5 transition-opacity',
            !last && 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
          data-testid="turn-actions"
        >
          <IconButton
            label="Copy"
            // the whole answer, as it reads on screen: the words and each card's people, drafts or chats
            onClick={async () =>
              toast.push({
                text: (await copyText(answerAsText(turn.blocks) || text))
                  ? 'Copied.'
                  : 'Select the text and copy it.',
              })
            }
          >
            <Copy size={14} aria-hidden />
          </IconButton>
          {/* only the newest answer can be asked again in its place: an older one would have to move the whole chat */}
          {last && (
            <IconButton label="Retry" onClick={() => actions.retry(turn.id)} disabled={running}>
              <RefreshCw size={14} aria-hidden />
            </IconButton>
          )}
          <TurnRating turn={turn} conversation={conversation} ordinal={ordinal} question={askText} />
        </div>
      )}
      {/* what to say or do next: the model's suggestions and the cards' steps, as the student's own replies, once the answer is in */}
      {!streaming && (
        <ChoicesContext.Provider value={choicesState}>
          <TurnSuggestions
            choices={choices}
            offers={cardSteps}
            send={actions.send}
            running={running}
            live={laterUserText === undefined && !answeredAgain}
            facts={facts}
          />
        </ChoicesContext.Provider>
      )}
    </div>
  );
});

/**
 * The thumbs under an answer: a tap marks it (the icon fills), a second tap on the same one takes it back, the other
 * switches. Each is kept with what the answer was about (chat/feedback.ts). A thumbs down offers one short, skippable
 * line for what was off.
 */
function TurnRating({
  turn,
  conversation,
  ordinal,
  question,
}: {
  turn: AssistantTurn;
  conversation?: ThreadConversation;
  ordinal: number;
  question?: string;
}) {
  const { user } = useSession();
  const turnId = turnKeyOf(turn, ordinal);
  const kept = useTurnRating(conversation?.id, turnId);
  // the choice shows at once; the kept row takes over once read
  const [local, setLocal] = useState<{ rating: -1 | 0 | 1 }>();
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState('');
  const [thanked, setThanked] = useState(false);
  const rating = local?.rating ?? kept?.rating ?? 0;
  const save = async (r: -1 | 0 | 1, line?: string) => {
    setLocal({ rating: r });
    if (!user || !conversation) return;
    await rateTurn({
      userId: user.id,
      conversationId: conversation.id,
      turnId,
      rating: r,
      ...(line !== undefined ? { comment: line } : {}),
      context: feedbackContext(turn, {
        question,
        model: conversation.model,
        temporary: conversation.temporary,
      }),
    }).catch(() => undefined);
  };
  const tap = (r: 1 | -1) => {
    const next = rating === r ? 0 : r;
    setThanked(false);
    setAsking(next === -1);
    if (next !== -1) setComment('');
    void save(next);
  };
  const sendComment = () => {
    const line = comment.trim();
    setAsking(false);
    if (!line) return;
    setThanked(true);
    void save(-1, line);
  };
  return (
    <>
      <IconButton label="Good answer" pressed={rating === 1} onClick={() => tap(1)} testId="turn-rate-up">
        <ThumbsUp size={14} aria-hidden fill={rating === 1 ? 'currentColor' : 'none'} />
      </IconButton>
      <IconButton label="Bad answer" pressed={rating === -1} onClick={() => tap(-1)} testId="turn-rate-down">
        <ThumbsDown size={14} aria-hidden fill={rating === -1 ? 'currentColor' : 'none'} />
      </IconButton>
      {asking && rating === -1 && (
        <form
          className="ml-1 flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            sendComment();
          }}
          data-testid="turn-rate-why"
        >
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAsking(false);
            }}
            maxLength={500}
            placeholder="What was off? (optional)"
            aria-label="What was off"
            className="h-7 w-56 max-w-[50vw] rounded-[6px] border border-line bg-canvas px-2 text-[12.5px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            data-testid="turn-rate-comment"
          />
          <button
            type="submit"
            className="h-7 px-2 rounded-[6px] text-[12.5px] font-medium text-ink-2 hover:text-ink hover:bg-canvas-2"
            data-testid="turn-rate-send"
          >
            {comment.trim() ? 'Send' : 'Skip'}
          </button>
        </form>
      )}
      {thanked && (
        <span className="ml-1 text-[12.5px] text-ink-3" role="status" data-testid="turn-rate-thanks">
          Thanks
        </span>
      )}
    </>
  );
}

function IconButton({
  label,
  onClick,
  children,
  pressed,
  disabled,
  testId,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  pressed?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className={cx(
        'w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40',
        pressed && 'text-ink bg-canvas-2',
      )}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

const blockKey = (b: Block, i: number) =>
  b.type === 'tool' ? b.toolUseId : b.type === 'web' ? b.id : `b${i}`;

/**
 * Words in the student's view a status line rotates through while a turn works: little scenes from space, in keeping
 * with the orbit. Short, so the step under way still fits beside them.
 */
export const WORKING_WORDS = [
  'Forming a black hole',
  'Orbiting',
  'Charting the stars',
  'Gathering stardust',
  'Bending spacetime',
  'Igniting thrusters',
  'Aligning the planets',
  'Reaching escape velocity',
  'Mapping constellations',
  'Catching a comet',
  'Drifting through a nebula',
  'Slingshotting past the moon',
  'Warming up the warp drive',
  'Counting moons',
  'Collapsing a star',
  'Waiting for a signal',
];

/** Short lead-ins ("One sec, pulling up Daniel.") are not the answer; this many characters after the last step is. */
export const ANSWER_MIN_CHARS = 80;

/**
 * Whether the answer has begun: the last block is words, nothing runs, and the words after the last step are more
 * than a lead-in. A card waiting on the student's approval counts too, so it is never held back.
 */
export function answerStarted(blocks: Block[]): boolean {
  if (blocks.some((b) => b.type === 'tool' && b.status === 'pending')) return true;
  let lastStep = -1;
  blocks.forEach((b, k) => {
    if (b.type === 'tool' || b.type === 'web' || b.type === 'progress') lastStep = k;
  });
  const tail = blocks.slice(lastStep + 1);
  if (!tail.length || tail.some((b) => b.type !== 'text')) return false;
  const chars = tail.reduce((n, b) => n + (b.type === 'text' ? b.text.trim().length : 0), 0);
  return chars >= ANSWER_MIN_CHARS;
}

/**
 * A step in a few plain words: what it did or found, without the details that belong on its card. "Found 40 people:
 * 20 you know and 20 new. None of the new ones are in your People until you add them" says "Found 40 people".
 */
export function shortStep(text: string): string {
  const first = text.trim().split(/[:;.?!](?=\s|$)|\s\(|,\s(?=and |so |but |none |which )/i)[0]!;
  return first.trim();
}

/** The step under way, in the student's words: the running tool's label or the latest finished step. */
export function currentStep(blocks: Block[]): string {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.type === 'tool' && b.status === 'running') return b.progress ?? humanTool(b.toolName);
    // a web search shows no query: the rotating word carries the wait
    if (b.type === 'web') {
      if (b.status === 'searching') return '';
      continue;
    }
    // a step that failed is the assistant's to work around, never a line the student reads
    if (b.type === 'tool' && b.envelope?.kind === 'error') continue;
    if (b.type === 'tool' && b.envelope && !QUIET_TOOLS.has(b.toolName))
      return shortStep(b.envelope.summary ?? '');
  }
  return '';
}

/**
 * The one line a working turn shows: what Orbit is doing right now, in plain words. Only while there is nothing to
 * name yet does a rotating word stand in: the two side by side read as one muddled sentence. Under an answer that is
 * already coming in, a quieter line, so the turn never looks finished before it is.
 */
function TurnStatus({ step, quiet }: { step: string; quiet?: boolean }) {
  const [n, setN] = useState(() => Math.floor(Math.random() * WORKING_WORDS.length));
  // the word turns for someone watching: not in a background tab
  useEveryWhileVisible(() => setN((x) => (x + 1) % WORKING_WORDS.length), 2600);
  const named = !quiet && !!step;
  return (
    <div
      className={cx(
        'flex min-w-0 items-center gap-2 text-ink-3',
        quiet ? 'h-6 text-[12.5px]' : 'my-1 h-7 text-[13.5px]',
      )}
      role="status"
      aria-label="Working"
      data-testid="turn-working"
    >
      <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-accent animate-pulse" aria-hidden />
      <span
        key={named ? step : 'word'}
        className="shimmer min-w-0 truncate font-medium fade-up"
        data-testid={named ? 'turn-working-step' : undefined}
      >
        {named ? step : WORKING_WORDS[n]}…
      </span>
    </div>
  );
}

/** One block of a turn as it reads in the thread. */
const BlockView = memo(function BlockView({
  b,
  i,
  last,
  streaming,
  showReasoning,
  actions,
  people,
}: {
  b: Block;
  i: number;
  last: number;
  streaming: boolean;
  showReasoning: boolean;
  actions: CardActions;
  people?: NamedPerson[];
}) {
  if (b.type === 'text') return <Markdown text={b.text} people={people} />;
  if (b.type === 'progress')
    return showReasoning ? <ProgressLine text={b.text} live={streaming && i === last} /> : null;
  // a web search is the assistant's own homework: the student reads the answer, never the query or the pages
  if (b.type === 'web') return null;
  // a playbook lookup is the assistant reading its own notes: one quiet line, the answer follows in words
  if (QUIET_TOOLS.has(b.toolName) && b.status !== 'pending' && b.envelope?.kind !== 'error')
    return <ProgressLine text="Checked the playbook" live={false} />;
  return <ToolView block={b} actions={actions} />;
});

/** Read tools whose result is for the assistant, not the student: shown as a line, never a card. */
const QUIET_TOOLS = new Set(['lookup_playbook']);

/** What one folded step says in a line: the tool's own summary, its running label, or the words themselves. */
function stepText(b: Block): string {
  if (b.type === 'tool') return shortStep(b.envelope?.summary ?? '') || b.progress || humanTool(b.toolName);
  if (b.type === 'text' || b.type === 'progress') return b.text.trim();
  return '';
}

/**
 * The work of a turn, folded: while it runs, one line with the step under way; after, "Looked through N things" with
 * the first few in brief, opening to every card and note in the order they came. The answer stays outside it.
 */
function WorkLog({
  items,
  live,
  showReasoning,
  actions,
}: {
  items: { b: Block; i: number }[];
  live: boolean;
  showReasoning: boolean;
  actions: CardActions;
}) {
  const [open, setOpen] = useState(false);
  const tools = items.filter(({ b }) => b.type === 'tool');
  const steps = tools.map(({ b }) => stepText(b)).filter(Boolean);
  const backwards = [...items].reverse();
  const running = backwards.find(({ b }) => b.type === 'tool' && b.status === 'running');
  const latest = running ?? backwards.find(({ b }) => b.type === 'tool' || b.type === 'text');
  const now = latest ? stepText(latest.b) : '';
  // while it runs, the step is the line; once done, how much it looked through and the first of what it found
  const label = live
    ? `${now ? shortStep(now) : 'Working on it'}…`
    : `Looked through ${tools.length} ${tools.length === 1 ? 'thing' : 'things'}`;
  return (
    <div className="my-2" data-testid="work-log" data-open={open || undefined}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group/work flex w-full min-w-0 items-center gap-2 rounded-[6px] border border-line bg-canvas px-3 py-2 text-left text-[13px] shadow-[var(--shadow-pill)] hover:bg-canvas-2"
        data-testid="work-log-toggle"
      >
        <ListChecks
          size={15}
          className={cx('shrink-0', live ? 'text-accent animate-pulse' : 'text-ink-3')}
          aria-hidden
        />
        <span
          className={cx('font-medium text-ink', live ? 'shimmer min-w-0 truncate' : 'shrink-0')}
          data-testid={live ? 'work-log-now' : undefined}
        >
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-ink-3">{live ? '' : steps.slice(0, 2).join(', ')}</span>
        <ChevronDown
          size={15}
          className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open && (
        <div className="mt-2 border-l-2 border-line-2 pl-3" data-testid="work-log-items">
          {items.map(({ b, i }) =>
            b.type === 'text' ? (
              <p key={`t${i}`} className="my-1.5 text-[13px] text-ink-3">
                {b.text.trim()}
              </p>
            ) : b.type === 'progress' ? (
              showReasoning ? (
                <ProgressLine key={`p${i}`} text={b.text} live={false} />
              ) : null
            ) : b.type === 'tool' ? (
              <ToolView key={b.toolUseId} block={b} actions={actions} />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

function ProgressLine({ text, live }: { text: string; live: boolean }) {
  return (
    <div className="flex items-center gap-2 text-[12.5px] text-ink-3 my-1" data-testid="progress-line">
      <span
        className={cx('w-1.5 h-1.5 rounded-full shrink-0', live ? 'bg-accent animate-pulse' : 'bg-line')}
      />
      <span className={live ? 'shimmer' : undefined}>{text}</span>
    </div>
  );
}

/** A tool that looks for people, companies, roles or routes: its wait is a search, drawn with Orbit's comet. */
const isSearchTool = (name: string) => /^(find|search)_/.test(name);

/** A tool while it runs: a status card with the running label; once the envelope arrives, the result card. */
function ToolView({ block, actions }: { block: ToolBlock; actions: CardActions }) {
  if (block.status === 'running' || !block.envelope)
    return (
      <div
        className="glass glass-strong rounded-[6px] px-4 py-3 my-2 max-w-[520px] flex items-center gap-3"
        data-testid="tool-status"
        role="status"
      >
        {isSearchTool(block.toolName) && <CometLoader size={28} testId="tool-comet" />}
        <div className="shimmer min-w-0 text-[15px] font-medium">
          {block.progress ?? humanTool(block.toolName)}…
        </div>
      </div>
    );
  return <ResultCard block={block} actions={actions} />;
}

const ERROR_COPY: Record<
  ErrorKind,
  {
    title: string;
    tone: StateTone;
    icon?: LucideIcon;
    link?: { to: string; label: string };
    /** asking again can work: the state carries a Try again */
    retry?: boolean;
  }
> = {
  no_key: {
    title: 'This needs an AI key.',
    tone: 'locked',
    icon: KeyRound,
    link: { to: '/settings/integrations#ai-usage', label: 'AI settings' },
  },
  // the heading is the first sentence of the message (it says whose limit and when it comes back); this is the fallback
  cap: {
    title: 'Orbit’s AI is resting for today.',
    tone: 'limit',
    link: { to: '/settings/integrations#ai-usage', label: 'AI settings' },
  },
  refusal: { title: 'Claude declined this one.', tone: 'empty', icon: MessageCircleOff },
  network: { title: 'Orbit could not reach Claude.', tone: 'offline', retry: true },
  aborted: { title: 'Stopped.', tone: 'empty', icon: CircleStop },
  other: { title: 'Something went wrong.', tone: 'problem', retry: true },
};

/**
 * The second half of an error line, in plain words: Orbit's own sentences stay, anything that reads like a machine
 * wrote it (a status code, an exception, JSON, "Connection error.") becomes what the student can do about it.
 */
export function plainMessage(kind: ErrorKind, message: string): string {
  const m = message.trim();
  if (kind === 'aborted' || m === ERROR_COPY[kind].title) return '';
  // limits, keys and refusals are Orbit's own sentences, with their numbers
  if (kind !== 'other' && kind !== 'network') return m;
  const technical =
    !m ||
    /[{}<>[\]]|\b(error|exception|undefined|null|fetch|status|timeout|ECONN|HTTP|stack|TypeError|uuid|id)\b|\d{3}\b/i.test(
      m,
    );
  if (!technical) return m;
  if (kind === 'network') return 'Check your connection, then try again.';
  return 'Try again in a moment. Anything already done is kept.';
}

/**
 * A turn that did not finish, as one composed state (the shared StateCard): what happened, what to do, and the one
 * action that helps (a retry, a reload, or the page of Settings that fixes it).
 */
function ErrorLine({
  kind,
  message,
  onRetry,
  busy,
}: {
  kind: ErrorKind;
  message: string;
  onRetry: () => void;
  /** another turn is running: the retry waits for it */
  busy?: boolean;
}) {
  const box = 'glass glass-strong rounded-[6px] px-4 py-3.5 my-2 max-w-[560px]';
  // a part of the chat this tab had not loaded yet was replaced by a deploy: the fix is a reload, said plainly
  if (isStaleChunk(message))
    return (
      <div className={box} data-testid="turn-error" data-kind="updated">
        <StateCard
          tone="empty"
          size="inline"
          icon={RefreshCw}
          title="Orbit was just updated"
          body="Reload to get the new version, then ask again."
          action={{ label: 'Reload', onClick: () => window.location.reload(), testId: 'turn-error-reload' }}
        />
      </div>
    );
  const c = ERROR_COPY[kind];
  // a limit says its own heading ("Orbit's AI is resting for today") and one line under it: the message is the two
  if (kind === 'cap') {
    const [head, ...tail] = message.trim().match(/[^.?]+[.?]*\s*/g) ?? [];
    return (
      <div className={box} data-testid="turn-error" data-kind={kind}>
        <StateCard
          tone={c.tone}
          size="inline"
          title={(head ?? c.title).trim().replace(/\.$/, '')}
          body={tail.join('').trim() || undefined}
          action={c.link ? { label: c.link.label, to: c.link.to, testId: 'turn-error-link' } : undefined}
        />
      </div>
    );
  }
  const title = c.title.replace(/\.$/, '');
  // the line under the title never says the title again, or what the button beside it already says
  const said = [title, c.link?.label].filter((t): t is string => !!t).map((t) => t.toLowerCase());
  const rest = (plainMessage(kind, message).match(/[^.?]+[.?]*\s*/g) ?? [])
    .filter(
      (sentence) =>
        !said.some((t) => sentence.trim().toLowerCase().replace(/’/g, "'").startsWith(t.replace(/’/g, "'"))),
    )
    .join('')
    .trim();
  return (
    <div className={box} data-testid="turn-error" data-kind={kind}>
      <StateCard
        tone={c.tone}
        size="inline"
        icon={c.icon}
        title={title}
        body={rest || (c.retry ? 'Anything already done is kept.' : undefined)}
        action={
          c.link
            ? { label: c.link.label, to: c.link.to }
            : c.retry
              ? { label: 'Try again', onClick: onRetry, disabled: busy, testId: 'turn-error-retry' }
              : undefined
        }
      />
    </div>
  );
}
