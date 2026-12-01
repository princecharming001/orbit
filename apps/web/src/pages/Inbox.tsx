import type { CalendarEvent, CoffeeChat, OutboundMessage, Person, Suggestion, User } from '@orbit/core';
import { draftKindLabel, MESSAGE_KIND_LABELS, warmUpProgress } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlarmClock, PenLine, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { TomorrowBatch } from '../components/autopilot/TomorrowBatch';
import { useAutopilotStatus } from '../components/autopilot/useAutopilotStatus';
import { DraftEditor, OutboxStatus } from '../components/DraftEditor';
import { MessageRow, useOpenRows } from '../components/DraftMessage';
import { DraftsSplit } from '../components/DraftsSplit';
import { PrepLink } from '../components/people/PrepHost';
import { Queue } from '../components/Queue';
import { RepliesChecked } from '../components/RepliesChecked';
import { SentForYou } from '../components/SentForYou';
import { KIND_LABEL, SuggestionCard } from '../components/SuggestionCard';
import { useStopWarmUp } from '../components/WarmUpCard';
import { openWeekReview } from '../components/WeekReview';
import { db } from '../db/schema';
import { ensureDrafts, generateBrief, isMessageSuggestion, revalidatePending } from '../engine/brief';
import { unsnoozeSuggestion } from '../engine/drafts';
import { moveChat } from '../engine/move';
import { wentQuiet } from '../engine/pipeline';
import { isScheduled } from '../engine/queue';
import { lastTouch } from '../engine/search';
import { draftLists, notYetWritten, startedDrafts, todayCards } from '../engine/today';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import { openWarmUpPlan } from '../state/warmUpPlan';
import {
  Avatar,
  Button,
  Card,
  Chip,
  cx,
  EmptyState,
  PageHeader,
  relDate,
  Skeleton,
  SkeletonCards,
  SkeletonRows,
  StateCard,
  Tabs,
  useToast,
  useWorking,
  Working,
} from '../ui';
import { RowMenu } from '../ui/RowMenu';

const IN_FLIGHT: OutboundMessage['status'][] = ['queued', 'sending', 'handed_off', 'failed'];

const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google',
  linkedin_csv: 'LinkedIn import',
  granola: 'Granola',
  fathom: 'Fathom',
  fireflies: 'Fireflies',
  wispr: 'Wispr Flow',
  imessage: 'iMessage',
  calcom: 'Cal.com',
  wispr_export: 'Wispr Flow',
  tracker_import: 'Tracker import',
  demo: 'Demo data',
};

/**
 * Drafts: every message Orbit wrote for the student and the other cards that need them today (prep, warm-up steps,
 * questions to answer), what was opened in the mail app and not marked sent, who is waiting on a reply, and what is
 * coming up. A link to one card (`?card=`) or to a person's newest card (`?person=`) opens it here and outlines it.
 */
export function InboxPage() {
  const { user, userId } = useSession();
  // the tab, the open draft and what was unfolded are kept while the student is away (state/viewState)
  const [tab, setTab] = useViewState<'pending' | 'scheduled' | 'snoozed' | 'outbox' | 'sent' | undefined>(
    `drafts:tab:${userId ?? ''}`,
    undefined,
  );
  const [showLater, setShowLater] = useViewState(`drafts:later:${userId ?? ''}`, false);
  const [showMore, setShowMore] = useViewState(`drafts:more:${userId ?? ''}`, false);
  // Refresh and "They replied" each wait on Claude: the button spins, a working toast says so, a failure says so
  const refreshing = useWorking();
  const replying = useWorking();
  const [picked, setPicked] = useViewState<string | undefined>(`drafts:open:${userId ?? ''}`, undefined);
  // wide enough for a list and an open draft side by side (measured on the page, so the chat's side panel counts)
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const split = width >= 1100;
  const sideBySide = split ? width >= 1300 : width >= 896;
  const [params] = useSearchParams();
  // plan 29 §B1: tomorrow's batch, the replies that need the student, and what went out on its own
  const autopilot = useAutopilotStatus(user);
  // the week's review, from Sunday evening until the next one (and the notification's link opens it)
  const lastReview = useLiveQuery(
    async () =>
      userId
        ? (
            await db.briefs
              .where('userId')
              .equals(userId)
              .filter((b) => b.kind === 'recap' && Date.now() - Date.parse(b.generatedAt) < 8 * 86_400_000)
              .toArray()
          ).length > 0
        : false,
    [userId],
  );
  useEffect(() => {
    if (params.get('review') === '1') openWeekReview();
  }, [params]);
  // a link that points at one card (a warm-up just started, a board's next step): show it and outline it
  const focusCard = params.get('card') ?? undefined;
  const focusPerson = params.get('person') ?? undefined;
  const toast = useToast();
  const nav = useNavigate();
  const now = new Date();
  // before showing the cards, retire anything that stopped being true since they were made
  useEffect(() => {
    if (userId) revalidatePending(userId).catch(() => undefined);
  }, [userId]);
  const briefs = useLiveQuery(
    () => (userId ? db.briefs.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const suggestionsQ = useLiveQuery(
    () => (userId ? db.suggestions.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const suggestions = suggestionsQ ?? [];
  const outboundQ = useLiveQuery(
    () =>
      userId
        ? db.outbound
            .where('userId')
            .equals(userId)
            .filter(
              (o) =>
                o.status === 'sent' ||
                o.status === 'draft' ||
                IN_FLIGHT.includes(o.status) ||
                // an account's email the server holds for its time (plan 38 §C)
                (o.status === 'approved' && !!o.sendAt),
            )
            .toArray()
        : [],
    [userId],
  );
  const outbound = outboundQ ?? [];
  const peopleQ = useLiveQuery(
    () => (userId ? db.people.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const people = peopleQ ?? [];
  const chatsQ = useLiveQuery(
    () => (userId ? db.chats.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const chats = chatsQ ?? [];
  const events =
    useLiveQuery(
      () =>
        userId
          ? db.events
              .where('userId')
              .equals(userId)
              .filter(
                (e) =>
                  e.status !== 'cancelled' &&
                  new Date(e.startAt) > new Date(Date.now() - 3_600_000) &&
                  new Date(e.startAt).getTime() - Date.now() < 7 * 86_400_000 &&
                  e.attendeePersonIds.length > 0,
              )
              .toArray()
              // the same chat on two calendars (or with two Meet links) is one chat: once per person and start time
              .then((rows) => {
                const seen = new Set<string>();
                return rows.filter((e) => {
                  const slot = `${[...e.attendeePersonIds].sort().join(',')}@${new Date(e.startAt).getTime()}`;
                  if (seen.has(slot)) return false;
                  seen.add(slot);
                  return true;
                });
              })
          : [],
      [userId],
    ) ?? [];
  const integrations = useLiveQuery(
    () => (userId ? db.integrations.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  // A draft already opened in the mail app or LinkedIn is under "Opened, not marked sent", not under To send as well.
  const latest = (briefs ?? []).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0];
  const { forToday, later } = draftLists(suggestions, outbound, latest, now);
  const pending = [...forToday, ...later];
  const started = startedDrafts(outbound).filter((o) => !byId.get(o.personId)?.hiddenAt);
  // the cards that are not a message to send (prep, a warm-up step, a question to answer), the brief's first
  const live = suggestions.filter(
    (s) =>
      s.status === 'pending' ||
      (s.status === 'snoozed' && !!s.snoozedUntil && new Date(s.snoozedUntil) <= now),
  );
  const { cards, more } = todayCards(live, latest, now);
  // Needs you and the breaker have their own section above (plan 29 §B1)
  const own = (s: Suggestion) => s.kind === 'needs_you' || s.kind === 'breaker';
  // the batch itself is on this page, so the card that points at it would only say it twice
  const elsewhere = (s: { kind: string }) => s.kind !== 'batch_ready';
  const otherCards = cards.filter((s) => !isMessageSuggestion(s.kind) && !own(s) && elsewhere(s));
  const otherMore = more.filter((s) => !isMessageSuggestion(s.kind) && !own(s) && elsewhere(s));
  // someone added by hand and not written to yet: the next step is to write to them
  // the ones put away from the card (its menu: Not now, Hide this card) stay away
  const skipped = useLiveQuery(async () => {
    const row = userId ? await db.kv.get(TO_WRITE_SKIP(userId)) : undefined;
    return new Set((row?.value as string[] | undefined) ?? []);
  }, [userId]);
  const toWrite = notYetWritten(people, chats, outbound, suggestions, now)
    .filter((p) => !skipped?.has(p.id))
    .slice(0, 3);
  const undrafted = pending
    .filter((s) => !s.outboundMessageId)
    .map((s) => s.id)
    .join(',');
  // cards kept for later have no draft yet: write them now, so every card here has something to approve
  useEffect(() => {
    if (user && undrafted) ensureDrafts(user, undrafted.split(',')).catch(() => undefined);
  }, [user, undrafted]);
  // a card id wins; for a person, the newest of their cards (the warm-up step just started, the reply just drafted)
  const focused =
    live.find((s) => s.id === focusCard) ??
    (focusPerson
      ? live
          .filter((s) => s.personId === focusPerson)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      : undefined);
  // the card a link points at may be one kept for later: open that list so it is on screen
  const focusLater = !!focused && later.some((s) => s.id === focused.id);
  const focusMore = !!focused && otherMore.some((s) => s.id === focused.id);
  useEffect(() => {
    if (focusLater) setShowLater(true);
    if (focusMore) setShowMore(true);
  }, [focused?.id, focusLater, focusMore]);
  const snoozed = suggestions
    .filter((s) => s.status === 'snoozed')
    .sort((a, b) => (a.snoozedUntil ?? '').localeCompare(b.snoozedUntil ?? ''));
  const sent = outbound
    .filter((o) => o.status === 'sent')
    .sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''));
  // autopilot's sends wait under Scheduled with their times, not with the ones opened in the mail app
  const scheduled = outbound.filter((o) => isScheduled(o)).sort((a, b) => a.sendAt!.localeCompare(b.sendAt!));
  const outbox = outbound
    .filter((o) => IN_FLIGHT.includes(o.status) && !(o.autopilot && o.status === 'queued'))
    .sort((a, b) => (b.queuedAt ?? b.createdAt).localeCompare(a.queuedAt ?? a.createdAt));
  // a message opened in the mail app or LinkedIn stays with the other drafts, still sendable, until "I sent it"
  const handedOff = outbox.filter((o) => o.status === 'handed_off' && !byId.get(o.personId)?.hiddenAt);
  const notSent = outbox.filter((o) => o.status !== 'handed_off');
  // the messages under To send that belong to no card: what waits for "I sent it" first, then what the student started.
  // Each is in exactly one of the two (a draft is not handed off), and neither has a card listed with it.
  const messages = [...handedOff, ...started];
  const { isOpen: isRowOpen, setOpen: setRowOpen } = useOpenRows(messages);
  // chats waiting on the other person for a week or more; a card here already covers its own chat
  const covered = new Set([...cards, ...more].map((x) => x.chatId).filter(Boolean));
  const quiet = chats
    .filter(
      (c) =>
        wentQuiet(c, now) && !covered.has(c.id) && byId.get(c.personId) && !byId.get(c.personId)!.hiddenAt,
    )
    .sort((a, b) => (a.lastOutboundAt ?? '').localeCompare(b.lastOutboundAt ?? ''));
  // warm-ups under way, so the page still says who is in progress and when the next step comes
  const warming = chats
    .filter(
      (c) => c.stage === 'warming' && c.warmUp && byId.get(c.personId) && !byId.get(c.personId)!.hiddenAt,
    )
    .map((c) => ({
      chat: c,
      // once the warm-up days are over the next thing is the first message, whatever steps are left
      next:
        user && warmUpProgress(c.warmUp!, now, user.timezone).ready
          ? undefined
          : c.warmUp!.actions.find((a) => !a.doneAt && !a.skippedAt),
    }));
  // without Google, Orbit cannot see replies: the student tells it, so the words say so
  const googleOn = (integrations ?? []).some((i) => i.provider === 'google' && i.status === 'active');
  const problems = (integrations ?? []).filter((i) => i.status === 'needs_reauth' || i.status === 'error');
  const visiblePeople = people.filter((p) => p.isHuman && !p.hiddenAt).length;
  // a message opened in the mail app or LinkedIn and not marked as sent comes first: it is waiting on the student.
  // A link to one card opens the cards instead.
  const shown =
    tab ??
    (params.get('tab') === 'scheduled'
      ? 'scheduled'
      : focusCard || focusPerson
        ? 'pending'
        : notSent.some((o) => o.status === 'failed')
          ? 'outbox'
          : 'pending');
  // an empty tab is noise: only To send, tabs with something in them, and the open one show
  const tabItems = [
    { value: 'pending' as const, label: 'To send', count: forToday.length + messages.length },
    { value: 'scheduled' as const, label: 'Scheduled', count: scheduled.length },
    { value: 'outbox' as const, label: 'Not sent', count: notSent.length },
    { value: 'snoozed' as const, label: 'Snoozed', count: snoozed.length },
    { value: 'sent' as const, label: 'Sent', count: sent.length },
  ].filter((t) => t.value === 'pending' || t.value === shown || t.count !== 0);
  // today's cards again, from the latest email, calendar and notes ("Check now" runs it after reading for replies)
  const rebuild = async () => {
    if (!user) return;
    await refreshing.run('refresh', 'Reading your latest email, calendar and notes…', async () => {
      await generateBrief(user, 'daily');
      toast.push({ text: 'Updated from your latest email, calendar and notes.' });
    });
  };
  const nothingToSend = !pending.length && !messages.length && !toWrite.length && !otherCards.length;
  // still reading: the page shows its shape (tabs and cards), never "No drafts right now"
  if (suggestionsQ === undefined || outboundQ === undefined || peopleQ === undefined || chatsQ === undefined)
    return (
      <div ref={rootRef}>
        <PageHeader title="Drafts" />
        <div
          className={cx(
            'grid gap-6 items-start',
            sideBySide && (split ? 'grid-cols-[minmax(0,1fr)_280px]' : 'grid-cols-[minmax(0,1fr)_300px]'),
          )}
        >
          <div className="min-w-0">
            <div className="flex gap-5 border-b border-line pb-2.5 mb-4" aria-hidden>
              {[56, 64, 48].map((w) => (
                <Skeleton key={w} className="h-3" style={{ width: w }} />
              ))}
            </div>
            <SkeletonCards count={3} testId="drafts-loading" />
          </div>
          {sideBySide && (
            <Card>
              <div className="font-medium mb-3">Coming up</div>
              <SkeletonRows rows={2} avatar={28} />
            </Card>
          )}
        </div>
      </div>
    );
  return (
    <div ref={rootRef}>
      <PageHeader
        title="Drafts"
        // one quiet line: when Orbit last looked, a way to look again (which also rebuilds today's cards from what it
        // read), and last week's review a tap away until the next one (plan 23 §4.8). No buttons beside the title.
        subtitle={
          <RepliesChecked
            onChecked={visiblePeople > 0 ? rebuild : undefined}
            more={
              lastReview ? (
                <button
                  type="button"
                  onClick={openWeekReview}
                  className="underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded"
                  data-testid="drafts-last-review"
                >
                  Last week's review
                </button>
              ) : undefined
            }
          />
        }
      />
      {problems.length > 0 && (
        <Card className="mb-4 border-warn/40 bg-warn-soft">
          {problems.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 text-[13.5px]">
              <span>
                <strong className="font-medium">{PROVIDER_LABELS[p.provider] ?? 'An integration'}</strong>{' '}
                needs attention{p.lastError ? `: ${p.lastError}` : ''}.
              </span>
              <Link to="/settings/integrations" className="text-accent font-medium">
                Fix
              </Link>
            </div>
          ))}
        </Card>
      )}
      <div
        className={cx(
          'grid gap-6 items-start',
          sideBySide && (split ? 'grid-cols-[minmax(0,1fr)_280px]' : 'grid-cols-[minmax(0,1fr)_300px]'),
        )}
      >
        <div className="min-w-0">
          {/* side by side, the list heads its first group "To send" with the same count: a lone To send tab over it
              says it twice, so it shows once there is a second tab to choose */}
          {(!split || tabItems.length > 1) && <Tabs value={shown} onChange={setTab} items={tabItems} />}
          {shown === 'pending' && <TomorrowBatch view={autopilot} />}
          {shown === 'pending' && toWrite.length > 0 && userId && (
            <ToWrite people={toWrite} userId={userId} />
          )}
          {shown === 'pending' &&
            split &&
            (pending.length > 0 || messages.length > 0 || otherCards.length + otherMore.length > 0) && (
              <DraftsSplit
                groups={[
                  { label: 'To send', items: forToday, messages },
                  { label: 'Can wait', items: later },
                  { label: 'Also worth doing', items: [...otherCards, ...otherMore] },
                ]}
                selectedId={picked ?? focused?.id}
                onSelect={setPicked}
                byId={byId}
              />
            )}
          {shown === 'pending' && !split && (pending.length > 0 || messages.length > 0) && (
            <div className="stagger space-y-3" data-testid="drafts-to-send">
              {/* what the student started and what waits for "I sent it" are drafts to send like the cards: compact
                  rows at the top of the same list, each opening in place */}
              {messages.length > 0 && (
                <ul
                  className="rounded-[var(--radius-card)] border border-line bg-canvas divide-y divide-line-2 overflow-hidden"
                  data-testid="drafts-messages"
                >
                  {messages.map((o) => (
                    <MessageRow
                      key={o.id}
                      o={o}
                      person={byId.get(o.personId)}
                      open={isRowOpen(o)}
                      onOpenChange={(open) => setRowOpen(o, open)}
                    />
                  ))}
                </ul>
              )}
              {forToday.length === 0 && messages.length === 0 && (
                <StateCard
                  tone="empty"
                  size="inline"
                  icon={Send}
                  title="Nothing to send today"
                  body="The drafts below can wait."
                  testId="drafts-today-empty"
                />
              )}
              {forToday.map((s) => (
                <SuggestionCard key={s.id} s={s} compact highlight={s.id === focused?.id} />
              ))}
              {later.length > 0 &&
                (showLater ? (
                  <>
                    <div className="flex items-center gap-3 pt-2">
                      <span className="text-[12px] uppercase tracking-wide text-ink-3">Can wait</span>
                      <button
                        className="text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink"
                        onClick={() => setShowLater(false)}
                      >
                        Hide them
                      </button>
                    </div>
                    {later.map((s) => (
                      <SuggestionCard key={s.id} s={s} compact highlight={s.id === focused?.id} />
                    ))}
                  </>
                ) : (
                  <Button onClick={() => setShowLater(true)} data-testid="drafts-later">
                    Show {later.length} that can wait
                  </Button>
                ))}
            </div>
          )}
          {shown === 'pending' && !split && (otherCards.length > 0 || otherMore.length > 0) && (
            <div className="space-y-3 mt-6" data-testid="drafts-other">
              <div className="text-[12px] uppercase tracking-wide text-ink-3">Also worth doing</div>
              {otherCards.map((s) => (
                <SuggestionCard key={s.id} s={s} highlight={s.id === focused?.id} />
              ))}
              {otherMore.length > 0 &&
                (showMore ? (
                  <>
                    <div className="flex items-center gap-3 pt-2">
                      <span className="text-[12px] uppercase tracking-wide text-ink-3">Can wait</span>
                      <button
                        className="text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink"
                        onClick={() => setShowMore(false)}
                        data-testid="drafts-fewer"
                      >
                        Show fewer
                      </button>
                    </div>
                    {otherMore.map((s) => (
                      <SuggestionCard key={s.id} s={s} highlight={s.id === focused?.id} />
                    ))}
                  </>
                ) : (
                  <Button onClick={() => setShowMore(true)} data-testid="drafts-more">
                    Show {otherMore.length} more that can wait
                  </Button>
                ))}
            </div>
          )}
          {shown === 'pending' && nothingToSend && (
            <EmptyState
              icon={PenLine}
              title="No drafts right now"
              body="When a follow-up or a thank-you is due, Orbit drafts the message and it waits here for you. A message you start on someone's page waits here too until you send it."
            />
          )}
          {shown === 'snoozed' &&
            (snoozed.length ? (
              <ul className="divide-y divide-line border border-line rounded-[var(--radius-card)]">
                {snoozed.map((s) => {
                  const p = s.personId ? byId.get(s.personId) : undefined;
                  return (
                    <li key={s.id} className="p-3 flex items-center gap-3">
                      <Chip tone={KIND_LABEL[s.kind].tone}>{KIND_LABEL[s.kind].label}</Chip>
                      <span className="text-[13.5px] flex-1 truncate">
                        {p ? (
                          <Link to={`/people/${p.id}`} className="font-medium">
                            {p.displayName}
                          </Link>
                        ) : null}{' '}
                        <span className="text-ink-3">{s.reasonText}</span>
                      </span>
                      <span className="text-[12px] text-ink-3">back {relDate(s.snoozedUntil)}</span>
                      <button className="text-[12px] text-accent" onClick={() => unsnoozeSuggestion(s.id)}>
                        Unsnooze
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={AlarmClock} title="Nothing snoozed" />
            ))}
          {shown === 'outbox' &&
            (notSent.length ? (
              <div className="space-y-3">
                {notSent.map((o) => (
                  <OutboxItem key={o.id} o={o} person={byId.get(o.personId)} />
                ))}
              </div>
            ) : (
              <EmptyState icon={Send} title="Nothing waiting" />
            ))}
          {shown === 'scheduled' && user && <Queue user={user} rows={scheduled} byId={byId} />}
          {shown === 'sent' &&
            (sent.length ? (
              <ul className="divide-y divide-line border border-line rounded-[var(--radius-card)]">
                {sent.map((o) => {
                  const p = byId.get(o.personId);
                  return (
                    <li key={o.id} className="p-3 flex items-start gap-3">
                      {p && <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-[13.5px]">
                          <Link to={p ? `/people/${p.id}` : '#'} className="font-medium">
                            {p?.displayName ?? 'Unknown'}
                          </Link>
                          <Chip>{MESSAGE_KIND_LABELS[o.kind]}</Chip>
                          <span className="text-ink-3 ml-auto text-[12px]">{relDate(o.sentAt)}</span>
                        </div>
                        <p className="text-[13px] text-ink-2 mt-1 line-clamp-2 whitespace-pre-line">
                          {o.bodyFinal ?? o.bodyDraft}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={Send} title="Nothing sent yet" />
            ))}
        </div>
        <div className="rail-flat min-w-0">
          <ComingUp user={user} events={events} warming={warming} byId={byId} now={now} />
          <SentForYou view={autopilot} />
          {quiet.length > 0 && user && (
            <Card data-testid="drafts-quiet">
              <div className="font-medium">Waiting on a reply</div>
              {!googleOn && (
                <p className="text-[12px] text-ink-3 mt-0.5">
                  Orbit cannot see your inbox or LinkedIn, so when someone answers or accepts, tell it here.
                </p>
              )}
              <ul className="space-y-2.5 mt-3">
                {quiet.slice(0, 4).map((c) => {
                  const p = byId.get(c.personId)!;
                  return (
                    <li key={c.id} className="flex items-center gap-2.5">
                      <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />
                      <div className="min-w-0 flex-1">
                        <Link
                          to={`/people/${p.id}`}
                          className="block text-[13.5px] font-medium truncate hover:underline"
                        >
                          {p.displayName}
                        </Link>
                        <div className="text-[12px] text-ink-3">
                          You wrote {relDate(c.lastOutboundAt, now)}
                          {c.outreachChannel === 'linkedin' ? ' on LinkedIn' : ''}
                        </div>
                      </div>
                      <button
                        className="shrink-0 h-8 px-2 rounded-md text-[12px] text-accent hover:bg-canvas-2 inline-flex items-center gap-1.5"
                        disabled={!!replying.busy}
                        aria-busy={replying.busy === c.id || undefined}
                        onClick={() => {
                          // the tab shows where the reply lands at once; the toast waits for Claude to write it
                          setTab('pending');
                          void replying.run(c.id, `Writing your reply to ${p.firstName}…`, async () => {
                            await moveChat(user, c, 'replied', 'user:replied');
                            toast.push({
                              text: `Moved ${p.firstName} to Replied. Your reply to ${p.firstName} is now a draft here.`,
                              action: { label: 'Show it', onClick: () => nav(`/inbox?person=${p.id}`) },
                              ttl: 7000,
                            });
                          });
                        }}
                        data-testid="drafts-quiet-replied"
                      >
                        {replying.busy === c.id && <Working />}
                        They replied
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Link to="/people?view=board&quiet=1" className="mt-3 inline-block text-[12px] text-accent">
                {quiet.length > 4 ? `All ${quiet.length} in People` : 'See them in People'}
              </Link>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

/** Chats in the next seven days and warm-ups under way, with when the next step comes. */
function ComingUp({
  user,
  events,
  warming,
  byId,
  now,
}: {
  user: User | undefined;
  events: CalendarEvent[];
  warming: { chat: CoffeeChat; next?: { dueAt: string } }[];
  byId: Map<string, Person>;
  now: Date;
}) {
  const { stop, stopping } = useStopWarmUp(user);
  return (
    <Card data-testid="coming-up">
      <div className="font-medium mb-3">Coming up</div>
      {!events.length && !warming.length && (
        <p className="text-[13px] text-ink-3">No chats in the next 7 days.</p>
      )}
      <ul className="space-y-2.5">
        {events
          .slice()
          .sort((a, b) => a.startAt.localeCompare(b.startAt))
          .map((e) => {
            const p = byId.get(e.attendeePersonIds[0]!);
            return (
              <li key={e.id} className="flex items-center gap-2.5">
                {p && <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />}
                <div className="min-w-0 flex-1">
                  {/* the name is the person; Prep beside it opens the call's prep here, over Drafts */}
                  {p ? (
                    <Link
                      to={`/people/${p.id}`}
                      className="block text-[13.5px] font-medium truncate hover:underline"
                    >
                      {p.displayName}
                    </Link>
                  ) : (
                    <span className="block text-[13.5px] font-medium truncate">{e.title}</span>
                  )}
                  <div className="text-[12px] text-ink-3 truncate">
                    {new Date(e.startAt).toLocaleString('en-US', {
                      weekday: 'short',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}{' '}
                    · {relDate(e.startAt, now)}
                  </div>
                </div>
                {p && (
                  <PrepLink
                    personId={p.id}
                    className="shrink-0 inline-flex h-7 items-center rounded-[6px] px-2.5 text-[12.5px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
                    title={`Prep for your chat with ${p.firstName}`}
                    data-testid="coming-up-prep"
                  >
                    Prep
                  </PrepLink>
                )}
              </li>
            );
          })}
        {warming.map(({ chat, next }) => {
          const p = byId.get(chat.personId)!;
          return (
            <li key={chat.id} className="flex items-center gap-2.5" data-testid="upcoming-warmup">
              <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/people/${p.id}`}
                  className="block text-[13.5px] font-medium truncate hover:underline"
                >
                  {p.displayName}
                </Link>
                {/* the line opens the whole plan, step by step */}
                <button
                  type="button"
                  className="block w-full text-left text-[12px] text-ink-3 truncate underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => openWarmUpPlan({ chatId: chat.id })}
                  title="See the plan"
                  data-testid="upcoming-warmup-open"
                >
                  {chat.warmUp!.auto?.status === 'running'
                    ? 'Orbit is warming up'
                    : chat.warmUp!.auto?.status === 'done'
                      ? 'Warmed up'
                      : 'Warm-up'}{' '}
                  ·{' '}
                  {next
                    ? `next step ${new Date(next.dueAt) <= now ? 'today' : relDate(next.dueAt, now)}`
                    : new Date(chat.warmUp!.readyAt) <= now || chat.warmUp!.auto?.status === 'done'
                      ? 'first message ready'
                      : `first message ${relDate(chat.warmUp!.readyAt, now)}`}
                </button>
              </div>
              {next && (
                <button
                  type="button"
                  className="shrink-0 text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink disabled:cursor-progress"
                  onClick={() => void stop(chat, p.firstName)}
                  disabled={stopping === chat.id}
                  aria-label={`Stop the warm-up for ${p.displayName}`}
                  data-testid="upcoming-warmup-stop"
                >
                  Stop
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {/* plan 23 §4.4: the week's chats, with Join, Prep and what came back, live in Chats */}
      {events.length > 0 && (
        <Link
          to="/chats"
          className="mt-3 inline-block text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink"
          data-testid="coming-up-chats"
        >
          Open your chats
        </Link>
      )}
    </Card>
  );
}

/** Where the people put away from the "write to the people you added" card are kept. */
const TO_WRITE_SKIP = (userId: string) => `drafts:toWrite:skip:${userId}`;

async function skipToWrite(userId: string, ids: string[]): Promise<void> {
  const row = await db.kv.get(TO_WRITE_SKIP(userId));
  const kept = new Set((row?.value as string[] | undefined) ?? []);
  for (const id of ids) kept.add(id);
  await db.kv.put({ key: TO_WRITE_SKIP(userId), value: [...kept].slice(-500) });
}

/** Undo for a skip: these people are back under "write to the people you added". */
async function unskipToWrite(userId: string, ids: string[]): Promise<void> {
  const row = await db.kv.get(TO_WRITE_SKIP(userId));
  const gone = new Set(ids);
  await db.kv.put({
    key: TO_WRITE_SKIP(userId),
    value: ((row?.value as string[] | undefined) ?? []).filter((id) => !gone.has(id)),
  });
}

/**
 * People the student added by hand and has not written to: a button opens the first message on their page. Each row
 * and the card itself have a three-dot menu to put them away.
 */
function ToWrite({ people, userId }: { people: Person[]; userId: string }) {
  const toast = useToast();
  /** Put people away from this card, and say so with Undo: there was no way back before. */
  const skip = async (who: Person[], text: string) => {
    const ids = who.map((p) => p.id);
    await skipToWrite(userId, ids);
    toast.push({
      text,
      action: { label: 'Undo', onClick: () => void unskipToWrite(userId, ids) },
      ttl: 7000,
    });
  };
  return (
    <div
      className="mb-5 bg-canvas border border-line rounded-[var(--radius-card)] p-4 shadow-[var(--shadow-card)]"
      data-testid="drafts-to-write"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="font-medium">Next: write to the people you added</p>
        <RowMenu
          label="More for this card"
          className="-my-1.5 -mr-1.5"
          items={[
            {
              label: 'Hide this card',
              onSelect: () => void skip(people, 'Card hidden. These people are still in People.'),
              testId: 'drafts-to-write-hide',
            },
          ]}
          testId="drafts-to-write-menu"
        />
      </div>
      <ul className="mt-3 space-y-2">
        {people.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3" data-testid="drafts-to-write-row">
            <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />
            <div className="min-w-0 flex-1">
              <Link to={`/people/${p.id}`} className="text-[13.5px] font-medium hover:underline">
                {p.displayName}
              </Link>
              <div className="text-[12px] text-ink-3 truncate">
                {[p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' · ')}
              </div>
            </div>
            <Link to={`/people/${p.id}?draft=outreach`}>
              <Button size="sm" variant="primary" data-testid="drafts-write">
                Write to {p.firstName}
              </Button>
            </Link>
            <RowMenu
              label={`More for ${p.displayName}`}
              items={[
                {
                  label: 'Not now',
                  onSelect: () => void skip([p], `Not now for ${p.firstName}. They are still in People.`),
                  testId: 'drafts-to-write-skip',
                },
              ]}
              testId="drafts-to-write-row-menu"
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function OutboxItem({ o, person }: { o: OutboundMessage; person?: Person }) {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  return (
    <div className="border border-line rounded-[var(--radius-card)] p-3" data-testid="outbox-item">
      <div className="flex items-center gap-2 text-[13.5px] mb-2">
        {person && <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={26} />}
        <Link to={person ? `/people/${person.id}` : '#'} className="font-medium">
          {person?.displayName ?? 'Unknown'}
        </Link>
        <Chip>{draftKindLabel(o.kind, person && lastTouch(person))}</Chip>
        {o.status === 'failed' && <Chip tone="bad">Not sent</Chip>}
      </div>
      {o.status === 'failed' ? (
        <DraftEditor
          draft={o}
          busy={busy}
          approveLabel="Try again"
          onApprove={async (body, subject) => {
            setBusy(true);
            try {
              return await runApproval(user, o, body, subject, toast, person?.firstName);
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : (
        <OutboxStatus draft={o} />
      )}
    </div>
  );
}

/** One message autopilot will send: who, when, the first line, and Cancel (it goes back to a draft). */
