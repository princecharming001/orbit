/**
 * Coming up, beside Drafts: the calls of the next seven days, the warm-ups under way and the requests waiting on an
 * answer, one plain row each. A call today or tomorrow has a green dot on the photo. The title opens Chats, where the
 * week's calls have Join, Prep and what came back (plan 23 §4.4).
 */
import type { CalendarEvent, CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { openWarmUpPlan } from '../state/warmUpPlan';
import { Avatar, Card } from '../ui';
import { calendarDaysBetween } from '../ui/basics';
import { PrepLink } from './people/PrepHost';
import { useStopWarmUp } from './WarmUpCard';
import { warmUpStatusLine } from './WarmUpTimeline';

/** Today or tomorrow, by the calendar. */
export const isSoon = (startAt: string, now: Date) => calendarDaysBetween(now, new Date(startAt)) <= 1;

/** "Today, 5:00 PM", "Tomorrow, 5:00 PM", "Thu, 11:30 AM". */
export function callTime(startAt: string, now: Date): string {
  const d = new Date(startAt);
  const ahead = calendarDaysBetween(now, d);
  const day =
    ahead <= 0 ? 'Today' : ahead === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'short' });
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

const pill =
  'btn-glass !h-[34px] !px-[15px] shrink-0 inline-flex items-center text-[13px] font-medium text-ink';
const quiet = 'block w-full text-left text-[13px] leading-[18px] text-ink-3 truncate';

function Row({
  person,
  title,
  soon,
  line,
  action,
  testId,
}: {
  person?: Person;
  title: string;
  soon?: boolean;
  line: ReactNode;
  action?: ReactNode;
  testId: string;
}) {
  const name = 'block text-[15px] leading-5 font-semibold truncate';
  return (
    <li className="flex items-center gap-3 py-3" data-testid={testId}>
      {person && (
        <span className="relative shrink-0">
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={52} />
          {soon && (
            <span
              className="absolute right-0 bottom-0 size-[15px] rounded-full bg-[#22b35e] border-[2.5px] border-canvas"
              data-testid="coming-up-soon"
            >
              <span className="sr-only">Soon</span>
            </span>
          )}
        </span>
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        {person ? (
          <Link to={`/people/${person.id}`} className={name}>
            {title}
          </Link>
        ) : (
          <span className={name}>{title}</span>
        )}
        {line}
      </div>
      {action}
    </li>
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
  warming: { chat: CoffeeChat; next?: { dueAt: string } }[];
  /** messages kept for after a LinkedIn request, one per person: "Request sent" until they accept */
  requests?: OutboundMessage[];
  byId: ReadonlyMap<string, Person>;
  now: Date;
}) {
  const { stop, stopping } = useStopWarmUp(user);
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
      <ul className="mt-1.5 divide-y divide-line">
        {events
          .slice()
          .sort((a, b) => a.startAt.localeCompare(b.startAt))
          .map((e) => {
            const p = byId.get(e.attendeePersonIds[0]!);
            return (
              <Row
                key={e.id}
                person={p}
                title={p?.displayName ?? e.title ?? 'Call'}
                soon={isSoon(e.startAt, now)}
                line={<div className={quiet}>{callTime(e.startAt, now)}</div>}
                testId="upcoming-call"
                action={
                  p && (
                    <PrepLink
                      personId={p.id}
                      className={pill}
                      title={`Prep for your chat with ${p.firstName}`}
                      data-testid="coming-up-prep"
                    >
                      Prep
                    </PrepLink>
                  )
                }
              />
            );
          })}
        {warming.map(({ chat, next }) => {
          const p = byId.get(chat.personId)!;
          return (
            <Row
              key={chat.id}
              person={p}
              title={p.displayName}
              testId="upcoming-warmup"
              // the line opens the whole plan, step by step
              line={
                <button
                  type="button"
                  className={`${quiet} hover:text-ink`}
                  onClick={() => openWarmUpPlan({ chatId: chat.id })}
                  title="See the plan"
                  data-testid="upcoming-warmup-open"
                >
                  {warmUpStatusLine({ chat, person: p, now, tz: user?.timezone })}
                </button>
              }
              action={
                next && (
                  <button
                    type="button"
                    className={`${pill} disabled:cursor-progress disabled:opacity-60`}
                    onClick={() => void stop(chat, p.firstName)}
                    disabled={stopping === chat.id}
                    aria-label={`Stop warm-up for ${p.displayName}`}
                    data-testid="upcoming-warmup-stop"
                  >
                    Stop
                  </button>
                )
              }
            />
          );
        })}
        {requests.map((o) => {
          const p = byId.get(o.personId)!;
          return (
            <Row
              key={o.id}
              person={p}
              title={p.displayName}
              line={<div className={quiet}>Request sent</div>}
              testId="upcoming-request"
            />
          );
        })}
      </ul>
    </Card>
  );
}
