/**
 * One friend on the Friends tab (plan 29 §A1): avatar, name, school and year, what they share ("shares 312 people ·
 * close to 40 · 14 at your targets"), Ask for an intro, and under it what the student shares back: the switch (all of
 * it or nothing), what that friend sees of it, and End.
 */
import type { Friend, FriendShareMode } from '@orbit/core';
import { useState } from 'react';
import { SHARE_MODE_LABELS } from '../../engine/friends';
import { Avatar, Button, Chip, cx, Select } from '../../ui';
import { NameLink } from './Discover';

const TAP = 'pointer-coarse:min-h-11';

/**
 * "shares 312 people · close to 40 · 14 at your targets": how large the friend's network is, how many of them the
 * friend is close to (the people they can really introduce), and how many are where the student wants to be.
 */
export function friendLine(f: Friend): string {
  const parts = [`shares ${f.shares} ${f.shares === 1 ? 'person' : 'people'}`];
  if (f.close) parts.push(`close to ${f.close}`);
  if (f.atTargets) parts.push(`${f.atTargets} at your targets`);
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
      return 'Not sharing their network';
    default:
      return friendLine(f);
  }
}

export function FriendRow({
  friend,
  onAsk,
  onShareMode,
  onPreview,
  onEnd,
  busy,
}: {
  friend: Friend;
  onAsk: (f: Friend) => void;
  onShareMode: (f: Friend, mode: FriendShareMode) => void;
  /** "See what Ana sees": the student's own people, row for row as this friend sees them */
  onPreview?: (f: Friend) => void;
  onEnd: (f: Friend) => void;
  busy?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const who = [friend.school, friend.gradYear].filter(Boolean).join(' ');
  return (
    <li className="py-4" data-testid="friend-row" data-friend-id={friend.userId}>
      <div className="flex items-center gap-3">
        <Avatar name={friend.name} src={friend.avatarUrl ?? undefined} id={friend.userId} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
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
            {friend.shares === 0 && friend.myMode !== 'none' && <Chip>Shares nothing yet</Chip>}
          </div>
          <div className="text-[13px] text-ink-3 mt-0.5" data-testid="friend-line">
            {friendLine(friend)}
          </div>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className={cx('shrink-0', TAP)}
          onClick={() => onAsk(friend)}
          disabled={friend.shares === 0}
          data-testid="friend-ask-intro"
        >
          Ask for an intro
        </Button>
      </div>
      <div className="mt-2.5 pl-[52px] flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px]">
        <label className="flex items-center gap-2 text-ink-3">
          <span>You share</span>
          <Select
            value={friend.myMode}
            onChange={(e) => onShareMode(friend, e.target.value as FriendShareMode)}
            className="h-8 w-auto text-[12.5px]"
            aria-label={`What you share with ${friend.name}`}
            data-testid="friend-row-share-mode"
            disabled={busy}
          >
            {shareModeChoices(friend.myMode).map((m) => (
              <option key={m} value={m}>
                {SHARE_MODE_LABELS[m]}
              </option>
            ))}
          </Select>
        </label>
        {onPreview && friend.myMode !== 'none' && (
          <button
            type="button"
            className={cx('text-ink-2 hover:text-ink hover:underline underline-offset-2', TAP)}
            onClick={() => onPreview(friend)}
            data-testid="friend-row-preview"
          >
            See what {friend.name.split(' ')[0]} sees
          </button>
        )}
        {confirm ? (
          <span className="flex items-center gap-2">
            <span className="text-ink-3">Ends it both ways, at once.</span>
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
            <Button size="sm" variant="ghost" className={TAP} onClick={() => setConfirm(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <button
            type="button"
            className={cx('ml-auto text-ink-3 hover:text-bad', TAP)}
            onClick={() => setConfirm(true)}
            data-testid="friend-end"
          >
            End friendship
          </button>
        )}
      </div>
    </li>
  );
}
