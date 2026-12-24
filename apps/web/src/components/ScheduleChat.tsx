import type { CoffeeChat } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarDays, Clock } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';
import {
  calendarInvitesAvailable,
  callLinkName,
  canInviteFor,
  sendCalendarInvite,
} from '../engine/calendarInvite';
import { googleAccount } from '../engine/integrations';
import { mailAddress } from '../engine/mailAddress';
import { scheduleChatAt } from '../engine/move';
import { useSession } from '../state/session';
import { Button, cx, Modal, useToast } from '../ui';
import { useScrollFade } from '../ui/scrollFade';

/** "2026-10-08T15:00" for a datetime-local input, in the browser's clock. */
function localInput(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-12-25" for a day in the browser's clock. */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** "12:00 PM" for "12:00". */
function slotLabel(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
/** the half hours a chat usually lands on, 7 AM to 9:30 PM */
const SLOTS = Array.from({ length: 30 }, (_, i) => `${pad(7 + Math.floor(i / 2))}:${i % 2 ? '30' : '00'}`);
const LENGTHS = [
  { value: '15', label: '15 min' },
  { value: '20', label: '20 min' },
  { value: '30', label: '30 min' },
  { value: '45', label: '45 min' },
  { value: '60', label: '1 hour' },
];

/** a small heading over each row of choices */
function RowLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-3">{children}</div>
  );
}

/** Opens the browser's own picker for a field that is not drawn (the More and Other choices). */
function openPicker(el: HTMLInputElement | null) {
  if (!el) return;
  try {
    el.showPicker();
  } catch {
    el.focus();
  }
}

/**
 * A time in the app's own words, not the browser's field format: "Today at 2:00 PM", "Tomorrow at 9:30 AM", "Wed, Dec 9
 * at 12:00 PM" (audit PL-33). Undefined for a time that is not one.
 */
export function whenWords(at: Date, now: Date = new Date()): string | undefined {
  if (Number.isNaN(at.getTime())) return undefined;
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  const date = at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${date} at ${time}`;
}

/**
 * Asked when a chat moves to Scheduled and Orbit has no meeting for it (no calendar connected, or not on it yet):
 * the time puts it under Coming up, brings a prep card the day before, and moves it to Completed once it has passed.
 */
export function ScheduleChatDialog({
  chat,
  firstName,
  onClose,
  current,
}: {
  chat: CoffeeChat | undefined;
  firstName: string;
  onClose: () => void;
  /** the time already saved, when the student is changing it */
  current?: string;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [when, setWhen] = useState(() => {
    if (current && new Date(current).getTime() > Date.now()) return localInput(new Date(current));
    const d = new Date(Date.now() + 86_400_000);
    d.setHours(12, 0, 0, 0);
    return localInput(d);
  });
  const [minutes, setMinutes] = useState('30');
  const email = useLiveQuery(
    async () => (chat ? (mailAddress(await db.people.get(chat.personId)) ?? '') : ''),
    [chat?.personId],
  );
  // a meeting already on the calendar (or already invited) is moved there, never invited twice
  const onCalendar = useLiveQuery(async () => {
    const ev = chat?.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
    return !!ev && !canInviteFor(ev);
  }, [chat?.scheduledEventId]);
  // a new time can go out as a Google Calendar invite, which emails the other person: never ticked for the student, so
  // one click on Save does not send anything to anyone (audit PP-27); an existing time is just moved
  const [invite, setInvite] = useState(false);
  // the call link the student picked for invites (Settings, Scheduling)
  const linkChoice = useLiveQuery(
    async () => (user ? ((await db.settings.get(user.id))?.meetingLink ?? 'meet') : 'meet'),
    [user?.id],
  );
  // the line about Google Calendar is only true when the student connected it
  const calendarOn = useLiveQuery(async () => {
    if (!user) return false;
    const g = await googleAccount(user.id);
    return g?.status === 'active';
  }, [user?.id]);
  if (!chat || !user) return null;
  const canInvite = !!email && !onCalendar && calendarInvitesAvailable(user);
  const at = new Date(when);
  const past = Number.isNaN(at.getTime()) || at.getTime() < Date.now() - 60_000;
  // the dialog closes on the press: the time is saved in a moment, and Google's invite (its own few seconds) goes on
  // behind and says how it ended
  const save = async () => {
    onClose();
    const about = `schedule:${chat.id}`;
    try {
      if (canInvite && invite) {
        toast.push({ text: `Saved. Sending ${firstName} the invite…`, working: true, sticky: true, about });
        const r = await sendCalendarInvite(user, chat, { at, minutes: Number(minutes) });
        toast.push(
          r.ok
            ? {
                text: `On your calendar, and Google sent ${firstName} the invite${r.meetUrl ? ` with a ${callLinkName(r.meetUrl)}` : ''}.${r.linkNote ? ` ${r.linkNote}` : ''}`,
                tone: 'good',
                about,
              }
            : {
                about,
                text: `Saved the time, but the invite did not go out: ${r.message}`,
                tone: 'bad',
                ttl: 9000,
              },
        );
      } else {
        await scheduleChatAt(user, chat, at, Number(minutes), new Date(), { later: true });
        toast.push({
          text: `Saved. Your chat with ${firstName} is under Coming up in Drafts, with prep the day before.`,
          tone: 'good',
        });
      }
    } catch {
      toast.push({
        text: `The time of your chat with ${firstName} was not saved. Try again.`,
        tone: 'bad',
        about,
      });
    }
  };
  const date = when.slice(0, 10);
  const time = when.slice(11, 16);
  const today = new Date();
  const todayKey = dayKey(today);
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    return { key: dayKey(d), d };
  });
  // a day past the strip (picked under More) still shows, at its end
  if (date && !days.some((x) => x.key === date)) {
    const [y = 2000, m = 1, d = 1] = date.split('-').map(Number);
    days.push({ key: date, d: new Date(y, m - 1, d) });
  }
  const slots = time && !SLOTS.includes(time) ? [...SLOTS, time].sort() : SLOTS;
  const nowHm = `${pad(today.getHours())}:${pad(today.getMinutes())}`;
  return (
    <Modal open onClose={onClose} title={`When is your chat with ${firstName}?`} width={480}>
      <div className="space-y-5 text-[13.5px]" data-testid="schedule-chat">
        <div className="flex items-baseline justify-between gap-3">
          {/* the pick in the app's own words */}
          <p
            className="text-[22px] font-medium leading-tight tracking-[-0.01em] text-ink"
            data-testid="schedule-when-words"
            aria-live="polite"
          >
            {whenWords(at) ?? 'Pick a day and time.'}
          </p>
          <span className="shrink-0 text-[13px] text-ink-3">
            {LENGTHS.find((l) => l.value === minutes)?.label}
          </span>
        </div>

        <DayStrip
          days={days}
          value={date}
          todayKey={todayKey}
          onPick={(k) => setWhen(`${k}T${time || '12:00'}`)}
        />

        <TimeStrip
          slots={slots}
          value={time}
          pastBefore={date === todayKey ? nowHm : undefined}
          onPick={(t) => setWhen(`${date || todayKey}T${t}`)}
        />

        <div role="group" aria-label="Length">
          <RowLabel>Length</RowLabel>
          <div className="grid grid-cols-5 gap-1">
            {LENGTHS.map((l) => (
              <Choice
                key={l.value}
                on={minutes === l.value}
                onClick={() => setMinutes(l.value)}
                className="justify-center px-1"
              >
                {l.label}
              </Choice>
            ))}
          </div>
        </div>

        {canInvite && (
          <label
            className="flex cursor-pointer items-start gap-3 border-t border-line-2 pt-4 text-[13px]"
            data-testid="schedule-invite"
          >
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
              checked={invite}
              onChange={(e) => setInvite(e.target.checked)}
            />
            <span>
              Add it to my Google Calendar and send {firstName} the invite
              {linkChoice === 'zoom'
                ? ', with a Zoom link'
                : linkChoice === 'none'
                  ? ''
                  : ', with a Meet link'}
              <span className="block text-[12px] text-ink-3">To {email}</span>
            </span>
          </label>
        )}
        {onCalendar && current && calendarOn && (
          <p className="text-[12px] text-ink-3" data-testid="schedule-on-calendar">
            It is on your Google Calendar: move it there too.
          </p>
        )}
        {past && <p className="text-[12px] text-warn">Pick a time that has not passed yet.</p>}
        <div className="-mx-5 -mb-5 flex flex-row-reverse flex-wrap justify-start gap-2 border-t border-line-2 bg-canvas-2/50 px-5 py-3.5">
          <Button variant="primary" onClick={save} disabled={past} data-testid="schedule-save">
            {canInvite && invite ? 'Save and send invite' : 'Save time'}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {current ? 'Cancel' : 'Not set yet'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** One choice in a row: plain words, filled in Orbit green once picked. */
function Choice({
  on,
  disabled,
  onClick,
  children,
  className,
  btnRef,
}: {
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  btnRef?: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] tabular-nums transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:h-10',
        on
          ? 'bg-accent font-medium text-[#fdfcfc]'
          : 'text-ink-2 hover:bg-canvas-2 hover:text-ink disabled:cursor-not-allowed disabled:text-ink-3/45 disabled:hover:bg-transparent',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** The next two weeks as a row of days, and More for anything later. */
function DayStrip({
  days,
  value,
  todayKey,
  onPick,
}: {
  days: { key: string; d: Date }[];
  value: string;
  todayKey: string;
  onPick: (key: string) => void;
}) {
  const fade = useScrollFade<HTMLDivElement>([days.length]);
  const picker = useRef<HTMLInputElement>(null);
  const chosen = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    chosen.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, []);
  return (
    <div role="group" aria-label="Day">
      <RowLabel>Day</RowLabel>
      <div className="-mx-1 flex gap-0.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" {...fade.props}>
        {days.map(({ key, d }) => {
          const on = key === value;
          return (
            <button
              key={key}
              ref={
                on
                  ? (el) => {
                      chosen.current = el;
                    }
                  : undefined
              }
              type="button"
              aria-pressed={on}
              aria-label={d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
              onClick={() => onPick(key)}
              className="group flex w-11 shrink-0 flex-col items-center gap-1 py-1 focus:outline-none"
            >
              <span
                className={cx('text-[11px] uppercase tracking-[0.04em]', on ? 'text-accent' : 'text-ink-3')}
              >
                {key === todayKey ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' })}
              </span>
              <span
                className={cx(
                  'flex h-9 w-9 items-center justify-center rounded-full text-[15px] tabular-nums transition-colors duration-150 group-focus-visible:ring-2 group-focus-visible:ring-accent/30',
                  on ? 'bg-accent font-medium text-[#fdfcfc]' : 'text-ink group-hover:bg-canvas-2',
                )}
              >
                {d.getDate()}
              </span>
            </button>
          );
        })}
        <div className="relative flex w-11 shrink-0 flex-col items-center gap-1 py-1">
          <span className="text-[11px] uppercase tracking-[0.04em] text-ink-3">More</span>
          <button
            type="button"
            aria-label="Pick a later day"
            onClick={() => openPicker(picker.current)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-ink-2 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
          >
            <CalendarDays size={16} />
          </button>
          <input
            ref={picker}
            type="date"
            tabIndex={-1}
            aria-hidden
            min={todayKey}
            value={value}
            onChange={(e) => e.target.value && onPick(e.target.value)}
            className="pointer-events-none absolute inset-0 opacity-0"
          />
        </div>
      </div>
    </div>
  );
}

/** The half hours of the day as a row, and Other for an exact time. */
function TimeStrip({
  slots,
  value,
  pastBefore,
  onPick,
}: {
  slots: string[];
  value: string;
  /** on today, the times before this one have passed */
  pastBefore?: string;
  onPick: (hhmm: string) => void;
}) {
  const fade = useScrollFade<HTMLDivElement>([slots.length]);
  const picker = useRef<HTMLInputElement>(null);
  const chosen = useRef<HTMLButtonElement | null>(null);
  // the picked time starts in view, not scrolled off past 7 AM
  useEffect(() => {
    const el = chosen.current;
    const row = el?.parentElement;
    if (el && row) row.scrollLeft = el.offsetLeft - row.clientWidth / 2 + el.offsetWidth / 2;
  }, []);
  return (
    <div role="group" aria-label="Time">
      <RowLabel>Time</RowLabel>
      <div className="flex items-center gap-1">
        <div
          className="-ml-1 flex min-w-0 flex-1 gap-0.5 overflow-x-auto pl-1 [scrollbar-width:none]"
          {...fade.props}
        >
          {slots.map((t) => (
            <Choice
              key={t}
              on={t === value}
              disabled={!!pastBefore && t < pastBefore && t !== value}
              onClick={() => onPick(t)}
              btnRef={
                t === value
                  ? (el) => {
                      chosen.current = el;
                    }
                  : undefined
              }
            >
              {slotLabel(t)}
            </Choice>
          ))}
        </div>
        <div className="relative shrink-0 border-l border-line-2 pl-1">
          <Choice on={false} onClick={() => openPicker(picker.current)}>
            <Clock size={14} />
            Other
          </Choice>
          <input
            ref={picker}
            type="time"
            tabIndex={-1}
            aria-hidden
            value={value}
            onChange={(e) => e.target.value && onPick(e.target.value)}
            className="pointer-events-none absolute inset-0 opacity-0"
          />
        </div>
      </div>
    </div>
  );
}

/** "Wed, Oct 7, 11:30 AM": when a booked chat is, on the People board's card and the person page. */
export function chatTimeLabel(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Asked before a chat whose meeting is still ahead is marked done: marking it done writes a thank-you for a talk that
 * has not happened.
 */
export function ConfirmEarlyDone({
  firstName,
  at,
  onConfirm,
  onClose,
}: {
  firstName: string;
  at: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal open onClose={onClose} title={`Mark your chat with ${firstName} as done?`}>
      <div className="space-y-3 text-[13.5px]" data-testid="confirm-early-done">
        <p className="text-ink-2">
          It is on your list for {chatTimeLabel(at)}, which has not come yet. Marking it done now drafts a
          thank-you for a chat that has not happened.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="primary" onClick={onClose}>
            Keep it scheduled
          </Button>
          <Button onClick={onConfirm} data-testid="confirm-early-done-yes">
            Mark done anyway
          </Button>
        </div>
      </div>
    </Modal>
  );
}
