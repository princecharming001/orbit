import { useLiveQuery } from 'dexie-react-hooks';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import {
  describeChange,
  discardStuckChanges,
  retryStuckChanges,
  stuckChanges,
} from '../../engine/serverSync';
import { useAccount } from '../../state/account';
import { useOnline } from '../../state/useOnline';
import { useToast } from '../../ui';

/** "a note about Priya Shah, your resume and 2 more" */
export function listWords(items: string[], max = 2): string {
  const unique = [...new Set(items)];
  const shown = unique.slice(0, max);
  const rest = unique.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  if (shown.length <= 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/**
 * A change the student made that Orbit's server would not take is never dropped quietly: it stays in this browser,
 * and this one line says what it was, with the two things they can do about it. Try again sends it once more;
 * Discard lets it go and shows what the account holds.
 */
export function UnsavedNotice() {
  const account = useAccount();
  const online = useOnline();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const synced = account.mode && account.signedIn;
  const stuck = useLiveQuery(
    async () => {
      if (!synced) return [];
      const rows = await stuckChanges();
      return Promise.all(rows.map(describeChange));
    },
    [synced],
    [] as string[],
  );
  if (!synced || !stuck.length) return null;
  const n = stuck.length;
  const retry = async () => {
    setBusy(true);
    try {
      const out = await retryStuckChanges();
      if (out.ok) toast.push({ text: n === 1 ? 'Saved.' : 'Saved your changes.', tone: 'good' });
      else if (!out.rejected && out.message) toast.push({ text: out.message, tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    setBusy(true);
    try {
      await discardStuckChanges();
      toast.push({ text: 'Discarded. Orbit shows what your account has.' });
    } finally {
      setBusy(false);
    }
  };
  const link = 'font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink';
  return (
    <div
      role="status"
      className="shrink-0 border-b border-line bg-canvas text-[12.5px] md:text-[13px] text-ink-2 px-4 md:px-10 py-1.5 md:py-2 flex flex-wrap items-start gap-x-3 gap-y-1"
      data-testid="unsaved-notice"
    >
      <span className="min-w-0 flex items-start gap-2">
        <CircleAlert size={14} className="shrink-0 mt-[2px] text-warn" aria-hidden />
        <span>
          <span className="font-medium text-ink">
            {n === 1
              ? 'One change was not saved to your account:'
              : `${n} changes were not saved to your account:`}
          </span>{' '}
          {listWords(stuck)}. {n === 1 ? 'It is' : 'They are'} still in this browser.
        </span>
      </span>
      <span className="flex items-center gap-3 pl-[22px] md:pl-0">
        <button
          type="button"
          className={link}
          onClick={() => void retry()}
          disabled={busy || !online}
          title={online ? undefined : "You're offline. Try again when you're back."}
          data-testid="unsaved-retry"
        >
          Try again
        </button>
        <button
          type="button"
          className={link}
          onClick={() => void discard()}
          disabled={busy}
          data-testid="unsaved-discard"
        >
          Discard
        </button>
      </span>
    </div>
  );
}
