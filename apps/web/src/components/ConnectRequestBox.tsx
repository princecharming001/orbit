/**
 * The two boxes a connection request is sent from, drawn compactly for the suggestion tile: the note (at most
 * LINKEDIN_NOTE_TARGET characters) and the message that goes after they accept, both already written, and one Send
 * request button. One press sends as written; editing is optional.
 *
 * This is the card's only door to the composer: when the shared `ConnectComposer` lands, swap this one component for
 * it (same props in, `onSend(note, followUp)` and `onCancel()` out) and nothing else on the card changes.
 */
import { LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { useId, useState } from 'react';
import type { PreparedRequest } from '../engine/connectDoIt';
import { cx } from '../ui';

const BOX =
  'block w-full resize-none rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[12.5px] leading-snug text-ink [field-sizing:content] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:cursor-not-allowed disabled:bg-ink/5 disabled:text-ink-3';

export function ConnectRequestBox({
  request,
  busy,
  onSend,
  onCancel,
}: {
  request: PreparedRequest;
  busy?: boolean;
  /** the words as they stand now: the note and the message that goes after they accept */
  onSend: (note: string, followUp: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState(request.note);
  const [followUp, setFollowUp] = useState(request.followUp);
  const noteId = useId();
  const followId = useId();
  const noNote = request.noteLimit;
  return (
    <div className="flex flex-col gap-2" data-testid="connect-composer">
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={noteId} className="text-[11.5px] text-ink-3">
            Note
          </label>
          {!noNote && (
            <span
              className={cx(
                'text-[11.5px] tabular-nums',
                note.length >= LINKEDIN_NOTE_TARGET ? 'text-ink-2' : 'text-ink-3',
              )}
              data-testid="connect-note-count"
            >
              {note.length}/{LINKEDIN_NOTE_TARGET}
            </span>
          )}
        </div>
        <textarea
          id={noteId}
          value={note}
          maxLength={LINKEDIN_NOTE_TARGET}
          disabled={noNote || busy}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className={cx(BOX, 'max-h-32 min-h-[3.5rem]')}
          data-testid="connect-note"
        />
        {noNote && (
          <p className="text-[11.5px] leading-snug text-ink-3" data-testid="connect-no-notes">
            Out of LinkedIn notes this month. The request goes without one.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={followId} className="text-[11.5px] text-ink-3">
          Goes after they accept
        </label>
        <textarea
          id={followId}
          value={followUp}
          disabled={busy}
          onChange={(e) => setFollowUp(e.target.value)}
          rows={3}
          className={cx(BOX, 'max-h-32 min-h-[3.5rem]')}
          data-testid="connect-follow-up"
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink disabled:opacity-60 pointer-coarse:min-h-11"
          data-testid="connect-cancel"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSend(note, followUp)}
          disabled={busy}
          aria-busy={busy || undefined}
          className="inline-flex h-8 items-center justify-center rounded-full bg-accent px-3 text-[12.5px] font-medium text-[#fdfcfc] shadow-[var(--shadow-pill)] transition-colors hover:bg-accent-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 disabled:cursor-progress disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:px-4"
          data-testid="connect-send-request"
        >
          Send request
        </button>
      </div>
    </div>
  );
}
