import { useLiveQuery } from 'dexie-react-hooks';
import { type LucideIcon, RefreshCw } from 'lucide-react';
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import {
  checkedAgo,
  checkingRepliesAskedFor,
  checkReplies,
  type ReplyCheckState,
  replyCheckKey,
  replySources,
  watchReplyCheck,
} from '../engine/checkReplies';
import { subscribeSyncStatus, syncStatusNow } from '../engine/serverSync';
import { useSession } from '../state/session';
import { cx } from '../ui';
import { IconButton } from '../ui/IconButton';

/**
 * A small rounded button for the line under a page's title (Check now, Last week's review): an outline pill with an
 * icon, so it reads as something to press and not as more text. `spinning` turns the icon while the work runs.
 */
export function LinePill({
  icon: Icon,
  spinning,
  className,
  children,
  ...rest
}: { icon?: LucideIcon; spinning?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        // 28px tall to the eye, 20px to the layout (the -my-1): the line under the title keeps the height a line of
        // text has, so the page does not shift when it appears (a shift moves a scroll place kept for Back)
        'inline-flex h-7 -my-1 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-canvas px-2.5 text-[12.5px] font-medium text-ink-2 shadow-[var(--shadow-pill)] transition-colors',
        'hover:border-ink-3/40 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        'disabled:cursor-default disabled:opacity-70 disabled:hover:bg-canvas',
        className,
      )}
    >
      {Icon && (
        <Icon
          size={13}
          strokeWidth={2}
          aria-hidden
          className={cx('shrink-0 text-ink-3', spinning && 'animate-spin motion-reduce:animate-none')}
        />
      )}
      {children}
    </button>
  );
}

/**
 * What a check the student asked for found, in a few words for the end of the line: "Nothing new", or how many chats
 * it moved (a reply read, a meeting over). Timed checks say nothing, so the line stays short (audit PP-28: Check now
 * flipped to "Checked just now" with no word of what changed).
 */
export function checkResult(state?: Pick<ReplyCheckState, 'moved' | 'reason'>): string | undefined {
  if (state?.reason !== 'manual') return undefined;
  const n = state.moved;
  return n > 0 ? `${n} chat${n === 1 ? '' : 's'} moved` : 'Nothing new';
}

/** What Live and Check now share: the sources Orbit reads, whether a check runs, and a check the student asks for. */
function useReplyCheck(onChecked?: () => Promise<void> | void) {
  const { user, userId } = useSession();
  // an Orbit account's Google is what the server says, as on Settings' Google row: asked again when it changes
  const [status, setStatus] = useState(() => syncStatusNow());
  useEffect(() => subscribeSyncStatus(setStatus), []);
  const sources = useLiveQuery(() => (userId ? replySources(userId, status) : undefined), [userId, status]);
  const state = useLiveQuery(
    async () => (userId ? ((await db.kv.get(replyCheckKey(userId)))?.value as ReplyCheckState) : undefined),
    [userId],
  );
  // only a check the student asked for turns the line into "Checking"; Orbit's own checks just move the time (PL-36)
  const [reading, setReading] = useState(checkingRepliesAskedFor());
  useEffect(() => watchReplyCheck(() => setReading(checkingRepliesAskedFor())), []);
  // the page's own work after the check (Drafts rebuilding its cards) is part of "checking" to the student
  const [after, setAfter] = useState(false);
  const checking = reading || after;
  const check = async () => {
    if (!user || checking) return;
    await checkReplies(user, { reason: 'manual' }).catch(() => undefined);
    if (!onChecked) return;
    setAfter(true);
    try {
      await onChecked();
    } finally {
      setAfter(false);
    }
  };
  // the tooltip's "2 min ago" keeps up with the clock
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const update = async () => {
    setAfter(true);
    try {
      await onChecked?.();
    } finally {
      setAfter(false);
    }
  };
  return { user, sources, state, checking, after, check, update, now };
}

/**
 * Check now on its own, for a page's header beside its main button (People puts it next to Add a person): reads Gmail,
 * the calendar and LinkedIn again this second, then runs `onChecked`. With nothing connected it only runs `onChecked`.
 */
export function CheckNowButton({ onChecked }: { onChecked?: () => Promise<void> | void }) {
  const { user, sources, checking, after, check, update } = useReplyCheck(onChecked);
  if (!user || !sources) return null;
  const none = !sources.gmail && !sources.linkedin && !sources.demo;
  if (none && !onChecked) return null;
  return (
    <IconButton
      icon={RefreshCw}
      label={none ? 'Update' : 'Check now'}
      spinning={none ? after : checking}
      disabled={none ? after : checking}
      className="h-9 w-9"
      onClick={() => void (none ? update() : check())}
      data-testid="replies-check-now"
    />
  );
}

/**
 * "Live" and a refresh icon: Orbit keeps reading Gmail, the calendar and LinkedIn for this
 * student, and a way to read them again this second. Shown under the title of People (its Check now sits beside Add a person, CheckNowButton); a person's chat only says when. With nothing connected there is
 * nothing to check, and the line says so instead (`fallback`), or shows nothing.
 *
 * `onChecked` runs after a check the student asked for (People builds today's cards again from what was just read,
 * so Drafts needs no Refresh button). `more` is a quiet link or two at the end of the same line.
 */
export function RepliesChecked({
  fallback,
  className,
  onChecked,
  more,
  checkNow = true,
}: {
  fallback?: string;
  className?: string;
  onChecked?: () => Promise<void> | void;
  more?: ReactNode;
  /** the Check now button; one page has it (People, which also rebuilds today's cards), the others only say when it last looked */
  checkNow?: boolean;
}) {
  const { user, sources, state, checking, after, check, update, now } = useReplyCheck(onChecked);
  if (!user || !sources) return null;
  if (!sources.gmail && !sources.linkedin && !sources.demo) {
    // nothing to check for replies; the page can still rebuild itself, and its link stays
    if (!fallback && !(onChecked && checkNow) && !more) return null;
    return (
      <span className={cx('inline-flex flex-wrap items-center gap-x-2 gap-y-3', className)}>
        {fallback ? <span>{fallback}</span> : null}
        {onChecked && checkNow ? (
          <IconButton
            icon={RefreshCw}
            label="Update"
            spinning={after}
            disabled={after}
            className="-my-1 h-7 w-7"
            onClick={() => void update()}
            data-testid="replies-check-now"
          />
        ) : null}
        {more}
      </span>
    );
  }
  const problem = state?.problems?.[0];
  const result = checking ? undefined : checkResult(state);
  return (
    <span
      className={cx('inline-flex flex-wrap items-center gap-x-2 gap-y-3', className)}
      data-testid="replies-checked"
    >
      <span className="inline-flex items-center gap-1.5" aria-live="polite">
        <span
          aria-hidden
          className={cx(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            problem && !checking ? 'bg-warn' : state || checking ? 'bg-good' : 'bg-ink-3/50',
          )}
        />
        {checking ? (
          <span data-testid="replies-checking">Checking</span>
        ) : (
          // one word: Orbit keeps reading replies on its own, so the exact minute is only in the tooltip
          <span
            data-testid="replies-checked-at"
            title={state ? `Checked for replies ${checkedAgo(state.checkedAt, now)}` : 'Watching for replies'}
          >
            Live
          </span>
        )}
        {result && (
          <span data-testid="replies-result">
            <span aria-hidden>· </span>
            {result}
          </span>
        )}
      </span>
      {problem && !checking && (
        <span className="inline-flex items-center gap-1.5">
          <span className="text-warn" data-testid="replies-problem">
            {problem.message}
          </span>
          <Link
            to="/settings/integrations"
            className="font-medium text-ink underline-offset-2 hover:underline"
          >
            Fix
          </Link>
        </span>
      )}
      {checkNow && (
        <IconButton
          icon={RefreshCw}
          label="Check now"
          spinning={checking}
          disabled={checking}
          className="-my-1 h-7 w-7"
          onClick={() => void check()}
          data-testid="replies-check-now"
        />
      )}
      {more}
    </span>
  );
}
