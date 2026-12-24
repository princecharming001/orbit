/**
 * What a search about contact shows (plan 48): the filter as a chip that can be taken off, the dated line under a
 * name, the small heading over the people the student wrote to who have not answered, and one quiet line on who was
 * left out with a button to see them.
 */
import { CONTACT_FILTER_LABELS, type ContactFilter } from '@orbit/core';
import { X } from 'lucide-react';
import type { PeopleSearchResult, ResultRow } from '../../engine/peopleSearch';

/** Over the people the student wrote to: they have not talked, and a first message would be a second one. */
export const WROTE_HEADING = 'You wrote to them, no reply yet';

export const firstWrote = (rows: readonly ResultRow[]): string | undefined => rows.find((r) => r.wrote)?.key;

/** The rows "pick everyone" takes: someone who has not answered is only ever picked by hand. */
export const pickable = (rows: readonly ResultRow[]): ResultRow[] => {
  const fresh = rows.filter((r) => !r.wrote);
  return fresh.length ? fresh : [...rows];
};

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
  onHideWrote,
  onShowGroup,
  onShowTalked,
}: {
  filter: ContactFilter;
  withGroup?: boolean;
  result: Pick<PeopleSearchResult, 'rows' | 'leftOut'>;
  onHideWrote: () => void;
  onShowGroup: () => void;
  onShowTalked: () => void;
}) {
  const not = filter === 'not_talked' || filter === 'not_contacted';
  if (!not) return null;
  const wrote = result.rows.filter((r) => r.wrote).length;
  const { group = 0, talked = 0 } = result.leftOut ?? {};
  const had = filter === 'not_talked' ? 'you’ve talked to' : 'you’ve messaged or talked to';
  return (
    <>
      {wrote > 0 && (
        <p data-testid="find-wrote-note">
          You wrote to {people(wrote)} here and saw no reply.{' '}
          <button type="button" className={LINK} onClick={onHideWrote} data-testid="find-hide-wrote">
            Hide them
          </button>
        </p>
      )}
      {talked > 0 && (
        <p data-testid="find-talked-note">
          {result.rows.length
            ? `Left out ${people(talked)} ${had}.`
            : `The ${people(talked)} who fit: ${had}.`}{' '}
          {filter === 'not_talked' && (
            <button type="button" className={LINK} onClick={onShowTalked} data-testid="find-show-talked">
              Show them
            </button>
          )}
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
