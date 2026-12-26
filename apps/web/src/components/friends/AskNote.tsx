/**
 * The message of an intro ask alone, flat under a row that already names the person (a friend's network): nobody to pick,
 * so there are no steps. Everywhere else the ask is AskIntroBox, which has the person and the message.
 * As there, the box holds the whole message and the friend gets it word for word.
 */
import type { Friend, FriendShare } from '@orbit/core';
import { useId, useState } from 'react';
import { askText } from '../../engine/askText';
import { Button, Textarea } from '../../ui';
import { useFitHeight } from '../useFitHeight';
import { ASK_NOTE_MAX } from './AskIntroBox';

const TAP = 'pointer-coarse:min-h-11';

export function AskNote({
  friend,
  target,
  onSend,
  onClose,
}: {
  /** who is asked */
  friend: Pick<Friend, 'name'>;
  /** the person whose row this opens under */
  target: FriendShare;
  /** `linkedin`: the box said the ask goes to the friend on LinkedIn too */
  onSend: (target: FriendShare, note: string, linkedin: boolean) => Promise<boolean>;
  onClose: () => void;
}) {
  const noteId = useId();
  const first = friend.name.split(' ')[0]!;
  const them = target.displayName.split(' ')[0];
  const [note, setNote] = useState(() => askText(first, target));
  // the whole message shows, never a scroll inside the box
  useFitHeight(noteId, [note]);
  return (
    <div className="mt-3 space-y-2.5" data-testid="friend-ask-box">
      <Textarea
        id={noteId}
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, ASK_NOTE_MAX))}
        rows={4}
        className="resize-none overflow-hidden"
        placeholder={`Your message to ${first}`}
        aria-label={`Your message to ${first}`}
        data-testid="friend-ask-note"
      />
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <span>
          Sent to {first} exactly as written, in Orbit and on LinkedIn if you two are connected there. Nothing
          is sent to {them}.
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" className={TAP} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            className={TAP}
            disabled={!note.trim()}
            onClick={() => void onSend(target, note.trim(), true).then((ok) => ok && onClose())}
            data-testid="friend-ask-send"
          >
            Ask {first}
          </Button>
        </span>
      </div>
    </div>
  );
}
