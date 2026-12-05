import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type CSSProperties, useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { Avatar, ChannelMark, cx } from '../ui';
import { PersonCompanyLogo } from './CompanyLogo';
import { MessageOption, MessagePane } from './DraftMessage';
import { ResizeHandle, useResizableWidth } from './ResizeHandle';
import { gapLabel, KIND_LABEL, SuggestionCard } from './SuggestionCard';

export interface DraftGroup {
  label: string;
  items: Suggestion[];
  /**
   * messages that belong to no card, listed first: one opened in the mail app or LinkedIn waiting for "I sent it",
   * and drafts the student started on a person's page
   */
  messages?: OutboundMessage[];
}

/**
 * Drafts on a wide screen: every card as one skimmable row on the left, and the one picked open on the right, its
 * draft ready to edit and send (a draft the student started, or a message waiting for "I sent it", is a row like the
 * cards, listed first under To send). Arrow keys (or j and k) move down the list; when a card is sent, snoozed or
 * dismissed the next one opens.
 */
export function DraftsSplit({
  groups,
  selectedId,
  onSelect,
  byId,
}: {
  groups: DraftGroup[];
  selectedId?: string;
  onSelect: (id: string) => void;
  byId: Map<string, Person>;
}) {
  // every row in order, a message or a card, by id
  const all: { id: string; o?: OutboundMessage; s?: Suggestion }[] = groups.flatMap((g) => [
    ...(g.messages ?? []).map((o) => ({ id: o.id, o })),
    ...g.items.map((s) => ({ id: s.id, s })),
  ]);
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
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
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
      className="grid grid-cols-[var(--list-w)_auto_minmax(0,1fr)] gap-x-2.5 items-start"
      style={{ '--list-w': `${list.width}px` } as CSSProperties}
      data-testid="drafts-split"
    >
      <div ref={listRef} className="min-w-0 space-y-4" role="listbox" aria-label="Drafts">
        {groups
          .filter((g) => g.items.length + (g.messages?.length ?? 0))
          .map((g) => (
            <section key={g.label}>
              <div className="flex h-[18px] items-center gap-2 mb-1.5 px-1 text-[11.5px] leading-[18px] uppercase tracking-wide text-ink-3">
                {g.label}
                <span className="tabular">{g.items.length + (g.messages?.length ?? 0)}</span>
              </div>
              <ul className="rounded-[var(--radius-card)] border border-line bg-canvas divide-y divide-line-2 overflow-hidden">
                {g.messages?.map((o) => (
                  <MessageOption
                    key={o.id}
                    o={o}
                    person={byId.get(o.personId)}
                    active={o.id === selected?.id}
                    onSelect={() => onSelect(o.id)}
                  />
                ))}
                {g.items.map((s) => (
                  <DraftRow
                    key={s.id}
                    s={s}
                    person={s.personId ? byId.get(s.personId) : undefined}
                    active={s.id === selected?.id}
                    onSelect={() => onSelect(s.id)}
                  />
                ))}
              </ul>
            </section>
          ))}
        <p className="text-[11.5px] text-ink-3 px-1">↑ ↓ or j k to move through them.</p>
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
        {selected?.s && <SuggestionCard key={selected.id} s={selected.s} defaultOpen />}
        {selected?.o && (
          <MessagePane key={selected.id} o={selected.o} person={byId.get(selected.o.personId)} />
        )}
      </div>
    </div>
  );
}

function DraftRow({
  s,
  person,
  active,
  onSelect,
}: {
  s: Suggestion;
  person?: Person;
  active: boolean;
  onSelect: () => void;
}) {
  const draft = useLiveQuery(
    () => (s.outboundMessageId ? db.outbound.get(s.outboundMessageId) : undefined),
    [s.outboundMessageId],
  );
  const meta = KIND_LABEL[s.kind];
  const body = draft ? (draft.bodyFinal ?? draft.bodyDraft) : '';
  const gap = body ? gapLabel(body) : undefined;
  return (
    <li data-row={s.id}>
      <button
        type="button"
        role="option"
        aria-selected={active}
        onClick={onSelect}
        className={cx(
          'w-full text-left flex items-start gap-2.5 px-3 py-2.5 transition-colors focus-visible:outline-none focus-visible:bg-canvas-2',
          active ? 'bg-accent-soft/60' : 'hover:bg-canvas-2',
        )}
        data-testid="drafts-row"
      >
        {person ? (
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={30} />
        ) : (
          <span className="w-[30px] h-[30px] rounded-full bg-canvas-2 shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={cx('text-[13.5px] truncate', active ? 'font-semibold' : 'font-medium')}>
              {person?.displayName ?? meta.label}
            </span>
            {draft && <ChannelMark channel={draft.channel} size={13} />}
            {person && <PersonCompanyLogo person={person} size={14} />}
          </span>
          <span className="flex items-center gap-1.5 mt-0.5">
            {/* what kind of card, as a quiet word before the reason */}
            <span className="text-[12px] text-ink-2 shrink-0" data-testid="drafts-row-kind">
              {meta.label}
            </span>
            <span className="text-[12px] text-ink-3 truncate">· {s.reasonText}</span>
          </span>
          {/* the first two lines of the message itself, so a row says what is in it (audit NU-19) */}
          {body && (
            <span
              className="text-[12px] leading-snug text-ink-3 mt-0.5 line-clamp-2"
              data-testid="drafts-row-preview"
            >
              {body.replace(/\s+/g, ' ').trim()}
            </span>
          )}
          {gap && (
            <span className="block text-[11.5px] text-warn mt-0.5 truncate" data-testid="drafts-row-gap">
              Needs a line: {gap}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
