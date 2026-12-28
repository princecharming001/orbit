/**
 * The message of an intro ask alone, flat under a row that already names the person (a friend's network): nobody to pick,
 * so there are no steps. Everywhere else the ask is AskIntroBox, which has the person and the message.
 * As there, the box holds the whole message and the friend gets it word for word.
 */
import type { Friend, FriendShare } from '@orbit/core';
import { useState } from 'react';
import { askText } from '../../engine/askText';
import { AskNoteView } from './AskNoteView';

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
  const first = friend.name.split(' ')[0]!;
  const them = target.displayName.split(' ')[0];
  const [note, setNote] = useState(() => askText(first, target));
  return (
    <AskNoteView
      to={first}
      note={note}
      onNote={setNote}
      goes={
        <>
          Sent to {first} exactly as written, in Orbit and on LinkedIn if you two are connected there. Nothing
          is sent to {them}.
        </>
      }
      send={<>Ask {first}</>}
      onSend={(text) => void onSend(target, text, true).then((ok) => ok && onClose())}
      onClose={onClose}
    />
  );
}
