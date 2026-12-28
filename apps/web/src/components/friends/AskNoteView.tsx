/**
 * The message of an intro ask, in a box as tall as its words: the whole message, sent word for word. The app's AskNote
 * and the Chrome extension's sidebar are this one box; each says where the message goes and what its button does.
 */
import { type ReactNode, useId } from 'react';
import { Button, cx, relDate, Textarea } from '../../ui/basics';
import { useFitHeight } from '../useFitHeight';

const TAP = 'pointer-coarse:min-h-11';
export const ASK_NOTE_MAX = 600;

/** When an ask went, never in the future: the server's clock can run ahead of the student's. */
export const askedAgo = (iso: string) =>
  relDate(new Date(Math.min(Date.parse(iso), Date.now())).toISOString());

export function AskNoteView({
  to,
  note,
  onNote,
  goes,
  send,
  onSend,
  onClose,
  busy,
  stacked,
  problem,
  autoFocus = true,
}: {
  /** the first name of whoever gets it */
  to: string;
  note: string;
  onNote: (text: string) => void;
  /** where it goes, in a sentence, said before the press */
  goes: ReactNode;
  /** what the button says */
  send: ReactNode;
  onSend: (text: string) => void;
  onClose: () => void;
  busy?: boolean;
  /** a narrow place: the sentence on a line of its own, the buttons under it */
  stacked?: boolean;
  /** why it did not go, in place of the sentence: the words stay in the box */
  problem?: ReactNode;
  /** the caret goes to the box when it opens (not when it is only shown again) */
  autoFocus?: boolean;
}) {
  const noteId = useId();
  // the whole message shows, never a scroll inside the box
  useFitHeight(noteId, [note]);
  return (
    <div className={cx('space-y-2.5', !stacked && 'mt-3')} data-testid="friend-ask-box">
      <Textarea
        id={noteId}
        autoFocus={autoFocus}
        value={note}
        onChange={(e) => onNote(e.target.value.slice(0, ASK_NOTE_MAX))}
        rows={stacked ? 2 : 4}
        readOnly={busy}
        className="resize-none overflow-hidden"
        placeholder={`Your message to ${to}`}
        aria-label={`Your message to ${to}`}
        data-testid="friend-ask-note"
      />
      <div
        className={
          stacked ? 'space-y-2.5 text-[13px] text-ink-2' : 'flex items-center gap-2 text-[12px] text-ink-3'
        }
      >
        {problem ? (
          <span className={cx('text-bad', stacked && 'block')} role="alert" data-testid="friend-ask-problem">
            {problem}
          </span>
        ) : (
          <span className={stacked ? 'block' : undefined}>{goes}</span>
        )}
        <span className={cx('flex items-center gap-2', stacked ? 'justify-end' : 'ml-auto')}>
          <Button size="sm" variant="ghost" className={TAP} onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            className={TAP}
            disabled={!note.trim()}
            loading={busy}
            onClick={() => onSend(note.trim())}
            data-testid="friend-ask-send"
          >
            {send}
          </Button>
        </span>
      </div>
    </div>
  );
}
