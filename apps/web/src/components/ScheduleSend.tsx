/**
 * Schedule send: the one quiet companion beside every Send button for an email. A small clock opens a short popover
 * with two quick picks (Tomorrow morning, Monday morning) and a date and time field; one press schedules. Once
 * scheduled, the draft shows one line where its Send button was: "Scheduled for Tue, Dec 9, 9:00 am" with Change and
 * Cancel. The time is the student's own; Orbit never picks one (PACING_ENABLED in core, docs/pacing.md).
 */
import type { OutboundMessage } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Clock } from 'lucide-react';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  dateValue,
  fromFields,
  pickProblem,
  quickPicks,
  shortWhen,
  timeValue,
  tomorrowMorning,
  whenWords,
} from '../engine/pickTime';
import { cancelSend, isScheduled, reschedule, sendNow, waitsForYou } from '../engine/queue';
import { canPlanSend } from '../engine/scheduledSends';
import { orbitSendsEmail } from '../engine/send';
import { useSession } from '../state/session';
import { Button, cx, useToast } from '../ui';

/** Resolves to an error to show in the popover, or nothing once it is scheduled. */
export type OnPick = (at: Date) => Promise<string | undefined>;

const FIELD =
  'h-9 min-w-0 rounded-[6px] border border-line bg-canvas px-2 text-[13px] text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:h-11';

/** The popover, opened from any trigger: the picks, the fields and one Schedule button. */
function Picker({
  onPick,
  onClose,
  initial,
  up,
  align,
  shift,
  testId,
}: {
  onPick: OnPick;
  onClose: () => void;
  initial?: Date;
  up: boolean;
  align: 'left' | 'right';
  /** px from the button's left edge, when neither side has room */
  shift?: number;
  testId: string;
}) {
  const now = new Date();
  const start = initial && initial.getTime() > now.getTime() ? initial : tomorrowMorning(now);
  const [date, setDate] = useState(dateValue(start));
  const [time, setTime] = useState(timeValue(start));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const dateId = useId();
  const go = async (at: Date | undefined) => {
    const problem = pickProblem(at);
    if (problem || !at) return setError(problem);
    setBusy(true);
    setError(undefined);
    try {
      const e = await onPick(at);
      if (e) setError(e);
      else onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="dialog"
      aria-label="Schedule send"
      className={cx(
        'absolute z-30 w-[17rem] max-w-[calc(100vw-32px)] rounded-[10px] border border-line bg-canvas p-1.5 text-left shadow-[0_8px_28px_rgba(0,0,0,0.12)]',
        up ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
        shift === undefined && (align === 'right' ? 'right-0' : 'left-0'),
      )}
      style={shift === undefined ? undefined : { left: shift }}
      data-testid={testId}
    >
      <ul>
        {quickPicks(now).map((p) => (
          <li key={p.key}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void go(p.at)}
              className="flex w-full items-center justify-between gap-3 rounded-[6px] px-2.5 h-9 pointer-coarse:h-11 text-[13.5px] text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-50"
              data-testid={`schedule-pick-${p.key}`}
            >
              <span>{p.label}</span>
              <span className="text-[12.5px] text-ink-3 tabular">{shortWhen(p.at)}</span>
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-1 border-t border-line-2 px-1 pt-2 pb-0.5"
        onSubmit={(e) => {
          e.preventDefault();
          void go(fromFields(date, time));
        }}
      >
        <label htmlFor={dateId} className="sr-only">
          Date
        </label>
        <div className="flex gap-1.5">
          <input
            id={dateId}
            type="date"
            value={date}
            min={dateValue(now)}
            onChange={(e) => setDate(e.target.value)}
            className={cx(FIELD, 'flex-[1.4]')}
            data-testid="schedule-date"
          />
          <input
            type="time"
            aria-label="Time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className={cx(FIELD, 'flex-1')}
            data-testid="schedule-time"
          />
        </div>
        {error && (
          <p className="mt-1.5 text-[12.5px] text-bad" role="alert" data-testid="schedule-error">
            {error}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={busy}
          className="mt-2 w-full pointer-coarse:min-h-11"
          data-testid="schedule-confirm"
        >
          Schedule
        </Button>
      </form>
    </div>
  );
}

/** Open and close on the trigger, close on Escape or a click outside, open upward when there is no room below. */
/** The picker's width (w-[17rem]), for keeping it inside the page. */
const PICKER_W = 272;

function usePopover(align: 'left' | 'right' = 'left') {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [side, setSide] = useState(align);
  // on a narrow screen where neither side has room: how far left of the button the picker starts, to stay on screen
  const [shift, setShift] = useState<number>();
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!open) {
      setUp(false);
      setSide(align);
      setShift(undefined);
      return;
    }
    const b = box.current?.getBoundingClientRect();
    if (!b) return;
    if (window.innerHeight - b.bottom < 250 && b.top > 260) setUp(true);
    // opens toward the side with room, inside the page's own column (never under the sidebar or off the screen)
    const area = box.current?.closest('main')?.getBoundingClientRect();
    const left = area?.left ?? 0;
    const right = area?.right ?? window.innerWidth;
    const fitsLeft = b.left + PICKER_W <= right - 8;
    const fitsRight = b.right - PICKER_W >= left + 8;
    if (align === 'right' && !fitsRight && fitsLeft) setSide('left');
    if (align === 'left' && !fitsLeft && fitsRight) setSide('right');
    if (!fitsLeft && !fitsRight) {
      setSide('left');
      setShift(Math.max(left + 8, Math.min(b.left, right - 8 - PICKER_W)) - b.left);
    }
  }, [open, align]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return { open, setOpen, up, side, shift, box };
}

/**
 * The clock beside Send. `size` matches the Send button beside it; on a phone it is a thumb's size.
 */
export function ScheduleButton({
  onPick,
  disabled,
  title,
  size = 'sm',
  align = 'right',
  testId = 'schedule-send',
  label = 'Schedule send',
  initial,
  variant = 'secondary',
}: {
  onPick: OnPick;
  /** what it is called to a screen reader and on hover */
  label?: string;
  /** the time the picker opens on (a scheduled one being changed) */
  initial?: Date;
  variant?: 'secondary' | 'ghost';
  disabled?: boolean;
  /** why it is off, when it is */
  title?: string;
  size?: 'sm' | 'md' | 'lg';
  align?: 'left' | 'right';
  testId?: string;
}) {
  const p = usePopover(align);
  return (
    <span ref={p.box} className="relative inline-flex">
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={p.open}
        title={title ?? label}
        onClick={() => p.setOpen((o) => !o)}
        className={cx(
          '!px-0',
          size === 'sm' ? 'w-8' : size === 'md' ? 'w-9' : 'w-11',
          'max-sm:min-h-11 max-sm:min-w-11',
        )}
        data-testid={testId}
      >
        <Clock size={size === 'lg' ? 16 : 14} aria-hidden />
      </Button>
      {p.open && (
        <Picker
          onPick={onPick}
          onClose={() => p.setOpen(false)}
          initial={initial}
          up={p.up}
          align={p.side}
          shift={p.shift}
          testId={`${testId}-picker`}
        />
      )}
    </span>
  );
}

/**
 * "Scheduled for Tue, Dec 9, 9:00 am" with Change and Cancel, where the Send button was. `onChange` absent: only
 * Cancel (a time Orbit set before, which only the student's Send now or Cancel moves).
 */
export function ScheduledLine({
  at,
  onChange,
  onCancel,
  extra,
  className,
}: {
  at: string;
  onChange?: OnPick;
  onCancel: () => Promise<unknown>;
  /** another quiet action on the line (Send now) */
  extra?: ReactNode;
  className?: string;
}) {
  const p = usePopover('left');
  const [cancelling, setCancelling] = useState(false);
  const when = new Date(at);
  return (
    <div
      className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]', className)}
      data-testid="scheduled-line"
    >
      <span className="inline-flex items-center gap-1.5 text-ink-2">
        <Clock size={13} aria-hidden className="text-ink-3" />
        <span data-testid="scheduled-when">Scheduled for {whenWords(when)}</span>
      </span>
      <span className="inline-flex items-center gap-1">
        {onChange && (
          <span ref={p.box} className="relative inline-flex">
            <button
              type="button"
              onClick={() => p.setOpen((o) => !o)}
              aria-haspopup="dialog"
              aria-expanded={p.open}
              className="rounded-[6px] px-2 h-7 pointer-coarse:min-h-11 font-medium text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
              data-testid="scheduled-change"
            >
              Change
            </button>
            {p.open && (
              <Picker
                onPick={onChange}
                onClose={() => p.setOpen(false)}
                initial={when}
                up={p.up}
                align={p.side}
                shift={p.shift}
                testId="scheduled-change-picker"
              />
            )}
          </span>
        )}
        {extra}
        <button
          type="button"
          disabled={cancelling}
          onClick={async () => {
            setCancelling(true);
            try {
              await onCancel();
            } finally {
              setCancelling(false);
            }
          }}
          className="rounded-[6px] px-2 h-7 pointer-coarse:min-h-11 text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-50"
          data-testid="scheduled-cancel-send"
        >
          Cancel
        </button>
      </span>
    </div>
  );
}

/** Whether this draft can be scheduled: an email Orbit sends itself (Gmail's send permission, an account, the demo). */
export function useCanSchedule(draft: Pick<OutboundMessage, 'id' | 'channel'> | undefined): boolean {
  const { user } = useSession();
  return !!useLiveQuery(
    async () =>
      user && draft && draft.channel === 'gmail' ? canPlanSend(user, draft as OutboundMessage) : false,
    [user?.id, draft?.id, draft?.channel],
  );
}

/** Whether an email written in a box (no draft yet) can be scheduled: Orbit sends this student's email itself. */
export function useEmailSchedulable(channel: string | undefined): boolean {
  const { user } = useSession();
  return !!useLiveQuery(
    async () => (user && channel === 'gmail' ? orbitSendsEmail(user) : false),
    [user?.id, channel],
  );
}

/**
 * A scheduled draft's line, wired: Change picks another time, Cancel makes it a draft again. One Orbit timed before
 * (pacing, now off) says it waits for the student, with Send now and Cancel.
 */
export function DraftScheduledLine({ draft, className }: { draft: OutboundMessage; className?: string }) {
  const { user } = useSession();
  const toast = useToast();
  if (!user || !draft.sendAt) return null;
  const cancel = async () => {
    const ok = await cancelSend(user, draft);
    toast.push(
      ok ? { text: 'Not scheduled. It is a draft again.' } : { text: 'Too late, it already went out.' },
    );
  };
  if (waitsForYou(draft))
    return (
      <div
        className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]', className)}
        data-testid="scheduled-line"
      >
        <span className="text-ink-2" data-testid="scheduled-when">
          Waiting for you to send
        </span>
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={async () => {
              const ok = await sendNow(user, draft);
              toast.push(
                ok ? { text: 'Sent.', tone: 'good' } : { text: 'Not sent. The reason is on the draft.' },
              );
            }}
            className="rounded-[6px] px-2 h-7 pointer-coarse:min-h-11 font-medium text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
            data-testid="scheduled-send-now-line"
          >
            Send now
          </button>
          <button
            type="button"
            onClick={() => void cancel()}
            className="rounded-[6px] px-2 h-7 pointer-coarse:min-h-11 text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
            data-testid="scheduled-cancel-send"
          >
            Cancel
          </button>
        </span>
      </div>
    );
  return (
    <ScheduledLine
      at={draft.sendAt}
      className={className}
      onChange={
        draft.channel === 'gmail'
          ? async (at) => ((await reschedule(user, draft, at)) ? undefined : 'That did not work. Try again.')
          : undefined
      }
      onCancel={cancel}
    />
  );
}
