import type { ChatStage, CoffeeChat, Person, Suggestion } from '@orbit/core';
import { ACTIVE_STAGES, CLOSED_STAGES, companyDisplayName, STAGE_HELP, STAGE_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronRight, MoreHorizontal } from 'lucide-react';
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { useMessageableOnLinkedIn } from '../../engine/linkedinReach';
import { detectedLabel } from '../../engine/notNetworking';
import { dayWords, lastTalkedAt, meetingWords } from '../../engine/peopleTable';
import { isConnectionNote, undoQueued } from '../../engine/send';
import { runByHandWarmUps } from '../../engine/warmupOneClick';
import { byHandWarmUps, followUpAfterRequest } from '../../engine/warmupSend';
import { useSession } from '../../state/session';
import { readView, writeView } from '../../state/viewState';
import { Avatar, cx, Select, useToast } from '../../ui';
import { useSteady } from '../../ui/useSteady';
import { LogoText } from '../CompanyLogo';
import { useAutoWarmUp } from '../WarmUpCard';
import { WarmUpTimeline, warmUpStatusLine } from '../WarmUpTimeline';
import { boardColumns, columnOf } from './boardColumns';
import { edgeScroller, edgeSpeed } from './marquee';
import { NextStepPill } from './NextStep';
import { wentQuiet } from './shared';
import { pickModeOf } from './useMarquee';

export type ChatRow = { chat: CoffeeChat; person: Person };

/** A card being dragged: it follows the pointer, and the column under it lights up. */
type Drag = {
  row: ChatRow;
  /** every card that goes with it, itself first: the picked ones when it is one of them */
  rows: ChatRow[];
  /** where the press began */
  fromX: number;
  fromY: number;
  /** where on the card it was picked up, so it does not jump under the pointer */
  dx: number;
  dy: number;
  width: number;
  over?: ChatStage;
  /** the drag has begun (the pointer moved far enough); before that a press is still a click */
  live: boolean;
};

const ghostAt = (p: { x: number; y: number }) => `translate3d(${p.x}px, ${p.y}px, 0) rotate(1.5deg)`;

/** A press becomes a drag once the pointer moves this far, so a click still opens the person. */
const DRAG_START_PX = 6;

/**
 * Dragging cards between columns with the mouse or a pen. Touch keeps the Move to menu: a finger drag scrolls.
 * Dropping on another column moves the chat there (with the usual undo); a picked card takes the other picked ones
 * with it. Held near an edge, the page and the board scroll to the stages off screen.
 */
function useCardDrag(drop: (rows: ChatRow[], to: ChatStage) => void, groupOf: (row: ChatRow) => ChatRow[]) {
  // what the board draws of a drag: the card, whether it has begun, the column under it. Where the card is on screen
  // is not state: it is written on the card itself, once a frame, so moving it never draws the board again.
  const [drag, setDrag] = useState<Drag>();
  const dragRef = useRef<Drag | undefined>(undefined);
  dragRef.current = drag;
  const at = useRef({ x: 0, y: 0 });
  const ghost = useRef<HTMLDivElement>(null);
  const latest = useRef({ drop, groupOf });
  latest.current = { drop, groupOf };
  /** set after a drag, so the click that ends it does not open the person */
  const justDragged = useRef(false);
  useEffect(() => {
    if (!drag) return;
    // where the pointer is, where it began, and the loop that scrolls while it is held near an edge. The pointer is
    // taken in at most once a frame, however often it moves
    const from = { x: drag.fromX, y: drag.fromY };
    const to = { ...from };
    const scroll = edgeScroller();
    let moved = false;
    let last = 0;
    let loop = 0;
    const place = () => {
      const d = dragRef.current;
      if (!d) return;
      moved = false;
      at.current = { x: to.x - d.dx, y: to.y - d.dy };
      if (ghost.current) ghost.current.style.transform = ghostAt(at.current);
      const col = document
        .elementsFromPoint(to.x, to.y)
        .map((el) => (el as HTMLElement).closest<HTMLElement>('[data-stage]'))
        .find(Boolean);
      const over = (col?.dataset.stage as ChatStage | undefined) ?? undefined;
      if (d.live && d.over === over) return;
      const next: Drag = { ...d, rows: d.live ? d.rows : latest.current.groupOf(d.row), live: true, over };
      dragRef.current = next;
      setDrag(next);
    };
    const step = (t: number) => {
      const ms = last ? t - last : 0;
      last = t;
      const board = document.querySelector<HTMLElement>('[data-testid="pipeline-board"]');
      const main = board?.closest<HTMLElement>('main');
      let speed = 0;
      if (board) {
        const r = board.getBoundingClientRect();
        const x = edgeSpeed(to.x, from.x, r.left, r.right);
        scroll(board, 'x', x, ms);
        speed ||= x;
      }
      if (main) {
        const r = main.getBoundingClientRect();
        const y = edgeSpeed(to.y, from.y, r.top, r.bottom);
        scroll(main, 'y', y, ms);
        speed ||= y;
      }
      // the column under a still pointer changes as the board scrolls
      if (moved || speed) place();
      loop = requestAnimationFrame(step);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      to.x = e.clientX;
      to.y = e.clientY;
      if (!d.live && !loop && Math.hypot(to.x - from.x, to.y - from.y) <= DRAG_START_PX) return;
      e.preventDefault();
      moved = true;
      if (!loop) loop = requestAnimationFrame(step);
    };
    const onUp = (e: PointerEvent) => {
      // a drop right after a move lands where the pointer is, not where it was a frame ago
      if (moved) place();
      const d = dragRef.current;
      setDrag(undefined);
      if (!d?.live) return;
      justDragged.current = true;
      setTimeout(() => {
        justDragged.current = false;
      }, 0);
      document.body.style.cursor = '';
      if (e.type === 'pointercancel') return;
      if (d.over && d.rows.some((r) => columnOf(r.chat.stage) !== d.over))
        latest.current.drop(d.rows, d.over);
    };
    // Escape puts the cards back where they were
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragRef.current?.live) return;
      e.preventDefault();
      e.stopPropagation();
      setDrag(undefined);
      // the button is still down: the click its release brings is not a press on the person
      justDragged.current = true;
      window.addEventListener('pointerup', () => setTimeout(() => (justDragged.current = false), 0), {
        once: true,
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(loop);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [!!drag]);
  useEffect(() => {
    document.body.style.cursor = drag?.live ? 'grabbing' : '';
    return () => {
      document.body.style.cursor = '';
    };
  }, [drag?.live]);
  const start = (e: ReactPointerEvent<HTMLElement>, row: ChatRow) => {
    // a finger scrolls; buttons (the next step's pill among them), the Move to menu and links inside the card keep
    // their own clicks
    if (e.pointerType === 'touch' || e.button !== 0) return;
    // nor does the opened warm-up (its words can be selected and edited)
    if (
      (e.target as HTMLElement).closest(
        'select, button, a[target], textarea, [data-testid="chat-next"], [data-testid="card-warmup-details"]',
      )
    )
      return;
    const r = e.currentTarget.getBoundingClientRect();
    at.current = { x: r.left, y: r.top };
    setDrag({
      row,
      rows: [row],
      fromX: e.clientX,
      fromY: e.clientY,
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      width: r.width,
      live: false,
    });
  };
  return { drag, start, justDragged, ghost, at };
}

/**
 * The board: one column per stage, a card per chat. Drag a card to another column, or use its Move to menu. On a
 * narrow box the stages stack, and the empty ones are named in one line above them instead of taking room.
 */
/** Cards a column draws before "Show N more": a stage with hundreds of chats would draw all of them at once. */
export const COLUMN_CARDS = 12;

const NOBODY: ReadonlySet<string> = new Set();

export function PipelineBoard({
  rows,
  stages,
  filtering,
  narrow,
  nextFor,
  meetingFor,
  waiting,
  onWrite,
  move,
  moveMany,
  remove,
  setTime,
  picked = NOBODY,
  onPick,
}: {
  rows: ChatRow[];
  stages: ChatStage[];
  /** a search or filter is on: only the stages that hold a match are shown */
  filtering: boolean;
  narrow: boolean;
  nextFor: (chatId: string, personId: string) => Suggestion | undefined;
  meetingFor: (chat: CoffeeChat) => { startAt: string } | undefined;
  /** people who wrote last with no answer yet (engine/waitingOn) */
  waiting?: ReadonlySet<string>;
  onWrite?: (personId: string) => void;
  move: (chat: CoffeeChat, to: ChatStage) => void;
  remove: (chat: CoffeeChat) => void;
  setTime: (chat: CoffeeChat) => void;
  /** several picked cards dropped on a stage together */
  moveMany?: (chats: CoffeeChat[], to: ChatStage) => void;
  /** the chats picked on the board (useMarquee), by id */
  picked?: ReadonlySet<string>;
  onPick?: (next: Set<string>) => void;
}) {
  const { user } = useSession();
  // asked once for the board, not once per card
  const canAuto = useAutoWarmUp(user);
  // a card is drawn again only when something on it changes, so what every card is given stays the same
  const moveCard = useSteady(move);
  const removeCard = useSteady(remove);
  const setCardTime = useSteady(setTime);
  const { drag, start, justDragged, ghost, at } = useCardDrag(
    (group, to) => {
      // a card already in that column stays as it is (a warm-up dropped on To contact keeps warming up)
      const going = group.filter((r) => columnOf(r.chat.stage) !== to);
      if (going.length > 1 && moveMany)
        moveMany(
          going.map((r) => r.chat),
          to,
        );
      else if (going[0]) move(going[0].chat, to);
    },
    (row) => {
      if (picked.has(row.chat.id))
        return [row, ...rows.filter((r) => r !== row && picked.has(r.chat.id) && r.chat.id !== row.chat.id)];
      // another card picked up is a new start: what was picked is let go, as on a desktop
      if (picked.size) onPick?.(new Set());
      return [row];
    },
  );
  const dragging = drag?.live ? drag : undefined;
  // the stages the student opened up to every card
  const [opened, setOpened] = useState<ReadonlySet<ChatStage>>(new Set());
  // the warm-up card opened in place, one per column: opening another closes the first
  const [expanded, setExpanded] = useState<Partial<Record<ChatStage, string>>>({});
  // the card that was pressed stays where it is on screen while another one above it closes
  const anchor = useRef<{ el: HTMLElement; top: number } | undefined>(undefined);
  const toggle = (stage: ChatStage, chatId: string, el?: HTMLElement | null) => {
    anchor.current = el ? { el, top: el.getBoundingClientRect().top } : undefined;
    setExpanded((cur) => ({ ...cur, [stage]: cur[stage] === chatId ? undefined : chatId }));
  };
  // by the column it sits in, which is not always its stage (a warm-up sits in To contact)
  const toggleCard = useSteady((chat: CoffeeChat, el?: HTMLElement | null) =>
    toggle(columnOf(chat.stage), chat.id, el),
  );
  const lift = useSteady(start);
  const pickOrSwallow = useSteady((e: React.MouseEvent, id: string) => {
    // Shift and a click picks the card, or lets it go; Cmd too once something is picked (with nothing picked it
    // still opens the person in a new tab)
    const pick = !!onPick && (e.shiftKey || (picked.size > 0 && pickModeOf(e) === 'toggle'));
    const own = (e.target as HTMLElement).closest('select, button, [role="listbox"]');
    if (!justDragged.current && (!pick || own)) return;
    e.preventDefault();
    e.stopPropagation();
    if (justDragged.current) return;
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPick!(next);
  });
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = undefined;
    if (!a?.el.isConnected) return;
    const delta = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(delta) < 1) return;
    let box: HTMLElement | null = a.el.parentElement;
    while (
      box &&
      !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)
    )
      box = box.parentElement;
    if (box) box.scrollTop += delta;
    else window.scrollBy(0, delta);
  }, [expanded]);
  return (
    <>
      {narrow && !filtering && (
        <p className="text-[12px] text-ink-3 mb-2" data-testid="board-empty-stages">
          {(() => {
            const empty = stages.filter((st) => !rows.some((r) => columnOf(r.chat.stage) === st));
            return empty.length ? `Empty: ${empty.map((st) => STAGE_LABELS[st]).join(', ')}.` : '';
          })()}
        </p>
      )}
      {rows.length > 0 && (
        <Board count={stages.length}>
          {stages.map((stage) => {
            const items = rows.filter((r) => columnOf(r.chat.stage) === stage);
            const drawn = opened.has(stage) ? items : items.slice(0, COLUMN_CARDS);
            // with a filter on, only the stages that hold a match; on a phone, empty stages are listed in one line
            if (!items.length && (filtering || narrow)) return null;
            return (
              <div
                key={stage}
                // an empty stage takes less room, so the stages that hold someone fit on screen
                // a stage with people grows to share the board's width, so a wide screen shows every stage at once;
                // never narrower than a card's name and foot line need (the board scrolls sideways instead)
                className={cx(
                  'w-full',
                  items.length
                    ? '@3xl:flex-1 @3xl:min-w-[264px] @3xl:max-w-[320px]'
                    : '@3xl:w-[124px] @3xl:shrink-0',
                )}
                data-stage={stage}
                data-needs={items.filter((r) => nextFor(r.chat.id, r.person.id)).length || undefined}
              >
                <h2
                  className="mb-3 flex items-baseline gap-[7px] px-0.5 text-[15px] font-medium"
                  title={STAGE_HELP[stage]}
                >
                  <span className={items.length ? 'whitespace-nowrap' : 'leading-tight'}>
                    {STAGE_LABELS[stage]}
                  </span>
                  <span className="font-normal text-ink-3 tabular">{items.length}</span>
                </h2>
                <div
                  className={cx(
                    // no box round the cards: each one stands on the page, and the column shows itself under a drag
                    'space-y-3 min-h-[80px] rounded-[14px] transition-colors',
                    dragging?.over === stage && dragging.rows.some((r) => columnOf(r.chat.stage) !== stage)
                      ? 'bg-canvas-2 ring-2 ring-accent/50'
                      : '',
                  )}
                  data-testid={`board-column-${stage}`}
                >
                  {/* warm-ups sit in To contact, so the line that runs them does too */}
                  {stage === 'identified' && canAuto && <RunAllLine />}
                  {drawn.map(({ chat, person }) => (
                    <BoardCard
                      key={chat.id}
                      chat={chat}
                      person={person}
                      picked={picked.has(chat.id)}
                      lifted={dragging?.rows.some((r) => r.chat.id === chat.id)}
                      lift={lift}
                      onClickCapture={pickOrSwallow}
                      next={nextFor(chat.id, person.id)}
                      canAuto={canAuto}
                      expanded={expanded[stage] === chat.id}
                      toggle={toggleCard}
                      meetingAt={meetingFor(chat)?.startAt}
                      waiting={!!waiting?.has(person.id)}
                      onWrite={onWrite}
                      move={moveCard}
                      remove={removeCard}
                      setTime={setCardTime}
                    />
                  ))}
                  {drawn.length < items.length && (
                    <button
                      type="button"
                      className="w-full h-9 rounded-md text-[15px] text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
                      onClick={() => setOpened((cur) => new Set(cur).add(stage))}
                      data-testid={`board-more-${stage}`}
                    >
                      Show {items.length - drawn.length} more
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </Board>
      )}
      {dragging &&
        // the card in the hand: a light copy that follows the pointer, over everything (a portal, so no transformed
        // parent can clip it while it is between columns)
        createPortal(
          <div
            ref={ghost}
            className="pointer-events-none fixed left-0 top-0 z-[100] will-change-transform"
            style={{
              width: dragging.width,
              transform: ghostAt(at.current),
            }}
            aria-hidden
            data-testid="board-drag-ghost"
            data-count={dragging.rows.length}
          >
            {/* several cards in the hand: the edges of one or two more behind the one that was picked up */}
            {dragging.rows.length > 2 && (
              <div className="absolute inset-0 translate-x-2 translate-y-2 rounded-[14px] border border-line bg-canvas" />
            )}
            {dragging.rows.length > 1 && (
              <div className="absolute inset-0 translate-x-1 translate-y-1 rounded-[14px] border border-line bg-canvas" />
            )}
            <div className="relative flex items-center gap-2 rounded-[14px] border border-line bg-canvas p-3 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.28)]">
              <Avatar
                name={dragging.row.person.displayName}
                src={dragging.row.person.photoUrl}
                id={dragging.row.person.id}
                size={48}
              />
              <div className="min-w-0">
                <div className="truncate text-[15px] font-medium">{dragging.row.person.displayName}</div>
                {dragging.over && dragging.rows.some((r) => columnOf(r.chat.stage) !== dragging.over) && (
                  <div className="text-[14px] text-accent">Move to {STAGE_LABELS[dragging.over]}</div>
                )}
              </div>
            </div>
            {dragging.rows.length > 1 && (
              <span className="absolute -right-2 -top-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11.5px] font-medium text-white tabular">
                {dragging.rows.length}
              </span>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * The board while the people load: the real stage columns with their names, drawn at once (no fade, no delay) and
 * empty, as tall as an empty column is. No grey placeholder cards: they flashed in and out in the moment a board takes
 * to load, where the headings stay and the cards simply arrive (NU-32).
 */
export function BoardSkeleton() {
  return (
    <div
      className="flex flex-col @3xl:flex-row gap-3.5"
      role="status"
      aria-busy="true"
      aria-label="Loading the board"
      data-testid="board-loading"
    >
      {boardColumns(ACTIVE_STAGES).map((stage) => (
        <div key={stage} className="w-full @3xl:flex-1 @3xl:min-w-[200px] @3xl:max-w-[320px]">
          <h2 className="mb-3 whitespace-nowrap px-0.5 text-[15px] font-medium text-ink-3">
            {STAGE_LABELS[stage]}
          </h2>
          <div className="min-h-[80px]" />
        </div>
      ))}
    </div>
  );
}

/** The card's action when it is not a step from Drafts: the same plain green words. */
function CardAction({
  onPress,
  label,
  testId,
  children,
}: {
  onPress: () => void;
  label?: string;
  testId: string;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      className="relative z-10 ml-auto cursor-pointer whitespace-nowrap rounded-[4px] font-medium text-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-3 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-3"
      data-testid={testId}
    >
      {children}
    </button>
  );
}

const BoardCard = memo(function BoardCard({
  chat,
  person,
  canAuto,
  next,
  meetingAt,
  move,
  remove,
  setTime,
  waiting,
  onWrite,
  picked,
  lifted,
  lift,
  onClickCapture,
  expanded,
  toggle,
}: {
  chat: CoffeeChat;
  person: Person;
  /** picked on the board, alone or with others */
  picked?: boolean;
  /** this card is being dragged: its place stays, faded */
  lifted?: boolean;
  lift: (e: ReactPointerEvent<HTMLElement>, row: ChatRow) => void;
  onClickCapture: (e: React.MouseEvent, chatId: string) => void;
  next?: Suggestion;
  meetingAt?: string;
  move: (chat: CoffeeChat, to: ChatStage) => void;
  remove: (chat: CoffeeChat) => void;
  setTime: (chat: CoffeeChat) => void;
  /** they wrote last, and nothing went back */
  waiting?: boolean;
  /** write the first message, over the board: for someone to contact with no step drafted yet */
  onWrite?: (personId: string) => void;
  /** Orbit can run LinkedIn warm-ups for this student: a by-hand warm-up offers "Run it" */
  canAuto: boolean;
  /** this card's warm-up is opened in place */
  expanded: boolean;
  toggle: (chat: CoffeeChat, el?: HTMLElement | null) => void;
}) {
  const onToggle = (el?: HTMLElement | null) => toggle(chat, el);
  const stage = chat.stage;
  // a warm-up card: where it stands is its one line, and what is queued up opens in place
  const warm = !!chat.warmUp && stage === 'warming';
  const requested =
    !!chat.connectionRequestedAt &&
    !person.linkedinConnectedOn &&
    (stage === 'warming' || stage === 'identified');
  return (
    <div
      onPointerDown={(e) => lift(e, { chat, person })}
      onClickCapture={(e) => onClickCapture(e, chat.id)}
      onKeyDown={(e) => {
        // Escape closes the opened warm-up and puts the focus back on its line
        if (e.key !== 'Escape' || !expanded) return;
        e.stopPropagation();
        onToggle();
        e.currentTarget.querySelector<HTMLElement>('[data-testid="card-warmup-open"]')?.focus();
      }}
      // the browser's own drag of the name link would fight the card's drag
      onDragStart={(e) => e.preventDefault()}
      // pops in on mount, so a card moved to another stage lands visibly in its new column
      className={cx(
        'group pop-in relative bg-canvas rounded-[14px] px-4 pt-[15px] pb-3 text-[15px] cursor-grab select-none shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.05),0_4px_12px_rgba(0,0,0,0.04)] hover:shadow-[0_0_0_1px_rgba(0,0,0,0.1),0_1px_2px_rgba(0,0,0,0.05),0_6px_18px_rgba(0,0,0,0.07)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent transition-[box-shadow,opacity] data-picked:shadow-[0_0_0_2px_var(--color-accent)]',
        // important: the entrance above holds the opacity it ended on
        lifted && 'opacity-40!',
      )}
      // a card Orbit opened from what it read says so on hover; the person's page has "Not a networking chat"
      title={detectedLabel(chat)}
      // the box that picks cards (useMarquee) finds them by this, and draws the picked look itself while it moves
      data-chat-id={chat.id}
      data-picked={picked ? '' : undefined}
      data-testid={`chat-card-${stage}`}
    >
      {/* the face sits by the name's first line, however many lines the name and title take */}
      <div className="flex items-center gap-[13px]">
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={48} lazy />
        {/* room for the corner menu on the name's line only; the title line below runs to the edge */}
        <div className="min-w-0 flex-1">
          {/* The name link stretches over the whole card, so the card is one tab stop and opens on Enter. */}
          <Link
            to={`/people/${person.id}?tab=conversation`}
            title={person.displayName}
            // a long name takes a second line rather than being cut to a first name and a letter
            className="block pr-6 max-sm:pr-8 pointer-coarse:pr-8 font-medium leading-snug line-clamp-2 break-words focus:outline-none after:absolute after:inset-0 after:content-['']"
          >
            {person.displayName}
          </Link>
          {(person.currentTitle || person.currentOrganizationRaw) && (
            // where they are, with its logo; the title is the hover (and the line itself when there is no company)
            <div
              className="text-ink-2"
              title={[person.currentTitle, person.currentOrganizationRaw].filter(Boolean).join(' · ')}
            >
              <LogoText person={person} size={16} wrap className="items-center! [&>:first-child]:mt-0!">
                <span className="line-clamp-2 leading-snug">
                  {person.currentOrganizationRaw
                    ? companyDisplayName(person.currentOrganizationRaw)
                    : person.currentTitle}
                </span>
              </LogoText>
            </div>
          )}
        </div>
      </div>
      {warm ? (
        // a warm-up card stays calm: one line that says where it stands, and the slim bar. No pill, no days in stage.
        <>
          <WarmSending chatId={chat.id} person={person} />
          <WarmUpFace
            chat={chat}
            warmUp={chat.warmUp!}
            person={person}
            canAuto={canAuto}
            expanded={expanded}
            onToggle={onToggle}
          />
        </>
      ) : (
        <div className="mt-3.5 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-ink-3">
          <CardWhen
            chat={chat}
            person={person}
            meetingAt={meetingAt}
            waiting={waiting}
            onSetTime={() => setTime(chat)}
          />
          {next ? (
            <NextStepPill s={next} name={person.displayName} className="ml-auto" />
          ) : stage === 'scheduled' && !meetingAt ? (
            <CardAction onPress={() => setTime(chat)} testId="chat-card-set-time">
              Set time
            </CardAction>
          ) : (
            stage === 'identified' &&
            !requested &&
            onWrite && (
              <CardAction
                onPress={() => onWrite(person.id)}
                label={`Write to ${person.displayName}`}
                testId="chat-card-write"
              >
                Write
              </CardAction>
            )
          )}
        </div>
      )}
      {/* a connection request out and not accepted yet: the message waits for it, so the card says so */}
      {/* (a warm-up card says it in its own line) */}
      {!warm && requested && <RequestWaiting person={person} />}
      {/* a by-hand warm-up keeps its last step here; one Orbit runs has none: Orbit sends the request */}
      {warm && next?.kind === 'new_outreach' && (
        <div className="mt-2 flex justify-end">
          <NextStepPill s={next} name={person.displayName} />
        </div>
      )}
      {/* Move to: a quiet menu in the corner, shown on hover (always on touch); dragging the card does the same */}
      {/* 44 px square on a phone, where a thumb has to land on it: it sits in the card's corner over the padding, so the card does not grow */}
      <div className="absolute top-2 right-2 z-10 h-7 w-7 rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-within:ring-2 focus-within:ring-accent/40 @3xl:opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity max-sm:top-0 max-sm:right-0 max-sm:h-11 max-sm:w-11 pointer-coarse:top-0 pointer-coarse:right-0 pointer-coarse:h-11 pointer-coarse:w-11">
        <MoreHorizontal size={16} className="absolute inset-0 m-auto pointer-events-none" aria-hidden />
        {/* see-through: its label is never seen, so it takes no room (a label wider than the corner counts as cut off) */}
        <div className="absolute inset-0 opacity-0 [&_button>span]:hidden">
          <Select
            value=""
            onChange={(e) => {
              const to = e.target.value;
              if (to === REMOVE) remove(chat);
              else if (to) move(chat, to as ChatStage);
            }}
            tall
            className="h-full w-full"
            aria-label={`Move ${person.displayName} to another stage, or remove them`}
            title="Move or remove"
            data-testid="chat-card-move"
          >
            <option value="" disabled>
              Move to…
            </option>
            {boardColumns([...ACTIVE_STAGES, ...CLOSED_STAGES])
              // Archived is what Remove does, in plainer words
              .filter((s) => s !== columnOf(chat.stage) && s !== 'archived')
              .map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABELS[s]}
                </option>
              ))}
            {chat.stage !== 'archived' && (
              <>
                <hr />
                <option value={REMOVE}>Remove from pipeline</option>
              </>
            )}
          </Select>
        </div>
      </div>
    </div>
  );
});

/** The card menu's last choice, which is no stage. */
const REMOVE = 'remove';

/** Where the board's sideways scroll is kept for this visit (state/viewState). */
const BOARD_X = 'people:board:x';

/**
 * What the two notes above a board that scrolls sideways count, in the fewest plain words (audit PP-26, PL-26: "14
 * cards to the right need you" and "4 more stages to the right" were jargon; the arrow beside each says where).
 */
export const needsLabel = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

/** The board scrolls sideways; a fade on the right says so while columns are still hidden. */
/**
 * "Request sent, waiting": only while LinkedIn does not let the student write to them yet. Someone who wrote back
 * without accepting is not waited on (the one LinkedIn rule, core linkedin/reach.ts).
 */
function RequestWaiting({ person }: { person: Person }) {
  const messageable = useMessageableOnLinkedIn(person);
  if (messageable) return null;
  return (
    <div className="mt-1 text-ink-3" data-testid="pipeline-card-request">
      Request sent · waiting
    </div>
  );
}

function Board({ children, count }: { children: React.ReactNode; count: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(0);
  // cards with a next step in the stages off to the right: the board says so, so nothing that needs you hides there
  const [needs, setNeeds] = useState<{ count: number; first?: HTMLElement }>({ count: 0 });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const cols = [...el.querySelectorAll<HTMLElement>('[data-stage]')];
    const right = el.scrollLeft + el.clientWidth;
    const hidden = cols.filter((c) => c.offsetLeft + c.offsetWidth / 2 > right);
    setMore(hidden.length);
    const withNeeds = hidden.filter((c) => Number(c.dataset.needs ?? 0) > 0);
    const count = withNeeds.reduce((n, c) => n + Number(c.dataset.needs), 0);
    setNeeds((cur) =>
      cur.count === count && cur.first === withNeeds[0] ? cur : { count, first: withNeeds[0] },
    );
  };
  // read with the next frame, when the browser lays the board out anyway: read straight after the cards were drawn, it
  // made the browser lay the whole page out inside the same stretch of work, and the page stood still for both
  useEffect(() => {
    const frame = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
    };
  });
  // how far along the stages the student was, kept while they are away (a card opened and closed, another page)
  const placed = useRef(false);
  const tries = useRef(0);
  useEffect(() => {
    const el = ref.current;
    const x = readView<number>(BOARD_X) ?? 0;
    if (placed.current || !el || !count) return;
    // the columns fill in after the first paint: wait for them, but not for ever (a narrower window than before)
    if (x > 0 && el.scrollWidth - el.clientWidth < x && ++tries.current < 12) return;
    placed.current = true;
    if (x > 0) el.scrollLeft = x;
  });
  return (
    <div className="relative">
      {/* above the columns, never on top of a card; on a phone the stages stack, so there is nothing to scroll to */}
      {needs.count > 0 && needs.first && (
        <div className="hidden @3xl:flex justify-end items-center gap-2 h-8 -mt-2 mb-1">
          <button
            onClick={() => {
              const el = ref.current;
              const col = needs.first;
              if (el && col) el.scrollTo({ left: col.offsetLeft - el.offsetLeft, behavior: 'smooth' });
            }}
            className="h-8 px-2 rounded-md text-accent text-[14px] font-medium inline-flex items-center gap-0.5 hover:bg-accent-soft"
            aria-label={`${needs.count} ${needs.count === 1 ? 'card' : 'cards'} to the right with a next step. Show them.`}
            data-testid="board-needs"
          >
            {needsLabel(needs.count)} <ChevronRight size={14} />
          </button>
        </div>
      )}
      <div
        ref={ref}
        onScroll={(e) => {
          measure();
          if (placed.current) writeView(BOARD_X, e.currentTarget.scrollLeft);
        }}
        data-testid="pipeline-board"
        className="stagger flex flex-col @3xl:flex-row gap-6 @3xl:gap-3.5 @3xl:overflow-x-auto px-0.5 pt-0.5 pb-5 scroll-thin @3xl:items-start"
        role="region"
        aria-label={`Board, ${count} columns`}
      >
        {children}
      </div>
      {more > 0 && (
        <div className="hidden @3xl:block pointer-events-none absolute top-9 right-0 bottom-4 w-16 bg-gradient-to-l from-page to-transparent" />
      )}
    </div>
  );
}

/**
 * What a card says while an approved message of this chat waits in the outbox or is on its way: the done state at
 * once ("Request sent" for a connection request, "Sent" otherwise), never "Sending". The real send finishes a few
 * seconds (or, when LinkedIn is busy, minutes) later; a refusal puts the draft back and is said where it happened.
 * `undoId`: the message still waits out its short undo window, so Undo sits beside the line for exactly that long.
 */
export function useSending(
  chatId: string,
  person: Parameters<typeof isConnectionNote>[1],
): { text: string; undoId?: string } | undefined {
  const [now, setNow] = useState(() => Date.now());
  const queued = useLiveQuery(
    () =>
      db.outbound
        .where('chatId')
        .equals(chatId)
        .filter((o) => o.status === 'queued' || o.status === 'sending')
        .first(),
    [chatId],
  );
  const waits = queued?.status === 'queued' && !!queued.sendAt && Date.parse(queued.sendAt) > now;
  useEffect(() => {
    if (!waits) return;
    // Undo goes when the window is over: a clock keeps that true (nothing to redraw while the tab is hidden)
    const t = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, [waits]);
  if (!queued) return undefined;
  // `autopilot` on a queued message now only means a planned send (Send to many's times): nothing to say for it
  if (queued.autopilot) return undefined;
  const text = isConnectionNote(queued, person) ? 'Request sent' : 'Sent';
  return waits ? { text, undoId: queued.id } : { text };
}

/** "Request sent", with Undo beside it while the undo window is open (the card is a link: Undo sits above it). */
function SentLine({ sent, testId }: { sent: { text: string; undoId?: string }; testId: string }) {
  const { user } = useSession();
  return (
    <span className="relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap" data-testid={testId}>
      <span className="text-accent">{sent.text}</span>
      {sent.undoId && user && (
        <>
          <span aria-hidden>·</span>
          <button
            type="button"
            className="underline underline-offset-2 hover:text-ink"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void undoQueued(user, sent.undoId!);
            }}
            data-testid="chat-card-undo"
          >
            Undo
          </button>
        </>
      )}
    </span>
  );
}

/** What last happened in a chat with nothing pressing, in two words: "Wrote Dec 22", "Talked Dec 19". */
function lastWords(chat: CoffeeChat, person: Person): string | undefined {
  const on = (verb: string, iso?: string) => {
    if (!iso) return undefined;
    const day = dayWords(iso);
    return `${verb} ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day}`;
  };
  const talked = on('Talked', lastTalkedAt(person, chat) || undefined);
  switch (columnOf(chat.stage)) {
    case 'identified':
      return talked ?? on('Added', chat.createdAt);
    case 'outreach_sent':
      return on('Wrote', chat.lastOutboundAt ?? chat.firstOutreachAt ?? chat.stageEnteredAt);
    case 'replied':
      return on('Replied', chat.lastInboundAt ?? chat.stageEnteredAt);
    case 'completed':
      return on('Talked', chat.completedAt ?? chat.stageEnteredAt);
    case 'followed_up':
      return on('Thanked', chat.followedUpAt ?? chat.stageEnteredAt);
    default:
      return talked;
  }
}

/**
 * The line at the foot of a board card: when a booked chat is (a press changes it), whose turn it is, who went quiet
 * and since when, otherwise the last thing that happened.
 */
function CardWhen({
  chat,
  person,
  meetingAt,
  waiting,
  onSetTime,
}: {
  chat: CoffeeChat;
  person: Person;
  meetingAt?: string;
  waiting?: boolean;
  onSetTime: () => void;
}) {
  const sent = useSending(chat.id, person);
  // an approved message on its way: the card says it is done at once, and moves stage the moment it goes out
  if (sent) return <SentLine sent={sent} testId="chat-card-sent" />;
  if (chat.stage === 'scheduled')
    return meetingAt ? (
      <button
        type="button"
        // on a phone the tap area reaches 44 px tall, so the card does not grow
        className="relative z-10 cursor-pointer whitespace-nowrap rounded-[4px] underline-offset-4 hover:text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-3 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-3"
        onClick={onSetTime}
        title="Change the time"
        aria-label={`${meetingWords(meetingAt)}. Change the time`}
        data-testid="chat-card-time"
      >
        {meetingWords(meetingAt)}
      </button>
    ) : (
      <span className="whitespace-nowrap">Time not set</span>
    );
  if (waiting) return <span className="whitespace-nowrap text-ink">Your turn</span>;
  if (wentQuiet(chat))
    return (
      <span className="whitespace-nowrap">Quiet since {dayWords(chat.lastOutboundAt ?? chat.updatedAt)}</span>
    );
  return <span className="whitespace-nowrap">{lastWords(chat, person)}</span>;
}

/** "Request sent" on a warm-up card while a message of the chat is on its way; nothing otherwise. */
function WarmSending({ chatId, person }: { chatId: string; person: Person }) {
  const sent = useSending(chatId, person);
  if (!sent) return null;
  return (
    <div className="mt-3 text-ink-3">
      <SentLine sent={sent} testId="chat-card-sent" />
    </div>
  );
}

/**
 * The line above the Warming up column while some warm-ups there are still by hand and Orbit could run them: one
 * press hands them all over. Nothing starts sending until it is pressed.
 */
function RunAllLine() {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const byHand = useLiveQuery(async () => (user ? byHandWarmUps(user.id) : []), [user?.id]);
  if (!user || !byHand?.length) return null;
  const run = async () => {
    setBusy(true);
    try {
      const r = await runByHandWarmUps(
        user,
        byHand.map((c) => c.id),
      );
      toast.push({ text: r.notice.text, tone: r.notice.tone, ttl: 7000 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 pb-0.5 text-[12px] text-ink-2"
      data-testid="warmup-run-all-line"
    >
      <span>Orbit can run these for you</span>
      <button
        type="button"
        className="relative h-7 rounded-md border border-line bg-canvas px-2 text-[12px] font-medium text-ink hover:bg-canvas-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-60 max-sm:h-11 pointer-coarse:h-11"
        disabled={busy}
        onClick={() => void run()}
        data-testid="warmup-run-all"
      >
        {busy ? 'Starting' : `Run all ${byHand.length}`}
      </button>
    </div>
  );
}

/**
 * A warm-up on its pipeline card: one line in plain words that says where it stands ("Day 1 of 2 · request goes
 * tomorrow about 10 am", "Request sent · waiting for Bach to accept") and the slim bar. No buttons: Orbit runs it,
 * and the card moves on its own when they answer. The line opens the card in place (it is the one control, with a
 * small chevron; Enter and Space work, Escape closes): the timeline of what ran and what is queued, the words of the
 * note and the follow-up, and the quiet actions (WarmUpTimeline).
 */
function WarmUpFace({
  chat,
  warmUp,
  person,
  canAuto,
  expanded,
  onToggle,
}: {
  chat: CoffeeChat;
  warmUp: NonNullable<CoffeeChat['warmUp']>;
  person: Person;
  canAuto: boolean;
  expanded: boolean;
  onToggle: (el?: HTMLElement | null) => void;
}) {
  const { user } = useSession();
  const id = useId();
  const status = warmUp.auto?.status;
  const requestOut =
    !!chat.connectionRequestedAt || warmUp.actions.some((a) => a.kind === 'connect' && !!a.doneAt);
  const kept = useLiveQuery(
    async () => (requestOut ? ((await followUpAfterRequest(person.id)) ?? null) : null),
    [person.id, requestOut],
  );
  const now = new Date();
  const words = warmUpStatusLine({ chat, person, now, tz: user?.timezone, followUp: kept });
  return (
    <div className="relative mt-3.5" data-testid="card-warmup" data-auto={status ?? 'manual'}>
      <button
        type="button"
        // above the card's own link, so a press here opens the warm-up and not the person's page; on a phone the
        // tap area reaches 44 px tall without the card growing
        className="relative z-10 flex w-full items-start justify-between gap-1.5 rounded-md text-left leading-snug text-ink-2 hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-3 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-3"
        onClick={(e) => {
          e.preventDefault();
          onToggle(e.currentTarget);
        }}
        aria-expanded={expanded}
        aria-controls={id}
        aria-label={`${words}. ${expanded ? 'Hide' : 'Show'} what is queued up for ${person.displayName}`}
        data-testid="card-warmup-open"
      >
        <span className="min-w-0 break-words" data-testid="card-warmup-line">
          {words}
        </span>
        <ChevronDown
          size={14}
          className={cx('mt-px shrink-0 text-ink-3 transition-transform', expanded && 'rotate-180')}
          aria-hidden
        />
      </button>
      {expanded && user && (
        <div
          id={id}
          // over the card's link, and its own text can be selected: the card's drag does not start here
          className="relative z-10 mt-3 cursor-default select-text border-t border-line pt-3"
          data-testid="card-warmup-details"
        >
          <WarmUpTimeline user={user} person={person} chat={chat} now={now} canAuto={canAuto} />
        </div>
      )}
    </div>
  );
}
