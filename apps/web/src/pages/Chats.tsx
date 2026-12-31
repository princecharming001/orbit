/**
 * Conversations: every call in one list on the left (coming up, agreed with no time yet, earlier) and the open one on
 * the right, with when it is, its one action, what to say and what they last wrote. Where there is no room for both
 * (a phone, the chat's side panel) the list is the page and a call opens in its place. The open call is in the
 * address (`?call=`), so Back returns to the list and a reload keeps it.
 *
 * Opening the page asks the notetaker about chats that just ended (engine/notesCheck.ts).
 */
import type { Person } from '@orbit/core';
import { normalizeCompany } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, ChevronLeft, Video } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { StepDrawers, useWriteHere, writeKey } from '../components/DraftDrawer';
import { MatchCall } from '../components/MatchCall';
import { useOpenNextStep } from '../components/people/NextStep';
import { PrepLink } from '../components/people/PrepHost';
import { eventsFrom, pendingSuggestions } from '../db/reads';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { canMatch } from '../engine/callMatch';
import { connectedCallApps } from '../engine/callNotes';
import { callsList, callsWithNotes, FUNNEL_NOTE, outreachFunnel, type WeekCall } from '../engine/callsWeek';
import {
  afterText,
  CHATS_AHEAD_MS,
  CHATS_BACK_MS,
  type ChatRow,
  callWhen,
  chatBrief,
  rowWhen,
  upcomingChats,
} from '../engine/chatsView';
import { useFlag } from '../engine/flags';
import { checkNotes, connectedNotetaker } from '../engine/notesCheck';
import { buildPrep, toYou } from '../engine/prep';
import { realCalls } from '../engine/realCalls';
import { useNowDate } from '../lib/visibleClock';
import { useSession } from '../state/session';
import {
  Avatar,
  Button,
  ButtonLink,
  buttonLook,
  cx,
  PageHeader,
  SkeletonRows,
  StateCard,
  useWorking,
} from '../ui';

/** Everything the view reads, live, so a note landing or a time booked updates the page at once. */
export function useChatsView() {
  const { user, userId } = useSession();
  const tz = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // the minute ticks: "Waiting for Fathom's notes" turns into "no recording" two hours after the end
  const now = useNowDate(60_000);
  const everyone = usePeople(userId ?? undefined);
  return useLiveQuery(async () => {
    if (!userId || !everyone) return undefined;
    const t = Date.now();
    const [events, chats, notes, facts, suggestions, taker, callApps] = await Promise.all([
      eventsFrom(userId, new Date(t - CHATS_BACK_MS), new Date(t + CHATS_AHEAD_MS))
        .then((all) =>
          all.filter((e) => {
            const s = Date.parse(e.startAt);
            return s >= t - CHATS_BACK_MS && s <= t + CHATS_AHEAD_MS;
          }),
        )
        .then((all) => realCalls(userId, all)),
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

/** One call in the list: a coffee chat as the chats view knows it, or any other call with someone. */
interface Call {
  key: string;
  person?: Person;
  /** the calendar's title, for a call with nobody Orbit knows */
  title: string;
  startAt?: string;
  endAt?: string;
  joinUrl?: string;
  past: boolean;
  chat?: ChatRow['chat'];
  after?: ChatRow['after'];
  timeCard?: ChatRow['timeCard'];
  /** an older call that has notes, when the chats view does not reach back to it */
  noted?: boolean;
}

const EARLIER_PAGE = 10;
const TAP = 'pointer-coarse:min-h-11';

const fromRow = (r: ChatRow, past: boolean): Call => ({
  key: r.key,
  person: r.person,
  title: r.person.displayName,
  startAt: r.startAt,
  endAt: r.endAt,
  joinUrl: r.joinUrl,
  past,
  chat: r.chat,
  after: r.after,
  timeCard: r.timeCard,
});

/**
 * The three sections: the chats view's rows, and every other call on the calendar around them (a meeting that is not
 * a coffee chat, one past the two weeks or older than two days), each call once.
 */
function useCalls() {
  const { userId } = useSession();
  const view = useChatsView();
  const everyone = usePeople(userId ?? undefined);
  const now = useNowDate(60_000);
  const list = useLiveQuery(async () => {
    if (!userId) return undefined;
    const l = await callsList(userId, now);
    return { ...l, noted: await callsWithNotes(userId, l.past) };
  }, [userId, now]);
  return useMemo(() => {
    if (!view || !list || !everyone) return undefined;
    const rows = [...view.days.flatMap((d) => d.rows), ...view.justHappened];
    const ids = new Set(rows.map((r) => r.key));
    const slots = new Set(rows.map((r) => `${r.person.id}|${Date.parse(r.startAt!)}`));
    const rest = (calls: WeekCall[], past: boolean): Call[] =>
      calls.flatMap((c) => {
        const person = c.personId ? everyone.byId.get(c.personId) : undefined;
        if (ids.has(c.id) || slots.has(`${c.personId}|${Date.parse(c.startAt)}`) || person?.hiddenAt)
          return [];
        return [
          {
            key: c.id,
            person,
            title: person?.displayName ?? c.title,
            startAt: c.startAt,
            endAt: c.endAt,
            joinUrl: c.conferenceUrl,
            past,
            noted: past && list.noted.has(c.id),
          },
        ];
      });
    const at = (c: Call) => Date.parse(c.startAt!);
    return {
      upcoming: [
        ...view.days.flatMap((d) => d.rows).map((r) => fromRow(r, false)),
        ...rest(list.upcoming, false),
      ].sort((a, b) => at(a) - at(b)),
      noTime: view.noTime.map((r) => fromRow(r, false)),
      earlier: [...view.justHappened.map((r) => fromRow(r, true)), ...rest(list.past, true)].sort(
        (a, b) => at(b) - at(a),
      ),
      justIds: view.justHappened.map((r) => r.key).join(','),
    };
  }, [view, list, everyone]);
}

export function ChatsPage() {
  const { user } = useSession();
  const on = useFlag('chatsView');
  const calls = useCalls();
  const funnel = useLiveQuery(async () => (user ? outreachFunnel(user.id) : undefined), [user?.id]);
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState(EARLIER_PAGE);
  const detail = useRef<HTMLDivElement>(null);
  const now = useNowDate(60_000);
  const tz = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // chats that just ended: ask the notetaker now, not only on its schedule
  const justIds = calls?.justIds ?? '';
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
  if (!calls || !user)
    return (
      <div className="max-w-[372px]">
        <PageHeader title="Conversations" />
        <SkeletonRows rows={6} divided />
      </div>
    );
  const { upcoming, noTime, earlier } = calls;
  const all = [...upcoming, ...earlier, ...noTime];
  if (!all.length)
    return (
      <div data-testid="chats-page">
        <PageHeader title="Conversations" />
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
      </div>
    );
  const picked = all.find((c) => c.key === params.get('call'));
  // the next call opens by itself, else the last one that happened
  const open = picked ?? all[0]!;
  const pick = (key?: string) => {
    const next = new URLSearchParams(params);
    if (key) next.set('call', key);
    else next.delete('call');
    // beside the list the open call is a selection; in the list's place it is a page Back leaves
    const beside = !!detail.current?.offsetParent;
    setParams(next, { replace: beside || !key });
    if (!beside) window.scrollTo(0, 0);
  };
  const section = (title: string, testId: string, list: Call[], none?: string) =>
    (list.length > 0 || none) && (
      <section className="mt-5" data-testid={testId}>
        <h2 className="px-2.5 pb-1.5 text-[12.5px] text-ink-3">{title}</h2>
        {list.length === 0 && <p className="px-2.5 py-1.5 text-[14px] text-ink-3">{none}</p>}
        <ul>
          {list.map((c) => (
            <CallRow
              key={c.key}
              call={c}
              now={now}
              tz={tz}
              open={c.key === open.key}
              picked={c.key === picked?.key}
              onOpen={() => pick(c.key)}
            />
          ))}
        </ul>
      </section>
    );
  return (
    <div
      className="@3xl:grid @3xl:grid-cols-[minmax(280px,372px)_minmax(0,1fr)] @3xl:min-h-[calc(100dvh-4.5rem)]"
      data-testid="chats-page"
    >
      <StepDrawers />
      <div
        className={cx(
          '-mx-2.5 @3xl:mr-0 @3xl:border-r @3xl:border-line-2 @3xl:pr-3.5',
          picked && 'hidden @3xl:block',
        )}
        data-testid="chats-list"
      >
        <h1 className="px-2.5 text-[26px] font-semibold leading-tight tracking-[-0.02em]">Conversations</h1>
        {funnel && funnel.wrote > 0 && (
          <dl className="flex gap-8 px-2.5 pt-4" title={FUNNEL_NOTE} data-testid="chats-funnel">
            {(
              [
                ['Written to', funnel.wrote],
                ['Replied', funnel.replied],
                ['Booked', funnel.booked],
              ] as const
            ).map(([label, n]) => (
              <div key={label} className="flex flex-col-reverse">
                <dt className="text-[12.5px] text-ink-3">{label}</dt>
                <dd className="text-[20px] font-semibold leading-7 tracking-[-0.02em] tabular">{n}</dd>
              </div>
            ))}
          </dl>
        )}
        {section('Coming up', 'chats-upcoming', upcoming, 'Nothing booked yet')}
        {section('No time yet', 'chats-no-time', noTime)}
        {section('Earlier', 'chats-earlier', earlier.slice(0, shown))}
        {earlier.length > shown && (
          <button
            type="button"
            className={cx(
              'mt-1 h-8 rounded-[6px] px-2.5 text-[13px] text-ink-3 hover:bg-canvas-2 hover:text-ink',
              TAP,
            )}
            onClick={() => setShown((n) => n + EARLIER_PAGE)}
            data-testid="chats-more-earlier"
          >
            Show more
          </button>
        )}
      </div>
      <div ref={detail} className={cx('min-w-0', !picked && 'hidden @3xl:block')}>
        <button
          type="button"
          className={cx(
            '-ml-1.5 mb-4 inline-flex h-8 items-center gap-1 rounded-[6px] pr-2.5 text-[14px] text-ink-2 hover:text-ink @3xl:hidden',
            TAP,
          )}
          onClick={() => pick()}
          data-testid="chats-back"
        >
          <ChevronLeft size={18} aria-hidden /> Conversations
        </button>
        <CallDetail key={open.key} call={open} now={now} tz={tz} />
      </div>
    </div>
  );
}

const roleOf = (p: Person) => [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(', ');

function CallRow({
  call,
  now,
  tz,
  open,
  picked,
  onOpen,
}: {
  call: Call;
  now: Date;
  tz: string;
  /** shown on the right, when there is a right */
  open: boolean;
  picked: boolean;
  onOpen: () => void;
}) {
  const p = call.person;
  const when = call.startAt ? rowWhen(call.startAt, now, tz) : undefined;
  return (
    <li
      className={cx(
        'relative flex items-center gap-3 rounded-[14px] px-2.5 py-2 transition-colors hover:bg-canvas-2',
        open && '@3xl:bg-canvas-2',
      )}
      data-testid="chats-row"
      data-person-id={p?.id}
      data-open={open || undefined}
    >
      <span className={cx(call.past && 'opacity-75')}>
        <Avatar name={call.title} src={p?.photoUrl} id={p?.id} size={38} />
      </span>
      {/* the button's own area is the whole row; the time button sits above it */}
      <button
        type="button"
        className="min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-[14px] focus-visible:after:ring-2 focus-visible:after:ring-ink/25"
        aria-current={picked || open ? 'true' : undefined}
        onClick={onOpen}
        data-testid="chats-row-open"
      >
        <span className={cx('block truncate text-[14.5px] font-medium', call.past && 'text-ink-2')}>
          {call.title}
        </span>
        {p && roleOf(p) && <span className="block truncate text-[13px] text-ink-3">{roleOf(p)}</span>}
      </button>
      {when ? (
        <span className="shrink-0 text-right text-[13px] leading-[18px] text-ink-3 tabular">
          {when.day && <span className="block text-ink-2">{when.day}</span>}
          <span className="block">{when.clock}</span>
        </span>
      ) : (
        p && <TimeButton call={call} person={p} small />
      )}
    </li>
  );
}

/** For a chat with no time: confirm the one they suggested, or propose some. Opens the card Drafts already holds. */
function TimeButton({ call, person, small }: { call: Call; person: Person; small?: boolean }) {
  const { user } = useSession();
  const openStep = useOpenNextStep();
  const working = useWorking();
  const { write } = useWriteHere(user, working);
  const card = call.timeCard;
  const confirming = card?.kind === 'schedule_confirm' && !!card.label;
  return (
    <Button
      size="sm"
      variant={small ? 'subtle' : 'dark'}
      className={cx('relative rounded-full', small ? 'bg-line-2' : TAP)}
      onClick={() => (card ? openStep(card.id) : void write(person.id, 'schedule'))}
      loading={!card && working.isBusy(writeKey(person.id, 'schedule'))}
      aria-label={
        small ? `${confirming ? 'Confirm a time' : 'Propose times'} with ${person.firstName}` : undefined
      }
      data-testid={small ? 'chats-row-propose' : 'chats-propose'}
    >
      {confirming ? (small ? 'Confirm' : 'Confirm time') : small ? 'Propose' : 'Propose times'}
    </Button>
  );
}

function CallDetail({ call, now, tz }: { call: Call; now: Date; tz: string }) {
  const { user } = useSession();
  const p = call.person;
  const about = useLiveQuery(async () => {
    if (!p) return undefined;
    const [facts, messages, chats, notes, jobs, tiesA, tiesB, targets] = await Promise.all([
      db.facts.where('personId').equals(p.id).toArray(),
      db.messages.where('fromPersonId').equals(p.id).toArray(),
      db.chats.where('personId').equals(p.id).toArray(),
      call.past ? db.notes.where('personIds').equals(p.id).toArray() : [],
      db.affiliations.where('personId').equals(p.id).toArray(),
      db.edges.where('personAId').equals(p.id).toArray(),
      db.edges.where('personBId').equals(p.id).toArray(),
      db.targetCompanies.where('userId').equals(p.userId).toArray(),
    ]);
    // who introduced them to the student: the introducer on the tie, never when they are the one who introduced
    const by = [...tiesA, ...tiesB]
      .filter((e) => e.type === 'introduced_by')
      .map((e) => e.evidence.introducerId)
      .find((id): id is string => typeof id === 'string' && id !== p.id);
    const introducer = by ? await db.people.get(by) : undefined;
    const org = normalizeCompany(p.currentOrganizationRaw ?? '');
    const last = jobs
      .filter((a) => a.kind === 'employment' && !a.isCurrent && normalizeCompany(a.nameRaw) !== org)
      .sort((a, b) => (b.endDate ?? b.startDate ?? '').localeCompare(a.endDate ?? a.startDate ?? ''))[0];
    return {
      facts,
      messages,
      chats,
      notes,
      introducedBy: introducer?.displayName,
      before: last && (last.title ? `${last.title} at ${last.nameRaw}` : last.nameRaw),
      target:
        !!org &&
        targets.some(
          (t) =>
            t.status !== 'closed' &&
            (t.organizationId
              ? t.organizationId === p.currentOrganizationId
              : normalizeCompany(t.nameRaw) === org),
        ),
    };
  }, [p?.id, call.past]);
  const brief = useMemo(() => {
    if (!p || !about || !user) return undefined;
    const start = Date.parse(call.startAt ?? '');
    return chatBrief({
      person: p,
      chat: call.chat ?? about.chats.find((c) => !c.archivedAt),
      facts: about.facts,
      messages: about.messages,
      noteIds: new Set(
        about.notes
          .filter(
            (n) =>
              n.matchStatus !== 'rejected' &&
              (n.calendarEventId === call.key || Math.abs(Date.parse(n.occurredAt) - start) <= 3 * 3_600_000),
          )
          .map((n) => n.id),
      ),
      past: call.past,
      school: user.school,
      introducedBy: about.introducedBy,
      before: about.before,
      target: about.target,
      ask: call.past
        ? undefined
        : buildPrep({
            user,
            person: p,
            facts: about.facts,
            chats: about.chats,
            resumeFacets: [],
            now: new Date(),
          }).questions[0],
      say: toYou,
    });
  }, [p, about, user, call]);
  const card = call.timeCard;
  const when = call.startAt
    ? callWhen({ startAt: call.startAt, endAt: call.endAt }, now, tz)
    : card?.kind === 'schedule_confirm' && card.label
      ? { title: card.label, sub: `${p?.firstName ?? 'They'} suggested this time` }
      : { title: 'No time yet', sub: `${p?.firstName ?? 'They'} agreed to talk` };
  const name = 'text-[22px] font-semibold leading-7 tracking-[-0.015em]';
  return (
    <article
      className="max-w-[560px] @3xl:sticky @3xl:top-9 @3xl:mx-auto @3xl:px-8 @3xl:pt-9 @5xl:px-0"
      data-testid="chats-detail"
      data-person-id={p?.id}
    >
      <header className="flex items-start gap-4">
        <Avatar name={call.title} src={p?.photoUrl} id={p?.id} size={64} />
        {/* as tall as the photo, so the match box opens downwards and nothing beside it moves */}
        <div className="flex min-h-16 min-w-0 flex-1 flex-col items-start justify-center">
          {p ? (
            <Link to={`/people/${p.id}`} className={cx(name, 'hover:underline')} data-testid="chats-name">
              {p.displayName}
            </Link>
          ) : (
            <h2 className={name}>{call.title}</h2>
          )}
          {p && roleOf(p) && <p className="mt-0.5 text-[14.5px] text-ink-3">{roleOf(p)}</p>}
          {canMatch(p) && <MatchCall eventId={call.key} person={p} className="mt-0.5" />}
        </div>
      </header>
      <div className="mt-7 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-[18px] bg-canvas-2 px-[18px] py-4">
        <div className="min-w-0">
          <p className="text-[15.5px] font-medium" data-testid="chats-when">
            {when.title}
          </p>
          <p className="text-[13.5px] text-ink-3" data-testid="chats-when-sub">
            {when.sub}
          </p>
          {call.past && (call.after || call.noted) && (
            <p
              className="mt-0.5 text-[13.5px] text-ink-3"
              data-testid="chats-after"
              data-kind={call.after?.kind ?? 'notes_in'}
            >
              {call.after ? afterText(call.after) : 'Notes in'}
            </p>
          )}
        </div>
        <Actions call={call} />
      </div>
      {brief && brief.lines.length > 0 && (
        <Part
          title={
            !call.past
              ? 'Before you talk'
              : brief.kind === 'learned'
                ? 'What you learned'
                : 'What you knew going in'
          }
        >
          <ul className="divide-y divide-line-2" data-testid="chats-lines">
            {brief.lines.map((l) => (
              <li key={l} className="py-2.5 text-[14.5px] leading-[21px] first:pt-0">
                {l}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {brief?.lastSaid && p && (
        <Part title="Last message">
          <div className="flex items-end gap-2.5" data-testid="chats-last">
            <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={26} />
            <p className="min-w-0 rounded-[16px] bg-canvas-2 px-3.5 py-2.5 text-[14.5px] leading-[21px] [overflow-wrap:anywhere]">
              {brief.lastSaid}
            </p>
          </div>
        </Part>
      )}
      {(!p || (brief && !brief.lines.length && !brief.lastSaid)) && (
        <p className="mt-7 text-[14.5px] text-ink-3" data-testid="chats-thin">
          {!p
            ? 'Orbit does not know who this call is with yet.'
            : call.past
              ? 'No notes on this one yet.'
              : `Orbit has nothing on ${p.firstName} yet.`}
        </p>
      )}
    </article>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7">
      <h3 className="mb-2.5 text-[13px] text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

/** The call's own buttons: Join and Prep ahead of it, a time when it has none, the thank-you or a note after it. */
function Actions({ call }: { call: Call }) {
  const p = call.person;
  const { after } = call;
  const thankYou = call.past && after?.kind === 'notes_in' && after.thankYou;
  const openStep = useOpenNextStep();
  const navigate = useNavigate();
  // The thank-you Orbit drafted for this chat opens here, over the page, and closes when it is sent. Its card is looked
  // up on the press, so the button does the same thing however soon after the page opens it is pressed.
  const openThanks = async () => {
    const card = (await db.suggestions.where('personId').equals(p!.id).toArray()).find(
      (s) => s.kind === 'thank_you' && s.status === 'pending',
    );
    if (card) openStep(card.id);
    // the card belongs to the chat, not the person: Drafts shows it, with this person's cards outlined
    else navigate(`/inbox?person=${p!.id}`);
  };
  const pill = cx('rounded-full', TAP);
  if (call.past) {
    if (!p) return null;
    if (thankYou)
      return (
        <Button
          size="sm"
          variant="dark"
          className={pill}
          onClick={() => void openThanks()}
          data-testid="chats-thank-you"
        >
          Thank-you
        </Button>
      );
    if (after?.kind === 'notes_in' || call.noted) return null;
    return (
      <ButtonLink
        to={`/people/${p.id}?note=${call.startAt ? encodeURIComponent(call.startAt) : '1'}`}
        size="sm"
        className={pill}
        data-testid="chats-add-note"
      >
        Add a note
      </ButtonLink>
    );
  }
  if (!call.startAt) return p ? <TimeButton call={call} person={p} /> : null;
  return (
    <div className="flex items-center gap-2">
      {call.joinUrl && (
        <a
          href={call.joinUrl}
          target="_blank"
          rel="noreferrer"
          className={cx(buttonLook('secondary', 'sm'), pill)}
          data-testid="chats-join"
        >
          <Video size={14} aria-hidden /> Join
        </a>
      )}
      {p && (
        // the deck opens over the page, and closing it leaves the student here
        <PrepLink personId={p.id} className={cx(buttonLook('dark', 'sm'), pill)} data-testid="chats-prep">
          Prep
        </PrepLink>
      )}
    </div>
  );
}
