/**
 * With pacing off (PACING_ENABLED in core, docs/pacing.md): the emails the student scheduled themselves, by day, each
 * with Send now, Change (another time) and Cancel; a send Orbit timed before waits for the student ("Waiting") with
 * Send now and Cancel. Moving to the next day and the daily-limit note are pacing's and stay off. A LinkedIn follow-up
 * approved with its connection request says when it goes ("Sends about 3:45 pm, after Bach accepted"), with Cancel.
 *
 * Drafts, Scheduled (plan 38 §C): one line with how many emails and LinkedIn messages wait and Cancel all, then the
 * messages by day with the time each one goes, and on each row Send now, Move to the next day and Cancel. The LinkedIn
 * ones are those Send to many's one click paced, one at a time. A day says the daily limit only when it has reached it.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { afterAcceptScheduledLine, draftKindLabel, PACING_ENABLED, sendsAfterAccept } from '@orbit/core';
import { ArrowRight, CalendarClock, Send, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { dailyEmailCap } from '../engine/batch';
import { clockTime } from '../engine/batchTime';
import { inTouchAt } from '../engine/contact';
import { liveValue } from '../engine/instant';
import { dailyLinkedInCap } from '../engine/linkedinPace';
import { whenWords } from '../engine/pickTime';
import { cancelSend, moveToNextDay, queueDays, reschedule, sendNow, waitsForYou } from '../engine/queue';
import { lastTouch } from '../engine/search';
import { sendAbout } from '../engine/send';
import { useLive } from '../state/useLive';
import { Avatar, Button, ButtonLink, ChannelMark, EmptyState, useToast } from '../ui';
import { PersonCompanyLogo } from './CompanyLogo';
import { ScheduleButton } from './ScheduleSend';

const TAP = 'pointer-coarse:min-h-11';

const leaving = liveValue<ReadonlySet<string>>(new Set());
const leave = (ids: string[], on: boolean) =>
  leaving.set((was) => {
    const next = new Set(was);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    return next;
  });

export function Queue({
  user,
  rows,
  byId,
}: {
  user: User;
  rows: OutboundMessage[];
  byId: ReadonlyMap<string, Person>;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string>();
  // the scheduled message opened to read, all of it (a row shows one line)
  const [reading, setReading] = useState<string>();
  const [cap, setCap] = useState(15);
  const [liCap, setLiCap] = useState(10);
  // the rows sent or cancelled a moment ago: gone from the list on the press, and back when the call did not go through
  const gone = useLive(leaving);
  useEffect(() => {
    if (!PACING_ENABLED) return;
    void dailyEmailCap(user.id).then(setCap);
    void dailyLinkedInCap(user.id).then(setLiCap);
  }, [user.id]);
  const days = queueDays(rows.filter((o) => !gone.has(o.id)));
  const total = days.reduce((n, d) => n + d.rows.length, 0);
  const linkedIn = days.reduce((n, d) => n + d.rows.filter((o) => o.channel === 'linkedin').length, 0);
  const emails = total - linkedIn;
  const counted = [
    emails ? `${emails} ${emails === 1 ? 'email' : 'emails'}` : '',
    linkedIn ? `${linkedIn} LinkedIn ${linkedIn === 1 ? 'message' : 'messages'}` : '',
  ]
    .filter(Boolean)
    .join(' and ');
  if (!total)
    return (
      <EmptyState
        icon={CalendarClock}
        title="Nothing scheduled"
        body={
          PACING_ENABLED
            ? 'Pick people on People and choose Write to them, and the messages wait here with the time each one goes.'
            : 'Use the clock beside Send to pick a time for an email. It waits here until then.'
        }
        action={
          PACING_ENABLED ? (
            <ButtonLink to="/people?view=list" variant="secondary">
              Pick people
            </ButtonLink>
          ) : undefined
        }
      />
    );
  const act = async (key: string, run: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      const ok = await run();
      toast.push({
        text: ok ? done : 'That did not work. Try again in a moment.',
        tone: ok ? 'good' : 'bad',
      });
    } finally {
      setBusy(undefined);
    }
  };
  /**
   * Send now answers at once: the toast says it went the moment it is pressed, while the send itself (the server, or
   * LinkedIn and Gmail from here) goes on behind; only a refusal says anything more.
   */
  const sendSoon = (o: OutboundMessage, name: string) => {
    if (leaving.get().has(o.id)) return;
    leave([o.id], true);
    toast.push({ text: `Sent to ${name}.`, tone: 'good' });
    void sendNow(user, o)
      .catch(() => false)
      .then((ok) => {
        leave([o.id], false);
        if (!ok)
          toast.push({
            text: `Your message to ${name} did not go. Try again in a moment.`,
            tone: 'bad',
            ttl: 12_000,
          });
      });
  };
  /** Out of the list and a draft again on the press; one that could not be stopped comes back, and that is said. */
  const cancelSoon = async (list: OutboundMessage[], done: string) => {
    const todo = list.filter((o) => !leaving.get().has(o.id));
    if (!todo.length) return;
    const ids = todo.map((o) => o.id);
    leave(ids, true);
    // for one message, a later "it already went out" takes this one's place
    const about = todo.length === 1 ? { about: sendAbout(todo[0]!.id) } : {};
    const said = toast.push({ text: done, tone: 'good', ...about });
    const kept = await Promise.all(
      todo.map((o) => cancelSend(user, o, { background: true }).catch(() => false)),
    );
    leave(ids, false);
    const missed = todo.filter((_, i) => !kept[i]);
    if (!missed.length) return;
    toast.dismiss(said);
    const who = byId.get(missed[0]!.personId)?.firstName ?? 'them';
    toast.push({
      text:
        missed.length === 1
          ? `The message to ${who} could not be stopped. It may be on its way already.`
          : `${missed.length} messages could not be stopped. They may be on their way already.`,
      tone: 'bad',
      ttl: 12_000,
    });
  };
  const cancelAll = () =>
    cancelSoon(
      days.flatMap((d) => d.rows),
      total === 1 ? 'It is a draft again.' : 'They are drafts again.',
    );
  return (
    <div data-testid="drafts-scheduled">
      <div className="flex items-center justify-between gap-3">
        <p
          className="text-[13.5px] font-medium"
          // how the queue behaves is on hover, not a standing second line
          title={
            PACING_ENABLED
              ? "Each one is checked again at its time and held back if they replied. Each email goes in its recipient's working hours; LinkedIn messages go one at a time, a minute or two apart, in your daytime."
              : 'Each one is checked again at its time and held back if they replied.'
          }
          data-testid="queue-next"
        >
          {counted} scheduled
        </p>
        <Button
          size="sm"
          variant="ghost"
          className={TAP}
          onClick={() => void cancelAll()}
          data-testid="queue-cancel-all"
        >
          Cancel all
        </Button>
      </div>
      <div className="mt-4 space-y-7">
        {days.map((d) => (
          <section key={d.key} data-testid="queue-day">
            <div className="mb-2 flex items-baseline gap-2">
              <h3 className="text-[13.5px] font-semibold">{d.label}</h3>
              {PACING_ENABLED &&
                (d.rows.filter((o) => o.channel !== 'linkedin').length >= cap ||
                  d.rows.filter((o) => o.channel === 'linkedin').length >= liCap) && (
                  <span className="text-[12px] text-ink-3" data-testid="queue-day-full">
                    Daily limit reached
                  </span>
                )}
            </div>
            <ul className="divide-y divide-line-2 border-y border-line-2">
              {d.rows.map((o) => {
                const p = byId.get(o.personId);
                return (
                  <li
                    key={o.id}
                    className="group py-2.5 flex items-center gap-3"
                    data-testid="scheduled-item"
                  >
                    <span
                      className="w-[4.5rem] shrink-0 text-[12.5px] text-ink-2 tabular"
                      title={waitsForYou(o) ? 'Waiting for you: it goes when you press Send now' : undefined}
                      data-testid="scheduled-at"
                    >
                      {waitsForYou(o) ? 'Waiting' : clockTime(new Date(o.sendAt!))}
                    </span>
                    {p && <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={26} />}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[13.5px] min-w-0">
                        <Link
                          to={p ? `/people/${p.id}` : '#'}
                          className="font-medium hover:underline [overflow-wrap:anywhere]"
                        >
                          {p?.displayName ?? 'Someone'}
                        </Link>
                        {p && <PersonCompanyLogo person={p} size={13} />}
                        {o.channel === 'linkedin' && <ChannelMark channel="linkedin" size={13} />}
                        {!sendsAfterAccept(o) && (
                          <span className="text-[12px] text-ink-3 truncate">
                            {draftKindLabel(o.kind, p && inTouchAt(p, lastTouch(p)))}
                          </span>
                        )}
                      </div>
                      {sendsAfterAccept(o) && (
                        // a LinkedIn follow-up the student approved with the request: on its own after the accept,
                        // on its own line so the name keeps its room on a phone
                        <p className="text-[12.5px] text-ink-2" data-testid="scheduled-after-accept">
                          {afterAcceptScheduledLine(
                            p?.firstName || p?.displayName || 'they',
                            new Date(o.sendAt!),
                            user.timezone || undefined,
                          )}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => setReading((id) => (id === o.id ? undefined : o.id))}
                        aria-expanded={reading === o.id}
                        aria-label={`${reading === o.id ? 'Fold' : 'Read'} the message to ${p?.firstName ?? 'them'}`}
                        className="block w-full rounded-[6px] text-left text-[12.5px] text-ink-3 hover:text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 pointer-coarse:min-h-11"
                        data-testid="scheduled-text"
                      >
                        {reading === o.id ? (
                          <span className="block text-ink-2" data-testid="scheduled-whole">
                            {o.subject && <span className="block font-medium text-ink">{o.subject}</span>}
                            <span className="block whitespace-pre-wrap text-[13px] leading-relaxed">
                              {o.bodyFinal ?? o.bodyDraft}
                            </span>
                          </span>
                        ) : (
                          <span className="block truncate">{o.subject || (o.bodyFinal ?? o.bodyDraft)}</span>
                        )}
                      </button>
                    </div>
                    <span className="flex items-center gap-0.5 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        className={TAP}
                        onClick={() => sendSoon(o, p?.firstName ?? 'them')}
                        aria-label={`Send to ${p?.firstName ?? 'them'} now`}
                        title="Send now"
                        data-testid="scheduled-send-now"
                      >
                        <Send size={14} aria-hidden />
                      </Button>
                      {!PACING_ENABLED && !waitsForYou(o) && o.channel === 'gmail' && (
                        <ScheduleButton
                          variant="ghost"
                          label={`Change the time for ${p?.firstName ?? 'them'}`}
                          initial={new Date(o.sendAt!)}
                          onPick={async (at) => {
                            if (!(await reschedule(user, o, at))) return 'That did not work. Try again.';
                            toast.push({ text: `Scheduled for ${whenWords(at)}.`, tone: 'good' });
                            return undefined;
                          }}
                          testId="scheduled-change-time"
                        />
                      )}
                      {PACING_ENABLED && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className={TAP}
                          loading={busy === `move:${o.id}`}
                          onClick={() =>
                            void act(
                              `move:${o.id}`,
                              () => moveToNextDay(user, o),
                              `Moved to the next working day for ${p?.firstName ?? 'them'}.`,
                            )
                          }
                          aria-label={`Move ${p?.firstName ?? 'it'} to the next day`}
                          title="Move to the next day"
                          data-testid="scheduled-move"
                        >
                          <ArrowRight size={14} aria-hidden />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className={TAP}
                        onClick={() =>
                          void cancelSoon([o], `The message to ${p?.firstName ?? 'them'} is a draft again.`)
                        }
                        aria-label={`Cancel the message to ${p?.firstName ?? 'them'}`}
                        title="Cancel, it goes back to a draft"
                        data-testid="scheduled-cancel"
                      >
                        <X size={14} aria-hidden />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
