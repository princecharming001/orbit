import type { ChatStage, CoffeeChat, Person, Suggestion } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  companyDisplayName,
  profileSignWords,
  STAGE_LABELS,
} from '@orbit/core';
import { ArrowDown, ArrowUp, Send } from 'lucide-react';
import { memo, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { contactOf } from '../../engine/contact';
import { unhidePerson } from '../../engine/people';
import {
  COLUMNS,
  dayWords,
  FIRST_SORT,
  meetingWords,
  type NextState,
  type SortKey,
  sortGoesUp,
  type TableFacts,
  type TableSort,
  tableFacts,
} from '../../engine/peopleTable';
import { lastTouch, lastWarmUpStep, linkedInConnectedWords } from '../../engine/search';
import { Avatar, Button, Chip, cx, PickCircle, relDate, Select } from '../../ui';
import { Clip, Table, TableBox, Td, Th, Tr } from '../../ui/table';
import { useSteady } from '../../ui/useSteady';
import { LogoText } from '../CompanyLogo';
import { NextStepPill, nextAction } from './NextStep';
import { ClosenessBar, STAGE_COLOR } from './shared';

/**
 * The newest message either way in a chat, and whose it was; else the last time they dealt with each other at all; else
 * the warm-up step that was done, or the day they connected on LinkedIn, said as exactly that and never as a touch
 * (audit NU-13, PL-24).
 */
export function lastTouchWords(person: Person, chat?: CoffeeChat): string {
  const t = lastTouch(person);
  if (t) {
    // who wrote, when it only went one way: a date alone would read as a conversation
    const state = person.contact && contactOf(person, chat).state;
    return state === 'reached_out'
      ? `You wrote ${relDate(t)}`
      : state === 'they_wrote'
        ? `They wrote ${relDate(t)}`
        : relDate(t);
  }
  const step = lastWarmUpStep(chat);
  if (step) return `${step.words} ${relDate(step.at)}`;
  return linkedInConnectedWords(person) ?? 'Not in touch yet';
}

/** The hover on a Last talked cell: who wrote last and when, or what stands in for a talk that has not happened. */
function lastTouchTitle(person: Person, chat?: CoffeeChat): string {
  const sent = chat?.lastOutboundAt;
  const reply = chat?.lastInboundAt;
  if (!sent && !reply) return lastTouchWords(person, chat);
  return reply && (!sent || reply > sent) ? `Reply ${relDate(reply)}` : `You wrote ${relDate(sent)}`;
}

/** What is next, in a word or two: green when it waits on the student. With a step to do, the words open it. */
function NextWords({
  state,
  meetingAt,
  next,
  waiting,
  name,
}: {
  state: NextState;
  meetingAt?: string;
  next?: Suggestion;
  waiting: boolean;
  name: string;
}) {
  if (state === 'none') return null;
  const words =
    state === 'meeting' && meetingAt
      ? meetingWords(meetingAt)
      : state === 'quiet'
        ? 'Gone quiet'
        : waiting || !next
          ? 'Your turn'
          : nextAction(next);
  const look = state === 'turn' ? 'font-medium text-accent' : 'font-normal! text-ink-3!';
  return next ? (
    <NextStepPill
      s={next}
      name={name}
      className={cx('line-clamp-2 max-w-full whitespace-normal! text-left leading-snug', look)}
    >
      {words}
    </NextStepPill>
  ) : (
    <span className={cx('line-clamp-2 leading-snug', look)} title={words}>
      {words}
    </span>
  );
}

/**
 * Everyone in the student's orbit, with or without a chat: who they are, how close, and where the chat stands. A
 * chat's stage changes right in the row; someone without a chat has a Start a chat link that opens the first message
 * on their page. Phones get one person per row instead of the table.
 */
export interface Selection {
  selected: Set<string>;
  /** everyone the filter shows (not only this page of rows), for Select all */
  all: string[];
  onChange: (next: Set<string>) => void;
}

/** The sticky bar while people are selected: how many, write to them, clear. */
export function SelectionBar({
  count,
  hidden = 0,
  note,
  blocked,
  onWrite,
  onClear,
  held,
  children,
}: {
  count: number;
  /** picks a search or a filter is hiding: still counted, and said */
  hidden?: number;
  /** who Send to many would leave out and why ("4 left out: 3 already talking"), worked out before it opens */
  note?: string;
  /** nobody picked can get a message: Write to them waits */
  blocked?: boolean;
  /** Write to them; left out on the board, which works on the cards' stages */
  onWrite?: () => void;
  /** Clear; left out on the board, where a press on any empty spot lets the picks go */
  onClear?: () => void;
  /** its room is kept while nobody is picked, so the page does not move under a drag (the board) */
  held?: boolean;
  /** what else can be done with them, between Clear and Write to them */
  children?: ReactNode;
}) {
  if (held && !count) return <div className="mt-4 h-12" aria-hidden />;
  return (
    <div
      className={cx(
        'sticky bottom-4 z-20 mt-4 flex pointer-events-none',
        // over the board the bar steps aside while a new box is drawn, and keeps to the left: the Undo of a move
        // comes up on the right
        held ? 'h-12 items-end justify-start in-data-marquee:opacity-0' : 'justify-center',
      )}
    >
      <div
        className={cx(
          'liquid-glass pointer-events-auto flex max-w-full flex-col gap-1',
          note ? 'rounded-[20px] px-4 py-2' : 'rounded-full py-1.5 pl-4 pr-1.5',
        )}
        data-testid="people-selection-bar"
      >
        {note && (
          <span className="text-[12.5px] leading-snug text-ink-2" data-testid="people-selection-note">
            {note}
          </span>
        )}
        <div className={cx('flex items-center gap-2', note && 'justify-between')}>
          <span className="text-[13.5px] font-medium tabular" data-testid="people-selected-count">
            {count} selected{hidden ? ` (${hidden} hidden)` : ''}
          </span>
          <span className="flex items-center gap-2">
            {onClear && (
              <Button size="sm" variant="ghost" onClick={onClear}>
                Clear
              </Button>
            )}
            {children}
            {onWrite && (
              <Button
                size="sm"
                variant="primary"
                onClick={onWrite}
                disabled={blocked}
                data-testid="people-write-selected"
              >
                <Send size={13} aria-hidden /> Write to them
              </Button>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

function Check({
  on,
  onToggle,
  label,
  mixed,
  testId,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  mixed?: boolean;
  testId?: string;
}) {
  return (
    <PickCircle
      checked={on}
      mixed={mixed}
      onChange={onToggle}
      onClick={(e) => e.stopPropagation()}
      label={label}
      size={18}
      className="pointer-coarse:!h-[22px] pointer-coarse:!w-[22px]"
      testId={testId}
    />
  );
}

/** The width (of the box the page sits in) from which the list is a table: the page's `@4xl` (56rem). */
const TABLE_FROM = 896;

/**
 * Whether the box this sits in is wide enough for the table. Only one of the two layouts is drawn: both at once (one
 * of them hidden by CSS) doubled the page's elements, which is what made a few hundred people slow.
 */
function useTableWidth(): [boolean | undefined, React.RefObject<HTMLDivElement | null>] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState<boolean>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // a box with no width yet (nothing laid out) gets the table, the way a wide page reads
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      setWide(w === 0 || w >= TABLE_FROM);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [wide, ref];
}

/** Each column's share of the table: as drawn on a wide page, and with more room for the stage on a small laptop. */
const WIDTHS: Record<SortKey, string> = {
  name: 'w-[20%] @[68rem]:w-[19%]',
  title: 'w-[12.5%] @[68rem]:w-[16%]',
  company: 'w-[12.5%] @[68rem]:w-[13%]',
  stage: 'w-[20.5%] @[68rem]:w-[17.5%]',
  close: 'w-[8.5%] @[68rem]:w-[9.5%]',
  last: 'w-[12.5%] @[68rem]:w-[12%]',
  next: 'w-[13.5%] @[68rem]:w-[13%]',
};
const CELL_PAD = 'px-2.5! @[68rem]:px-3.5!';

export function PeopleList({
  people,
  facts,
  chatFor,
  nextFor,
  move,
  sort = FIRST_SORT,
  onSort,
  selection,
  onStartChat,
}: {
  /** "Start a chat" writes the first message where the student is, instead of opening the person's page */
  onStartChat?: (personId: string) => void;
  people: Person[];
  /** what each row says (engine/peopleTable); worked out here for a list that has none */
  facts?: ReadonlyMap<string, TableFacts>;
  chatFor: (personId: string) => CoffeeChat | undefined;
  nextFor: (chatId: string, personId: string) => Suggestion | undefined;
  move: (chat: CoffeeChat, to: ChatStage) => void;
  sort?: TableSort;
  /** a press on a heading: that column, or the other way round when it is the one in use */
  onSort?: (next: TableSort) => void;
  /** Select mode (plan 38): a box on every row and one for everyone the filter shows */
  selection?: Selection;
}) {
  const nav = useNavigate();
  const [wide, box] = useTableWidth();
  const open = useSteady((id: string) => void nav(`/people/${id}`));
  const toggle = useSteady((id: string) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selection.onChange(next);
  });
  const allOn =
    !!selection && selection.all.length > 0 && selection.all.every((id) => selection.selected.has(id));
  const someOn = !!selection && !allOn && selection.selected.size > 0;
  const rows = people.map((p) => {
    const c = chatFor(p.id);
    const next = nextFor(c?.id ?? '', p.id);
    const f = facts?.get(p.id) ?? tableFacts(p, { chat: c, next });
    return {
      p,
      c,
      next: f.next === 'none' ? undefined : next,
      state: f.next,
      waiting: f.waiting,
      meetingAt: f.meetingAt,
      lastAt: f.lastAt,
      picking: !!selection,
      picked: !!selection?.selected.has(p.id),
      toggle,
    };
  });
  return (
    <div ref={box}>
      {/* phones get a list: one person per row, nothing cut mid-word, nothing off to the side */}
      {wide === false && (
        <ul
          className="divide-y divide-line-2 rounded-[14px] border border-line bg-canvas"
          data-testid="people-list"
        >
          {rows.map((r) => (
            <PhoneRow key={r.p.id} {...r} />
          ))}
        </ul>
      )}
      {wide === true && (
        <TableBox className="rounded-[14px]!">
          {/* fixed layout: each column takes its share of the width and cuts what is longer with an ellipsis, so the
            sheet is never wider than the page, whatever the font or the longest title */}
          <Table
            data-testid="people-table"
            className="table-fixed text-[14px]! @[68rem]:text-[15px]! [&_td]:overflow-hidden [&_td]:border-line-2"
          >
            <thead>
              <tr>
                {COLUMNS.map((col) => {
                  const on = sort.key === col.key;
                  const up = on && sortGoesUp(sort);
                  const Arrow = up ? ArrowUp : ArrowDown;
                  return (
                    <Th
                      key={col.key}
                      scope="col"
                      aria-sort={on ? (up ? 'ascending' : 'descending') : 'none'}
                      className={cx(WIDTHS[col.key], 'p-0!')}
                    >
                      <span className="flex items-center">
                        {col.key === 'name' && selection && (
                          <span className="pl-3 inline-flex">
                            <Check
                              on={allOn}
                              mixed={someOn}
                              onToggle={() => selection.onChange(allOn ? new Set() : new Set(selection.all))}
                              label={allOn ? 'Select nobody' : `Select all ${selection.all.length}`}
                              testId="people-select-all"
                            />
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => onSort?.({ key: col.key, flip: on ? !sort.flip : false })}
                          className={cx(
                            'flex h-11 min-w-0 flex-1 cursor-pointer items-center gap-1 text-left hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40',
                            CELL_PAD,
                            on ? 'font-medium text-ink' : 'font-normal text-ink-2',
                          )}
                          data-testid={`people-head-${col.key}`}
                        >
                          {col.label}
                          {on && <Arrow size={15} className="shrink-0" aria-hidden />}
                        </button>
                      </span>
                    </Th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <TableRow key={r.p.id} {...r} open={open} move={move} onStartChat={onStartChat} />
              ))}
            </tbody>
          </Table>
        </TableBox>
      )}
    </div>
  );
}

interface RowProps {
  p: Person;
  c?: CoffeeChat;
  next?: Suggestion;
  state: NextState;
  waiting: boolean;
  meetingAt?: string;
  lastAt: string;
  picking: boolean;
  picked: boolean;
  toggle: (id: string) => void;
}

/** Where a chat stands: its colour and its name. */
function StageWords({ stage }: { stage: ChatStage }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-ink-2">
      <span className="h-[7px] w-[7px] rounded-full" style={{ background: STAGE_COLOR[stage] }} aria-hidden />
      {STAGE_LABELS[stage]}
    </span>
  );
}

/** One person on a phone. Drawn again only when they, their chat or their pick changes. */
const PhoneRow = memo(function PhoneRow({
  p,
  c,
  next,
  state,
  waiting,
  meetingAt,
  picking,
  picked,
  toggle,
}: RowProps) {
  return (
    <li
      // off screen it is not laid out or painted (still there for find in page and the keyboard)
      className={cx(
        '[content-visibility:auto] [contain-intrinsic-size:auto_84px]',
        picking ? 'flex items-start gap-1 pl-3' : p.hiddenAt && 'flex items-center',
      )}
    >
      {picking && (
        <span className="pt-4">
          <Check on={picked} onToggle={() => toggle(p.id)} label={`Select ${p.displayName}`} />
        </span>
      )}
      <Link
        to={`/people/${p.id}`}
        className="flex flex-1 min-w-0 items-start gap-3 p-3.5 text-[15px] hover:bg-canvas-2/60"
        onClick={(e) => {
          if (picking) {
            e.preventDefault();
            toggle(p.id);
          }
        }}
      >
        <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={44} lazy />
        <span className="min-w-0 flex-1">
          {/* a name takes two lines at most and ends in an ellipsis, whole on hover: no row runs on and
                      on, and two people never look the same (audit PL-28, NU-36) */}
          <span className="flex items-start gap-1.5">
            <span
              className="min-w-0 font-medium line-clamp-2 [overflow-wrap:anywhere]"
              title={p.displayName}
              data-testid="person-name"
            >
              {p.displayName}
            </span>
          </span>
          {p.currentTitle || p.currentOrganizationRaw ? (
            <LogoText person={p} className="text-[14px] text-ink-2" wrap>
              <span
                className="line-clamp-1 [overflow-wrap:anywhere]"
                title={[p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ')}
              >
                {[p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ')}
              </span>
            </LogoText>
          ) : (
            p.headline && (
              // no title read yet: their LinkedIn headline says what they do
              <span className="block text-[14px] text-ink-2 line-clamp-1" title={p.headline}>
                {p.headline}
              </span>
            )
          )}
          {(c || state !== 'none') && (
            <span className="mt-1 flex flex-wrap items-center gap-x-4 text-[14px]">
              {c && <StageWords stage={c.stage} />}
              {/* words here, never a button: the row is one link, and the step is on their page */}
              {state !== 'none' && (
                <span className={state === 'turn' ? 'font-medium text-accent' : 'text-ink-3'}>
                  {state === 'meeting' && meetingAt
                    ? meetingWords(meetingAt)
                    : state === 'quiet'
                      ? 'Gone quiet'
                      : waiting || !next
                        ? 'Your turn'
                        : nextAction(next)}
                </span>
              )}
            </span>
          )}
        </span>
      </Link>
      {/* someone hidden comes back in one tap, beside the row and not inside its link */}
      {p.hiddenAt && (
        <button
          type="button"
          onClick={() => void unhidePerson(p.id)}
          className="mr-2 h-11 shrink-0 rounded-md px-3 text-[13px] font-medium text-ink-2 underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label={`Bring back ${p.displayName}`}
          data-testid="list-bring-back"
        >
          Bring back
        </button>
      )}
    </li>
  );
});

/** One person in the table. Drawn again only when they, their chat, their next step or their pick changes. */
const TableRow = memo(function TableRow({
  p,
  c,
  next,
  state,
  waiting,
  meetingAt,
  lastAt,
  picking,
  picked,
  toggle,
  open,
  move,
  onStartChat,
}: RowProps & {
  open: (id: string) => void;
  move: (chat: CoffeeChat, to: ChatStage) => void;
  onStartChat?: (personId: string) => void;
}) {
  return (
    // the whole row opens the person, like it looks; the name stays the link for keyboard and screen readers
    <Tr
      className="cursor-pointer"
      data-testid="people-row"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a,button,select,input')) return;
        if (picking) toggle(p.id);
        else open(p.id);
      }}
      data-selected={picked || undefined}
    >
      <Td wrap className={cx('h-14 py-1.5', CELL_PAD)}>
        <span className="flex items-center gap-2 min-w-0">
          {picking && (
            <Check
              on={picked}
              onToggle={() => toggle(p.id)}
              label={`Select ${p.displayName}`}
              testId="people-row-select"
            />
          )}
          <Link
            to={`/people/${p.id}`}
            className="inline-flex min-w-0 items-center gap-3 font-medium leading-snug hover:underline underline-offset-4"
            // while picking people the name picks too: a slip onto it must not open a page and lose the picks
            onClick={(e) => {
              if (!picking) return;
              e.preventDefault();
              toggle(p.id);
            }}
          >
            <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={36} lazy />
            {/* a long name takes two lines at most, then an ellipsis, and the whole name is the hover:
                            a row is the same height whatever the name, and "Keiko ..." never stands for two people */}
            <span
              className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]"
              title={p.displayName}
              data-testid="person-name"
            >
              {p.displayName}
            </span>
            {/* why Orbit set them aside, said on the row: they only ever pitched the student */}
            {p.hiddenAt && p.hiddenReason === 'marketer' && (
              <Chip
                className="h-5 shrink-0"
                title="They only ever wrote to sell you something, and you never answered"
              >
                Marketer
              </Chip>
            )}
            {/* an organisation, an event or a system that came in as mail: Orbit set it aside */}
            {p.hiddenAt && p.hiddenReason === 'not_person' && (
              <Chip
                className="h-5 shrink-0"
                title="An organisation, an event or a system, not someone you know"
              >
                Not a person
              </Chip>
            )}
            {/* nothing on their LinkedIn profile: what is missing is in the title */}
            {p.hiddenAt && p.hiddenReason === 'empty_profile' && (
              <Chip
                className="h-5 shrink-0"
                title={profileSignWords(p.linkedinProfile?.signs ?? []) || undefined}
              >
                Empty profile
              </Chip>
            )}
          </Link>
        </span>
      </Td>
      <Td wrap className={cx('py-1.5', CELL_PAD)}>
        {p.currentTitle ? (
          <span
            className="line-clamp-2 leading-snug text-ink-2 [overflow-wrap:anywhere]"
            title={p.currentTitle}
            data-testid="people-row-title"
          >
            {p.currentTitle}
          </span>
        ) : !p.currentOrganizationRaw && p.headline ? (
          // no title and no company read yet: their LinkedIn headline says what they do
          <Clip title={p.headline} max={9999} className="text-ink-2">
            <span data-testid="people-row-headline">{p.headline}</span>
          </Clip>
        ) : null}
      </Td>
      <Td wrap className={cx('py-1.5', CELL_PAD)}>
        {p.currentOrganizationRaw ? (
          // a LinkedIn headline written where the company goes reads as the company before its bar
          <LogoText
            person={p}
            size={18}
            wrap
            className="min-w-0 text-ink-2 items-center! [&>:first-child]:mt-0!"
          >
            <span
              className="line-clamp-2 leading-snug [overflow-wrap:anywhere]"
              title={companyDisplayName(p.currentOrganizationRaw)}
              data-testid="people-row-company"
            >
              {companyDisplayName(p.currentOrganizationRaw)}
            </span>
          </LogoText>
        ) : null}
      </Td>
      <Td className={CELL_PAD}>
        {p.hiddenAt ? (
          // someone hidden comes back in one tap; Orbit never sets them aside again
          <button
            type="button"
            onClick={() => void unhidePerson(p.id)}
            className="font-medium text-ink-2 underline decoration-line underline-offset-4 hover:text-ink"
            data-testid="list-bring-back"
          >
            Bring back
          </button>
        ) : c ? (
          // the stage reads as words with their colour; a press on them opens the menu
          <span className="relative flex items-center">
            <span
              className="pointer-events-none absolute left-0 z-10 h-[7px] w-[7px] rounded-full"
              style={{ background: STAGE_COLOR[c.stage] }}
              aria-hidden
            />
            <Select
              value={c.stage}
              onChange={(e) => move(c, e.target.value as ChatStage)}
              className="h-10 min-w-0 max-w-full text-[length:inherit] border-transparent! bg-transparent! text-ink-2 hover:text-ink [&>button]:pl-[15px]! [&>button]:pr-0! [&>button>span:first-child]:flex-none"
              aria-label={`Stage for ${p.displayName}`}
              data-testid="list-stage"
            >
              {[...ACTIVE_STAGES, ...CLOSED_STAGES].map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABELS[s]}
                </option>
              ))}
            </Select>
          </span>
        ) : (
          <Link
            to={`/people/${p.id}?draft=outreach`}
            // there when the row is pointed at or reached with the keyboard; always on a touch screen
            className="font-medium text-accent underline-offset-4 opacity-0 hover:underline focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100"
            // the first message opens over the list (the page passes how); the link still works without it
            onClick={(e) => {
              if (!onStartChat || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onStartChat(p.id);
            }}
            data-testid="list-start-chat"
          >
            Start a chat
          </Link>
        )}
      </Td>
      <Td className={CELL_PAD}>
        <ClosenessBar v={p.strength} />
      </Td>
      <Td className={cx('text-ink-2', CELL_PAD)}>
        <span title={lastTouchTitle(p, c)} data-testid="people-row-last">
          {lastAt ? dayWords(lastAt) : ''}
        </span>
      </Td>
      <Td className={CELL_PAD}>
        <NextWords state={state} meetingAt={meetingAt} next={next} waiting={waiting} name={p.displayName} />
      </Td>
    </Tr>
  );
});
