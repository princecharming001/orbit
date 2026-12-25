/**
 * One friend on the Friends tab (plan 29 §A1), one quiet line: avatar, name and school, what they share ("312 people ·
 * 14 at your targets"), a magnifier that opens a search of their whole network, Ask for an intro, and a three-dot menu
 * holding the rest: share my people or stop, what the student shares with them, and End friendship (asked once more
 * before it happens).
 */
import type { Friend, FriendShareMode } from '@orbit/core';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Button, Chip, cx } from '../../ui';
import { IconButton } from '../../ui/IconButton';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';
import { NameLink } from './Discover';

const TAP = 'pointer-coarse:min-h-11';

/** "6,473 people · 29 at your targets": how large the friend's network is, and how many are where the student wants to be. */
export function friendLine(f: Friend): string {
  const parts = [`${f.shares.toLocaleString('en-US')} ${f.shares === 1 ? 'person' : 'people'}`];
  if (f.atTargets) parts.push(`${f.atTargets.toLocaleString('en-US')} at your targets`);
  return parts.join(' · ');
}

/**
 * What the switch offers: everyone or nothing. "Only at these companies" is set by asking Orbit (it needs the
 * companies named), so it is listed only for a friend it is already set for.
 */
export function shareModeChoices(current: FriendShareMode): FriendShareMode[] {
  return current === 'companies' ? ['all', 'companies', 'none'] : ['all', 'none'];
}

/**
 * The one grey line under a friend's name in the side column: where their network stands, in the server's own terms
 * and nothing past them. A row kept from before the server said so falls back to what it shares.
 */
export function friendStatus(f: Friend): string {
  switch (f.network) {
    case 'ready':
      return 'Ready to search';
    case 'syncing':
      return 'Still syncing';
    case 'empty':
      return 'Nothing to search yet';
    case 'not_sharing':
      return 'Not sharing with you yet';
    default:
      return friendLine(f);
  }
}

/** The magnifier on a friend's row, here and in the side column: a full search of the people they know. */
export function SearchNetworkButton({ friend, onSearch }: { friend: Friend; onSearch: (f: Friend) => void }) {
  return (
    <IconButton
      icon={Search}
      label={`Search ${friend.name.split(' ')[0]}'s network`}
      onClick={() => onSearch(friend)}
      disabled={friend.shares === 0}
      className="hover:bg-canvas-2 disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:h-11 pointer-coarse:w-11"
      data-testid="friend-search-network"
    />
  );
}

export function FriendRow({
  friend,
  onSearch,
  onAsk,
  onShareMode,
  onPreview,
  onEnd,
  busy,
}: {
  friend: Friend;
  /** search everyone this friend shares, the ones they are closest to first */
  onSearch: (f: Friend) => void;
  onAsk: (f: Friend) => void;
  onShareMode: (f: Friend, mode: FriendShareMode) => void;
  /** "What you share with Ana": the student's own people, row for row as this friend sees them */
  onPreview?: (f: Friend) => void;
  onEnd: (f: Friend) => void;
  busy?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const first = friend.name.split(' ')[0];
  const who = [friend.school, friend.gradYear].filter(Boolean).join(' ');
  const sharing = friend.myMode !== 'none';
  const items: RowMenuItem[] = [
    {
      label: sharing ? 'Stop sharing my people' : 'Share my people',
      onSelect: () => onShareMode(friend, sharing ? 'none' : 'all'),
      disabled: busy,
      ...(friend.myMode === 'companies' ? { detail: 'Some companies' } : {}),
      testId: 'friend-row-share-toggle',
    },
    ...(onPreview && sharing
      ? [
          {
            label: `What you share with ${first}`,
            onSelect: () => onPreview(friend),
            testId: 'friend-row-preview',
          },
        ]
      : []),
    { label: 'End friendship', tone: 'bad' as const, onSelect: () => setConfirm(true), testId: 'friend-end' },
  ];
  return (
    <li className="py-3.5" data-testid="friend-row" data-friend-id={friend.userId}>
      <div className="flex items-center gap-3">
        <Avatar name={friend.name} src={friend.avatarUrl ?? undefined} id={friend.userId} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 min-w-0">
            <NameLink
              to={friend.personId ? `/people/${friend.personId}` : undefined}
              href={friend.linkedinUrl}
              className="text-[14.5px] font-medium truncate hover:underline underline-offset-2"
              testId="friend-row-name"
            >
              {friend.name}
            </NameLink>
            {/* the school is the first thing to give way on a phone: the name and the counts are what the row is for */}
            {who && <span className="text-[12.5px] text-ink-3 truncate max-sm:hidden">{who}</span>}
          </div>
          <div className="flex items-center gap-2 text-[13px] text-ink-3 mt-0.5 min-w-0">
            <span className="truncate tabular-nums" data-testid="friend-line">
              {friendLine(friend)}
            </span>
            {friend.shares === 0 && sharing && <Chip>Shares nothing yet</Chip>}
            {!sharing && <span className="shrink-0 text-ink-3/80">· you share nothing</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <SearchNetworkButton friend={friend} onSearch={onSearch} />
          <Button
            size="sm"
            variant="secondary"
            className={cx('shrink-0', TAP)}
            onClick={() => onAsk(friend)}
            disabled={friend.shares === 0}
            data-testid="friend-ask-intro"
            aria-label={`Ask ${first} for an intro`}
          >
            {/* a phone keeps the friend's line whole: the button says just Intro there */}
            <span className="sm:hidden">Intro</span>
            <span className="hidden sm:inline">Ask for an intro</span>
          </Button>
          <RowMenu items={items} label={`More for ${friend.name}`} testId="friend-row-menu" />
        </div>
      </div>
      {confirm && (
        <div
          className="mt-2.5 ml-[52px] flex flex-wrap items-center gap-2 rounded-[10px] bg-canvas-2 px-3 py-2 text-[13px]"
          data-testid="friend-end-ask"
        >
          <span className="text-ink-2 flex-1 min-w-0">
            End your friendship with {first}? It ends both ways, at once.
          </span>
          <Button size="sm" variant="ghost" className={TAP} onClick={() => setConfirm(false)}>
            Keep
          </Button>
          <Button
            size="sm"
            variant="danger"
            className={TAP}
            onClick={() => {
              setConfirm(false);
              onEnd(friend);
            }}
            data-testid="friend-end-confirm"
          >
            End friendship
          </Button>
        </div>
      )}
    </li>
  );
}
