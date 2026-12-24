/**
 * What a search about contact shows (plan 48): the filter as a chip that can be taken off, the dated line under a
 * name, and one quiet line on who was left out with a button to see them.
 */
import { CONTACT_FILTER_LABELS, type ContactFilter } from '@orbit/core';
import { X } from 'lucide-react';
import type { PeopleSearchResult, ResultRow } from '../../engine/peopleSearch';

export function ContactLine({ row }: { row: Pick<ResultRow, 'contact'> }) {
  if (!row.contact) return null;
  return (
    <span
      className="block truncate text-[12px] font-normal leading-[1.25] text-ink-3"
      title={row.contact}
      data-testid="find-contact"
    >
      {row.contact}
    </span>
  );
}

export function ContactChip({
  filter,
  onRemove,
  disabled,
}: {
  filter: ContactFilter;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const label = CONTACT_FILTER_LABELS[filter];
  return (
    <span
      className="inline-flex h-7 items-center gap-1 rounded-full bg-canvas-2 pl-3 pr-1.5 text-[12.5px] text-ink"
      data-testid="find-contact-chip"
    >
      {label}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Remove the filter: ${label}`}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-ink-3 hover:bg-line hover:text-ink disabled:opacity-50"
        data-testid="find-contact-remove"
      >
        <X size={12} aria-hidden />
      </button>
    </span>
  );
}

const LINK =
  'underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-sm disabled:opacity-50';
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export function ContactNotes({
  filter,
  withGroup,
  result,
  onShowGroup,
  onShowAll,
}: {
  filter: ContactFilter;
  withGroup?: boolean;
  result: Pick<PeopleSearchResult, 'rows' | 'leftOut'>;
  onShowGroup: () => void;
  /** the filter taken off: the people left out for it are listed with the rest */
  onShowAll: () => void;
}) {
  const not = filter === 'not_talked' || filter === 'not_contacted';
  if (!not) return null;
  const { group = 0, talked = 0 } = result.leftOut ?? {};
  // "haven't talked to" leaves out anyone with a message either way; "never messaged" only who the student wrote to
  const had = filter === 'not_talked' ? 'you’ve been in touch with' : 'you’ve messaged or talked to';
  return (
    <>
      {talked > 0 && (
        <p data-testid="find-talked-note">
          {result.rows.length
            ? `Left out ${people(talked)} ${had}.`
            : `The ${people(talked)} who fit: ${had}.`}{' '}
          <button type="button" className={LINK} onClick={onShowAll} data-testid="find-show-talked">
            Show everyone
          </button>
        </p>
      )}
      {group > 0 && !withGroup && (
        <p data-testid="find-group-note">
          Left out {people(group)} you only shared a group thread or meeting with.{' '}
          <button type="button" className={LINK} onClick={onShowGroup} data-testid="find-show-group">
            Show them
          </button>
        </p>
      )}
    </>
  );
}
