/**
 * "Get started": the four things that make Orbit work, each ticked by what the student has actually done (people
 * added, LinkedIn connected, a warm-up started, a message sent), so it is never a list to tick by hand. A quiet row
 * with a progress ring at the foot of the sidebar; it opens a small panel with a link to each, and the tour. Gone
 * once all four are done, or when the student hides it. Like beehiiv's and Canva's "get started" lists.
 */

import { Check, Signpost, X } from '@phosphor-icons/react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useId, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { broughtByExtension } from '../../engine/linkedinExtension';
import { useSession } from '../../state/session';
import { cx } from '../../ui';
import { heldBack } from './automated';
import { startTour } from './startTour';

export interface Progress {
  people: boolean;
  linkedin: boolean;
  warmup: boolean;
  sent: boolean;
}

export const STARTED_ITEMS: { key: keyof Progress; label: string; to: string }[] = [
  { key: 'people', label: 'Add your people', to: '/people' },
  { key: 'linkedin', label: 'Connect LinkedIn', to: '/settings/integrations#linkedin' },
  { key: 'warmup', label: 'Warm up someone', to: '/people' },
  { key: 'sent', label: 'Send your first message', to: '/inbox' },
];

const hiddenKey = (userId: string) => `getstarted:${userId}`;

/** What the student has done so far, read from their own data. */
export async function startedProgress(userId: string): Promise<Progress> {
  const [people, accounts, warmed, sent] = await Promise.all([
    db.people.where('userId').equals(userId).count(),
    db.integrations.where('userId').equals(userId).toArray(),
    db.chats
      .where('userId')
      .equals(userId)
      .filter((c) => c.stage === 'warming' || !!c.connectionRequestedAt)
      .first(),
    db.outbound.where('[userId+status]').equals([userId, 'sent']).count(),
  ]);
  return {
    people: people > 0,
    linkedin: accounts.some(
      (a) =>
        ((a.provider === 'linkedin_live' || a.provider === 'linkedin_csv') && a.status === 'active') ||
        broughtByExtension(a),
    ),
    warmup: !!warmed,
    sent: sent > 0,
  };
}

function Ring({ done, total, size = 20 }: { done: number; total: number; size?: number }) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden
      className="shrink-0 -rotate-90"
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2.2} className="stroke-line" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - done / total)}
        className="stroke-accent transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
      />
    </svg>
  );
}

export function GetStarted({ compact }: { compact?: boolean }) {
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const userId = user?.id;
  // finished, put away, or never shown to this account: nothing is read or watched again
  const [over, setOver] = useState<string>();
  const off = !userId || over === userId || userId === DEMO_USER_ID || !user?.onboardingCompletedAt;
  const state = useLiveQuery(async () => {
    if (off || !userId) return undefined;
    if (await db.kv.get(hiddenKey(userId)).catch(() => undefined))
      return { hidden: true, progress: undefined };
    return { hidden: false, progress: await startedProgress(userId) };
  }, [userId, off]);
  const finished = !!state?.progress && STARTED_ITEMS.every((i) => state.progress[i.key]);
  useEffect(() => {
    if (finished) setOver(userId);
  }, [finished, userId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (off || !state?.progress || state.hidden) return null;
  // tests only get it when they ask, so it changes no layout under them
  if (heldBack()) return null;
  const done = STARTED_ITEMS.filter((i) => state.progress[i.key]).length;
  if (done === STARTED_ITEMS.length) return null;

  return (
    <div ref={ref} className={cx('relative', !compact && 'mb-0.5')} data-testid="get-started">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={compact ? `Get started, ${done} of ${STARTED_ITEMS.length} done` : undefined}
        data-tip={compact ? 'Get started' : undefined}
        className={cx(
          'flex items-center rounded-[10px] text-ink-2 transition-colors hover:bg-[#f5f4f2] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
          compact ? 'tip h-11 w-11 justify-center' : 'h-9 w-full gap-2.5 px-2.5 text-[13.5px]',
          open && 'bg-[#f5f4f2] text-ink',
        )}
        data-testid="get-started-toggle"
      >
        <Ring done={done} total={STARTED_ITEMS.length} size={compact ? 22 : 18} />
        {!compact && (
          <>
            <span className="min-w-0 flex-1 truncate text-left">Get started</span>
            <span className="tabular text-[12px] text-ink-3">
              {done}/{STARTED_ITEMS.length}
            </span>
          </>
        )}
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Get started"
          className="pop-in absolute bottom-full left-0 z-50 mb-1.5 w-[268px] rounded-[14px] border border-line bg-canvas p-1.5 shadow-[0_8px_30px_rgba(10,10,10,0.12)]"
          data-testid="get-started-panel"
        >
          <div className="flex items-center justify-between px-2.5 pb-1 pt-2">
            <div>
              <div className="text-[13.5px] font-semibold">Get started</div>
              <div className="text-[12px] text-ink-3">
                {done} of {STARTED_ITEMS.length} done
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label="Close"
            >
              <X size={13} weight="bold" aria-hidden />
            </button>
          </div>
          <ul className="mt-1">
            {STARTED_ITEMS.map((item) => {
              const ok = state.progress[item.key];
              return (
                <li key={item.key}>
                  <NavLink
                    to={item.to}
                    onClick={() => setOpen(false)}
                    className="flex h-10 items-center gap-2.5 rounded-[9px] px-2.5 text-[13.5px] hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    data-testid={`get-started-${item.key}`}
                    data-done={ok || undefined}
                  >
                    <span
                      aria-hidden
                      className={cx(
                        'grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border',
                        ok ? 'border-accent bg-accent text-white' : 'border-line bg-canvas',
                      )}
                    >
                      {ok && <Check size={11} weight="bold" />}
                    </span>
                    <span className={cx('min-w-0 flex-1 truncate', ok && 'text-ink-3 line-through')}>
                      {item.label}
                    </span>
                    {ok && <span className="sr-only">done</span>}
                  </NavLink>
                </li>
              );
            })}
          </ul>
          <div className="mt-1 flex items-center justify-between border-t border-line-2 px-1 pt-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                startTour();
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-ink-2 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="get-started-tour"
            >
              <Signpost size={15} weight="duotone" aria-hidden /> Take the tour
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void db.kv.put({ key: hiddenKey(user.id), value: new Date().toISOString() });
              }}
              className="inline-flex h-8 items-center rounded-md px-1.5 text-[12.5px] text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="get-started-hide"
            >
              Hide
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
