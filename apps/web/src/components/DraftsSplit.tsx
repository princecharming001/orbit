import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { type DraftPick, draftIdOf, starredFirst } from '../engine/draftPicks';
import { Avatar, ChannelMark, cx } from '../ui';
import { PersonCompanyLogo } from './CompanyLogo';
import { MessageOption, MessagePane } from './DraftMessage';
import { PickFace, StarMark } from './DraftPicks';
import { ResizeHandle, useResizableWidth } from './ResizeHandle';
import { gapLabel, KIND_LABEL, SuggestionCard } from './SuggestionCard';
import type { DraftPicks, RowPick } from './useDraftPicks';

export interface DraftGroup {
  label: string;
  items: Suggestion[];
  /**
   * messages that belong to no card, listed first: one opened in the mail app or LinkedIn waiting for "I sent it",
   * and drafts the student started on a person's page
   */
  messages?: OutboundMessage[];
  /** messages to send, which can be picked together; not set for cards that ask for something else */
  pickable?: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/** A group's rows as listed: starred first, then its messages, then its cards. */
export function rowsOf(g: DraftGroup, starred: ReadonlySet<string> = NONE): DraftPick[] {
  return starredFirst<DraftPick>(
    [...(g.messages ?? []).map((o) => ({ id: o.id, o })), ...g.items.map((s) => ({ id: s.id, s }))],
    (r) => starred.has(draftIdOf(r) ?? ''),
  );
}

/**
 * Drafts on a wide screen: every card as one skimmable row on the left, and the one picked open on the right, its
 * draft ready to edit and send (a draft the student started, or a message waiting for "I sent it", is a row like the
 * cards, listed first under To send). Arrow keys (or j and k) move down the list; when a card is sent, snoozed or
 * dismissed the next one opens.
 *
 * The drafts can be picked together (the circle over a photo, x for the open one) for the bar under the list.
 */
export function DraftsSplit({
  groups,
  selectedId,
  onSelect,
  byId,
  picks,
  rowPick,
  starred,
  bar,
}: {
  groups: DraftGroup[];
  selectedId?: string;
  onSelect: (id: string) => void;
  byId: ReadonlyMap<string, Person>;
  /** picking several drafts at once; left out, the list only opens them */
  picks?: DraftPicks;
  rowPick?: (row: DraftPick) => RowPick;
  /** the messages with a star, listed first in their group */
  starred?: ReadonlySet<string>;
  /** what to do with the picked ones, kept in view under the list */
  bar?: ReactNode;
}) {
  const shown = groups.map((g) => ({ ...g, rows: rowsOf(g, starred) })).filter((g) => g.rows.length);
  const firstPickable = shown.find((g) => g.pickable)?.label;
  // every row in order, a message or a card, by id
  const all = shown.flatMap((g) => g.rows.map((r) => ({ ...r, pickable: !!g.pickable })));
  const selected = all.find((x) => x.id === selectedId) ?? all[0];
  const listRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  // the list is 360px unless the student drags it: never under 260px, and the open draft keeps 480px
  const list = useResizableWidth(
    'orbit:drafts-list-width',
    { initial: 360, min: 260, reserve: 480 },
    splitRef,
  );
  // the list moves with the keyboard, unless the student is typing in the draft
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // a row's own circle is no field to type in: the arrows still move from it
      const typing = t?.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox';
      if (t && (t.isContentEditable || typing || ['TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'x' && picks && selected?.pickable && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        picks.toggle(selected.id);
        return;
      }
      const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0;
      if (!step || !selected) return;
      const i = all.findIndex((x) => x.id === selected.id);
      const next = all[Math.max(0, Math.min(all.length - 1, i + step))];
      if (!next || next.id === selected.id) return;
      e.preventDefault();
      onSelect(next.id);
      listRef.current
        ?.querySelector(`[data-row="${next.id}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div
      ref={splitRef}
      // the list's width is the student's: they drag its edge, and it stays that way next time
      className="scroll-mt-5 grid grid-cols-[var(--list-w)_auto_minmax(0,1fr)] gap-x-2.5 items-start"
      style={{ '--list-w': `${list.width}px` } as CSSProperties}
      data-testid="drafts-split"
    >
      <div ref={listRef} className="min-w-0 space-y-4" role="listbox" aria-label="Drafts">
        {shown.map((g) => {
          const ids = g.rows.map((r) => r.id);
          return (
            <section key={g.label}>
              <div className="flex h-[18px] items-center gap-2 mb-1.5 px-1 text-[11.5px] leading-[18px] uppercase tracking-wide text-ink-3">
                {g.label}
                <span className="tabular">{g.rows.length}</span>
                {picks && g.pickable && (picks.picking || g.label === firstPickable) && (
                  <SelectLink picks={picks} ids={ids} className="ml-auto" />
                )}
              </div>
              <ul className="rounded-[var(--radius-card)] border border-line bg-canvas divide-y divide-line-2 overflow-hidden">
                {g.rows.map((r) => {
                  const pick = g.pickable ? rowPick?.(r) : undefined;
                  // Shift or Cmd on the row picks, the way it does in any list; a plain press opens it beside
                  const press = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) =>
                    pick && (e.shiftKey || e.metaKey || e.ctrlKey) ? pick.toggle(e) : onSelect(r.id);
                  return r.o ? (
                    <MessageOption
                      key={r.id}
                      o={r.o}
                      person={byId.get(r.o.personId)}
                      active={r.id === selected?.id}
                      onSelect={press}
                      pick={pick}
                    />
                  ) : (
                    <DraftRow
                      key={r.id}
                      s={r.s!}
                      person={r.s!.personId ? byId.get(r.s!.personId) : undefined}
                      active={r.id === selected?.id}
                      onSelect={press}
                      pick={pick}
                    />
                  );
                })}
              </ul>
            </section>
          );
        })}
        <p className="text-[11.5px] text-ink-3 px-1">
          ↑ ↓ or j k to move through them{picks ? ', x to select' : ''}.
        </p>
        {bar}
      </div>
      <ResizeHandle
        width={list.width}
        onResize={list.set}
        onReset={list.reset}
        side="left"
        label="Resize the list of drafts"
        className="self-stretch"
      />
      <div
        // the open card stays in view while the list scrolls; its top lines up with the first row, under the group's
        // 18px heading and its 6px gap
        className="min-w-0 sticky top-4 mt-6"
        data-testid="drafts-reading"
      >
        {selected?.s && <SuggestionCard key={selected.id} s={selected.s} defaultOpen beside />}
        {selected?.o && (
          <MessagePane key={selected.id} o={selected.o} person={byId.get(selected.o.personId)} />
        )}
      </div>
    </div>
  );
}

/** "Select" beside a list, then "Select all" (or none) for the rows under it once picking is on. */
export function SelectLink({
  picks,
  ids,
  className,
}: {
  picks: DraftPicks;
  ids: string[];
  className?: string;
}) {
  const all = ids.length > 0 && ids.every(picks.has);
  return (
    <button
      type="button"
      className={cx(
        'relative rounded text-[12px] tracking-normal normal-case text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 after:absolute after:-inset-2 pointer-coarse:after:-inset-3',
        className,
      )}
      onClick={() => (picks.picking ? picks.set(ids, !all) : picks.start())}
      data-testid="drafts-select"
    >
      {!picks.picking ? 'Select' : all ? 'Select none' : 'Select all'}
    </button>
  );
}

function DraftRow({
  s,
  person,
  active,
  onSelect,
  pick,
}: {
  s: Suggestion;
  person?: Person;
  active: boolean;
  onSelect: (e: MouseEvent<HTMLButtonElement>) => void;
  pick?: RowPick;
}) {
  const name = person?.displayName ?? KIND_LABEL[s.kind].label;
  const draft = useLiveQuery(
    () => (s.outboundMessageId ? db.outbound.get(s.outboundMessageId) : undefined),
    [s.outboundMessageId],
  );
  const meta = KIND_LABEL[s.kind];
  const body = draft ? (draft.bodyFinal ?? draft.bodyDraft) : '';
  const gap = body ? gapLabel(body) : undefined;
  return (
    <li data-row={s.id} data-picked={pick?.picked || undefined} className="group/row relative">
      <span className={cx('absolute top-2.5 left-3 flex', !pick && 'pointer-events-none')}>
        <PickFace pick={pick} name={name}>
          {person ? (
            <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={30} />
          ) : (
            <span className="block w-[30px] h-[30px] rounded-full bg-canvas-2" />
          )}
        </PickFace>
      </span>
      <button
        type="button"
        role="option"
        aria-selected={active}
        onClick={onSelect}
        className={cx(
          'w-full text-left flex items-start gap-2.5 pr-3 pl-[52px] py-2.5 transition-colors focus-visible:outline-none focus-visible:bg-canvas-2',
          active ? 'bg-accent-soft/60' : 'hover:bg-canvas-2',
        )}
        data-testid="drafts-row"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={cx('text-[13.5px] truncate', active ? 'font-semibold' : 'font-medium')}>
              {name}
            </span>
            {draft && <ChannelMark channel={draft.channel} size={13} />}
            {person && <PersonCompanyLogo person={person} size={14} />}
          </span>
          <span className={cx('flex items-center gap-1.5 mt-0.5', pick?.star && 'pr-6')}>
            {/* what kind of card, as a quiet word before the reason */}
            <span className="text-[12px] text-ink-2 shrink-0" data-testid="drafts-row-kind">
              {meta.label}
            </span>
            <span className="text-[12px] text-ink-3 truncate">· {s.reasonText}</span>
          </span>
          {gap && (
            <span className="block text-[11.5px] text-warn mt-0.5 truncate" data-testid="drafts-row-gap">
              Needs a line: {gap}
            </span>
          )}
        </span>
      </button>
      <StarMark pick={pick} name={name} className="absolute top-[29px] right-2" />
    </li>
  );
}
