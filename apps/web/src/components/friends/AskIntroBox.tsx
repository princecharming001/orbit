/**
 * Ask a friend for an intro (plan 29 §A1, §A4): pick one of the people the friend shares, write the two or three line
 * note the friend can forward as it is (who you are, why this person, the ask, an out), and file the ask. It goes to
 * the friend, never to the person; nothing is sent until the friend forwards.
 *
 * Before a word is typed the box lists who the friend is closest to: the people they can really introduce. Typing
 * searches everyone the friend shares, on the server (a name, a company or a title), so someone past the first page
 * of a large network is found like anyone else; a person already chosen (from the Map or a company page) is read by
 * id. Opened from a row that already names the person (`target`), it is the note alone, flat under that row.
 */
import type { Friend, FriendShare, User } from '@orbit/core';
import { useEffect, useId, useRef, useState } from 'react';
import { CLOSENESS_WORDS, closenessPhrase, friendShares } from '../../engine/friends';
import { Avatar, Button, Input, Textarea } from '../../ui';
import { useFitHeight } from '../useFitHeight';

const TAP = 'pointer-coarse:min-h-11';
export const ASK_NOTE_MAX = 600;
/** How many people the box lists at once. */
export const ASK_MATCHES = 6;
/** How long the box waits after a keystroke before it asks the server. */
export const ASK_SEARCH_WAIT_MS = 180;

/** The one line under a shared person's name: their title and company, or their school when that is all there is. */
export function shareTagline(s: Pick<FriendShare, 'title' | 'company' | 'school'>): string {
  const title = s.title?.trim();
  const company = s.company?.trim();
  if (title && company)
    return title.toLowerCase().includes(company.toLowerCase()) ? title : `${title} at ${company}`;
  return title || company || s.school?.trim() || '';
}

export function AskIntroBox({
  user,
  friend,
  initialTarget,
  target,
  initialNote,
  onSend,
  onClose,
  busy,
}: {
  user: User;
  /** who is asked: a friend's row, or the friend a route on the Map goes through */
  friend: Pick<Friend, 'userId' | 'name'>;
  /** a shared person already chosen (from the Map or a company page): the friend's own id for them */
  initialTarget?: string;
  /** the person, when the box opens under their own row: nothing to pick, so only the note is asked for */
  target?: FriendShare;
  /** the note already written for this ask, put in the box once it arrives (the student's own words win) */
  initialNote?: string;
  onSend: (target: FriendShare, note: string) => Promise<boolean>;
  onClose: () => void;
  busy?: boolean;
}) {
  // the friend's closest people, shown before anything is typed
  const [closest, setClosest] = useState<FriendShare[]>();
  // what the words in the box found; undefined while the server is asked
  const [found, setFound] = useState<FriendShare[]>();
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const noteId = useId();
  // the whole note shows, never a scroll inside the box
  useFitHeight(noteId, [note]);
  const [picked, setPicked] = useState<FriendShare | undefined>(target);
  const seq = useRef(0);
  useEffect(() => {
    if (initialNote) setNote((n) => n || initialNote.slice(0, ASK_NOTE_MAX));
  }, [initialNote]);
  useEffect(() => {
    if (target) return;
    let live = true;
    void friendShares(user, friend.userId).then((r) => {
      if (live) setClosest(r.ok ? r.value.shares.slice(0, ASK_MATCHES) : []);
    });
    if (initialTarget)
      void friendShares(user, friend.userId, { personId: initialTarget }).then((r) => {
        if (live && r.ok && r.value.shares[0]) setPicked((p) => p ?? r.value.shares[0]);
      });
    return () => {
      live = false;
    };
  }, [user.id, friend.userId, initialTarget, target]);
  // the words in the box, searched over everyone the friend shares
  const q = query.trim();
  useEffect(() => {
    const mine = ++seq.current;
    if (!q) {
      setFound(undefined);
      return;
    }
    setFound(undefined);
    const timer = window.setTimeout(() => {
      void friendShares(user, friend.userId, { q }).then((r) => {
        if (seq.current !== mine) return;
        const shares = r.ok ? r.value.shares.slice(0, ASK_MATCHES) : [];
        setFound(shares);
        // one match is the answer: nothing more to click
        if (r.ok && r.value.total === 1 && shares[0]) setPicked(shares[0]);
      });
    }, ASK_SEARCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [q, user.id, friend.userId]);
  const first = friend.name.split(' ')[0];
  const words = note.trim() ? note.trim().split(/\s+/).length : 0;
  const list = q ? found : closest;
  const pick = (s: FriendShare) => {
    setPicked(s);
    setQuery('');
  };
  return (
    <div
      className={
        target ? 'mt-3 space-y-2.5' : 'mt-3 border border-line rounded-[var(--radius-card)] p-3 space-y-2.5'
      }
      data-testid="friend-ask-box"
    >
      {!target && (
        <>
          <div className="text-[13.5px] font-medium">Ask {first} for an intro</div>
          <Input
            value={picked && !query ? picked.displayName : query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPicked(undefined);
            }}
            placeholder={`A name or a company ${first} knows`}
            aria-label="Who to be introduced to"
            data-testid="friend-ask-target"
          />
        </>
      )}
      {!picked && !!list?.length && (
        <div>
          {!q && (
            <div className="text-[12px] text-ink-3 mb-0.5" data-testid="friend-ask-closest">
              {first} knows best
            </div>
          )}
          <ul className="-mx-1" data-testid="friend-ask-matches">
            {list.map((s) => (
              <li key={s.personId}>
                <button
                  type="button"
                  className={`w-full text-left px-1 py-1.5 rounded-lg flex items-center gap-2.5 hover:bg-canvas-2 ${TAP}`}
                  onClick={() => pick(s)}
                  data-testid="friend-ask-match"
                >
                  <Avatar name={s.displayName} src={s.photoUrl ?? undefined} size={32} lazy />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium truncate">{s.displayName}</span>
                    {shareTagline(s) && (
                      <span
                        className="block text-[12px] text-ink-3 truncate"
                        data-testid="friend-ask-tagline"
                      >
                        {shareTagline(s)}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-[12px] text-ink-3">{CLOSENESS_WORDS[s.closeness]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!q && found && !found.length && !picked && (
        <p className="text-[12.5px] text-ink-3" data-testid="friend-ask-none">
          {first} does not share anyone by that name.
        </p>
      )}
      {picked && !target && (
        <div className="flex items-center gap-2.5" data-testid="friend-ask-picked">
          <Avatar name={picked.displayName} src={picked.photoUrl ?? undefined} size={32} />
          <p className="min-w-0 text-[12.5px] text-ink-3">
            <span className="text-ink font-medium">{picked.displayName}</span>
            {shareTagline(picked) ? `, ${shareTagline(picked)}` : ''}. {first}{' '}
            {closenessPhrase(picked.closeness, picked.displayName.split(' ')[0] ?? 'them')}.
          </p>
        </div>
      )}
      <Textarea
        id={noteId}
        autoFocus={!!target}
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, ASK_NOTE_MAX))}
        rows={4}
        className="resize-none overflow-hidden"
        placeholder={`The note ${first} can forward as it is: who you are, why ${picked?.displayName.split(' ')[0] ?? 'this person'}, the ask, an out.`}
        aria-label="The note your friend forwards"
        data-testid="friend-ask-note"
      />
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <span>
          {words} words. It goes to {first}, who forwards it; nothing is sent to{' '}
          {picked?.displayName.split(' ')[0] ?? 'them'} by Orbit.
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" className={TAP} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            className={TAP}
            disabled={!picked || !note.trim()}
            loading={busy}
            onClick={() => picked && void onSend(picked, note.trim()).then((ok) => ok && onClose())}
            data-testid="friend-ask-send"
          >
            Ask {first}
          </Button>
        </span>
      </div>
    </div>
  );
}
