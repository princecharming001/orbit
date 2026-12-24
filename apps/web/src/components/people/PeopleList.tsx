import type { ChatStage, CoffeeChat, Person, Suggestion } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  companyDisplayName,
  profileSignWords,
  RELATIONSHIP_LABELS,
  STAGE_LABELS,
} from '@orbit/core';
import { Send } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { contactOf } from '../../engine/contact';
import { unhidePerson } from '../../engine/people';
import { lastTouch, lastWarmUpStep, linkedInConnectedWords } from '../../engine/search';
import { Avatar, Button, Chip, cx, LinkedInMark, PickCircle, relDate, Select } from '../../ui';
import { Clip, Table, TableBox, Td, Th, Tr } from '../../ui/table';
import { LogoText } from '../CompanyLogo';
import { NextLink } from './PipelineBoard';
import { NoCompany, NoTitle, StrengthDots, wentQuiet } from './shared';

/** The same answer the person page shows under "How you know them". */
const role = (p: Person) =>
  p.relationshipType === 'unknown' ? undefined : RELATIONSHIP_LABELS[p.relationshipType];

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

function LastTouch({ person, chat }: { person: Person; chat?: CoffeeChat }) {
  const sent = chat?.lastOutboundAt;
  const reply = chat?.lastInboundAt;
  if (!sent && !reply) return <>{lastTouchWords(person, chat)}</>;
  const theirs = !!reply && (!sent || reply > sent);
  return (
    <>
      {theirs ? `Reply ${relDate(reply)}` : `Sent ${relDate(sent)}`}
      {chat && wentQuiet(chat) && <span className="text-warn"> · quiet</span>}
    </>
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

export function PeopleList({
  people,
  chatFor,
  nextFor,
  move,
  selection,
  onStartChat,
}: {
  /** "Start a chat" writes the first message where the student is, instead of opening the person's page */
  onStartChat?: (personId: string) => void;
  people: Person[];
  chatFor: (personId: string) => CoffeeChat | undefined;
  nextFor: (chatId: string, personId: string) => Suggestion | undefined;
  move: (chat: CoffeeChat, to: ChatStage) => void;
  /** Select mode (plan 38): a box on every row and one for everyone the filter shows */
  selection?: Selection;
}) {
  const nav = useNavigate();
  const [wide, box] = useTableWidth();
  const toggle = (id: string) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selection.onChange(next);
  };
  const allOn =
    !!selection && selection.all.length > 0 && selection.all.every((id) => selection.selected.has(id));
  const someOn = !!selection && !allOn && selection.selected.size > 0;
  return (
    <div ref={box}>
      {/* phones get a list: one person per row, nothing cut mid-word, nothing off to the side */}
      {wide === false && (
        <ul
          className="divide-y divide-line border border-line rounded-[var(--radius-card)]"
          data-testid="people-list"
        >
          {people.map((p) => {
            const c = chatFor(p.id);
            return (
              <li
                key={p.id}
                className={
                  selection ? 'flex items-start gap-1 pl-3' : p.hiddenAt ? 'flex items-center' : undefined
                }
              >
                {selection && (
                  <span className="pt-4">
                    <Check
                      on={selection.selected.has(p.id)}
                      onToggle={() => toggle(p.id)}
                      label={`Select ${p.displayName}`}
                    />
                  </span>
                )}
                <Link
                  to={`/people/${p.id}`}
                  className="flex flex-1 min-w-0 items-start gap-3 p-3 hover:bg-canvas-2/60"
                  onClick={(e) => {
                    if (selection) {
                      e.preventDefault();
                      toggle(p.id);
                    }
                  }}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={32} />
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
                      {p.isAlumni && (
                        <Chip tone="accent" className="h-5 shrink-0">
                          Alum
                        </Chip>
                      )}
                    </span>
                    {p.currentTitle || p.currentOrganizationRaw ? (
                      <LogoText person={p} className="text-[12.5px] text-ink-2" wrap>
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
                        <span className="block text-[12.5px] text-ink-2 line-clamp-1" title={p.headline}>
                          {p.headline}
                        </span>
                      )
                    )}
                    <span className="mt-1 flex items-center gap-x-3 gap-y-1 overflow-hidden whitespace-nowrap text-[12px] text-ink-3">
                      <span className="inline-flex items-center gap-1">
                        How close <StrengthDots v={p.strength} />
                      </span>
                      {/* "Alum" already sits by the name: said once */}
                      {role(p) && !(p.isAlumni && role(p) === 'Alum') && <span>{role(p)}</span>}
                      {c && <Chip className="h-5">{STAGE_LABELS[c.stage]}</Chip>}
                      {c && wentQuiet(c) && <span className="text-warn">quiet</span>}
                    </span>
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
          })}
        </ul>
      )}
      {wide === true && (
        <TableBox>
          {/* fixed layout: each column takes its share of the width and cuts what is longer with an ellipsis, so the
            sheet is never wider than the page, whatever the font or the longest title */}
          <Table data-testid="people-table" className="table-fixed [&_td]:overflow-hidden">
            <thead>
              <tr>
                <Th className="w-[19%]">
                  <span className="flex items-center gap-3">
                    {selection && (
                      <Check
                        on={allOn}
                        mixed={someOn}
                        onToggle={() => selection.onChange(allOn ? new Set() : new Set(selection.all))}
                        label={allOn ? 'Select nobody' : `Select all ${selection.all.length}`}
                        testId="people-select-all"
                      />
                    )}
                    Name
                  </span>
                </Th>
                <Th className="w-[16%]">Title</Th>
                <Th className="w-[15%]">Company</Th>
                {/* on a laptop the table keeps to the width it has: how you know them shows from a wide screen up */}
                <Th wrap className="hidden @6xl:table-cell w-[12%]">
                  How you know them
                </Th>
                <Th wrap className="w-[9%]">
                  How close
                </Th>
                {/* "First message sent" in its box needs about 175px, which is 20% of the narrowest table (896px) */}
                <Th className="w-[20%]">Stage</Th>
                <Th wrap className="w-[12%]">
                  Last touch
                </Th>
                <Th className="w-[14%]">Next</Th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const c = chatFor(p.id);
                const next = c ? nextFor(c.id, p.id) : undefined;
                const how = role(p);
                return (
                  // the whole row opens the person, like it looks; the name stays the link for keyboard and screen readers
                  <Tr
                    key={p.id}
                    className="cursor-pointer"
                    data-testid="people-row"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a,button,select,input')) return;
                      if (selection) toggle(p.id);
                      else nav(`/people/${p.id}`);
                    }}
                    data-selected={selection?.selected.has(p.id) || undefined}
                  >
                    <Td wrap className="h-14 py-1.5">
                      <span className="flex items-center gap-2 min-w-0">
                        {selection && (
                          <Check
                            on={selection.selected.has(p.id)}
                            onToggle={() => toggle(p.id)}
                            label={`Select ${p.displayName}`}
                            testId="people-row-select"
                          />
                        )}
                        <Link
                          to={`/people/${p.id}`}
                          className="inline-flex min-w-0 items-center gap-2 font-medium hover:underline"
                          // while picking people the name picks too: a slip onto it must not open a page and lose the picks
                          onClick={(e) => {
                            if (!selection) return;
                            e.preventDefault();
                            toggle(p.id);
                          }}
                        >
                          <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={24} />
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
                          {p.isAlumni && (
                            <Chip tone="accent" className="h-5 shrink-0">
                              Alum
                            </Chip>
                          )}
                        </Link>
                        {p.linkedinUrl ? (
                          <LinkedInMark
                            url={p.linkedinUrl}
                            name={p.displayName}
                            testId="people-row-linkedin"
                          />
                        ) : null}
                      </span>
                    </Td>
                    <Td wrap className="py-1.5">
                      {p.currentTitle ? (
                        <span
                          className="line-clamp-2 text-ink-3 [overflow-wrap:anywhere]"
                          title={p.currentTitle}
                          data-testid="people-row-title"
                        >
                          {p.currentTitle}
                        </span>
                      ) : !p.currentOrganizationRaw && p.headline ? (
                        // no title and no company read yet: their LinkedIn headline says what they do
                        <Clip title={p.headline} max={9999} className="text-ink-3">
                          <span data-testid="people-row-headline">{p.headline}</span>
                        </Clip>
                      ) : (
                        <span className="text-ink-3" data-testid="people-row-title">
                          <NoTitle />
                        </span>
                      )}
                    </Td>
                    <Td wrap className="py-1.5">
                      {p.currentOrganizationRaw ? (
                        // a LinkedIn headline written where the company goes reads as the company before its bar
                        <LogoText person={p} size={14} wrap className="min-w-0">
                          <span
                            className="line-clamp-2 [overflow-wrap:anywhere]"
                            title={companyDisplayName(p.currentOrganizationRaw)}
                            data-testid="people-row-company"
                          >
                            {companyDisplayName(p.currentOrganizationRaw)}
                          </span>
                        </LogoText>
                      ) : (
                        <NoCompany />
                      )}
                    </Td>
                    <Td className="hidden @6xl:table-cell text-ink-2">
                      <Clip title={how ?? undefined} max={9999}>
                        {how ?? ''}
                      </Clip>
                    </Td>
                    <Td>
                      <StrengthDots v={p.strength} />
                    </Td>
                    <Td>
                      {p.hiddenAt ? (
                        // someone hidden comes back in one tap; Orbit never sets them aside again
                        <button
                          type="button"
                          onClick={() => void unhidePerson(p.id)}
                          className="text-[12.5px] font-medium text-ink-2 underline decoration-line underline-offset-4 hover:text-ink"
                          data-testid="list-bring-back"
                        >
                          Bring back
                        </button>
                      ) : c ? (
                        <Select
                          value={c.stage}
                          onChange={(e) => move(c, e.target.value as ChatStage)}
                          className="h-7 w-full max-w-[170px] text-[12px]"
                          aria-label={`Stage for ${p.displayName}`}
                          data-testid="list-stage"
                        >
                          {[...ACTIVE_STAGES, ...CLOSED_STAGES].map((s) => (
                            <option key={s} value={s}>
                              {STAGE_LABELS[s]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Link
                          to={`/people/${p.id}?draft=outreach`}
                          className="text-[12.5px] text-accent font-medium hover:underline"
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
                    <Td wrap className="text-ink-2 leading-snug py-1.5">
                      <span className="line-clamp-2">
                        <LastTouch person={p} chat={c} />
                      </span>
                    </Td>
                    <Td wrap className="py-1.5">
                      {next ? (
                        <span className="line-clamp-2 block">
                          <NextLink s={next} wrap />
                        </span>
                      ) : null}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </TableBox>
      )}
    </div>
  );
}
