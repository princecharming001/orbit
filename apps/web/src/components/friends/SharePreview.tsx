/**
 * "See exactly what Ana sees" (plan 29 §A1): the student's own projection, row for row, as a friend's Map would show
 * it. Name, title, company, school, alum, a closeness word. Never an address, a note or a score: there is none to show.
 * The rows come a page at a time, the people the student is closest to first.
 *
 * It is also where one person is kept out: Hide on a row marks them private (`markPrivate`), which takes them out of
 * what every friend sees at once; the people hidden so far are listed under the rows, each with Show.
 */
import type { Friend, FriendShare, FriendShareMode, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import { db } from '../../db/schema';
import { CLOSENESS_WORDS, markSharedPrivate, previewShares } from '../../engine/friends';
import { Avatar, Button, Chip, LinkedInMark } from '../../ui';

const TAP = 'pointer-coarse:min-h-11';

/** A row whose person this browser has not pulled yet cannot be hidden from here. */
const NOT_HERE = 'Orbit is still bringing that person to this device. Try again in a moment.';

/** How many rows the panel reads at a time. */
export const PREVIEW_PAGE = 50;

/** What the panel says above the rows: who sees how many people, and what of each. */
export function previewSummary(who: string, mode: FriendShareMode, total: number): string {
  if (mode === 'none' || total === 0) return `${who} sees none of your people.`;
  return `${who} sees ${total} ${total === 1 ? 'person' : 'people'}: name, title, company, school and how well you know them. Nothing else.`;
}

export function SharePreview({
  mode,
  shares,
  total,
  friendFirst,
  onHide,
}: {
  mode: FriendShareMode;
  shares: FriendShare[];
  total: number;
  friendFirst?: string;
  /** keep one person out of what friends see */
  onHide?: (s: FriendShare) => void;
}) {
  return (
    <div className="space-y-2" data-testid="share-preview">
      <p className="text-[13px] text-ink-2" data-testid="share-preview-summary">
        {previewSummary(friendFirst ?? 'A friend', mode, total)}
      </p>
      {shares.length > 0 && (
        <ul className="divide-y divide-line-2">
          {shares.map((s) => (
            <li
              key={s.personId}
              className="py-2 flex items-center gap-2.5 text-[13px] min-w-0"
              data-testid="share-preview-row"
            >
              <Avatar name={s.displayName} id={s.personId} size={26} />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{s.displayName}</span>
                <span className="text-ink-3">
                  {s.title ? ` · ${s.title}` : ''}
                  {s.company ? ` · ${s.company}` : ''}
                  {s.school ? ` · ${s.school}` : ''}
                </span>
                {s.linkedinSlug && (
                  <LinkedInMark url={`https://www.linkedin.com/in/${s.linkedinSlug}`} name={s.displayName} />
                )}
              </span>
              {s.isAlumni && <Chip>Alum</Chip>}
              <Chip tone={s.closeness === 3 ? 'good' : s.closeness === 2 ? 'accent' : 'neutral'}>
                {CLOSENESS_WORDS[s.closeness]}
              </Chip>
              {onHide && (
                <button
                  type="button"
                  className={`shrink-0 text-[12.5px] text-ink-3 hover:text-ink hover:underline underline-offset-2 ${TAP}`}
                  onClick={() => onHide(s)}
                  aria-label={`Hide ${s.displayName} from friends`}
                  data-testid="share-preview-hide"
                >
                  Hide
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The preview for one friend, read from the server a page at a time: what the student shares with that friend alone
 * (their own setting for that friendship).
 */
export function FriendSharePreview({ user, friend }: { user: User; friend: Friend }) {
  const [state, setState] = useState<{
    mode: FriendShareMode;
    shares: FriendShare[];
    total: number;
    next: string | null;
  }>();
  const [failed, setFailed] = useState<string>();
  const [more, setMore] = useState(false);
  // the people kept out of what friends see: read once when the panel opens, then kept in step with Hide and Show
  const [hidden, setHidden] = useState<{ id: string; name: string }[]>([]);
  const first = friend.name.split(' ')[0]!;
  useEffect(() => {
    let live = true;
    setState(undefined);
    setFailed(undefined);
    void previewShares(user, friend.friendshipId, { limit: PREVIEW_PAGE }).then((r) => {
      if (!live) return;
      if (!r.ok) return setFailed(r.message);
      setState({
        mode: r.value.mode,
        shares: r.value.shares,
        total: r.value.total,
        next: r.value.nextCursor ?? null,
      });
    });
    void db.people
      .where('userId')
      .equals(user.id)
      .filter((p) => !!p.private)
      .toArray()
      .then((rows) => {
        if (live) setHidden(rows.map((p) => ({ id: p.id, name: p.displayName })));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [user.id, friend.friendshipId]);
  if (failed)
    return (
      <p className="text-[13px] text-bad" data-testid="share-preview-failed">
        {failed}
      </p>
    );
  if (!state)
    return (
      <p className="text-[13px] text-ink-3" data-testid="share-preview-loading">
        Reading what {first} sees…
      </p>
    );
  const loadMore = async () => {
    if (!state.next || more) return;
    setMore(true);
    const r = await previewShares(user, friend.friendshipId, { limit: PREVIEW_PAGE, cursor: state.next });
    setMore(false);
    if (!r.ok) return setFailed(r.message);
    setState((cur) =>
      cur
        ? {
            ...cur,
            shares: [
              ...cur.shares,
              ...r.value.shares.filter((s) => !cur.shares.some((x) => x.personId === s.personId)),
            ],
            next: r.value.nextCursor ?? null,
          }
        : cur,
    );
  };
  const hide = async (s: FriendShare) => {
    // the row goes at once; the server drops it from every friend's view when the change lands
    if (!(await markSharedPrivate(user, s.personId, true))) return setFailed(NOT_HERE);
    setState((cur) =>
      cur
        ? {
            ...cur,
            shares: cur.shares.filter((x) => x.personId !== s.personId),
            total: Math.max(0, cur.total - 1),
          }
        : cur,
    );
    setHidden((h) => [...h.filter((x) => x.id !== s.personId), { id: s.personId, name: s.displayName }]);
  };
  const show = async (id: string) => {
    if (!(await markSharedPrivate(user, id, false))) return;
    setHidden((h) => h.filter((x) => x.id !== id));
  };
  return (
    <div className="space-y-3">
      <SharePreview
        mode={state.mode}
        shares={state.shares}
        total={state.total}
        friendFirst={first}
        onHide={(s) => void hide(s)}
      />
      {state.next && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void loadMore()}
          loading={more}
          data-testid="share-preview-more"
        >
          Show more
        </Button>
      )}
      {hidden.length > 0 && (
        <div className="pt-3 border-t border-line-2" data-testid="share-preview-hidden">
          <div className="text-[12.5px] text-ink-3 mb-1">Hidden from friends</div>
          <ul className="text-[13px]">
            {hidden.map((p) => (
              <li key={p.id} className="py-1 flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <button
                  type="button"
                  className={`shrink-0 text-[12.5px] text-ink-2 hover:text-ink hover:underline underline-offset-2 ${TAP}`}
                  onClick={() => void show(p.id)}
                  aria-label={`Show ${p.name} to friends again`}
                  data-testid="share-preview-show"
                >
                  Show
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
