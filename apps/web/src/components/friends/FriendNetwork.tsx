/**
 * Search a friend's network: everyone the friend shares, the ones they are closest to first, whether or not the student
 * knows them. The words and the closeness choice are both answered by the server over the whole network, never over the
 * page on the screen. Each row is a person with how well the friend knows them; someone the student has too is marked
 * Mutual and opens their page, and Intro writes the ask right under the row, so the place in the list is kept.
 *
 * The mirror of what the student shares (SharePreview): there the rows are the student's own people, here the friend's.
 */
import type { Friend, FriendShare, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { CLOSENESS_WORDS, friendShares } from '../../engine/friends';
import { Avatar, Button, Chip, cx, Input, LinkedInMark, SkeletonRows } from '../../ui';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Bars } from '../../ui/table';
import { AskIntroBox, shareTagline } from './AskIntroBox';
import { NameLink } from './Discover';

const TAP = 'pointer-coarse:min-h-11';
/** How long the panel waits after the last key before it asks the server. */
export const NETWORK_SEARCH_WAIT_MS = 180;
/** Closeness 1 to 3 as bars out of four, as the student's own preview draws them. */
const BAR_LEVEL: Record<FriendShare['closeness'], number> = { 1: 2, 2: 3, 3: 4 };

/** Everyone, or the people the friend knows at least this well. */
type Least = 'all' | '2' | '3';
const leastOf = (l: Least) => (l === 'all' ? {} : { minCloseness: Number(l) as 2 | 3 });

export function networkPlaceholder(first: string, total: number): string {
  return `Search the ${total.toLocaleString('en-US')} ${total === 1 ? 'person' : 'people'} ${first} knows`;
}

/** Nobody matches: the words, the closeness, or both, said back. */
export function networkNone(first: string, q: string, least: Least): string {
  const at = least === 'all' ? '' : ' at that closeness';
  return q ? `No one ${first} knows matches “${q}”${at}.` : `No one${at} yet.`;
}

export function FriendNetwork({
  user,
  friend,
  onAsk,
}: {
  user: User;
  friend: Friend;
  /** file the ask; `failed` is called when it did not go, so the row can be asked again */
  onAsk: (target: FriendShare, note: string, failed: () => void) => Promise<boolean>;
}) {
  const first = friend.name.split(' ')[0]!;
  const [page, setPage] = useState<{ shares: FriendShare[]; total: number; next: string | null }>();
  const [failed, setFailed] = useState<string>();
  const [more, setMore] = useState(false);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [least, setLeast] = useState<Least>('all');
  // the row whose ask is being written, and the people asked about since the panel opened
  const [asking, setAsking] = useState<string>();
  const [justAsked, setJustAsked] = useState<ReadonlySet<string>>(new Set());
  const turn = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), NETWORK_SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => {
    const n = ++turn.current;
    setFailed(undefined);
    void friendShares(user, friend.userId, { ...(q ? { q } : {}), ...leastOf(least) }).then((r) => {
      // only the answer to the latest question lands; the rows on screen stay until it does
      if (n !== turn.current) return;
      if (!r.ok) return setFailed(r.message);
      setPage({ shares: r.value.shares, total: r.value.total, next: r.value.nextCursor });
    });
    return () => {
      turn.current++;
    };
  }, [user.id, friend.userId, q, least]);

  const loadMore = async () => {
    if (!page?.next || more) return;
    setMore(true);
    const n = turn.current;
    const r = await friendShares(user, friend.userId, {
      ...(q ? { q } : {}),
      ...leastOf(least),
      cursor: page.next,
    });
    setMore(false);
    if (n !== turn.current) return;
    if (!r.ok) return setFailed(r.message);
    setPage((cur) => {
      if (!cur) return cur;
      const have = new Set(cur.shares.map((s) => s.personId));
      return {
        ...cur,
        shares: [...cur.shares, ...r.value.shares.filter((s) => !have.has(s.personId))],
        next: r.value.nextCursor,
      };
    });
  };

  // who the student has too, by LinkedIn profile: the name then opens their own page of that person
  const [mine, setMine] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    void allPeople(user.id)
      .then((all) => {
        if (live)
          setMine(
            new Map(
              all.flatMap((p) => (p.linkedinSlug ? [[p.linkedinSlug.toLowerCase(), p.id] as const] : [])),
            ),
          );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [user.id]);
  const waiting = useLiveQuery(() => db.friendAsks.where('ownerId').equals(user.id).toArray(), [user.id], []);
  const asked = useMemo(
    () =>
      new Set([
        ...justAsked,
        ...waiting
          .filter(
            (a) => a.askerUserId === user.id && a.friendUserId === friend.userId && a.status === 'asked',
          )
          .map((a) => a.targetPersonId),
      ]),
    [justAsked, waiting, user.id, friend.userId],
  );

  const send = (s: FriendShare, note: string) => {
    setJustAsked((now) => new Set([...now, s.personId]));
    return onAsk(s, note, () => setJustAsked((now) => new Set([...now].filter((id) => id !== s.personId))));
  };
  const narrowed = !!q || least !== 'all';

  return (
    <div className="space-y-3" data-testid="friend-network">
      <div className="relative">
        <Search
          size={15}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none"
          aria-hidden
        />
        <Input
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={networkPlaceholder(first, friend.shares)}
          aria-label={`Search the people ${first} knows`}
          className="pl-9"
          data-testid="friend-network-search"
        />
      </div>
      <div className="flex min-h-9 items-center justify-between gap-3">
        <SegmentedControl<Least>
          label={`How well ${first} knows them`}
          value={least}
          onChange={setLeast}
          options={[
            { value: 'all', label: 'Everyone', testId: 'friend-network-all' },
            {
              value: '2',
              label: 'Knows well',
              title: `${first} knows them well, or better`,
              testId: 'friend-network-well',
            },
            { value: '3', label: 'Close', testId: 'friend-network-close' },
          ]}
          data-testid="friend-network-least"
        />
        <span
          className="shrink-0 text-[12.5px] tabular-nums text-ink-3"
          aria-live="polite"
          data-testid="friend-network-count"
        >
          {narrowed && page && page.total > 0
            ? `${page.total.toLocaleString('en-US')} ${page.total === 1 ? 'person' : 'people'}`
            : ''}
        </span>
      </div>
      {failed && (
        <p className="text-[13px] text-bad" role="alert" data-testid="friend-network-failed">
          {failed}
        </p>
      )}
      {!page && !failed && <SkeletonRows rows={8} avatar={36} divided testId="friend-network-loading" />}
      {page && !page.shares.length && !failed && (
        <p className="py-2 text-[13px] text-ink-3" data-testid="friend-network-none">
          {networkNone(first, q, least)}
        </p>
      )}
      {!!page?.shares.length && (
        <ul className="divide-y divide-line-2">
          {page.shares.map((s) => {
            const mineId = s.linkedinSlug ? mine.get(s.linkedinSlug.toLowerCase()) : undefined;
            const line = shareTagline(s);
            const open = asking === s.personId;
            return (
              <li key={s.personId} className="py-2.5" data-testid="friend-network-row">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={s.displayName} src={s.photoUrl ?? undefined} id={s.personId} size={36} lazy />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <NameLink
                        to={mineId ? `/people/${mineId}` : undefined}
                        className={cx(
                          'truncate text-[13.5px] font-medium text-ink',
                          mineId && 'hover:underline underline-offset-2',
                        )}
                        testId="friend-network-name"
                      >
                        {s.displayName}
                      </NameLink>
                      {s.linkedinSlug && (
                        <LinkedInMark
                          url={`https://www.linkedin.com/in/${s.linkedinSlug}`}
                          name={s.displayName}
                          testId="friend-network-linkedin"
                        />
                      )}
                    </div>
                    {line && (
                      <div className="truncate text-[12.5px] text-ink-3" title={line}>
                        {line}
                      </div>
                    )}
                  </div>
                  {mineId && (
                    <Chip title="You know them too" data-testid="friend-network-mutual">
                      Mutual
                    </Chip>
                  )}
                  <Bars
                    level={BAR_LEVEL[s.closeness]}
                    label={`How well ${first} knows them: ${CLOSENESS_WORDS[s.closeness]}`}
                    testId="friend-network-closeness"
                  />
                  {asked.has(s.personId) ? (
                    <span
                      className="w-10 shrink-0 text-right text-[12.5px] text-ink-3"
                      data-testid="friend-network-asked"
                    >
                      Asked
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={cx(
                        'w-10 shrink-0 text-right text-[12.5px] text-ink-2 hover:text-ink hover:underline underline-offset-2',
                        TAP,
                      )}
                      onClick={() => setAsking(open ? undefined : s.personId)}
                      aria-expanded={open}
                      aria-label={`Ask ${first} to introduce you to ${s.displayName}`}
                      data-testid="friend-network-intro"
                    >
                      Intro
                    </button>
                  )}
                </div>
                {open && (
                  <AskIntroBox
                    user={user}
                    friend={friend}
                    target={s}
                    onSend={send}
                    onClose={() => setAsking(undefined)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {page?.next && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void loadMore()}
          loading={more}
          data-testid="friend-network-more"
        >
          Show more
        </Button>
      )}
    </div>
  );
}
