/**
 * "See exactly what Ana sees" (plan 29 §A1): the student's own projection, row for row, as a friend's Map would show
 * it. Name, title, company, school, alum, a closeness word. Never an address, a note or a score: there is none to show.
 * The rows come a page at a time, the people the student is closest to first.
 */
import type { Friend, FriendShare, FriendShareMode, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import { CLOSENESS_WORDS, previewShares } from '../../engine/friends';
import { Avatar, Button, Chip, LinkedInMark } from '../../ui';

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
}: {
  mode: FriendShareMode;
  shares: FriendShare[];
  total: number;
  friendFirst?: string;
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
  return (
    <div className="space-y-3">
      <SharePreview mode={state.mode} shares={state.shares} total={state.total} friendFirst={first} />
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
    </div>
  );
}
