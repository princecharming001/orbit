import type { CoffeeChat } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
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
import { Button, Input, Label, Modal, Select, useToast } from '../ui';

/** "2026-10-08T15:00" for a datetime-local input, in the browser's clock. */
function localInput(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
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
  return (
    <Modal open onClose={onClose} title={`When is your chat with ${firstName}?`}>
      <div className="space-y-3 text-[13.5px]" data-testid="schedule-chat">
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <Label htmlFor="schedule-when">Date and time</Label>
            <Input
              id="schedule-when"
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              className="w-full"
              aria-describedby="schedule-when-words"
            />
            {/* what the field says in the app's own words, since the field itself follows the browser's format */}
            <p
              id="schedule-when-words"
              className="mt-1 text-[12px] text-ink-3"
              data-testid="schedule-when-words"
            >
              {whenWords(at) ?? 'Pick a date and time.'}
            </p>
          </div>
          <div>
            <Label htmlFor="schedule-length">Length</Label>
            <Select id="schedule-length" value={minutes} onChange={(e) => setMinutes(e.target.value)}>
              <option value="15">15 min</option>
              <option value="20">20 min</option>
              <option value="30">30 min</option>
              <option value="45">45 min</option>
              <option value="60">1 hour</option>
            </Select>
          </div>
        </div>
        {canInvite && (
          <label className="flex items-start gap-2 text-[13px]" data-testid="schedule-invite">
            <input
              type="checkbox"
              className="mt-0.5"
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
        <div className="flex flex-wrap gap-2 pt-1">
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
