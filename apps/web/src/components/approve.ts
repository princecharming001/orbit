import { type OutboundMessage, PACING_ENABLED, type User } from '@orbit/core';
import { approveAndSend, type HandoffVia, UNDO_WINDOW_MS, undoQueued, withNote } from '../engine/send';
import type { useToast } from '../ui';

type Toaster = ReturnType<typeof useToast>;

/**
 * The next time a message the limits held back can go: the recipient's next working hours after the wait ends, or
 * from tomorrow when the day's limit is used up.
 */
export async function laterTime(
  user: User,
  draft: OutboundMessage,
  retryAt?: string,
  now = new Date(),
): Promise<Date | undefined> {
  const [{ db }, { nextBatchOpen, seeded }, { personZone }] = await Promise.all([
    import('../db/schema'),
    import('../engine/batchTime'),
    import('../engine/timezone'),
  ]);
  const person = await db.people.get(draft.personId);
  const zone = (person && personZone(person)) || user.timezone || 'America/New_York';
  let from: Date;
  if (retryAt) from = new Date(Math.max(Date.parse(retryAt), now.getTime()));
  else {
    from = new Date(now);
    from.setDate(from.getDate() + 1);
    from.setHours(0, 0, 0, 0);
  }
  return nextBatchOpen(from, zone, 'steady', seeded(draft.id.length * 13 + now.getUTCHours()));
}

/**
 * "Sent to Daniel." once the message has gone, in place of the countdown (audit PL-25): the countdown is announced to
 * a screen reader once, and this is the second and last thing it hears. It says it only when the message is really
 * sent (a failure has its own message), checking for a few seconds after the time it was due.
 */
export function announceSent(
  toast: Toaster,
  draft: Pick<OutboundMessage, 'id' | 'channel'>,
  name: string,
  dueAt: number,
): void {
  const text = draft.channel === 'linkedin' ? `Sent to ${name} on LinkedIn.` : `Sent to ${name}.`;
  let tries = 0;
  const look = async () => {
    const { db } = await import('../db/schema');
    const row = await db.outbound.get(draft.id);
    if (row?.status === 'sent') {
      toast.push({ text, tone: 'good', about: sendAbout(draft.id), ttl: 3000 });
      return;
    }
    // still on its way (the pager picks it up at its time) or taken back: look a few more times, then leave it
    if (row && ['queued', 'sending', 'approved'].includes(row.status) && ++tries < 8) setTimeout(look, 1500);
  };
  setTimeout(look, Math.max(0, dueAt - Date.now()) + 1500);
}

/** The toast key a send's countdown and its "Sent" share, so the second replaces the first. */
export const sendAbout = (draftId: string) => `send:${draftId}`;

/** Write to the clipboard; true only when the browser confirmed the write. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Open a hand-off. A mailto link goes through an anchor click (no blank tab, and it is not a popup); LinkedIn opens in
 * a new tab. Returns false when the browser blocked the tab, so the caller can offer a button that opens it inside a
 * fresh click.
 */
export function openHandoff(url: string): boolean {
  if (url.startsWith('mailto:')) {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.click();
    return true;
  }
  // no 'noopener' feature here: with it window.open always returns null and a blocked tab cannot be detected
  const w = window.open(url, '_blank');
  if (!w) return false;
  try {
    w.opener = null;
  } catch {}
  return true;
}

/**
 * "Sent to Daniel. 7s to undo." the one way the toast and the line on the page say a send inside its undo window: it
 * reads as done the moment it is pressed (the message really goes when the window is over), never "Sending".
 */
export function sentLine(name: string, secs: number): string {
  return secs > 0 ? `Sent to ${name}. ${secs}s to undo.` : `Sent to ${name}.`;
}

export function handoffToast(via: HandoffVia, copied: boolean, _threaded: boolean): string {
  // the card underneath says what to do next, so the toast only says what just happened
  if (via === 'mailto') return 'Opened in your mail app.';
  if (via === 'linkedin_connect')
    return copied
      ? 'Note copied. Click Connect on their profile, add a note and paste it.'
      : 'Their profile is open. Copy the note from the card, then Connect and add it.';
  return copied
    ? 'Copied. Paste it into LinkedIn and send it.'
    : 'LinkedIn is open. Copy the message from the card and paste it there.';
}

/**
 * Approve from an editor. The LinkedIn copy starts inside the click (browsers drop clipboard access after long async
 * gaps), the hand-off opens only after approval succeeded, and the toast says exactly what happened: "Copied" only
 * when the clipboard write succeeded, and an Open button when the browser blocked the tab. Returns the error to show
 * inline in the editor, if any.
 */
export async function runApproval(
  user: User,
  draft: OutboundMessage,
  body: string,
  subject: string | undefined,
  toast: Toaster,
  firstName?: string,
  /** `handoff`: open LinkedIn or the mail app even when Orbit could send it itself */
  via?: 'handoff',
  /** a connection note LinkedIn refuses for its monthly limit waits for the student's pick (approveAndSend) */
  more?: { askOnNoteLimit?: boolean },
): Promise<string | undefined> {
  const name = firstName ?? 'them';
  // the copy starts inside the click (an await first would lose the browser's permission); a LinkedIn message Orbit
  // sends itself is copied too, which does no harm
  const copying =
    draft.channel === 'linkedin'
      ? copyText(draft.kind === 'intro_request' ? withNote(body, draft.forwardNote) : body)
      : Promise.resolve(false);
  // the page's Send answers at once: an account's LinkedIn message reads as sent the moment it is pressed, and the
  // call to LinkedIn goes on behind (a refusal is told later in a toast of its own)
  const r = await approveAndSend(
    user,
    draft.id,
    body,
    subject,
    new Date(),
    via ? { via } : { background: true, ...(more?.askOnNoteLimit ? { askOnNoteLimit: true } : {}) },
  );
  const copied = await copying;
  if (!r.ok) {
    // plan 38 §D (pacing, PACING_ENABLED in core): a limit that only means "not today" or "not yet" offers the next
    // time it can go. With pacing off a limit is said plainly and Orbit offers no time of its own.
    if (
      PACING_ENABLED &&
      (r.code === 'daily_cap' || r.code === 'cooldown') &&
      draft.channel === 'gmail' &&
      !via
    ) {
      const at = await laterTime(user, draft, r.retryAt);
      if (at) {
        const when = at.toLocaleString('en-US', {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
          timeZone: user.timezone || undefined,
        });
        toast.push({
          text: r.error,
          ttl: 15_000,
          action: {
            label: `Send ${when} instead`,
            onClick: () => {
              void approveAndSend(user, draft.id, body, subject, new Date(), { scheduleAt: at }).then((s) =>
                toast.push(
                  s.ok
                    ? { text: `Scheduled for ${when}. It is under Drafts, Scheduled.`, tone: 'good' }
                    : { text: s.error, tone: 'bad' },
                ),
              );
            },
          },
        });
      }
    }
    return r.error;
  }
  if (r.status === 'handed_off') {
    const url = r.handoffUrl;
    if (openHandoff(url))
      toast.push({ text: handoffToast(r.via, copied, r.threaded), tone: 'good', ttl: 8000 });
    else
      toast.push({
        text: copied
          ? 'Copied. Your browser blocked the LinkedIn tab, so open it here.'
          : 'Your browser blocked the LinkedIn tab, so open it here and copy the message from the card.',
        ttl: 15_000,
        action: { label: 'Open LinkedIn', onClick: () => openHandoff(url) },
      });
  } else if ((r.status === 'queued' || r.status === 'scheduled') && r.afterAccept) {
    // tapped within 5 minutes of their accept: it waits until 5 minutes after it, and says when, with Cancel
    toast.push({
      text: `${r.afterAccept}.`,
      tone: 'good',
      ttl: 10_000,
      action: {
        label: 'Cancel',
        onClick: () => {
          undoQueued(user, draft.id).then((undone) =>
            toast.push({ text: undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.' }),
          );
        },
      },
    });
  } else if (r.status === 'queued') {
    // counts down with the line on the page, and stays until the message goes, so Undo is there the whole window
    const until = Date.parse(r.sendAt);
    toast.push({
      text: sentLine(name, Math.round(UNDO_WINDOW_MS / 1000)),
      live: { until, text: (secs) => sentLine(name, secs) },
      about: sendAbout(draft.id),
      ttl: Math.max(1000, until - Date.now()) + 1500,
      action: {
        label: 'Undo',
        onClick: () => {
          undoQueued(user, draft.id).then((undone) =>
            toast.push({ text: undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.' }),
          );
        },
      },
    });
    announceSent(toast, draft, name, until);
  } else if (r.status === 'scheduled') {
    // an account's email, approved on the server (plan 29 §B2.1): it goes after the undo window (or at a picked time)
    const soon = Date.parse(r.sendAt) - Date.now() <= 60_000;
    const at = new Date(r.sendAt).toLocaleString('en-US', {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: user.timezone || undefined,
    });
    // a LinkedIn message the server could not hand over at once (LinkedIn was busy): it tries again within a minute
    const busy = draft.channel === 'linkedin';
    const until = Date.parse(r.sendAt);
    toast.push({
      text: busy
        ? `Sent to ${name}. LinkedIn was busy, so it lands there in about a minute.`
        : soon
          ? sentLine(name, Math.max(0, Math.ceil((until - Date.now()) / 1000)))
          : `Scheduled for ${at}.`,
      ...(soon && !busy
        ? { live: { until, text: (secs: number) => sentLine(name, secs) }, about: sendAbout(draft.id) }
        : {}),
      ttl: busy ? 10_000 : soon ? Math.max(1000, until - Date.now()) + 1500 : 10_000,
      action: {
        label: soon && !busy ? 'Undo' : 'Stop it',
        onClick: () => {
          undoQueued(user, draft.id).then((undone) =>
            toast.push({ text: undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.' }),
          );
        },
      },
    });
    if (soon && !busy) announceSent(toast, draft, name, until);
  } else
    toast.push({
      text:
        r.status === 'sent' && r.request
          ? `Request sent to ${name}.`
          : draft.channel === 'linkedin'
            ? `Sent to ${name} on LinkedIn.`
            : `Sent to ${name}.`,
      tone: 'good',
    });
  return undefined;
}
