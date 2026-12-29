/**
 * Coming up, beside Drafts: the calls of the next seven days, the warm-ups under way and the requests waiting on an
 * answer, one raised tab each with the photo, the name and one line. The whole tab is pressed: a call opens its Prep,
 * a warm-up its plan (where Stop is), a request the person. The title opens Chats, where the week's calls have Join,
 * Prep and what came back (plan 23 §4.4).
 */
import type { CalendarEvent, CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { CalendarDays, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { openWarmUpPlan } from '../state/warmUpPlan';
import { Avatar, Card } from '../ui';
import { calendarDaysBetween } from '../ui/basics';
import { PrepLink } from './people/PrepHost';
import { warmUpStatusLine } from './WarmUpTimeline';

/** "Today, 5:00 PM", "Tomorrow, 5:00 PM", "Thursday, 11:30 AM". */
export function callTime(startAt: string, now: Date): string {
  const d = new Date(startAt);
  const ahead = calendarDaysBetween(now, d);
  const day =
    ahead <= 0 ? 'Today' : ahead === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'long' });
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

const tab =
  'flex w-full h-[72px] items-center gap-3 rounded-[18px] pl-2.5 pr-4 text-left bg-linear-to-b from-white to-[#f4f4f3] ' +
  'shadow-[inset_0_1px_0_#fff,inset_0_-6px_10px_-6px_rgb(0_0_0/0.07),0_0_0_1px_rgb(0_0_0/0.07),0_3px_10px_rgb(0_0_0/0.09)] ' +
  'transition-[box-shadow,translate] duration-150 motion-reduce:transition-none hover:-translate-y-px ' +
  'hover:shadow-[inset_0_1px_0_#fff,inset_0_-6px_10px_-6px_rgb(0_0_0/0.07),0_0_0_1px_rgb(0_0_0/0.09),0_6px_16px_rgb(0_0_0/0.12)]';

/** What a tab shows. A calendar event with nobody Orbit knows has a calendar where the photo goes. */
function Face({ person, title, line }: { person?: Person; title: string; line: string }) {
  return (
    <>
      {person ? (
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={52} />
      ) : (
        <span className="grid size-[52px] shrink-0 place-items-center rounded-full bg-[#ecebe9] text-ink-2">
          <CalendarDays size={21} strokeWidth={1.8} aria-hidden />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] leading-5 font-semibold text-ink">{title}</span>
        <span className="block truncate text-[13.5px] leading-[19px] text-ink-2">{line}</span>
      </span>
    </>
  );
}

export function ComingUp({
  user,
  events,
  warming,
  requests = [],
  byId,
  now,
}: {
  user: User | undefined;
  events: CalendarEvent[];
  warming: { chat: CoffeeChat }[];
  /** messages kept for after a LinkedIn request, one per person: "Request sent" until they accept */
  requests?: OutboundMessage[];
  byId: ReadonlyMap<string, Person>;
  now: Date;
}) {
  return (
    <Card data-testid="coming-up">
      <Link
        to="/chats"
        className="inline-flex items-center gap-1.5 text-[17px] font-semibold tracking-[-0.01em]"
        data-testid="coming-up-chats"
      >
        Coming up
        <ChevronRight size={15} strokeWidth={2.4} className="text-ink-3" aria-hidden />
      </Link>
      {!events.length && !warming.length && !requests.length && (
        <p className="mt-2 text-[13px] text-ink-3">No calls in the next 7 days.</p>
      )}
      <ul className="mt-3 space-y-3 empty:hidden">
        {events
          .slice()
          .sort((a, b) => a.startAt.localeCompare(b.startAt))
          .map((e) => {
            const p = byId.get(e.attendeePersonIds[0]!);
            const face = (
              <Face person={p} title={p?.displayName ?? e.title ?? 'Call'} line={callTime(e.startAt, now)} />
            );
            return (
              <li key={e.id} data-testid="upcoming-call">
                {p ? (
                  <PrepLink
                    personId={p.id}
                    className={tab}
                    title={`Prep for your chat with ${p.firstName}`}
                    data-testid="coming-up-prep"
                  >
                    {face}
                  </PrepLink>
                ) : (
                  <Link to="/chats" className={tab}>
                    {face}
                  </Link>
                )}
              </li>
            );
          })}
        {warming.map(({ chat }) => {
          const p = byId.get(chat.personId)!;
          return (
            <li key={chat.id} data-testid="upcoming-warmup">
              <button
                type="button"
                className={tab}
                onClick={() => openWarmUpPlan({ chatId: chat.id })}
                title="See the plan"
                data-testid="upcoming-warmup-open"
              >
                <Face
                  person={p}
                  title={p.displayName}
                  line={warmUpStatusLine({ chat, person: p, now, tz: user?.timezone })}
                />
              </button>
            </li>
          );
        })}
        {requests.map((o) => {
          const p = byId.get(o.personId)!;
          return (
            <li key={o.id} data-testid="upcoming-request">
              <Link to={`/people/${p.id}`} className={tab}>
                <Face person={p} title={p.displayName} line="Request sent" />
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
