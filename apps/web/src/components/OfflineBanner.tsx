import { useLiveQuery } from 'dexie-react-hooks';
import { Check, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { db, QUIET_TABLES } from '../db/schema';
import { useAccount } from '../state/account';
import { useOnline } from '../state/useOnline';

/** how long "Back online" stays once the connection returns */
export const BACK_ONLINE_MS = 3_500;

/** What the line says about the changes still to go up: nothing for none. */
export function waitingWords(n: number): string {
  return n > 0 ? `${n.toLocaleString('en-US')} ${n === 1 ? 'change' : 'changes'} waiting.` : '';
}

/**
 * One slim line across the top of the app while there is no connection, so a student who keeps typing knows nothing
 * is lost: with an Orbit account their changes wait in this browser (the outbox) and go up when the connection is
 * back; without one everything already lives here. When the connection returns it says so for a moment and leaves.
 */
export function OfflineBanner() {
  const online = useOnline();
  const account = useAccount();
  const synced = account.mode && account.signedIn;
  const me = account.user?.id;
  const waiting =
    useLiveQuery(
      () =>
        synced
          ? db.outbox.filter((e) => !QUIET_TABLES.includes(e.table) && (!e.userId || e.userId === me)).count()
          : 0,
      [synced, me],
    ) ?? 0;
  const [back, setBack] = useState(false);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online === wasOnline.current) return;
    wasOnline.current = online;
    if (!online) {
      setBack(false);
      return;
    }
    setBack(true);
    const t = setTimeout(() => setBack(false), BACK_ONLINE_MS);
    return () => clearTimeout(t);
  }, [online]);
  if (online && !back) return null;
  const count = waitingWords(waiting);
  return (
    <div
      role="status"
      aria-live="polite"
      className="shrink-0 border-b border-line bg-canvas-2 text-[12.5px] md:text-[13px] text-ink-2 px-4 md:px-10 py-1.5 md:py-2 flex items-start gap-2"
      data-testid="offline-banner"
      data-state={online ? 'back' : 'offline'}
    >
      {online ? (
        <Check size={14} className="shrink-0 mt-[2px] text-accent" aria-hidden />
      ) : (
        <WifiOff size={14} className="shrink-0 mt-[2px] text-ink-3" aria-hidden />
      )}
      <span className="min-w-0">
        {online ? (
          <>
            <span className="font-medium text-ink">Back online.</span>
            {synced && waiting > 0 && <> Sending your changes.</>}
          </>
        ) : (
          <>
            <span className="font-medium text-ink">You're offline.</span>{' '}
            {synced
              ? "Orbit keeps your changes and sends them when you're back."
              : 'Orbit keeps your changes in this browser.'}
            {count && (
              <>
                {' '}
                <span className="tabular whitespace-nowrap" data-testid="offline-waiting">
                  {count}
                </span>
              </>
            )}
          </>
        )}
      </span>
    </div>
  );
}
