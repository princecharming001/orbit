import type { CalendarEvent, CoffeeChat, OutboundMessage, Person, Suggestion, User } from '@orbit/core';
import {
  afterAcceptState,
  draftKindLabel,
  isColdPitch,
  keptOutOfSuggestions,
  MESSAGE_KIND_LABELS,
  warmUpProgress,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlarmClock, CalendarDays, Check, ChevronDown, PenLine, Send } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { DraftEditor, OutboxStatus } from '../components/DraftEditor';
import { MessageRow, useOpenRows } from '../components/DraftMessage';
import { DraftPickBar } from '../components/DraftPicks';
import { type DraftGroup, DraftsSplit, rowsOf, SelectLink } from '../components/DraftsSplit';
import { EmailTypoHint } from '../components/EmailTypoHint';
import { NextActionStrip } from '../components/NextActionStrip';
import { PrepLink } from '../components/people/PrepHost';
import { Queue } from '../components/Queue';
import { LinePill } from '../components/RepliesChecked';
import { KIND_LABEL, SuggestionCard } from '../components/SuggestionCard';
import { type RowPick, useDraftPicks } from '../components/useDraftPicks';
import { useStopWarmUp } from '../components/WarmUpCard';
import { warmUpStatusLine } from '../components/WarmUpTimeline';
import { openWeekReview } from '../components/weekReviewAsk';
import { eventsFrom } from '../db/reads';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { batchLine, cleanStaleBatches, discardBatch, undoDiscard } from '../engine/batch';
import { ensureDrafts, isMessageSuggestion, revalidatePending } from '../engine/brief';
import { inTouchAt } from '../engine/contact';
import { type DraftPick, draftIdOf, starDrafts, starredFirst } from '../engine/draftPicks';
import { unsnoozeSuggestion } from '../engine/drafts';
import { mailAddress } from '../engine/mailAddress';
import { moveChat } from '../engine/move';
import { useNextActions } from '../engine/nextActions';
import { wentQuiet } from '../engine/pipeline';
import { isScheduled } from '../engine/queue';
import { lastTouch } from '../engine/search';
import { dismissFailedSend, fixDraftAddress, outboxTabLabel } from '../engine/send';
import { draftLists, SUGGESTION_KIND_LABELS, todayCards } from '../engine/today';
import { newestCardsBrief, type WaitingBatch, waitingFrom } from '../engine/waiting';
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
  Input,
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
import { Growing } from '../ui/Growing';

const NOBODY: ReadonlyMap<string, Person> = new Map();

const IN_FLIGHT: OutboundMessage['status'][] = ['queued', 'sending', 'handed_off', 'failed'];

const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google',
  linkedin_csv: 'LinkedIn import',
  granola: 'Granola',
  fathom: 'Fathom',
  fireflies: 'Fireflies',
  wispr: 'Wispr Flow',
  calcom: 'Cal.com',
  wispr_export: 'Wispr Flow',
  tracker_import: 'Tracker import',
  demo: 'Demo data',
};

/**
 * The one quiet line when a link points at a card that is not on the list: `?card=` that is done, put away, snoozed or
 * was never there, or `?person=` with nothing waiting. The page still opens on the list.
 */
export function goneNote(
  suggestions: readonly Pick<Suggestion, 'id' | 'status'>[],
  card: string | undefined,
): string {
  if (!card) return 'Nothing is waiting for that person.';
  return suggestions.find((s) => s.id === card)?.status === 'snoozed'
    ? 'That one is snoozed for now.'
    : 'That one is not waiting any more.';
}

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
  // each list says which student it was read for: while the session settles on who is signed in, the hook still hands
  // back the empty list it read for nobody, and a link to a card must not be judged against that
  const suggestionsQ = useLiveQuery(
    async () => ({
      for: userId,
      rows: userId ? await db.suggestions.where('userId').equals(userId).toArray() : [],
    }),
    [userId],
  );
  const suggestions = suggestionsQ?.rows ?? [];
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
  // from memory (db/rows.ts): a photo or a score written in the background does not read everyone again
  const peopleQ = usePeople(userId ?? undefined);
  const byId = peopleQ?.byId ?? NOBODY;
  const chatsQ = useLiveQuery(
    () => (userId ? db.chats.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const chats = chatsQ ?? [];
  const events =
    useLiveQuery(
      () =>
        userId
          ? eventsFrom(userId, new Date(Date.now() - 3_600_000), new Date(Date.now() + 7 * 86_400_000))
              .then((all) =>
                all.filter(
                  (e) =>
                    e.status !== 'cancelled' &&
                    new Date(e.startAt) > new Date(Date.now() - 3_600_000) &&
                    new Date(e.startAt).getTime() - Date.now() < 7 * 86_400_000 &&
                    e.attendeePersonIds.length > 0,
                ),
              )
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
  // when each person last answered, for the Sent list's quiet "Replied" mark
  const answers = useLiveQuery(async () => {
    if (!userId) return new Map<string, string[]>();
    const ids = [...new Set(outbound.filter((o) => o.status === 'sent').map((o) => o.personId))];
    const rows = ids.length ? await db.messages.where('fromPersonId').anyOf(ids).toArray() : [];
    const m = new Map<string, string[]>();
    for (const r of rows) {
      if (r.userId !== userId || r.direction !== 'inbound' || r.isAutomated || !r.fromPersonId) continue;
      m.set(r.fromPersonId, [...(m.get(r.fromPersonId) ?? []), r.sentAt]);
    }
    return m;
  }, [userId, outbound.length]);
  // A draft already opened in the mail app or LinkedIn is under "Opened, not marked sent", not under To send as well.
  const latest = newestCardsBrief(briefs ?? []);
  const { forToday, later } = draftLists(suggestions, outbound, latest, now, byId);
  const pending = [...forToday, ...later];
  // what waits on the student, counted the way the badge and the morning brief count it (engine/waiting.ts): the drafts
  // of a Send to many batch are not among the drafts the student started, they wait in their batch
  const batchesQ = useLiveQuery(
    () => (userId ? db.batches.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const waiting = waitingFrom({ suggestions, outbound, latest, batches: batchesQ ?? [], people: byId, now });
  const started = waiting.started;
  // the cards that are not a message to send (prep, a warm-up step, a question to answer), the brief's first
  const live = suggestions.filter(
    (s) =>
      (s.status === 'pending' ||
        (s.status === 'snoozed' && !!s.snoozedUntil && new Date(s.snoozedUntil) <= now)) &&
      // a cold pitch is never a card here, even one the server raised before it knew
      !(s.personId && isColdPitch(byId.get(s.personId))),
  );
  const { cards, more } = todayCards(live, latest, now);
  // a reply's question is answered in the chat (Needs you), not as a card here
  const own = (s: Suggestion) => s.kind === 'needs_you';
  const otherCards = cards.filter((s) => !isMessageSuggestion(s.kind) && !own(s));
  const otherMore = more.filter((s) => !isMessageSuggestion(s.kind) && !own(s));
  // the exact next actions no card covers (someone added by hand, a thank-you or a follow-up that is due), as tiles;
  // the ones put away from the strip (its X) stay away
  const actionsQ = useNextActions(userId);
  const actions = actionsQ ?? [];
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
  // a link to a card that is not waiting any more (done, put away, or never there) lands on the list with one quiet
  // line, worked out once when the page first has its data: sending the card from this page must not say it is gone
  const linkKey = `${focusCard ?? ''}|${focusPerson ?? ''}`;
  const linkSeen = useRef<{ key: string; note?: string } | undefined>(undefined);
  const ready =
    suggestionsQ?.for === userId &&
    outboundQ !== undefined &&
    peopleQ?.for === userId &&
    chatsQ !== undefined &&
    actionsQ !== undefined;
  // (before the session knows who is signed in, every read answers with an empty list: that is not data yet)
  if (ready && userId && (focusCard || focusPerson) && linkSeen.current?.key !== linkKey)
    linkSeen.current = { key: linkKey, note: focused ? undefined : goneNote(suggestions, focusCard) };
  const linkNote = linkSeen.current?.key === linkKey ? linkSeen.current.note : undefined;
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
  const kindOfCard = new Map(suggestions.map((s) => [s.id, s.kind]));
  const sent = outbound
    .filter((o) => o.status === 'sent')
    .sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''));
  // the sends the student scheduled wait under Scheduled with their times, not with the ones opened in the mail app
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
  // picking drafts to star, delete or send together: the messages to send, never the cards that ask for something else
  const starred = new Set(outbound.filter((o) => o.starredAt).map((o) => o.id));
  const isStarred = (r: DraftPick) => starred.has(draftIdOf(r) ?? '');
  const cardRows = (cards: Suggestion[]) =>
    starredFirst<DraftPick & { s: Suggestion }>(
      cards.map((s) => ({ id: s.id, s })),
      isStarred,
    );
  const messageRows = starredFirst<DraftPick & { o: OutboundMessage }>(
    messages.map((o) => ({ id: o.id, o })),
    isStarred,
  );
  const groups: DraftGroup[] = [
    { label: 'To send', items: forToday, messages, pickable: true },
    { label: 'Can wait', items: later, pickable: true },
    { label: 'Also worth doing', items: [...otherCards, ...otherMore] },
  ];
  const pickRows: DraftPick[] = split
    ? groups.filter((g) => g.pickable).flatMap((g) => rowsOf(g, starred))
    : [...messageRows, ...cardRows(forToday), ...(showLater ? cardRows(later) : [])];
  const picks = useDraftPicks(pickRows.map((r) => r.id));
  const rowPick = (r: DraftPick): RowPick => {
    const id = draftIdOf(r);
    return {
      picked: picks.has(r.id),
      picking: picks.picking,
      toggle: (e) => picks.toggle(r.id, e),
      starred: isStarred(r),
      star: id ? () => void starDrafts([id], !starred.has(id)) : undefined,
    };
  };
  const pickBar =
    user && picks.picking && pickRows.length > 0 ? (
      <DraftPickBar
        user={user}
        picks={pickRows.filter((r) => picks.has(r.id))}
        starred={starred}
        byId={byId}
        onClear={picks.clear}
      />
    ) : null;
  // chats waiting on the other person for a week or more; a card here already covers its own chat
  const covered = new Set([...cards, ...more].map((x) => x.chatId).filter(Boolean));
  const quiet = chats
    .filter(
      (c) =>
        wentQuiet(c, now) &&
        !covered.has(c.id) &&
        byId.get(c.personId) &&
        !keptOutOfSuggestions(byId.get(c.personId)),
    )
    .sort((a, b) => (a.lastOutboundAt ?? '').localeCompare(b.lastOutboundAt ?? ''));
  // warm-ups under way, so the page still says who is in progress and when the next step comes
  const warming = chats
    .filter(
      (c) =>
        c.stage === 'warming' &&
        c.warmUp &&
        byId.get(c.personId) &&
        !keptOutOfSuggestions(byId.get(c.personId)),
    )
    .map((c) => ({
      chat: c,
      // once the warm-up days are over the next thing is the first message, whatever steps are left
      next:
        user && warmUpProgress(c.warmUp!, now, user.timezone).ready
          ? undefined
          : c.warmUp!.actions.find((a) => !a.doneAt && !a.skippedAt),
    }));
  // messages kept for after a connection request: they wait here, not under To send, until the person accepts
  // (someone whose warm-up is listed just below is said once, there: its line says the request is out, and it opens
  // the plan with the follow-up)
  const warmingPeople = new Set(warming.map((w) => w.chat.personId));
  const asked = new Set<string>();
  const requests = outbound
    .filter((o) => afterAcceptState(o, byId.get(o.personId)) === 'waiting' && byId.get(o.personId))
    .filter((o) => !warmingPeople.has(o.personId))
    .filter((o) => !asked.has(o.personId) && asked.add(o.personId));
  // without Google, Orbit cannot see replies: the student tells it, so the words say so
  const googleOn = (integrations ?? []).some((i) => i.provider === 'google' && i.status === 'active');
  const problems = (integrations ?? []).filter((i) => i.status === 'needs_reauth' || i.status === 'error');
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
    { value: 'pending' as const, label: 'To send', count: waiting.count },
    { value: 'scheduled' as const, label: 'Scheduled', count: scheduled.length },
    {
      value: 'outbox' as const,
      label: outboxTabLabel(notSent),
      count: notSent.length,
    },
    { value: 'snoozed' as const, label: 'Snoozed', count: snoozed.length },
    { value: 'sent' as const, label: 'Sent', count: sent.length },
  ].filter((t) => t.value === 'pending' || t.value === shown || t.count !== 0);
  // Not sent was kept open by "Try again" so the page did not jump; coming back to it empty is a dead end, so the
  // first look at the data lets it go (and the page opens on To send again)
  const checkedTab = useRef(false);
  useEffect(() => {
    if (checkedTab.current || outboundQ === undefined) return;
    checkedTab.current = true;
    if (tab === 'outbox' && notSent.length === 0) setTab(undefined);
  }, [outboundQ, tab, notSent.length, setTab]);
  const nothingToSend =
    !pending.length && !messages.length && !actions.length && !otherCards.length && !waiting.batches.length;
  // still reading: the page shows its shape (tabs and cards), never "No drafts right now"
  // the strip of next steps sits above the cards: the page waits for it too, so it never pushes the cards down after
  // they are drawn (that move would also shift a scroll place kept for Back)
  if (!ready)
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
        // last week's review a tap away until the next one (plan 23 §4.8). When Orbit last looked for replies, and Check
        // now, are on People only (PL-36): one page says it, not two
        subtitle={
          lastReview ? (
            <LinePill icon={CalendarDays} onClick={openWeekReview} data-testid="drafts-last-review">
              Last week's review
            </LinePill>
          ) : undefined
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
          {(!split || tabItems.length > 1) && (
            <Tabs
              value={shown}
              onChange={(t) => {
                // the picks are of this list: another tab starts with none
                picks.clear();
                setTab(t);
              }}
              items={tabItems}
              trailing={
                shown === 'pending' && !split && pickRows.length > 0 ? (
                  <SelectLink picks={picks} ids={pickRows.map((r) => r.id)} className="ml-auto" />
                ) : undefined
              }
            />
          )}
          {shown === 'pending' && linkNote && (
            <p className="mb-3 text-[13px] text-ink-3" role="status" data-testid="drafts-link-gone">
              {linkNote}
            </p>
          )}
          {shown === 'pending' && waiting.batches.length > 0 && <BatchesWaiting batches={waiting.batches} />}
          {shown === 'pending' && <NextActionStrip actions={actions} byId={byId} />}
          {shown === 'pending' &&
            split &&
            (pending.length > 0 || messages.length > 0 || otherCards.length + otherMore.length > 0) && (
              <DraftsSplit
                groups={groups}
                selectedId={picked ?? focused?.id}
                onSelect={setPicked}
                byId={byId}
                picks={picks}
                rowPick={rowPick}
                starred={starred}
                bar={pickBar}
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
                  {messageRows.map(({ o }) => (
                    <MessageRow
                      key={o.id}
                      o={o}
                      person={byId.get(o.personId)}
                      open={isRowOpen(o)}
                      onOpenChange={(open) => setRowOpen(o, open)}
                      pick={rowPick({ id: o.id, o })}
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
              {cardRows(forToday).map(({ s }) => (
                <SuggestionCard
                  key={s.id}
                  s={s}
                  compact
                  highlight={s.id === focused?.id}
                  pick={rowPick({ id: s.id, s })}
                />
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
                    {cardRows(later).map(({ s }) => (
                      <SuggestionCard
                        key={s.id}
                        s={s}
                        compact
                        highlight={s.id === focused?.id}
                        pick={rowPick({ id: s.id, s })}
                      />
                    ))}
                  </>
                ) : (
                  <Button onClick={() => setShowLater(true)} data-testid="drafts-later">
                    Show {later.length} that can wait
                  </Button>
                ))}
              {pickBar}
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
                  <OutboxItem
                    key={o.id}
                    o={o}
                    person={byId.get(o.personId)}
                    onRetry={() => setTab('outbox')}
                  />
                ))}
              </div>
            ) : (
              <EmptyState icon={Send} title="Nothing waiting" />
            ))}
          {shown === 'scheduled' && user && <Queue user={user} rows={scheduled} byId={byId} />}
          {shown === 'sent' &&
            (sent.length ? (
              <ul className="divide-y divide-line border border-line rounded-[var(--radius-card)]">
                <Growing items={sent}>
                  {(o) => (
                    <SentRow
                      key={o.id}
                      o={o}
                      person={byId.get(o.personId)}
                      cardKind={o.suggestionId ? kindOfCard.get(o.suggestionId) : undefined}
                      repliedAt={firstAnswerAfter(answers?.get(o.personId), o.sentAt)}
                    />
                  )}
                </Growing>
              </ul>
            ) : (
              <EmptyState icon={Send} title="Nothing sent yet" />
            ))}
        </div>
        <div className="rail-flat min-w-0 w-full max-w-[420px]">
          <ComingUp user={user} events={events} warming={warming} requests={requests} byId={byId} now={now} />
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
                        disabled={replying.isBusy(c.id)}
                        aria-busy={replying.isBusy(c.id) || undefined}
                        onClick={() => {
                          // the tab shows where the reply lands at once, and the reply is written behind
                          setTab('pending');
                          void replying.run(c.id, `Moving ${p.firstName} to Replied…`, async () => {
                            await moveChat(user, c, 'replied', 'user:replied', { later: true });
                            toast.push({
                              text: `Moved ${p.firstName} to Replied. Your reply to ${p.firstName} is now a draft here.`,
                              action: { label: 'Show it', onClick: () => nav(`/inbox?person=${p.id}`) },
                              ttl: 7000,
                            });
                          });
                        }}
                        data-testid="drafts-quiet-replied"
                      >
                        {replying.isBusy(c.id) && <Working />}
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
      <div className="font-medium mb-3">Coming up</div>
      {!events.length && !warming.length && !requests.length && (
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
        {requests.map((o) => {
          const p = byId.get(o.personId)!;
          return (
            <li key={o.id} className="flex items-center gap-2.5" data-testid="upcoming-request">
              <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/people/${p.id}`}
                  className="block text-[13.5px] font-medium truncate hover:underline"
                >
                  {p.displayName}
                </Link>
                <div className="text-[12px] text-ink-3 truncate">Request sent · waiting</div>
              </div>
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
                  {warmUpStatusLine({ chat, person: p, now, tz: user?.timezone })}
                </button>
              </div>
              {next && (
                <button
                  type="button"
                  className="shrink-0 text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink disabled:cursor-progress"
                  onClick={() => void stop(chat, p.firstName)}
                  disabled={stopping === chat.id}
                  aria-label={`Stop warm-up for ${p.displayName}`}
                  data-testid="upcoming-warmup-stop"
                >
                  Stop warm-up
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

/** Messages written for a Send to many batch and not approved: one line each, with the way back into the batch. */
export function BatchesWaiting({ batches }: { batches: WaitingBatch[] }) {
  const { user } = useSession();
  const toast = useToast();
  const userId = user?.id;
  // a batch left alone for a day with nothing approved goes by itself, so a half-built one never stays for good
  useEffect(() => {
    if (userId) void cleanStaleBatches(userId).catch(() => undefined);
  }, [userId]);
  // one click throws the batch away, with Undo; a message that was in Drafts before the batch stays there
  // the batch being thrown away: a big one takes a moment, so its button says so and cannot be pressed twice (V-12)
  const [discarding, setDiscarding] = useState<string>();
  const discard = async (b: WaitingBatch) => {
    if (discarding) return;
    setDiscarding(b.id);
    try {
      const gone = await discardBatch(b.id);
      const n = gone?.cancelled.length ?? 0;
      toast.push({
        text: n ? `Discarded ${n} ${n === 1 ? 'message' : 'messages'}.` : 'Batch discarded.',
        action: { label: 'Undo', onClick: () => (gone ? undoDiscard(gone) : undefined) },
        ttl: 8000,
      });
    } catch {
      toast.push({ text: 'Could not discard the batch. Try again.', ttl: 6000 });
    } finally {
      setDiscarding(undefined);
    }
  };
  return (
    <ul
      className="mb-3 divide-y divide-line border border-line rounded-[var(--radius-card)]"
      data-testid="drafts-batches"
    >
      {batches.map((b) => {
        // the number is the messages still waiting, so this line and the batch page say the same
        const line = batchLine(b.name, b.unsent, b.kept);
        return (
          <li
            key={b.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-[13.5px]"
            data-testid="drafts-batch"
          >
            <span className="min-w-0 flex-1">
              <span className="font-medium">{line.title}</span>
              <span className="text-ink-3"> · {line.more}</span>
            </span>
            <Link
              to={`/send?batch=${b.id}`}
              className="shrink-0 font-medium text-accent hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
            >
              Open
            </Link>
            <button
              type="button"
              onClick={() => void discard(b)}
              disabled={!!discarding}
              className="shrink-0 text-ink-3 hover:text-ink hover:underline disabled:opacity-60 disabled:no-underline pointer-coarse:min-h-11"
              data-testid="drafts-batch-discard"
            >
              {discarding === b.id ? 'Discarding...' : 'Discard'}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function OutboxItem({
  o,
  person,
  onRetry,
}: {
  o: OutboundMessage;
  person?: Person;
  /** "Try again" was pressed: the page stays on this tab instead of following the message to To send */
  onRetry?: () => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState<string>();
  if (!user) return null;
  const first = person?.firstName ?? 'them';
  const failed = o.status === 'failed';
  const dismiss = async () => {
    const way = await dismissFailedSend(user.id, o.id);
    if (!way) return;
    toast.push({
      text: `Dismissed the message to ${first}.`,
      action: { label: 'Undo', onClick: () => void way.undo() },
      ttl: 6000,
    });
  };
  const saveAddress = async () => {
    const r = await fixDraftAddress(o.id, address);
    if (!r.ok) return setAddressError(r.message);
    setEditing(false);
    setAddressError(undefined);
    toast.push({ text: `Address changed to ${r.address}. Press Try again to send it.` });
  };
  return (
    <div className="border border-line rounded-[var(--radius-card)] p-3" data-testid="outbox-item">
      <div className="flex items-center gap-2 text-[13.5px] mb-2">
        {person && <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={26} />}
        <Link to={person ? `/people/${person.id}` : '#'} className="font-medium">
          {person?.displayName ?? 'Unknown'}
        </Link>
        <Chip>{draftKindLabel(o.kind, person && inTouchAt(person, lastTouch(person)))}</Chip>
        {failed && <Chip tone="bad">Not sent</Chip>}
      </div>
      {failed ? (
        <>
          <DraftEditor
            draft={o}
            busy={busy}
            approveLabel="Try again"
            onApprove={async (body, subject) => {
              setBusy(true);
              onRetry?.();
              try {
                return await runApproval(user, o, body, subject, toast, person?.firstName);
              } finally {
                setBusy(false);
              }
            }}
          />
          <div
            className="mt-2 flex flex-wrap items-center gap-1 text-[12.5px]"
            data-testid="outbox-failed-actions"
          >
            {o.channel === 'gmail' && (
              <button
                type="button"
                className="px-2 h-10 @[40rem]:h-7 rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                onClick={() => {
                  setAddress(o.toEmail ?? mailAddress(person) ?? '');
                  setAddressError(undefined);
                  setEditing((v) => !v);
                }}
                aria-expanded={editing}
                data-testid="outbox-edit-address"
              >
                Edit address
              </button>
            )}
            <button
              type="button"
              className="px-2 h-10 @[40rem]:h-7 rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              onClick={() => void dismiss()}
              title="Drop this message"
              data-testid="outbox-dismiss"
            >
              Dismiss
            </button>
          </div>
          {editing && (
            <form
              className="mt-2"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void saveAddress();
              }}
              data-testid="outbox-address-form"
            >
              <div className="flex items-center gap-2">
                <Input
                  type="email"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  aria-label={`Email address for ${first}`}
                  aria-invalid={!!addressError}
                  autoFocus
                  data-testid="outbox-address-input"
                />
                <Button size="sm" type="submit" data-testid="outbox-address-save">
                  Save
                </Button>
              </div>
              <EmailTypoHint email={address} onFix={setAddress} />
              {addressError && <p className="mt-1 text-[12px] text-bad">{addressError}</p>}
            </form>
          )}
        </>
      ) : (
        <OutboxStatus draft={o} />
      )}
    </div>
  );
}

/** One message scheduled to go: who, when, the first line, and Cancel (it goes back to a draft). */

/** How a sent message went, in the words the row says it: "by email", "on LinkedIn". */
export function sentVia(o: Pick<OutboundMessage, 'channel'>): string {
  switch (o.channel) {
    case 'gmail':
      return 'by email';
    case 'linkedin':
      return 'on LinkedIn';
    default:
      return '';
  }
}

/**
 * One message the student sent, in Drafts' Sent list: who, what kind, when, and the words. Folded it reads as one or
 * two lines with the line breaks run together (so "Hi John," and a blank line never hide the rest); a click anywhere on
 * the row opens the whole message as written, with its subject, and closes it again. A quiet word beside the date says
 * whether they have answered since.
 */
/** The first time the person wrote after this message went, when they did. */
export function firstAnswerAfter(
  times: string[] | undefined,
  sentAt: string | undefined,
): string | undefined {
  if (!times?.length || !sentAt) return undefined;
  return times.filter((t) => t > sentAt).sort()[0];
}

export const SentRow = memo(function SentRow({
  o,
  person: p,
  cardKind,
  repliedAt,
}: {
  o: OutboundMessage;
  person?: Person;
  /** the card this message was written for: the row says what the card said (Find a time, Confirm time) */
  cardKind?: Suggestion['kind'];
  /** when they first answered after this went, if they did */
  repliedAt?: string;
}) {
  const [open, setOpen] = useState(false);
  const body = (o.bodyFinal ?? o.bodyDraft ?? '').trim();
  const flat = body.replace(/\s+/g, ' ');
  // longer than two lines would hold, or written in paragraphs: there is more to read
  const more = flat.length > 160 || /\n/.test(body) || !!o.subject;
  return (
    <li
      className={cx('flex items-start gap-3 p-3', more && 'cursor-pointer hover:bg-canvas-2/50')}
      data-testid="sent-row"
      onClick={(e) => {
        // the name is a link and text can be selected: neither opens or closes the row
        if (!more || (e.target as HTMLElement).closest('a,button') || window.getSelection()?.toString())
          return;
        setOpen((v) => !v);
      }}
    >
      {p && <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13.5px]">
          <Link to={p ? `/people/${p.id}` : '#'} className="font-medium hover:underline underline-offset-4">
            {p?.displayName ?? 'Unknown'}
          </Link>
          <Chip>{cardKind ? SUGGESTION_KIND_LABELS[cardKind].label : MESSAGE_KIND_LABELS[o.kind]}</Chip>
          {/* which channel it went by, so a row never leaves the student guessing whether it was email or LinkedIn */}
          <span className="text-[12px] text-ink-3" data-testid="sent-via">
            {sentVia(o)}
          </span>
          <span className="ml-auto flex items-center gap-2 text-[12px] text-ink-3">
            <span
              className={repliedAt ? 'inline-flex items-center gap-1 text-good' : 'text-ink-3/70'}
              title={repliedAt ? `They answered ${relDate(repliedAt)}` : 'No answer yet'}
              data-testid="sent-reply"
            >
              {repliedAt ? (
                <>
                  <Check size={12} aria-hidden />
                  Replied
                </>
              ) : (
                'No reply'
              )}
            </span>
            <span aria-hidden>·</span>
            <span>{relDate(o.sentAt)}</span>
            {more && (
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                aria-label={open ? 'Show less' : 'Show the whole message'}
                className="-mr-1 inline-flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                data-testid="sent-toggle"
              >
                <ChevronDown
                  size={14}
                  aria-hidden
                  className={cx('transition-transform', open && 'rotate-180')}
                />
              </button>
            )}
          </span>
        </div>
        {open ? (
          <div className="mt-1.5 text-[13px] text-ink-2" data-testid="sent-full">
            {o.subject && (
              <p className="mb-1.5">
                <span className="text-ink-3">Subject </span>
                {o.subject}
              </p>
            )}
            <p className="whitespace-pre-line leading-[1.55]">{body}</p>
          </div>
        ) : (
          <p className="mt-1 line-clamp-2 text-[13px] text-ink-2" data-testid="sent-preview">
            {flat}
          </p>
        )}
      </div>
    </li>
  );
});
