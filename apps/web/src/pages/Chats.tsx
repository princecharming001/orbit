/**
 * Your chats (plan 23 §4.4), phone first: the week's coffee chats by day with Join and Prep, the ones agreed to with no
 * time yet, and what came back from the ones that just happened (the notes, the facts, the thank-you, or that the
 * notetaker has nothing). Opening the page asks the notetaker about chats that just ended (engine/notesCheck.ts).
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, ChevronDown, Video } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  type CalView,
  calendarOffsetKey,
  calendarViewKey,
  readView,
  WeekCalendar,
} from '../components/chats/WeekCalendar';
import { StepDrawers, useWriteHere, writeKey } from '../components/DraftDrawer';
import { PersonRow } from '../components/PersonRow';
import { useOpenNextStep } from '../components/people/NextStep';
import { PrepLink } from '../components/people/PrepHost';
import { eventsFrom, pendingSuggestions } from '../db/reads';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { connectedCallApps } from '../engine/callNotes';
import { callsBetween } from '../engine/callsWeek';
import {
  afterText,
  CHATS_AHEAD_MS,
  CHATS_BACK_MS,
  type ChatRow,
  clockOf,
  upcomingChats,
} from '../engine/chatsView';
import { useFlag } from '../engine/flags';
import { checkNotes, connectedNotetaker } from '../engine/notesCheck';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import { Button, ButtonLink, buttonLook, cx, PageHeader, SkeletonRows, StateCard, useWorking } from '../ui';

/** Everything the view reads, live, so a note landing or a time booked updates the page at once. */
export function useChatsView() {
  const { user, userId } = useSession();
  const tz = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // the minute ticks: "Waiting for Fathom's notes" turns into "no recording" two hours after the end
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  const everyone = usePeople(userId ?? undefined);
  return useLiveQuery(async () => {
    if (!userId || !everyone) return undefined;
    const t = Date.now();
    const [events, chats, notes, facts, suggestions, taker, callApps] = await Promise.all([
      eventsFrom(userId, new Date(t - CHATS_BACK_MS), new Date(t + CHATS_AHEAD_MS)).then((all) =>
        all.filter((e) => {
          const s = Date.parse(e.startAt);
          return s >= t - CHATS_BACK_MS && s <= t + CHATS_AHEAD_MS;
        }),
      ),
      db.chats.where('userId').equals(userId).toArray(),
      db.notes
        .where('userId')
        .equals(userId)
        .filter((n) => Date.parse(n.occurredAt) >= t - 3 * CHATS_BACK_MS)
        .toArray(),
      db.facts.where('userId').equals(userId).toArray(),
      pendingSuggestions(userId),
      connectedNotetaker(userId),
      connectedCallApps(userId),
    ]);
    // what each of them last wrote: only the people a row can be about, not the whole inbox with its text
    const about = new Set([...events.flatMap((e) => e.attendeePersonIds), ...chats.map((c) => c.personId)]);
    const messages = await db.messages
      .where('fromPersonId')
      .anyOf([...about])
      .filter((m) => m.userId === userId && m.direction === 'inbound')
      .toArray();
    return upcomingChats(
      {
        events,
        chats,
        people: everyone.list,
        notes,
        facts,
        suggestions,
        messages,
        notetaker: taker?.name,
        callApps,
      },
      new Date(Math.max(t, now.getTime())),
      tz,
    );
  }, [userId, tz, now, everyone]);
}

export function ChatsPage() {
  const { user } = useSession();
  const on = useFlag('chatsView');
  const view = useChatsView();
  // the calendar above counts any call with someone the student knows; the empty line never contradicts it
  const recentCalls = useLiveQuery(async () => {
    if (!user) return 0;
    const t = Date.now();
    return (await callsBetween(user.id, new Date(t - 30 * 86_400_000), new Date(t + 60 * 86_400_000))).length;
  }, [user?.id]);
  const tz = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // what the calendar above shows: the sections below say the same days, never a second copy of them (PP-20)
  const [calView] = useViewState<CalView>(calendarViewKey(user?.id ?? ''), readView);
  const [calOffset] = useViewState(calendarOffsetKey(user?.id ?? ''), 0);
  // the list already holds these calls, and another week or month is not "this week": only the chats with no time
  // yet belong to neither, so they stay
  const showDays = calView !== 'list' && calOffset === 0;
  // chats that just ended: ask the notetaker now, not only on its schedule
  const justIds = useMemo(() => view?.justHappened.map((r) => r.key).join(',') ?? '', [view]);
  useEffect(() => {
    if (user && justIds) void checkNotes(user, { eventIds: justIds.split(',') });
  }, [user?.id, justIds]);
  if (!on)
    return (
      <PageHeader
        title="Conversations"
        subtitle="Your conversations are in Drafts under Coming up for now."
      />
    );
  if (!view)
    return (
      <div className="max-w-[760px]">
        <PageHeader title="Conversations" />
        <SkeletonRows rows={6} divided />
      </div>
    );
  const empty = !view.days.length && !view.justHappened.length && !view.noTime.length && !recentCalls;
  return (
    <div className="max-w-[1040px]" data-testid="chats-page">
      <StepDrawers />
      <PageHeader title="Conversations" />
      {user && <WeekCalendar userId={user.id} />}
      {empty && (
        <StateCard
          tone="empty"
          size="page"
          icon={CalendarClock}
          title="No conversations booked yet"
          body="When someone agrees to talk, it shows here with its day and time."
          action={{ label: "Who's replied?", to: '/inbox' }}
          className="max-w-[760px]"
          testId="chats-empty"
        />
      )}
      {showDays && view.justHappened.length > 0 && (
        <Group title="Just happened" testId="chats-just-happened">
          {view.justHappened.map((r) => (
            <Row key={r.key} row={r} tz={tz} past />
          ))}
        </Group>
      )}
      {(showDays ? view.days : []).map((d) => (
        <Group key={d.key} title={d.label} testId="chats-day">
          {d.rows.map((r) => (
            <Row key={r.key} row={r} tz={tz} />
          ))}
        </Group>
      ))}
      {view.noTime.length > 0 && (
        <Group title="No time yet" testId="chats-no-time">
          {view.noTime.map((r) => (
            <Row key={r.key} row={r} tz={tz} />
          ))}
        </Group>
      )}
    </div>
  );
}

function Group({ title, testId, children }: { title: string; testId: string; children: React.ReactNode }) {
  return (
    // as wide as the calendar above, so the page keeps one right edge
    <section className="mb-6" data-testid={testId}>
      <h2 className="label-mono mb-1">{title}</h2>
      <ul className="divide-y divide-line-2">{children}</ul>
    </section>
  );
}

function Row({ row, tz, past }: { row: ChatRow; tz: string; past?: boolean }) {
  const [open, setOpen] = useState(false);
  const p = row.person;
  const timeCard = row.timeCard;
  const confirming = timeCard?.kind === 'schedule_confirm' && !!timeCard.label;
  const when = row.startAt
    ? `${clockOf(row.startAt, tz)}${row.minutes ? ` · ${row.minutes} min` : ''}`
    : confirming
      ? `${p.firstName} suggested ${timeCard!.label}`
      : 'Agreed to talk, no time set';
  const lines = [
    row.lines.goal,
    row.lines.lastSaid && `Last said: “${row.lines.lastSaid}”`,
    row.lines.fact,
  ].filter((x): x is string => !!x);
  const after = row.after;
  const line =
    past && after ? (
      <span data-testid="chats-after" data-kind={after.kind}>
        <span className="text-ink-3">{when} · </span>
        {afterText(after)}
      </span>
    ) : (
      <span data-testid="chats-when">{when}</span>
    );
  const button = 'pointer-coarse:min-h-11';
  // the thank-you Orbit drafted for this chat: it opens here, over Chats, and closes when it is sent
  const thanks = useLiveQuery(
    async () =>
      past && after?.kind === 'notes_in' && after.thankYou
        ? (await db.suggestions.where('personId').equals(p.id).toArray()).find(
            (s) => s.kind === 'thank_you' && s.status === 'pending',
          )
        : undefined,
    [p.id, past, after?.kind],
  );
  const openStep = useOpenNextStep();
  const { user } = useSession();
  const working = useWorking();
  const { write } = useWriteHere(user, working);
  const actions = past ? (
    after?.kind === 'notes_in' ? (
      after.thankYou ? (
        thanks ? (
          <Button
            size="sm"
            variant="primary"
            className={button}
            onClick={() => openStep(thanks.id)}
            data-testid="chats-thank-you"
          >
            Thank-you
          </Button>
        ) : (
          // the card belongs to the chat, not the person: Drafts shows it, with this person's cards outlined
          // (a link that looks like a button, never a button inside a link: one tab stop, one name)
          <ButtonLink
            to={`/inbox?person=${p.id}`}
            size="sm"
            variant="primary"
            className={button}
            data-testid="chats-thank-you"
          >
            Thank-you
          </ButtonLink>
        )
      ) : null
    ) : (
      <ButtonLink
        to={`/people/${p.id}?note=${row.startAt ? encodeURIComponent(row.startAt) : '1'}`}
        size="sm"
        variant={after?.kind === 'waiting' ? 'secondary' : 'primary'}
        className={button}
        data-testid="chats-add-note"
      >
        {after?.kind === 'waiting' ? 'Add a note' : 'Log this chat'}
      </ButtonLink>
    )
  ) : (
    <div className="flex items-center gap-1.5">
      {row.joinUrl && (
        <a
          href={row.joinUrl}
          target="_blank"
          rel="noreferrer"
          className={cx(buttonLook('secondary', 'sm'), button)}
          data-testid="chats-join"
        >
          <Video size={14} aria-hidden /> Join
        </a>
      )}
      {row.startAt ? (
        // the deck opens over Chats, and closing it leaves the student here
        <PrepLink
          personId={p.id}
          className={cx(buttonLook('primary', 'sm'), button)}
          data-testid="chats-prep"
        >
          Prep
        </PrepLink>
      ) : timeCard ? (
        // Drafts already holds this one's card (the time they suggested, or times to offer): it opens here, as its own
        // card, so no second draft is made for the same chat
        <Button
          size="sm"
          variant="primary"
          className={button}
          onClick={() => openStep(timeCard.id)}
          data-testid="chats-propose"
        >
          {confirming ? `Confirm ${timeCard.label}` : 'Propose times'}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="primary"
          className={button}
          onClick={() => void write(p.id, 'schedule')}
          loading={working.isBusy(writeKey(p.id, 'schedule'))}
          data-testid="chats-propose"
        >
          Propose times
        </Button>
      )}
    </div>
  );
  return (
    <PersonRow
      person={p}
      testId="chats-row"
      line={line}
      action={actions}
      extra={
        lines.length > 0 && (
          <div className="pl-12">
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className={cx(
                'mt-1 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink rounded',
                button,
              )}
              data-testid="chats-more"
            >
              <ChevronDown
                size={13}
                className={cx('transition-transform', open && 'rotate-180')}
                aria-hidden
              />
              {open ? 'Less' : past ? 'Before you talked' : 'Before you talk'}
            </button>
            {open && (
              <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-2" data-testid="chats-lines">
                {lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </div>
        )
      }
    />
  );
}
