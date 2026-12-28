import {
  afterAcceptState,
  type CoffeeChat,
  composeKindFor,
  composeKinds,
  dateText,
  keepTouch,
  linkedInProfileUrl,
  MESSAGE_KIND_LABELS,
  type MessageKind,
  NOTE_SOURCE_LABELS,
  offPipeline,
  type Person,
  promiseText,
  relTime,
  STAGE_LABELS,
  TOUCHPOINT_LABELS,
  withoutRetiredTies,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, RefreshCw, Telescope } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { BackLink } from '../components/BackLink';
import { PersonCompanyLogo } from '../components/CompanyLogo';
import { ConnectButton } from '../components/ConnectComposer';
import { Conversation, composesHere, newestReply } from '../components/Conversation';
import { DraftEditor, handoffWhere, OutboxStatus } from '../components/DraftEditor';
import { CardPhoto } from '../components/discover/CardPhoto';
import { MutualsRow } from '../components/MutualConnections';
import { NeedWayToReach } from '../components/NeedWayToReach';
import { ColdPitchLine } from '../components/people/ColdPitchLine';
import { DetectedMark } from '../components/people/DetectedMark';
import { DraftWaitCard } from '../components/people/DraftWaitCard';
import { HistoryLine, historyDay, historyWhen } from '../components/people/HistoryLine';
import { InPlanChip } from '../components/people/InPlanChip';
import { LinkedInHistory } from '../components/people/LinkedInHistory';
import { PersonFacts } from '../components/people/PersonFacts';
import {
  FindIntroButton,
  HiddenMark,
  PersonMenu,
  PersonMerged,
  PersonRelationship,
} from '../components/people/PersonManage';
import { PersonNoteCard } from '../components/people/PersonNoteCard';
import { PrepButton } from '../components/people/PrepButton';
import { PrepDeck } from '../components/people/PrepDeck';
import { prepLeft, stepFromAddress } from '../components/people/prepAddress';
import { ResearchDebrief } from '../components/people/ResearchDebrief';
import { STAGE_COLOR } from '../components/people/shared';
import { TieScoreCard } from '../components/people/TieScoreCard';
import { ownNoteEntries, TimelineNote } from '../components/people/TimelineNote';
import { GoodWaysIn, WaysIn } from '../components/people/WaysIn';
import { WhoTheyKnow } from '../components/people/WhoTheyKnow';
import { WritingToCard } from '../components/people/WritingToCard';
import { PersonAsks } from '../components/ReplyAsks';
import { ConfirmEarlyDone, chatTimeLabel, ScheduleChatDialog } from '../components/ScheduleChat';
import { StartWarmUpOffer } from '../components/StartWarmUp';
import { SuggestionCard } from '../components/SuggestionCard';
import { useDiscardDraft } from '../components/useDiscardDraft';
import { WarmUpCard } from '../components/WarmUpCard';
import { eventsWith, notesAbout } from '../db/reads';
import { db } from '../db/schema';
import { isMessageSuggestion, refreshPersonSummary } from '../engine/brief';
import {
  calendarInvitesAvailable,
  callLinkName,
  canInviteFor,
  sendCalendarInvite,
} from '../engine/calendarInvite';
import { contactOf, contactWords, inTouchAt } from '../engine/contact';
import { conversationWith } from '../engine/conversation';
import { composeDraft, discardDraft as discardDraftRow, lastInboundOf } from '../engine/drafts';
import { emailDraftFor } from '../engine/emailDraft';
import { enrichOnView } from '../engine/enrichment';
import { markActionItemDone } from '../engine/facts';
import { mailAddress } from '../engine/mailAddress';
import { moveChat } from '../engine/move';
import { checkNotesForPerson } from '../engine/notesCheck';
import { loadPersonHistory } from '../engine/personHistory';
import { moveChatGuarded, undoStageMove } from '../engine/pipeline';
import { personSummary, toYou } from '../engine/prep';
import { SUMMARY_RULES_AT } from '../engine/repair';
import { lastTouch, lastWarmUpStep, linkedInConnectedWords } from '../engine/search';
import { useSources } from '../engine/sources';
import { pullUntilHere } from '../engine/sourcing';
import { conversationCounts, groupTimeline, type TimelineEntry, type TimelineRow } from '../engine/timeline';
import { SUGGESTION_KIND_LABELS } from '../engine/today';
import { isServerUser } from '../integrations/orbitApi';
import { track } from '../lib/analytics';
import { useSession } from '../state/session';
import {
  Button,
  ButtonLink,
  Chip,
  cx,
  GmailLogo,
  LinkedInGlyph,
  NotFound,
  relDate,
  Select,
  Skeleton,
  SkeletonRows,
  Tabs,
  useToast,
  useWorking,
  Working,
} from '../ui';
import { SegmentedControl } from '../ui/SegmentedControl';

/**
 * The line under their name: their current position as their own LinkedIn profile states it (the truth about where
 * they work, plan 17 E), else their headline, title or company as Orbit has it.
 */
function positionLine(
  person: Pick<Person, 'headline' | 'currentTitle' | 'currentOrganizationRaw' | 'fieldSources'>,
): string | undefined {
  const fromLinkedIn =
    person.fieldSources?.currentTitle === 'linkedin_profile' ||
    person.fieldSources?.currentOrganizationId === 'linkedin_profile';
  if (fromLinkedIn && (person.currentTitle || person.currentOrganizationRaw))
    return [person.currentTitle, person.currentOrganizationRaw].filter(Boolean).join(' at ');
  return person.headline ?? person.currentTitle ?? person.currentOrganizationRaw;
}

/**
 * "Last touch 3 days ago"; else the warm-up step that was done ("Followed them on LinkedIn 2 days ago"); else "Connected
 * on LinkedIn in March 2024" when accepting a connection is all there has been: a connection is not a conversation, and
 * the People list and the chat say it in the same words (engine/search.ts, audit NU-13, PL-24).
 */
function lastTouchLabel(person: Person, tps: { kind: string }[], chat?: CoffeeChat): string {
  // what the whole mailbox says (plan 48), when it was worked out: the page itself holds the last months only
  if (person.contact || person.contactMark) {
    const v = contactOf(person, chat);
    const day = v.lastAt && relDate(v.lastAt);
    if (v.state === 'talked') return day ? `Last touch ${day}` : (contactWords(v) ?? 'You’ve talked');
    if (v.state === 'reached_out' && v.via !== 'request' && day) return `You wrote ${day}, no reply seen`;
    if (v.state === 'they_wrote' && day) return `They wrote ${day}`;
    if (v.state === 'group' && day) return `In a group with you ${day}`;
  } else if (tps.some((t) => t.kind !== 'linkedin_connected' && t.kind !== 'linkedin_engaged'))
    return `Last touch ${relDate(person.lastInteractionAt)}`;
  const step = lastWarmUpStep(chat);
  if (step) return `${step.words} ${relDate(step.at)}`;
  return linkedInConnectedWords(person) ?? 'Not in touch yet';
}

const shortDate = (iso: string) =>
  dateText(new Date(iso), 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });
/** A date to show only when it is one ("2026" or "earlier in 2026" from a source reads as Invalid Date). */
const realDate = (iso: string | undefined) =>
  iso && !Number.isNaN(Date.parse(iso)) ? shortDate(iso) : undefined;

const TP_ICON: Record<string, string> = {
  email_in: '↙',
  email_out: '↗',
  email_cc: 'cc',
  meeting: '☕',
  linkedin_in: 'in',
  linkedin_out: 'in',
  linkedin_connected: '+',
  linkedin_engaged: '♥',
  note: '✎',
  manual_log: '✓',
  intro_observed: '⇄',
};

const dayWords = (at: string) =>
  dateText(new Date(at), 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A back-and-forth on one channel as one row: when, how many each way, every message one click away. */
function ConversationRow({
  row,
  firstName,
}: {
  row: Extract<TimelineRow, { type: 'conversation' }>;
  firstName: string;
}) {
  const [open, setOpen] = useState(false);
  const from = dayWords(row.from);
  const to = dayWords(row.at);
  return (
    <HistoryLine at={row.at} testId="timeline-conversation">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group block text-left"
      >
        <span className="block text-[14.5px] font-medium group-hover:underline">{row.text}</span>
        <span className="block text-[14px] text-ink-2">
          {conversationCounts(row, firstName || 'them')} · {from === to ? from : `${from} to ${to}`}
        </span>
      </button>
      {open && (
        <ol
          className="mt-2 space-y-1.5 border-l border-line-2 pl-3"
          data-testid="timeline-conversation-messages"
        >
          {row.entries.map((e) => (
            <li key={e.at + e.kind} className="text-[13.5px]">
              <span className="text-ink-2">
                {e.kind.endsWith('_in') ? `From ${firstName || 'them'}` : 'From you'}
              </span>
              <span className="ml-2 text-ink-3">{historyWhen(e.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </HistoryLine>
  );
}

/** On a phone the photo card fills the screen: a draft opened from it is brought into view. */
const bringIntoView = (el: HTMLElement | null) => {
  if (!el) return;
  requestAnimationFrame(() => {
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.6) el.scrollIntoView({ block: 'start' });
  });
};

export function PersonPage() {
  const { id } = useParams();
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  // Prep is a deck over About now (docs/plan/22): an old link to the Prep tab opens it there
  const rawTab = params.get('tab');
  const askedTab =
    rawTab === 'prep' ? 'facts' : (rawTab as 'timeline' | 'conversation' | 'facts' | 'connections' | null);
  const prepOpen = params.get('prep') === '1' || rawTab === 'prep';
  // opened to add a note (a call's "Add a note", the timeline's): the person's one running note, never a new one
  const noteParam = params.get('note') ?? undefined;
  const [remembering, setRemembering] = useState(false);
  const nav = useNavigate();
  const discardWithUndo = useDiscardDraft(user);
  const toast = useToast();
  // null: looked it up and it is not there (merged, deleted, bad link); undefined: still loading.
  const found = useLiveQuery(async () => (id ? ((await db.people.get(id)) ?? null) : null), [id]);
  // Someone just added on the server may not be in this browser yet: look once more before saying they are not here
  const [looked, setLooked] = useState<string>();
  useEffect(() => {
    if (found !== null || !id || !user || looked === id) return;
    if (!isServerUser(user.id)) {
      setLooked(id);
      return;
    }
    let live = true;
    // two quick looks: long enough for a row just written, short enough that a dead link says so soon
    void pullUntilHere(user.id, [id], [0, 2200]).finally(() => live && setLooked(id));
    return () => {
      live = false;
    };
  }, [found, id, user?.id, looked]);
  const person = found === null && looked !== id ? undefined : found;
  const openedId = person?.id;
  useEffect(() => {
    if (openedId) track('person_opened');
  }, [openedId]);
  // the tab says who ("Hannah Brooks, Orbit"), not "Person, Orbit"
  const chats = useLiveQuery(() => (id ? db.chats.where('personId').equals(id).toArray() : []), [id]) ?? [];
  const tpsQ = useLiveQuery(() => (id ? db.touchpoints.where('personId').equals(id).toArray() : []), [id]);
  // a source that is off is hidden from the page too, its touches kept (plan 43 §3.2)
  const inUse = useSources(user?.id)?.inUse;
  const tps = useMemo(() => (tpsQ ?? []).filter((t) => keepTouch(t.kind, inUse ?? new Set())), [tpsQ, inUse]);
  const factsQ = useLiveQuery(
    () =>
      id
        ? db.facts
            .where('personId')
            .equals(id)
            .filter((f) => !f.deletedAt)
            .toArray()
        : [],
    [id],
  );
  const facts = factsQ ?? [];
  const items =
    useLiveQuery(() => (id ? db.actionItems.where('personId').equals(id).toArray() : []), [id]) ?? [];
  const drafts =
    useLiveQuery(() => (id ? db.outbound.where('personId').equals(id).toArray() : []), [id]) ?? [];
  // messages waiting on the student for this person: a drafted card (a thank-you after a note) and anything handed to
  // the mail app or LinkedIn that is not marked as sent yet, so leaving the page never loses the "I sent it" step
  const waiting =
    useLiveQuery(
      () =>
        id
          ? db.suggestions
              .where('personId')
              .equals(id)
              .filter((x) => x.status === 'pending' && isMessageSuggestion(x.kind))
              .toArray()
          : [],
      [id],
    ) ?? [];
  const tab = askedTab ?? 'timeline';
  // a reply Orbit drafted for them waits in the Messages tab's box; elsewhere on the page one line points to it
  const replyWaiting = newestReply(waiting);
  const edgesQ = useLiveQuery(
    // living in the same city is no reason to list someone here: an old same-city row is left out
    async () =>
      id
        ? withoutRetiredTies(
            await db.edges.where('personAId').equals(id).or('personBId').equals(id).toArray(),
          )
        : [],
    [id],
  );
  const edges = edgesQ ?? [];
  // a referral ask is offered only when something on record makes it fit: their offer to refer or pass the resume
  // along, or the student's application to their company
  const referralFits =
    useLiveQuery(async () => {
      if (!person || !user) return true;
      const org = (person.currentOrganizationRaw ?? '').trim().toLowerCase();
      const applying = org
        ? !!(await db.targetCompanies
            .where('userId')
            .equals(user.id)
            .filter(
              (t) =>
                (!!person.currentOrganizationId && t.organizationId === person.currentOrganizationId) ||
                t.nameRaw.trim().toLowerCase() === org,
            )
            .first())
        : false;
      return (
        applying ||
        facts.some(
          (f) =>
            f.type === 'offer' &&
            /\b(refer|referral|pass (along )?my (resume|name)|flag|put in a (good )?word|introduce me)\b/i.test(
              f.text,
            ),
        )
      );
    }, [person?.id, person?.currentOrganizationRaw, user?.id, facts.length]) ?? true;
  const neighbourIds = useMemo(
    () => edges.map((e) => (e.personAId === id ? e.personBId : e.personAId)),
    [edges, id],
  );
  const neighboursQ = useLiveQuery(
    () => (neighbourIds.length ? db.people.bulkGet(neighbourIds) : []),
    [neighbourIds.join(',')],
  );
  const neighbours = neighboursQ ?? [];
  // the tabs' own reads: until they answer, a tab shows its shape, never "No interactions yet"
  const tabsLoading =
    tpsQ === undefined || factsQ === undefined || edgesQ === undefined || neighboursQ === undefined;
  const notes = useLiveQuery(() => (id && user ? notesAbout(user.id, id) : []), [id, user?.id]) ?? [];
  const [composing, setComposing] = useState<MessageKind | undefined>(
    (params.get('draft') as MessageKind | null) ?? undefined,
  );
  const [draftId, setDraftId] = useState<string>();
  // each button works on its own: writing to them never holds up another button on the page
  const drafting = useWorking();
  const [sending, setSending] = useState(false);
  const busy = sending;
  // the summary rewrite has its own, so it never holds up writing to them
  const summarizing = useWorking();
  // no email and no LinkedIn: what was asked for waits here while they are added, and no draft is saved before
  const [needWay, setNeedWay] = useState<{
    kind: MessageKind;
    opts: { channel?: 'gmail' | 'linkedin' };
    key: string;
  }>();
  const [asking, setAsking] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [early, setEarly] = useState<string>();
  // a finished brief on them: the first message's composer then needs no "Research them first" link
  const hasBrief =
    useLiveQuery(
      async () =>
        id
          ? (await db.dossiers.where('personId').equals(id).toArray()).some(
              (d) => d.status === 'ready' || d.status === 'partial',
            )
          : false,
      [id],
    ) ?? false;
  const events =
    useLiveQuery(
      async () => (id && user ? (await eventsWith(user.id, id)).filter((e) => e.status !== 'cancelled') : []),
      [id, user?.id],
    ) ?? [];
  const resumeFacets =
    useLiveQuery(async () => {
      if (!user) return [];
      const current = (await db.resumes.where('userId').equals(user.id).toArray()).filter((r) => r.isCurrent);
      if (!current.length) return [];
      return db.resumeFacets
        .where('resumeId')
        .anyOf(current.map((r) => r.id))
        .toArray();
    }, [user?.id]) ?? [];
  const chat = chats.find((c) => !['archived'].includes(c.stage)) ?? chats[0];
  // how many messages the Messages tab holds (plan 25)
  const messageCount =
    useLiveQuery(
      async () => (user && id ? (await conversationWith(user.id, id)).length : 0),
      [user?.id, id, chat?.lastInboundAt, chat?.lastOutboundAt],
    ) ?? 0;
  // their last message, on the chat's email thread or on LinkedIn: "Write to" answers it only when it waits on an answer
  const lastInbound = useLiveQuery(
    async () => (await lastInboundOf(chat)) ?? null,
    [chat?.id, chat?.threadId, chat?.lastInboundAt],
  );
  // the summary is rewritten when something newer than it happened (a message sent, a note, a fact typed in), so it
  // never says "you haven't been in touch" after the first email went out
  const newestActivity = [...tps.map((t) => t.occurredAt), ...facts.map((f) => f.createdAt)]
    .filter((at) => at <= new Date().toISOString())
    .reduce((m, at) => (at > m ? at : m), '');
  // and when it was written under older rules (what counts as a touch, what makes someone an alum)
  const summaryStale =
    !!person?.summary &&
    (!person.summaryUpdatedAt ||
      person.summaryUpdatedAt < SUMMARY_RULES_AT ||
      newestActivity > person.summaryUpdatedAt);
  useEffect(() => {
    if (person && user && (!person.summary || summaryStale)) refreshPersonSummary(user, person.id);
  }, [person?.id, person?.summary, user, summaryStale]);
  // their LinkedIn profile is read when their page opens, when it is due and today's allowance has room (plan 17 E)
  useEffect(() => {
    if (person && user) {
      void enrichOnView(user, person.id);
      // an Orbit account: their whole history with the student, past the 180 days of networking mail kept here
      void loadPersonHistory(user, person.id);
      // a chat with them that just ended: the notetaker (or Zoom, or Meet) is asked for its notes now
      void checkNotesForPerson(user, person.id).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person?.id, user?.id]);
  const wantDraft = params.get('draft') as MessageKind | null;
  // a link to one draft the student started (from Drafts or Today) opens it in the composer
  const wantOpen = params.get('open');
  useEffect(() => {
    if (!wantOpen) return;
    const d = drafts.find((x) => x.id === wantOpen);
    if (!d) return;
    if (d.status === 'draft') {
      setDraftId(d.id);
      setComposing(d.kind);
    }
    setParams(
      (p) => {
        p.delete('open');
        return p;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantOpen, drafts.length]);
  // the way it goes, when a link says (a suggestion's check: "LinkedIn connection request to Lena" opens on LinkedIn)
  const wantChannel = params.get('channel');
  useEffect(() => {
    if (person && user && wantDraft && !draftId && !busy) {
      compose(wantDraft, {
        channel: wantChannel === 'gmail' || wantChannel === 'linkedin' ? wantChannel : undefined,
      });
      setParams(
        (p) => {
          p.delete('draft');
          p.delete('channel');
          return p;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person?.id, user?.id, wantDraft]);
  if (!user || person === undefined) return <PersonLoading />;
  if (person === null)
    return (
      <NotFound
        title="We can't find that person"
        body="They may have been merged with another record or removed, or the link is out of date."
        to="/people"
        linkLabel="Back to People"
      />
    );
  // a draft the student started here and has not sent: it waits for them, it is never written again from scratch
  const openDraftFor = (kind: MessageKind) =>
    drafts
      .filter((d) => d.kind === kind && d.status === 'draft')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  /** `key` names the clicked button, so it alone spins (`drafting.busy`). */
  const compose = async (
    kind: MessageKind,
    opts: { channel?: 'gmail' | 'linkedin' } = {},
    key = `compose:${kind}`,
  ) => {
    // a draft the page already has is reopened without a round trip; the engine reads the database for the rest
    const started = openDraftFor(kind);
    if (started) {
      setDraftId(started.id);
      setComposing(kind);
      return;
    }
    await drafting.run(key, `Writing to ${person.firstName}…`, async () => {
      const r = await composeDraft(user, person.id, kind, { ...opts, chat: chat ?? null });
      // nothing to send to: ask for an email or a LinkedIn link first; nothing was written
      if (r.kind === 'no_way_to_reach') {
        setNeedWay({ kind, opts, key });
        return;
      }
      if (r.kind !== 'draft') return;
      setDraftId(r.draft.id);
      // the thread may call for another kind (a bump to someone who answered is the scheduling reply)
      setComposing(r.draft.kind);
    });
  };
  /** Their address on this page: Orbit's own email to them opens in the composer here, not the computer's mail app. */
  const emailThem = () =>
    drafting.run('compose:email', `Writing to ${person.firstName}…`, async () => {
      const r = await emailDraftFor(user, person.id);
      if (r.kind !== 'draft') return;
      setDraftId(r.draft.id);
      setComposing(r.draft.kind);
    });
  const draft = drafts.find((d) => d.id === draftId);
  /** A stage set on this page is said, with Undo: a slip of the select never strands the chat in the wrong stage. */
  const saidMoved = (chatId: string, from: CoffeeChat['stage'], to: CoffeeChat['stage']) =>
    toast.push({
      text: `Moved ${person.firstName} to ${STAGE_LABELS[to]}.`,
      action: { label: 'Undo', onClick: () => void undoStageMove(chatId, from) },
      ttl: 6000,
    });
  const markDone = async (c: CoffeeChat) => {
    const from = c.stage;
    if ((await moveChat(user, c, 'completed', 'user:select', { later: true })) === 'applied')
      saidMoved(c.id, from, 'completed');
  };
  /** Drop a draft the student started; `quiet` when nothing of theirs is in it, otherwise with an Undo. */
  const discardDraft = async (id: string, quiet = false) => {
    const d = quiet ? undefined : drafts.find((x) => x.id === id);
    if (d) await discardWithUndo(d);
    else await discardDraftRow(id);
    if (id === draftId) {
      setComposing(undefined);
      setDraftId(undefined);
    }
  };
  const send = async (body: string, subject?: string) => {
    if (!draft) return;
    setSending(true);
    try {
      // the composer stays open: it shows the undo window, the hand-off confirmation, or why it was not sent
      return await runApproval(user, draft, body, subject, toast, person.firstName);
    } finally {
      setSending(false);
    }
  };
  // every note the student saved is a row, with its words: a note that only names them makes no touch, so this is the
  // one place it shows (audit V-1); the "Notes: Chat with ..." touch a note raised is that same row
  const noteRows: TimelineEntry[] = ownNoteEntries(notes, person.notes, TP_ICON.note ?? '✎');
  const noteIds = new Set(noteRows.map((n) => n.noteId));
  const timeline: TimelineEntry[] = [
    ...noteRows,
    ...tps
      .filter((t) => !(t.kind === 'note' && t.refTable === 'notes' && noteIds.has(t.refId ?? '')))
      .map((t) => ({
        at: t.occurredAt,
        text: t.summary ?? TOUCHPOINT_LABELS[t.kind] ?? 'Interaction',
        icon: TP_ICON[t.kind] ?? '•',
        kind: t.kind,
      })),
    // a sent message already logged as a touchpoint ("Email: <subject>") is one entry, not two
    ...drafts
      .filter((d) => d.status === 'sent' && !tps.some((t) => t.refTable === 'outbound' && t.refId === d.id))
      .map((d) => ({
        at: d.sentAt!,
        text: `${MESSAGE_KIND_LABELS[d.kind]} sent ${d.channel === 'linkedin' ? 'on LinkedIn' : d.channel === 'gmail' ? 'by email' : 'as copied text'}`,
        icon: '↗',
        kind: 'sent',
      })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const openItems = items.filter((i) => i.status === 'open');
  // a connection is not a conversation: until there is one, History opens with the ways in
  const neverTalked = timeline.every((t) => t.kind === 'linkedin_connected');
  const nextEvent = events
    .filter((e) => new Date(e.endAt).getTime() > Date.now())
    .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  // the booked chat's time has passed and the chat has not moved on yet: say so, not "the time is not set"
  const pastEvent =
    chat?.stage === 'scheduled' && !nextEvent && chat.scheduledEventId
      ? events.find((e) => e.id === chat.scheduledEventId && e.status !== 'cancelled')
      : undefined;
  const liveSummary = person.summary
    ? undefined
    : personSummary({ user, person, facts, touchpoints: tps, now: new Date() });
  const summary = person.summary ?? liveSummary?.summary;
  const talkingPoints = person.summary ? person.talkingPoints : liveSummary?.talkingPoints;
  return (
    // overflow-wrap is inherited: a fact, a note or a subject that is one long word or link breaks where it is
    <div className="[overflow-wrap:anywhere]">
      <BackLink />
      <div className="grid grid-cols-1 items-start gap-8 @4xl:grid-cols-[336px_minmax(0,1fr)] @4xl:gap-14">
        <div className="min-w-0">
          {/* the photo card: who they are, writing to them, how things stand, and the student's notes. In a middling
            width the photo sits beside the rest; on a phone and on a laptop it is on top */}
          <section
            className="rounded-[22px] border border-line-2 bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.03)] @xl:grid @xl:grid-cols-[250px_minmax(0,1fr)] @4xl:block"
            aria-label={person.displayName}
            data-testid="person-header"
          >
            <div className="relative h-[250px] overflow-hidden rounded-t-[21px] @xl:h-full @xl:rounded-tr-none @xl:rounded-l-[21px] @4xl:h-auto @4xl:aspect-square @4xl:rounded-b-none @4xl:rounded-t-[21px]">
              <CardPhoto src={person.photoUrl} id={person.id} large className="!absolute inset-0" />
              <div
                className="absolute inset-0 bg-[linear-gradient(180deg,transparent_48%,rgba(0,0,0,0.42)_72%,rgba(0,0,0,0.82))]"
                aria-hidden
              />
              <div className="absolute inset-x-5 bottom-[18px] text-white">
                <h1 className="text-[25px] font-medium leading-tight tracking-[-0.01em]">
                  {person.displayName}
                </h1>
                <p className="mt-1.5 flex items-start gap-2 text-[14.5px] leading-snug">
                  <PersonCompanyLogo person={person} size={18} />
                  <span
                    className="min-w-0 line-clamp-2"
                    data-testid="person-position"
                    title={positionLine(person)}
                  >
                    {positionLine(person)}
                  </span>
                </p>
              </div>
            </div>
            <div className="min-w-0">
              <div className="p-5">
                <div className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <Button
                      variant="glass"
                      size="sm"
                      disabled={busy}
                      loading={drafting.isBusy('write')}
                      onClick={() => {
                        // the stage and the calendar together: no check-in minutes after a thank-you
                        const next = composeKindFor(chat, new Date(), {
                          lastInbound: lastInbound ?? undefined,
                          timezone: user?.timezone,
                          talkedAt: inTouchAt(person, lastTouch(person)),
                        });
                        if ('wait' in next)
                          toast.push({
                            text:
                              next.wait.reason === 'away' && next.wait.until
                                ? `${person.firstName} is away. A follow-up fits from ${dateText(new Date(next.wait.until), 'en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: user?.timezone })}, once they have had a couple of days back, and Orbit will suggest it then.`
                                : next.wait.reason === 'too_soon' && next.wait.until
                                  ? `You wrote to ${person.firstName} ${relTime(next.wait.since, new Date())}. A follow-up fits from ${dateText(new Date(next.wait.until), 'en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: user?.timezone })}, and Orbit will suggest it then.`
                                  : `You wrote to ${person.firstName} ${relTime(next.wait.since, new Date())}. A check-in fits in a few weeks, and Orbit will suggest one.`,
                            tone: 'neutral',
                            ttl: 6000,
                          });
                        else compose(next.kind, {}, 'write');
                      }}
                      data-testid="person-write"
                    >
                      Write to {person.firstName}
                    </Button>
                  </div>
                  {person.linkedinUrl && (
                    <a
                      href={linkedInProfileUrl(person.linkedinUrl, person.linkedinMemberId)}
                      target="_blank"
                      rel="noreferrer"
                      className={ICON_LINK}
                      aria-label={`${person.firstName} on LinkedIn`}
                      title="Open their LinkedIn"
                      data-testid="person-linkedin"
                    >
                      <LinkedInGlyph size={18} />
                    </a>
                  )}
                  {person.primaryEmail && (
                    <button
                      type="button"
                      onClick={() => void emailThem()}
                      disabled={busy}
                      className={cx(ICON_LINK, 'disabled:cursor-wait')}
                      title={`Write an email to ${person.firstName} (${mailAddress(person)})`}
                      data-testid="person-email"
                    >
                      <GmailLogo size={20} />
                      <span className="sr-only">{mailAddress(person)}</span>
                    </button>
                  )}
                  <PersonMenu person={person} onFacts={() => setRemembering(true)} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 empty:hidden">
                  {/* a LinkedIn connection request, with its note and follow-up, when the one rule says Connect. Not while
                a warm-up is on: it ends with that request, and its card has "Send request now" */}
                  {!(chat?.warmUp && chat.stage === 'warming') && (
                    <ConnectButton
                      personId={person.id}
                      first={person.firstName || person.displayName}
                      size="sm"
                      variant="glass"
                    />
                  )}
                  {/* while a draft is open here, the option is beside its Send (WarmUpFirst) */}
                  {!composing && <StartWarmUpOffer personId={person.id} chat={chat} />}
                  {/* who could introduce them, under Who they know */}
                  <FindIntroButton
                    person={person}
                    onFindIntro={() => setParams({ tab: 'connections' }, { replace: true })}
                  />
                </div>
                {/* what is out of the ordinary about them; nothing for most people */}
                <div className="mt-3 flex flex-col items-start gap-1.5 empty:hidden">
                  <HiddenMark person={person} />
                  {person.isAlumni && !person.school && <Chip tone="accent">{user.school} alum</Chip>}
                  <InPlanChip userId={user.id} personId={person.id} />
                  {chat && <DetectedMark chat={chat} firstName={person.firstName} />}
                  <ColdPitchLine person={person} />
                </div>
                {chat && (chat.stage === 'scheduled' || nextEvent) && (
                  <div
                    className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[14px]"
                    data-testid="person-chat-time"
                  >
                    {nextEvent ? (
                      <>
                        <span>
                          Chat <span className="font-medium">{chatTimeLabel(nextEvent.startAt)}</span> (
                          {relDate(nextEvent.startAt)})
                        </span>
                        <button
                          type="button"
                          className="text-[13px] text-ink-3 underline underline-offset-2 hover:text-ink"
                          onClick={() => setAsking(true)}
                        >
                          Change the time
                        </button>
                        {nextEvent.inviteSentAt ? (
                          <span className="text-[13px] text-good" data-testid="person-invite-sent">
                            Invite sent
                            {nextEvent.conferenceUrl && (
                              <>
                                {' · '}
                                <a
                                  href={nextEvent.conferenceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="underline underline-offset-2"
                                >
                                  {callLinkName(nextEvent.conferenceUrl).replace(/^l/, 'L')}
                                </a>
                              </>
                            )}
                          </span>
                        ) : (
                          canInviteFor(nextEvent) &&
                          !!person.primaryEmail &&
                          calendarInvitesAvailable(user) && (
                            <Button
                              size="sm"
                              variant="glass"
                              onClick={async () => {
                                if (inviting) return;
                                setInviting(true);
                                // said at once; Google's answer comes behind, and only a refusal or a note about the
                                // call link needs a second line
                                toast.push({
                                  text: `On your calendar. The invite is on its way to ${person.firstName}.`,
                                  tone: 'good',
                                });
                                try {
                                  const r = await sendCalendarInvite(user, chat);
                                  if (!r.ok) toast.push({ text: r.message, tone: 'bad', ttl: 9000 });
                                  else if (r.linkNote) toast.push({ text: r.linkNote, ttl: 9000 });
                                } finally {
                                  setInviting(false);
                                }
                              }}
                              title={`Add it to your Google Calendar and email ${person.firstName} the invite, with your call link`}
                              data-testid="person-send-invite"
                            >
                              Send invite
                            </Button>
                          )
                        )}
                      </>
                    ) : pastEvent ? (
                      <>
                        <span data-testid="person-chat-past">
                          Your chat was{' '}
                          <span className="font-medium">{chatTimeLabel(pastEvent.startAt)}</span>.
                        </span>
                        <ButtonLink to={`/notes/new?person=${person.id}`} size="sm" variant="glass">
                          Add notes
                        </ButtonLink>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void markDone(chat)}
                          data-testid="person-mark-done"
                        >
                          Mark it done
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="text-warn">Your chat is booked, but the time is not set.</span>
                        <Button
                          size="sm"
                          variant="glass"
                          onClick={() => setAsking(true)}
                          data-testid="person-set-time"
                        >
                          Set the time
                        </Button>
                      </>
                    )}
                  </div>
                )}
                <div className="mt-5 space-y-[18px]">
                  <TieScoreCard person={person} userId={user.id} />
                  {chat && (
                    // the stage opens the stages to move the chat to
                    <label
                      className="relative flex items-center justify-between gap-3 rounded-[4px] cursor-pointer text-ink-2 hover:text-ink focus-within:ring-2 focus-within:ring-ink/20"
                      title="Move this chat to another stage"
                      data-testid="person-stage"
                    >
                      <span className="text-[14px] text-ink">Stage</span>
                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ background: STAGE_COLOR[chat.stage] }}
                        />
                        {/* a warm-up whose request went reads as that, not as still going */}
                        {chat.stage === 'warming' && chat.connectionRequestedAt
                          ? 'Request sent'
                          : chat.stage === 'warming' && chat.warmUp?.auto?.status === 'done'
                            ? 'Warmed up'
                            : STAGE_LABELS[chat.stage]}
                        <ChevronDown size={14} aria-hidden className="-ml-0.5 text-ink-3" />
                      </span>
                      <div className="absolute inset-0 opacity-0">
                        <Select
                          value={chat.stage}
                          onChange={async (e) => {
                            const to = e.target.value as CoffeeChat['stage'];
                            // a chat still ahead is not done yet: ask before drafting a thank-you for it
                            const r = await moveChatGuarded(user, chat, to, 'user:select', { later: true });
                            if (r.outcome === 'meeting_ahead') setEarly(r.meetingAt);
                            else if (r.outcome === 'applied') {
                              if (r.needsTime) setAsking(true);
                              saidMoved(chat.id, r.from, to);
                            }
                          }}
                          className="h-full w-full"
                          aria-label="Chat stage"
                        >
                          {Object.entries(STAGE_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </div>
                    </label>
                  )}
                  <WritingToCard user={user} person={person} />
                  <PersonRelationship person={person} />
                  <MutualsRow
                    user={user}
                    person={person}
                    onOpen={() => setParams({ tab: 'connections' }, { replace: true })}
                  />
                </div>
              </div>
              <div className="border-t border-line-2 px-5 pb-5 pt-4">
                <PersonNoteCard
                  user={user}
                  person={person}
                  tz={user.timezone}
                  focus={noteParam ? (noteParam === '1' ? true : noteParam) : undefined}
                  focusTick={0}
                />
              </div>
            </div>
          </section>
          {chat?.warmUp && (
            <div className="rail-flat mt-6 px-1">
              <WarmUpCard user={user} person={person} chat={chat} />
            </div>
          )}
        </div>
        <div className="min-w-0">
          {remembering && (
            <PersonFacts
              person={person}
              userId={user.id}
              facts={facts}
              onClose={() => setRemembering(false)}
            />
          )}
          {prepOpen && (
            <PrepDeck
              person={person}
              chat={chat}
              chats={chats}
              event={nextEvent ?? pastEvent}
              facts={facts}
              timeline={timeline}
              items={items}
              resumeFacets={resumeFacets}
              step={stepFromAddress(params.get('step'))}
              // the card is in the address; turning cards replaces the entry, so Back still closes the deck once
              onStep={(kind) => {
                if (prepLeft()) return;
                const next = new URLSearchParams(params);
                next.set('step', kind);
                setParams(next, { replace: true, state: window.history.state?.usr ?? undefined });
              }}
              onClose={() => {
                // opened by the button on this page: closing is going back to the page as it was
                if ((window.history.state as { usr?: { prepHere?: boolean } } | null)?.usr?.prepHere)
                  return nav(-1);
                const next = new URLSearchParams(params);
                next.delete('prep');
                next.delete('step');
                if (next.get('tab') === 'prep') next.set('tab', 'facts');
                // closing is not a new page: Back from here leaves the profile, it does not open the deck again
                setParams(next, { replace: true });
              }}
            />
          )}
          {asking && chat && (
            <ScheduleChatDialog
              chat={chat}
              firstName={person.firstName}
              current={nextEvent?.startAt}
              onClose={() => setAsking(false)}
            />
          )}
          {early && chat && (
            <ConfirmEarlyDone
              firstName={person.firstName}
              at={early}
              onClose={() => setEarly(undefined)}
              onConfirm={async () => {
                setEarly(undefined);
                await markDone(chat);
              }}
            />
          )}
          <NeedWayToReach
            open={!!needWay}
            person={person}
            onClose={() => setNeedWay(undefined)}
            onSaved={async () => {
              const again = needWay;
              setNeedWay(undefined);
              if (again) await compose(again.kind, again.opts, again.key);
            }}
          />
          <PersonAsks personId={person.id} />
          {(() => {
            const cardDrafts = new Set(waiting.map((w) => w.outboundMessageId).filter(Boolean));
            const handedOff = drafts.filter(
              (d) => d.status === 'handed_off' && d.id !== draft?.id && !cardDrafts.has(d.id),
            );
            // a reply Orbit drafted waits in the Messages tab's box, where the conversation is; only a first message or a
            // warm-up step keeps a card up here
            const cards = waiting.filter(
              (w) => !composesHere(w) && (!draft || w.outboundMessageId !== draft.id),
            );
            // drafts the student started here (Write to, the Map, Discover) and has not sent: they wait here and on Drafts
            const started = drafts
              .filter((d) => d.status === 'draft' && !d.suggestionId && d.id !== draft?.id)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            if (!cards.length && !handedOff.length && !started.length) return null;
            // a message kept for after a LinkedIn request waits on them, not on the student
            const onThem =
              !cards.length &&
              !handedOff.length &&
              started.every((d) => afterAcceptState(d, person) === 'waiting');
            return (
              <div className="mb-5 space-y-3" data-testid="person-waiting">
                <div className="text-[12px] uppercase tracking-wide text-ink-3">
                  {onThem ? `Waiting on ${person.firstName}` : 'Waiting on you'}
                </div>
                {/* as on Drafts: one compact row, and a click anywhere on it opens the draft in the composer below
                (its Close brings the row back, with what was typed); Discard is a quiet link on hover or focus */}
                {started.map((d) => (
                  <DraftWaitCard
                    key={d.id}
                    draft={d}
                    person={person}
                    off={offPipeline(chats)}
                    plainLine={`${MESSAGE_KIND_LABELS[d.kind]} you started ${relDate(d.createdAt)}, not sent yet.`}
                    openLabel={`Open the ${MESSAGE_KIND_LABELS[d.kind].toLowerCase()} you started to ${person.firstName}`}
                    onOpen={() => {
                      setDraftId(d.id);
                      setComposing(d.kind);
                    }}
                    onDiscard={() => discardDraft(d.id)}
                  />
                ))}
                {cards.map((w) => (
                  <SuggestionCard key={w.id} s={w} compact onPersonPage />
                ))}
                {handedOff.map((d) => (
                  <div key={d.id}>
                    <div className="text-[13px] text-ink-2 mb-1.5">
                      {MESSAGE_KIND_LABELS[d.kind]} you {handoffWhere(d)}{' '}
                      {relDate(d.approvedAt ?? d.createdAt)}. Did it go out?
                    </div>
                    <OutboxStatus draft={d} />
                  </div>
                ))}
              </div>
            );
          })()}
          {composing && draft && (
            // one card of its own, edge to edge, so it never runs into the tabs under it
            <section
              className="mb-8 rounded-[var(--radius-card)] border border-line bg-canvas shadow-[var(--shadow-card)]"
              aria-label={`${MESSAGE_KIND_LABELS[composing]} to ${person.displayName}`}
              ref={bringIntoView}
              data-testid="person-composer"
            >
              <DraftEditor
                draft={draft}
                thread
                card={{
                  aside: composing === 'outreach' &&
                    !hasBrief &&
                    !tps.some((t) => t.kind !== 'linkedin_connected') && (
                      <Link
                        to={`/people/${person.id}?tab=facts`}
                        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-line px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 pointer-coarse:h-9"
                        title={`Read up on ${person.firstName || 'them'} before you write`}
                        aria-label="Research them first"
                        data-testid="compose-research-first"
                      >
                        <Telescope size={13} aria-hidden />
                        <span className="max-sm:hidden">Research</span>
                      </Link>
                    ),
                  // one kind only: nothing to switch to, so no control that looks like one (it used to restart the draft)
                  under: composeKinds(chat?.stage, composing, { referral: referralFits }).length > 1 && (
                    <SegmentedControl
                      label="Kind of message"
                      value={composing}
                      onChange={(k) => {
                        // the draft being left keeps the student's words (it waits under Waiting on you); an untouched
                        // one is dropped
                        if (draft.status === 'draft' && !draft.bodyFinal && !draft.suggestionId)
                          discardDraft(draft.id, true);
                        compose(k);
                      }}
                      options={composeKinds(chat?.stage, composing, { referral: referralFits }).map((k) => ({
                        value: k,
                        label: MESSAGE_KIND_LABELS[k],
                        disabled: busy || draft.status !== 'draft',
                        busy: drafting.isBusy(`compose:${k}`),
                        testId: `compose-kind-${k}`,
                      }))}
                    />
                  ),
                }}
                onApprove={send}
                onCancel={({ kept }) => {
                  // a first message nobody wrote anything in is dropped; one with the student's words waits for them
                  if (!kept && draft.status === 'draft' && !draft.suggestionId) discardDraft(draft.id, true);
                  setComposing(undefined);
                  setDraftId(undefined);
                }}
                busy={busy}
              />
            </section>
          )}

          <Tabs
            variant="line"
            roomy
            value={tab}
            onChange={(v) => setParams({ tab: v }, { replace: true })}
            items={[
              { value: 'timeline', label: 'History' },
              { value: 'conversation', label: 'Messages' },
              { value: 'facts', label: 'About' },
              { value: 'connections', label: 'Who they know' },
            ]}
            trailing={<PrepButton event={nextEvent ?? pastEvent} variant="tab" />}
          />
          {replyWaiting && tab !== 'conversation' && (
            <div
              className="mb-7 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-ink-2"
              data-testid="person-reply-waiting"
            >
              <span>
                Orbit drafted your next message to {person.firstName}
                {SUGGESTION_KIND_LABELS[replyWaiting.kind]
                  ? `: ${SUGGESTION_KIND_LABELS[replyWaiting.kind].label}`
                  : ''}
                .
              </span>
              <button
                type="button"
                className="underline underline-offset-2 hover:text-ink pointer-coarse:min-h-11"
                onClick={() => setParams({ tab: 'conversation' }, { replace: true })}
                data-testid="person-reply-open"
              >
                Review it in Messages
              </button>
            </div>
          )}
          {tab === 'timeline' && (
            <div className="space-y-8">
              {openItems.length > 0 && (
                <ul className="space-y-3" aria-label="You promised">
                  {openItems.map((i) => (
                    <li
                      key={i.id}
                      className="flex items-center gap-4 rounded-[18px] border border-line-2 bg-canvas px-5 py-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                      data-testid="person-promise"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-medium">{promiseText(i.text, person.firstName)}</div>
                        <div className="mt-0.5 text-[14px] text-ink-2">
                          You promised {historyDay(i.createdAt)}
                          {i.dueAt ? `, due ${relDate(i.dueAt)}` : ''}
                        </div>
                      </div>
                      <Button
                        variant="glass"
                        size="sm"
                        className="shrink-0"
                        aria-label={`Mark done: ${i.text}`}
                        onClick={() => markActionItemDone(i.id)}
                      >
                        Done
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {!tabsLoading && neverTalked && <WaysIn user={user} person={person} points={talkingPoints} />}
              {tabsLoading ? (
                <SkeletonRows rows={4} avatar={0} testId="timeline-loading" />
              ) : timeline.length === 0 ? (
                <p className="text-[14.5px] text-ink-3" data-testid="timeline-empty">
                  Nothing between you two yet.
                </p>
              ) : (
                <ol className="space-y-6">
                  {groupTimeline(timeline, person.firstName || person.displayName)
                    .slice(0, 100)
                    .map((t, i) =>
                      t.type === 'conversation' ? (
                        <ConversationRow key={`${t.kind}-${t.at}`} row={t} firstName={person.firstName} />
                      ) : t.noteId ? (
                        <TimelineNote key={t.noteId} user={user} noteId={t.noteId} text={t.text} at={t.at} />
                      ) : (
                        <HistoryLine key={i} at={t.at} testId="timeline-item">
                          <div className="text-[14.5px] font-medium">{t.text}</div>
                        </HistoryLine>
                      ),
                    )}
                </ol>
              )}
              {chats.length > 1 && (
                <section>
                  <h2 className="section-title mb-4">Past chats</h2>
                  <ol className="space-y-3">
                    {[...chats]
                      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                      .map((c) => (
                        <HistoryLine key={c.id} at={c.createdAt} testId="person-past-chat">
                          <span className="text-[14.5px]">{STAGE_LABELS[c.stage]}</span>
                        </HistoryLine>
                      ))}
                  </ol>
                </section>
              )}
            </div>
          )}
          {tab === 'conversation' && <Conversation person={person} />}
          {tab === 'facts' && (
            // a summary, then every job and school, then the research: what the student knows is in their notes
            <div className="about-sections">
              <section>
                <div className="mb-3 flex items-center gap-1.5">
                  <h2 className="section-title">Summary</h2>
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink-2 disabled:cursor-progress"
                    disabled={!!summarizing.busy}
                    aria-busy={!!summarizing.busy || undefined}
                    aria-label="Refresh summary"
                    onClick={() =>
                      void summarizing.run('summary', `Rewriting the summary of ${person.firstName}…`, () =>
                        refreshPersonSummary(user, person.id),
                      )
                    }
                    title="Rewrite this summary from the latest emails, meetings and notes"
                  >
                    {summarizing.busy ? <Working /> : <RefreshCw size={14} strokeWidth={1.75} aria-hidden />}
                  </button>
                </div>
                <p className="text-[14.5px] text-ink-2 leading-relaxed" data-testid="person-summary">
                  {summary}
                </p>
              </section>
              <LinkedInHistory person={person} />
              <ResearchDebrief person={person} userId={user.id} />
              {!neverTalked && !!talkingPoints?.length && (
                <GoodWaysIn title="Worth bringing up" points={talkingPoints} />
              )}
              <section>
                <h2 className="section-title mb-4">Details</h2>
                <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-3 text-[14.5px] @xl:grid-cols-[150px_minmax(0,1fr)]">
                  {[
                    ['Email', mailAddress(person)],
                    ['Lives in', person.location],
                    ['You two', lastTouchLabel(person, tps, chat)],
                  ]
                    .filter(([, v]) => v)
                    .map(([k, v]) => (
                      <Fragment key={k}>
                        <dt className="text-ink-3">{k}</dt>
                        <dd>{v}</dd>
                      </Fragment>
                    ))}
                </dl>
              </section>
              {notes.some((n) => n.source !== 'manual') && (
                <section>
                  <h2 className="section-title mb-4">From your calls</h2>
                  {notes
                    .filter((n) => n.source !== 'manual')
                    .map((n) => (
                      <details key={n.id} className="border border-line rounded-lg p-3 mb-2">
                        <summary className="cursor-pointer text-[13.5px] font-medium">
                          {n.title}{' '}
                          <span className="text-ink-3 font-normal">
                            · {shortDate(n.occurredAt)} · {NOTE_SOURCE_LABELS[n.source] ?? 'Note'}
                          </span>
                        </summary>
                        <p className="text-[13px] text-ink-2 mt-2 whitespace-pre-line">
                          {n.summary ?? n.rawText.slice(0, 600)}
                        </p>
                      </details>
                    ))}
                </section>
              )}
              <PersonMerged person={person} />
            </div>
          )}
          {tab === 'connections' && (
            <WhoTheyKnow
              user={user}
              person={person}
              loading={tabsLoading}
              others={edges.flatMap((e) => {
                const other = neighbours.find(
                  (p) => p && p.id === (e.personAId === id ? e.personBId : e.personAId),
                );
                return other ? [{ edge: e, person: other }] : [];
              })}
            />
          )}
        </div>
      </div>
    </div>
  );
}

const ICON_LINK =
  'inline-flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25';

/** The person's page while their record loads: the photo card and the tabs in outline. */
function PersonLoading() {
  return (
    <div
      className="loading-in"
      role="status"
      aria-busy="true"
      aria-label="Loading"
      data-testid="person-loading"
    >
      <Skeleton className="h-3 w-16 mb-6" />
      <div className="grid grid-cols-1 items-start gap-8 @4xl:grid-cols-[336px_minmax(0,1fr)] @4xl:gap-14">
        <div className="overflow-hidden rounded-[22px] border border-line-2 bg-canvas">
          <Skeleton className="h-[250px] w-full rounded-none @4xl:h-auto @4xl:aspect-square" />
          <div className="space-y-5 p-5">
            <Skeleton className="h-9 w-32 rounded-full" />
            <Skeleton className="h-1.5 w-full" />
            <Skeleton className="h-3 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
        </div>
        <div>
          <div className="mb-6 flex gap-7 border-b border-line-2 pb-3.5">
            {[52, 68, 42, 96].map((w) => (
              <Skeleton key={w} className="h-3" style={{ width: w }} />
            ))}
          </div>
          <SkeletonRows rows={5} avatar={0} />
        </div>
      </div>
    </div>
  );
}
