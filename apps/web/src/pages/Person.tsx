import {
  CHANNEL_LABELS,
  type CoffeeChat,
  composeKindFor,
  composeKinds,
  conflictingFacts,
  FACT_TYPE_LABELS,
  keepTouch,
  linkedInProfileUrl,
  MESSAGE_KIND_LABELS,
  type MessageKind,
  NOTE_SOURCE_LABELS,
  type Person,
  promiseText,
  RELATIONSHIP_LABELS,
  relTime,
  STAGE_LABELS,
  TIE_BAND_LABELS,
  TOUCHPOINT_LABELS,
  tieBand,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, History, Linkedin, Mail, NotebookPen, Plus, Trash2, Waypoints } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { BackLink } from '../components/BackLink';
import { PersonCompanyLogo } from '../components/CompanyLogo';
import { Conversation, composesHere } from '../components/Conversation';
import { DraftEditor, handoffWhere, OutboxStatus } from '../components/DraftEditor';
import { MutualConnections } from '../components/MutualConnections';
import { NeedWayToReach } from '../components/NeedWayToReach';
import { ColdPitchAction, ColdPitchLine } from '../components/people/ColdPitchLine';
import { DetectedMark } from '../components/people/DetectedMark';
import { DismissDetails } from '../components/people/DismissDetails';
import { DossierCard } from '../components/people/DossierCard';
import { InPlanChip } from '../components/people/InPlanChip';
import { LinkedInHistory } from '../components/people/LinkedInHistory';
import { PersonIntros } from '../components/people/PersonIntros';
import { PersonNoteCard } from '../components/people/PersonNoteCard';
import { PrepButton } from '../components/people/PrepButton';
import { PrepDeck } from '../components/people/PrepDeck';
import { ResearchDebrief } from '../components/people/ResearchDebrief';
import { STAGE_COLOR, StrengthDots } from '../components/people/shared';
import { TieScoreCard } from '../components/people/TieScoreCard';
import { PersonAsks } from '../components/ReplyAsks';
import { ConfirmEarlyDone, chatTimeLabel, ScheduleChatDialog } from '../components/ScheduleChat';
import { PersonSocialCard, SocialHandles } from '../components/SocialPeople';
import { StartWarmUpOffer, useStartWarmUp } from '../components/StartWarmUp';
import { SuggestionCard } from '../components/SuggestionCard';
import { useAutoWarmUp, WarmUpCard } from '../components/WarmUpCard';
import { db } from '../db/schema';
import { isMessageSuggestion, refreshPersonSummary } from '../engine/brief';
import {
  calendarInvitesAvailable,
  callLinkName,
  canInviteFor,
  sendCalendarInvite,
} from '../engine/calendarInvite';
import { conversationWith } from '../engine/conversation';
import { composeDraft, discardDraft as discardDraftRow, lastInboundOf, restoreDraft } from '../engine/drafts';
import { enrichOnView } from '../engine/enrichment';
import {
  addFact,
  deleteFact,
  MANUAL_FACT_TYPES,
  type ManualFactType,
  markActionItemDone,
  restoreFact,
} from '../engine/facts';
import { moveChat } from '../engine/move';
import { checkNotesForPerson } from '../engine/notesCheck';
import { isOwnFact } from '../engine/ownFacts';
import { hidePerson, setRelationshipType, unhidePerson } from '../engine/people';
import { loadPersonHistory } from '../engine/personHistory';
import { moveChatGuarded, undoStageMove } from '../engine/pipeline';
import { personSummary, toYou } from '../engine/prep';
import { SUMMARY_RULES_AT } from '../engine/repair';
import { lastTouch, lastWarmUpStep, linkedInConnectedWords } from '../engine/search';
import { useSources } from '../engine/sources';
import { pullUntilHere } from '../engine/sourcing';
import { conversationCounts, groupTimeline, type TimelineRow } from '../engine/timeline';
import { SUGGESTION_KIND_LABELS } from '../engine/today';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import {
  Avatar,
  Button,
  ButtonLink,
  Card,
  Chip,
  cx,
  Modal,
  NotFound,
  relDate,
  Select,
  Skeleton,
  SkeletonRows,
  SkeletonText,
  StateCard,
  Tabs,
  useToast,
  useWorking,
  Working,
} from '../ui';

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
function lastTouchLabel(
  person: Pick<Person, 'lastInteractionAt' | 'linkedinConnectedOn'>,
  tps: { kind: string }[],
  chat?: Parameters<typeof lastWarmUpStep>[0],
): string {
  const talked = tps.some((t) => t.kind !== 'linkedin_connected' && t.kind !== 'linkedin_engaged');
  if (talked) return `Last touch ${relDate(person.lastInteractionAt)}`;
  const step = lastWarmUpStep(chat);
  if (step) return `${step.words} ${relDate(step.at)}`;
  return linkedInConnectedWords(person) ?? 'Not in touch yet';
}

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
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

const timelineWhen = (at: string) =>
  new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const dayWords = (at: string) =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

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
    <li className="pl-5" data-testid="timeline-conversation">
      <span className="absolute -left-[9px] w-[18px] h-[18px] rounded-full bg-canvas border border-line text-[10px] inline-flex items-center justify-center text-ink-3">
        {row.icon}
      </span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group block text-left"
      >
        <span className="block text-[13.5px] group-hover:underline">{row.text}</span>
        <span className="block text-[12px] text-ink-3">
          {conversationCounts(row, firstName || 'them')} · {from === to ? from : `${from} to ${to}`}
        </span>
      </button>
      {open && (
        <ol
          className="mt-2 space-y-1.5 border-l border-line-2 pl-3"
          data-testid="timeline-conversation-messages"
        >
          {row.entries.map((e) => (
            <li key={e.at + e.kind} className="text-[12.5px]">
              <span className="text-ink-2">
                {e.kind.endsWith('_in') ? `From ${firstName || 'them'}` : 'From you'}
              </span>
              <span className="ml-2 text-ink-3">{timelineWhen(e.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** Where a fact came from, for its tooltip. */
function factSource(table: string | undefined): string {
  return table === 'notes'
    ? 'From notes'
    : table === 'manual'
      ? 'Added by you'
      : table === 'outbound'
        ? 'From a message you wrote'
        : table === 'messages'
          ? 'From email'
          : table === 'dossiers'
            ? 'From research'
            : 'From Orbit';
}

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
  const nav = useNavigate();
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
  const replyWaiting = waiting.find(composesHere);
  const edgesQ = useLiveQuery(
    () => (id ? db.edges.where('personAId').equals(id).or('personBId').equals(id).toArray() : []),
    [id],
  );
  const edges = edgesQ ?? [];
  const affs =
    useLiveQuery(() => (id ? db.affiliations.where('personId').equals(id).toArray() : []), [id]) ?? [];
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
  const notes =
    useLiveQuery(
      () =>
        id
          ? db.notes
              .where('userId')
              .equals(user?.id ?? '')
              .filter((n) => n.personIds.includes(id))
              .toArray()
          : [],
      [id, user?.id],
    ) ?? [];
  const [composing, setComposing] = useState<MessageKind | undefined>(
    (params.get('draft') as MessageKind | null) ?? undefined,
  );
  const [draftId, setDraftId] = useState<string>();
  // Claude writing a draft: a working toast at once, the clicked button spins, a failure says so
  const drafting = useWorking();
  const [sending, setSending] = useState(false);
  const busy = !!drafting.busy || sending;
  // the summary rewrite has its own, so it never holds up writing to them
  const summarizing = useWorking();
  const [warmUpChoice, setWarmUpChoice] = useState(false);
  // no email and no LinkedIn: what was asked for waits here while they are added, and no draft is saved before
  const [needWay, setNeedWay] = useState<{
    kind: MessageKind;
    opts: { skipWarmUp?: boolean; confirmed?: boolean; channel?: 'gmail' | 'linkedin' };
    key: string;
  }>();
  const canAutoWarmUp = useAutoWarmUp(user ?? undefined);
  const oneClick = useStartWarmUp();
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
      () =>
        id
          ? db.events
              .where('userId')
              .equals(user?.id ?? '')
              .filter((e) => e.attendeePersonIds.includes(id) && e.status !== 'cancelled')
              .toArray()
          : [],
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
    opts: { skipWarmUp?: boolean; confirmed?: boolean; channel?: 'gmail' | 'linkedin' } = {},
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
      // A cold LinkedIn-only contact: explain the warm-up and let the student choose before anything starts.
      if (r.kind === 'warmup_choice') {
        setWarmUpChoice(true);
        return;
      }
      if (r.kind === 'warmup_started') {
        toast.push({
          text: `Warm-up started for ${person.firstName}. The first step is outlined below.`,
          tone: 'good',
          ttl: 6000,
        });
        nav(`/inbox?person=${person.id}`);
        return;
      }
      if (r.kind !== 'draft') return;
      setDraftId(r.draft.id);
      // the thread may call for another kind (a bump to someone who answered is the scheduling reply)
      setComposing(r.draft.kind);
    });
  };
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
    if ((await moveChat(user, c, 'completed', 'user:select')) === 'applied')
      saidMoved(c.id, from, 'completed');
  };
  /** Drop a draft the student started; `quiet` when nothing of theirs is in it, otherwise with an Undo. */
  const discardDraft = async (id: string, quiet = false) => {
    await discardDraftRow(id);
    if (id === draftId) {
      setComposing(undefined);
      setDraftId(undefined);
    }
    if (!quiet)
      toast.push({
        text: 'Draft discarded.',
        action: { label: 'Undo', onClick: () => restoreDraft(id) },
        ttl: 7000,
      });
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
  const timeline = [
    ...tps.map((t) => ({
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
  // what the student learned themselves (notes, emails, their own words): research has its own section above, and
  // their LinkedIn history its own, so neither is listed again here (drafts still use every fact)
  const ownFacts = facts.filter(isOwnFact);
  const grouped = new Map<string, typeof facts>();
  for (const f of ownFacts) grouped.set(f.type, [...(grouped.get(f.type) ?? []), f]);
  // two answers to the same question (two hometowns, two teams): point at both so the wrong one gets deleted
  const conflicts = conflictingFacts(facts);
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
      <div className="flex flex-col @4xl:flex-row @4xl:items-start gap-4 mb-5" data-testid="person-header">
        <div className="flex items-start gap-4 min-w-0 flex-1">
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={56} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-[22px] font-semibold tracking-[-0.01em]">{person.displayName}</h1>
              {/* a hidden person's page looks like any other without this; Show again is under More */}
              {person.hiddenAt && (
                <Chip tone="warn" data-testid="person-hidden">
                  Hidden
                </Chip>
              )}
              {/* an alum whose school is already in the line below needs no chip saying it again */}
              {person.isAlumni && !person.school && <Chip tone="accent">{user.school} alum</Chip>}
              {chat && (
                // the stage, as a chip that opens the stages to move the chat to
                <label
                  className="relative inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 h-[22px] text-[12px] font-medium leading-none whitespace-nowrap shrink-0 text-ink-2 cursor-pointer hover:bg-canvas-2 hover:text-ink focus-within:ring-2 focus-within:ring-accent/40"
                  title="Move this chat to another stage"
                  data-testid="person-stage"
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: STAGE_COLOR[chat.stage] }}
                  />
                  {/* a warm-up Orbit has finished reads as done, not as still going */}
                  {chat.stage === 'warming' && chat.warmUp?.auto?.status === 'done'
                    ? 'Warmed up'
                    : STAGE_LABELS[chat.stage]}
                  <ChevronDown size={12} aria-hidden className="text-ink-3" />
                  <div className="absolute inset-0 opacity-0">
                    <Select
                      value={chat.stage}
                      onChange={async (e) => {
                        const to = e.target.value as CoffeeChat['stage'];
                        // a chat still ahead is not done yet: ask before drafting a thank-you for it
                        const r = await moveChatGuarded(user, chat, to, 'user:select');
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
            </div>
            <p className="text-ink-2 mt-0.5 flex items-center gap-2 min-w-0">
              <PersonCompanyLogo person={person} size={18} />
              <span className="min-w-0" data-testid="person-position">
                {positionLine(person)}
              </span>
              {user && <InPlanChip userId={user.id} personId={person.id} />}
            </p>
            {chat && <DetectedMark chat={chat} firstName={person.firstName} />}
            <ColdPitchLine person={person} />
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-3">
              {person.location && <span>{person.location}</span>}
              {person.school && <span>{person.school}</span>}
              {person.primaryEmail && (
                <a
                  href={`mailto:${person.primaryEmail}`}
                  className="inline-flex items-center gap-1 hover:text-ink"
                >
                  <Mail size={13} /> {person.primaryEmailAsWritten ?? person.primaryEmail}
                </a>
              )}
              {person.linkedinUrl && (
                <a
                  href={linkedInProfileUrl(person.linkedinUrl, person.linkedinMemberId)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 hover:text-ink"
                >
                  <Linkedin size={13} /> LinkedIn
                </a>
              )}
              {/* plan 43 §3.4: their Instagram and X handles, for the sources in use */}
              <SocialHandles user={user} person={person} />
              <span
                className="inline-flex items-center gap-1.5 whitespace-nowrap"
                title={`How well you know them, from how often and how recently you have emailed, met and written notes: ${Math.round(person.strength * 100)} of 100. It grows as you talk.`}
              >
                How close: {closenessWord(person.strength)}
              </span>
              <span className="whitespace-nowrap">{lastTouchLabel(person, tps, chat)}</span>
            </div>
            {chat && (chat.stage === 'scheduled' || nextEvent) && (
              <div
                className="mt-2 flex flex-wrap items-center gap-2 text-[13px]"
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
                      className="text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink"
                      onClick={() => setAsking(true)}
                    >
                      Change the time
                    </button>
                    {nextEvent.inviteSentAt ? (
                      <span className="text-[12px] text-good" data-testid="person-invite-sent">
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
                          disabled={inviting}
                          onClick={async () => {
                            setInviting(true);
                            try {
                              const r = await sendCalendarInvite(user, chat);
                              toast.push(
                                r.ok
                                  ? {
                                      text: `On your calendar, and Google sent ${person.firstName} the invite.${r.linkNote ? ` ${r.linkNote}` : ''}`,
                                      tone: 'good',
                                    }
                                  : { text: r.message, tone: 'bad', ttl: 9000 },
                              );
                            } finally {
                              setInviting(false);
                            }
                          }}
                          title={`Add it to your Google Calendar and email ${person.firstName} the invite, with your call link`}
                          data-testid="person-send-invite"
                        >
                          {inviting ? 'Sending…' : 'Send invite'}
                        </Button>
                      )
                    )}
                  </>
                ) : pastEvent ? (
                  <>
                    <span data-testid="person-chat-past">
                      Your chat was <span className="font-medium">{chatTimeLabel(pastEvent.startAt)}</span>.
                    </span>
                    <ButtonLink to={`/notes/new?person=${person.id}`} size="sm">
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
                    <Button size="sm" onClick={() => setAsking(true)} data-testid="person-set-time">
                      Set the time
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full @4xl:w-auto @4xl:shrink-0 @4xl:justify-end">
          <div className="contents">
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              loading={drafting.busy === 'write'}
              onClick={() => {
                // the stage and the calendar together: no check-in minutes after a thank-you
                const next = composeKindFor(chat, new Date(), {
                  lastInbound: lastInbound ?? undefined,
                  timezone: user?.timezone,
                  talkedAt: lastTouch(person),
                });
                if ('wait' in next)
                  toast.push({
                    text:
                      next.wait.reason === 'away' && next.wait.until
                        ? `${person.firstName} is away. A follow-up fits from ${new Date(next.wait.until).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: user?.timezone })}, once they have had a couple of days back, and Orbit will suggest it then.`
                        : next.wait.reason === 'too_soon' && next.wait.until
                          ? `You wrote to ${person.firstName} ${relTime(next.wait.since, new Date())}. A follow-up fits from ${new Date(next.wait.until).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: user?.timezone })}, and Orbit will suggest it then.`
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
            <StartWarmUpOffer personId={person.id} chat={chat} />
            {/* on a phone the tabs fill their row, so Prep sits up here beside Write */}
            <PrepButton
              event={nextEvent ?? pastEvent}
              variant="round"
              className="sm:hidden"
              testId="prep-open-phone"
            />
          </div>
          <div className="contents text-[12px]">
            {/* the less frequent actions wait behind More, so the header leads with writing to them */}
            <DismissDetails className="relative group/more" data-testid="person-more">
              <summary
                className="list-none cursor-pointer h-8 px-3 rounded-full inline-flex items-center gap-1 text-[13px] text-ink-2 hover:text-ink hover:bg-canvas-2 [&::-webkit-details-marker]:hidden"
                aria-label="More actions"
              >
                More <ChevronDown size={14} aria-hidden />
              </summary>
              <div className="pop-in absolute right-0 z-20 mt-1 w-64 rounded-[var(--radius-card)] border border-line bg-canvas p-1.5 shadow-[var(--shadow-card)]">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={(e) => {
                    // the routes and the ask are on this page, under Who they know
                    (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute(
                      'open',
                    );
                    setParams({ tab: 'connections' }, { replace: true });
                  }}
                  title={`See who you know that could introduce you to ${person.firstName}`}
                >
                  Find an intro
                </Button>
                {/* someone added by mistake, or not worth a card: off the lists, with Undo; hidden, they can come back */}
                {!person.hiddenAt && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start"
                    title="Take this person off People, Today and the map. Nothing is deleted"
                    data-testid="person-hide"
                    onClick={async (e) => {
                      (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute(
                        'open',
                      );
                      await hidePerson(person.id);
                      toast.push({
                        text: `${person.firstName} is hidden from People, Today and the map. Nothing was deleted.`,
                        action: { label: 'Undo', onClick: () => void unhidePerson(person.id) },
                        ttl: 8000,
                      });
                    }}
                  >
                    Hide {person.firstName}
                  </Button>
                )}
                {person.hiddenAt && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start"
                    title="Show this person again in People, Today and the map"
                    onClick={async () => {
                      await unhidePerson(person.id);
                      toast.push({ text: `${person.firstName} is back in People, Today and the map.` });
                    }}
                  >
                    Show again
                  </Button>
                )}
                {/* someone selling to the student: out of every suggestion, still in People */}
                <ColdPitchAction
                  person={person}
                  onDone={() =>
                    document
                      .querySelector<HTMLDetailsElement>('[data-testid="person-more"]')
                      ?.removeAttribute('open')
                  }
                />
                {/* how they know them, as one tap: the chosen one is filled, tapped again it is cleared */}
                <div
                  className="mt-1 border-t border-line px-2.5 pt-2.5 pb-1.5"
                  role="group"
                  aria-labelledby={`rel-${person.id}`}
                  data-testid="person-relationship"
                >
                  <div className="flex items-baseline justify-between gap-2 mb-2">
                    <span id={`rel-${person.id}`} className="text-[12px] font-medium text-ink-2">
                      How you know them
                    </span>
                    <span className="text-[11px] text-ink-3">Sets the tone</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(RELATIONSHIP_LABELS)
                      .filter(([k]) => k !== 'unknown')
                      .map(([k, l]) => {
                        const on = person.relationshipType === k;
                        return (
                          <button
                            key={k}
                            type="button"
                            aria-pressed={on}
                            onClick={() => {
                              const before = person.relationshipType;
                              void setRelationshipType(person.id, (on ? 'unknown' : k) as never);
                              toast.push({
                                text: on
                                  ? `Cleared how you know ${person.firstName}.`
                                  : `${l} saved. Drafts to ${person.firstName} will fit.`,
                                action: {
                                  label: 'Undo',
                                  onClick: () => void setRelationshipType(person.id, before),
                                },
                                ttl: 6000,
                              });
                            }}
                            className={cx(
                              'h-7 px-2.5 rounded-full text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                              on
                                ? 'bg-ink text-white chip-on'
                                : 'border border-line text-ink-2 hover:text-ink hover:border-[#d4d2ce]',
                            )}
                          >
                            {l}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>
            </DismissDetails>
          </div>
        </div>
      </div>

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
          onClose={() => {
            // opened by the button on this page: closing is going back to the page as it was
            if ((window.history.state as { usr?: { prepHere?: boolean } } | null)?.usr?.prepHere)
              return nav(-1);
            const next = new URLSearchParams(params);
            next.delete('prep');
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
      <Modal
        open={warmUpChoice}
        onClose={() => setWarmUpChoice(false)}
        title={`Write to ${person.firstName}`}
      >
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="warmup-choice">
          {canAutoWarmUp ? (
            <p data-testid="warmup-choice-auto">
              You only have {person.firstName} on LinkedIn and you haven't talked yet. Cold messages get far
              more replies when your name is already familiar, so Orbit suggests a short warm-up first. Orbit
              does it for you from your LinkedIn: it views their profile, likes one recent post and leaves one
              comment that you approve first. Then it tells you it is done and offers your first message.
            </p>
          ) : (
            <p>
              You only have {person.firstName} on LinkedIn and you haven't talked yet. Cold messages get far
              more replies when your name is already familiar, so Orbit suggests a short warm-up first: view
              their profile, then react to or comment on one of their posts over the next few days. Each step
              shows up in Drafts, and the message is drafted when the warm-up is done.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {/* the choice stays open while Claude writes, so the click shows; it closes once there is something */}
            <Button
              variant="primary"
              disabled={busy || !!oneClick.busy}
              loading={drafting.busy === 'warmup' || oneClick.busy === person.id}
              onClick={async () => {
                // Orbit can run it: it starts here in one click; the comment waits for the student's OK on the plan
                if (canAutoWarmUp) {
                  const r = await oneClick.start(person.id, 'manual');
                  if (r && r.kind !== 'refused') setWarmUpChoice(false);
                  return;
                }
                await compose('outreach', { confirmed: true }, 'warmup');
                setWarmUpChoice(false);
              }}
              data-testid="warmup-first"
            >
              Warm up first (recommended)
            </Button>
            <Button
              disabled={busy}
              loading={drafting.busy === 'warmup-skip'}
              onClick={async () => {
                await compose('outreach', { confirmed: true, skipWarmUp: true }, 'warmup-skip');
                setWarmUpChoice(false);
              }}
              data-testid="warmup-skip"
            >
              Message {person.firstName} now
            </Button>
          </div>
        </div>
      </Modal>

      <PersonAsks personId={person.id} />
      {(() => {
        const cardDrafts = new Set(waiting.map((w) => w.outboundMessageId).filter(Boolean));
        const handedOff = drafts.filter(
          (d) => d.status === 'handed_off' && d.id !== draft?.id && !cardDrafts.has(d.id),
        );
        // a reply Orbit drafted waits in the Messages tab's box, where the conversation is; only a first message or a
        // warm-up step keeps a card up here
        const cards = waiting.filter((w) => !composesHere(w) && (!draft || w.outboundMessageId !== draft.id));
        // drafts the student started here (Write to, the Map, Discover) and has not sent: they wait here and on Drafts
        const started = drafts
          .filter((d) => d.status === 'draft' && !d.suggestionId && d.id !== draft?.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        if (!cards.length && !handedOff.length && !started.length) return null;
        return (
          <div className="mb-5 space-y-3" data-testid="person-waiting">
            <div className="text-[12px] uppercase tracking-wide text-ink-3">Waiting on you</div>
            {/* as on Drafts: one compact row, and a click anywhere on it opens the draft in the composer below
                (its Close brings the row back, with what was typed); Discard is a quiet link on hover or focus */}
            {started.map((d) => (
              <div
                key={d.id}
                className="group relative rounded-[var(--radius-card)] border border-line transition-colors hover:bg-canvas-2/60"
                data-testid="person-started-draft"
              >
                <button
                  type="button"
                  className="absolute inset-0 w-full cursor-pointer rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
                  aria-expanded={false}
                  aria-label={`Open the ${MESSAGE_KIND_LABELS[d.kind].toLowerCase()} you started to ${person.firstName}`}
                  onClick={() => {
                    setDraftId(d.id);
                    setComposing(d.kind);
                  }}
                  data-testid="person-continue-draft"
                />
                <div className="flex items-center gap-2 px-3 pt-2 text-[13px] text-ink-2">
                  <span className="min-w-0 flex-1 truncate">
                    {MESSAGE_KIND_LABELS[d.kind]} you started {relDate(d.createdAt)}, not sent yet.
                  </span>
                  <button
                    type="button"
                    className="relative shrink-0 rounded px-1 text-[12px] text-ink-3 underline-offset-2 opacity-0 transition-opacity hover:text-ink hover:underline focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 group-hover:opacity-100 pointer-coarse:opacity-100"
                    onClick={() => discardDraft(d.id)}
                    data-testid="person-discard-draft"
                  >
                    Discard draft
                  </button>
                  <ChevronDown size={15} aria-hidden className="shrink-0 text-ink-3" />
                </div>
                {/* the clamp sits on the text, not the padded line, so no half line shows under it */}
                <p className="px-3 pb-2.5 mt-0.5 text-[13px] text-ink-3">
                  <span className="line-clamp-2">
                    {(d.bodyFinal ?? d.bodyDraft).replace(/\s+/g, ' ').trim()}
                  </span>
                </p>
              </div>
            ))}
            {cards.map((w) => (
              <SuggestionCard key={w.id} s={w} compact onPersonPage />
            ))}
            {handedOff.map((d) => (
              <div key={d.id}>
                <div className="text-[13px] text-ink-2 mb-1.5">
                  {MESSAGE_KIND_LABELS[d.kind]} you {handoffWhere(d)} {relDate(d.approvedAt ?? d.createdAt)}.
                  Did it go out?
                </div>
                <OutboxStatus draft={d} />
              </div>
            ))}
          </div>
        );
      })()}
      {replyWaiting && tab !== 'conversation' && (
        <div
          className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-2"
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
      {composing && draft && (
        <section className="mb-8" data-testid="person-composer">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="min-w-0">
              <div className="text-[15px] font-semibold">
                {MESSAGE_KIND_LABELS[composing]} to{' '}
                <Link
                  to={`/people/${person.id}`}
                  className="underline decoration-line underline-offset-[3px] hover:decoration-ink"
                >
                  {person.displayName}
                </Link>
                <span className="ml-2 text-[12.5px] font-normal text-ink-3">
                  {CHANNEL_LABELS[draft.channel]}
                </span>
              </div>
              {composing === 'outreach' && !hasBrief && !tps.some((t) => t.kind !== 'linkedin_connected') && (
                <Link
                  to={`/people/${person.id}?tab=facts`}
                  className="text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink mt-0.5 inline-block"
                  data-testid="compose-research-first"
                >
                  Research them first
                </Link>
              )}
              {composing === 'outreach' && chat?.stage === 'warming' && chat.warmUp && (
                <div className="text-[12px] text-warn mt-0.5" data-testid="compose-warmup-early">
                  Your warm-up is {chat.warmUp.actions.filter((a) => a.doneAt).length} of{' '}
                  {chat.warmUp.actions.length} steps done. You can write now, but the message lands better
                  once {person.firstName} has seen your name.
                </div>
              )}
            </div>
            {/* one kind only: nothing to switch to, so no button that looks like one (it used to restart the draft) */}
            {composeKinds(chat?.stage, composing, { referral: referralFits }).length > 1 && (
              <div className="flex flex-wrap gap-4 text-[13px]" role="group" aria-label="Kind of message">
                {composeKinds(chat?.stage, composing, { referral: referralFits }).map((k) => (
                  <button
                    key={k}
                    disabled={busy || draft.status !== 'draft'}
                    aria-busy={drafting.busy === `compose:${k}` || undefined}
                    onClick={() => {
                      if (k === composing) return;
                      // the draft being left keeps the student's words (it waits under Waiting on you); an untouched
                      // one is dropped
                      if (draft.status === 'draft' && !draft.bodyFinal && !draft.suggestionId)
                        discardDraft(draft.id, true);
                      // not `confirmed`: for someone known only from LinkedIn a first message asks about the warm-up
                      // first (warm up, or message now). A tab click never starts one on its own
                      compose(k);
                    }}
                    aria-pressed={composing === k}
                    className={cx(
                      'h-8 border-b-[1.5px] inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                      composing === k
                        ? 'border-ink text-ink font-medium'
                        : 'border-transparent text-ink-3 hover:text-ink',
                    )}
                  >
                    {drafting.busy === `compose:${k}` && <Working />}
                    {MESSAGE_KIND_LABELS[k]}
                  </button>
                ))}
              </div>
            )}
          </div>
          <DraftEditor
            draft={draft}
            thread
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

      <div className="grid grid-cols-1 @4xl:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
        <div className="min-w-0">
          <Tabs
            value={tab}
            onChange={(v) => setParams({ tab: v }, { replace: true })}
            items={[
              { value: 'timeline', label: 'Timeline', count: tabsLoading ? undefined : timeline.length },
              { value: 'conversation', label: 'Messages', count: messageCount || undefined },
              { value: 'facts', label: 'About', count: (!tabsLoading && ownFacts.length) || undefined },
              {
                value: 'connections',
                label: 'Who they know',
                count: tabsLoading ? undefined : neighbours.filter(Boolean).length,
              },
            ]}
            trailing={<PrepButton event={nextEvent ?? pastEvent} variant="round" className="max-sm:hidden" />}
          />
          {tab === 'timeline' && (
            <ol className="relative border-l border-line ml-3 space-y-4">
              {/* adding a note sits at the top of the timeline, where it will land */}
              <li className="pl-5">
                <Link
                  to={`/people/${person.id}?note=1`}
                  className="group/add inline-flex items-center gap-2 text-[13px] text-ink-3 hover:text-ink"
                  title={`Add notes from a conversation with ${person.firstName}`}
                  aria-label="Add note"
                  data-testid="person-add-note"
                >
                  <span className="absolute -left-[9px] w-[18px] h-[18px] rounded-full bg-canvas border border-dashed border-ink-3/60 inline-flex items-center justify-center group-hover/add:border-ink group-hover/add:bg-ink group-hover/add:text-canvas">
                    <Plus size={11} aria-hidden />
                  </span>
                  Add a note
                </Link>
              </li>
              {tabsLoading ? (
                <li className="pl-5">
                  <SkeletonRows rows={4} avatar={0} testId="timeline-loading" />
                </li>
              ) : (
                timeline.length === 0 && (
                  <li className="pl-5">
                    <StateCard
                      tone="empty"
                      size="inline"
                      icon={History}
                      title="No interactions yet"
                      body={`Emails, messages, calls and notes with ${person.firstName || 'them'} show here.`}
                      testId="timeline-empty"
                    />
                  </li>
                )
              )}
              {groupTimeline(timeline, person.firstName || person.displayName)
                .slice(0, 100)
                .map((t, i) =>
                  t.type === 'conversation' ? (
                    <ConversationRow key={`${t.kind}-${t.at}`} row={t} firstName={person.firstName} />
                  ) : (
                    <li key={i} className="pl-5" data-testid="timeline-item">
                      <span className="absolute -left-[9px] w-[18px] h-[18px] rounded-full bg-canvas border border-line text-[10px] inline-flex items-center justify-center text-ink-3">
                        {t.icon}
                      </span>
                      <div className="text-[13.5px]">{t.text}</div>
                      <div className="text-[12px] text-ink-3">{timelineWhen(t.at)}</div>
                    </li>
                  ),
                )}
            </ol>
          )}
          {tab === 'conversation' && <Conversation person={person} />}
          {tab === 'facts' && (
            <div>
              {/* who they are first (the research, as a profile's About), then their history straight from LinkedIn,
                  then what the student learned: each its own section under a title, a hairline and room between.
                  Prep for the call is the round button at the end of the tabs. */}
              <div className="about-sections">
                <ResearchDebrief person={person} userId={user.id} />
                <LinkedInHistory person={person} />
                <section className="space-y-4">
                  <h2 className="section-title">What you've learned yourself</h2>
                  {tabsLoading && <SkeletonText lines={4} testId="facts-loading" />}
                  {!tabsLoading && ownFacts.length === 0 && (
                    <StateCard
                      tone="empty"
                      size="inline"
                      icon={NotebookPen}
                      title="Nothing learned yet"
                      body="Facts come in from your emails and meeting notes, or add one below."
                      testId="facts-empty"
                    />
                  )}
                  {[...grouped.entries()].map(([type, fs]) => (
                    <div key={type}>
                      <div className="text-[12px] uppercase tracking-wide text-ink-3 mb-1.5">
                        {FACT_TYPE_LABELS[type as keyof typeof FACT_TYPE_LABELS] ?? 'Other'}
                      </div>
                      <ul className="space-y-1.5">
                        {fs.map((f) => (
                          <li key={f.id} className="group flex items-start gap-2 text-[13.5px]">
                            <span className="flex-1">
                              {/* stored as written ("She offered to intro me", "I'm going for PM roles"); shown to the
                              student as "you", the line from a message they wrote too */}
                              {/* where a fact came from and when is on hover: the fact is the line */}
                              <span
                                title={`${factSource(f.sourceTable)}${realDate(f.occurredAt) ? ` · ${realDate(f.occurredAt)}` : ''}`}
                                data-testid="fact-text"
                              >
                                {toYou(f.text)}
                              </span>
                              {conflicts.has(f.id) && (
                                <span
                                  className="block text-[12px] text-warn mt-0.5"
                                  data-testid="fact-conflict"
                                >
                                  Disagrees with “{conflicts.get(f.id)}”. Delete the one that is wrong.
                                </span>
                              )}
                            </span>
                            <button
                              className="shrink-0 -my-1 p-1.5 opacity-100 @3xl:opacity-0 @3xl:group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 text-ink-3 hover:text-bad rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                              title="Delete this fact (it won't come back)"
                              aria-label={`Delete fact: ${toYou(f.text)}`}
                              onClick={async () => {
                                await deleteFact(user.id, f.id);
                                toast.push({
                                  text: 'Fact deleted. Drafts will not use it.',
                                  action: { label: 'Undo', onClick: () => restoreFact(f.id) },
                                  ttl: 6000,
                                });
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <AddFact personId={person.id} userId={user.id} />
                  {/* what a notetaker or a call app brought in; what the student typed lives in their one Notes card */}
                  {notes.some((n) => n.source !== 'manual') && (
                    <div>
                      <div className="text-[12px] uppercase tracking-wide text-ink-3 mb-1.5">
                        From your calls
                      </div>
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
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
          {tab === 'connections' && (
            // one list with a hairline between people, like the timeline beside it: not a stack of boxes
            <div className="divide-y divide-line-2">
              {/* who could introduce the student, and the ask, without a trip to the Map */}
              {user && <PersonIntros user={user} person={person} />}
              {tabsLoading && <SkeletonRows rows={4} avatar={28} testId="connections-loading" />}
              {!tabsLoading && neighbours.filter(Boolean).length === 0 && (
                <StateCard
                  tone="empty"
                  size="inline"
                  icon={Waypoints}
                  title="No connections found yet"
                  body={`People Orbit works out ${person.firstName || 'they'} know${person.firstName ? 's' : ''} show here.`}
                  testId="connections-empty"
                />
              )}
              {edges.map((e) => {
                const other = neighbours.find(
                  (p) => p && p.id === (e.personAId === id ? e.personBId : e.personAId),
                ) as Person | undefined;
                if (!other) return null;
                return (
                  <Link
                    key={e.id}
                    to={`/people/${other.id}`}
                    className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-canvas-2/60"
                  >
                    <Avatar name={other.displayName} src={other.photoUrl} id={other.id} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-medium">
                        {other.displayName}{' '}
                        <span className="text-ink-3 font-normal">
                          {other.currentOrganizationRaw ? `· ${other.currentOrganizationRaw}` : ''}
                        </span>
                      </div>
                      {/* why Orbit links them, when it has words for it; never a filler line */}
                      {e.evidence.text && <div className="text-[12px] text-ink-3">{e.evidence.text}</div>}
                    </div>
                    <StrengthDots v={e.weight} label="Tie strength" />
                  </Link>
                );
              })}
            </div>
          )}
        </div>
        <div className="rail-flat">
          {chat?.warmUp && <WarmUpCard user={user} person={person} chat={chat} />}
          <PersonNoteCard
            user={user}
            person={person}
            tz={user.timezone}
            focus={noteParam ? (noteParam === '1' ? true : noteParam) : undefined}
          />
          <TieScoreCard person={person} userId={user.id} />
          <TextsCard personId={person.id} userId={person.userId} />
          <PersonSocialCard user={user} person={person} />
          {isServerUser(user.id) && <DossierCard person={person} userId={user.id} />}
          <Card>
            <div className="font-medium mb-2">Summary</div>
            <p className="text-[13.5px] text-ink-2 leading-relaxed" data-testid="person-summary">
              {summary}
            </p>
            {talkingPoints && talkingPoints.length > 0 && (
              <>
                <div className="font-medium mt-4 mb-1.5">Talking points</div>
                <ul className="list-disc pl-4 text-[13.5px] text-ink-2 space-y-1">
                  {talkingPoints.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              </>
            )}
            <button
              className="mt-3 text-[12px] text-ink-3 underline inline-flex items-center gap-1.5 disabled:cursor-progress"
              disabled={!!summarizing.busy}
              aria-busy={!!summarizing.busy || undefined}
              onClick={() =>
                void summarizing.run('summary', `Rewriting the summary of ${person.firstName}…`, () =>
                  refreshPersonSummary(user, person.id),
                )
              }
              title="Rewrite this summary from the latest emails, meetings and notes"
            >
              {summarizing.busy && <Working />}
              Refresh summary
            </button>
          </Card>
          <MutualConnections user={user} person={person} />
          {items.filter((i) => i.status === 'open').length > 0 && (
            <Card>
              <div className="font-medium mb-2">You promised</div>
              <ul className="space-y-1.5 text-[13px]">
                {items
                  .filter((i) => i.status === 'open')
                  .map((i) => (
                    <li key={i.id} className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        aria-label={`Mark done: ${i.text}`}
                        onChange={() => markActionItemDone(i.id)}
                      />
                      <span className="flex-1">
                        {promiseText(i.text, person.firstName)}
                        {i.dueAt ? <span className="text-ink-3"> · due {relDate(i.dueAt)}</span> : null}
                      </span>
                    </li>
                  ))}
              </ul>
            </Card>
          )}
          {affs.length > 0 && (
            <Card>
              <div className="font-medium mb-2">History</div>
              <ul className="space-y-1.5 text-[13px]">
                {affs
                  .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''))
                  .map((a) => (
                    <li key={a.id}>
                      <span className="font-medium">
                        {a.title ?? a.degree ?? (a.kind === 'education' ? 'Student' : 'Role')}
                      </span>{' '}
                      <span className="text-ink-2">· {a.nameRaw}</span>
                      {a.startDate ? (
                        <span className="text-ink-3">
                          {' '}
                          · {a.startDate.slice(0, 4)}
                          {a.isCurrent ? ' to now' : a.endDate ? ` to ${a.endDate.slice(0, 4)}` : ''}
                        </span>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </Card>
          )}
          {chats.length > 1 && (
            <Card>
              <div className="font-medium mb-2">Past chats</div>
              <ul className="text-[13px] space-y-1">
                {chats.map((c) => (
                  <li key={c.id}>
                    {STAGE_LABELS[c.stage]} · started {shortDate(c.createdAt)}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function AddFact({ personId, userId }: { personId: string; userId: string }) {
  const [text, setText] = useState('');
  const [type, setType] = useState<ManualFactType>('hook');
  const add = async () => {
    // Take the text now and clear the box at once: clearing after the save would wipe a fact typed while it ran.
    const value = text.trim();
    if (!value) return;
    setText('');
    try {
      await addFact(userId, personId, type, value);
    } catch {
      setText((current) => current || value); // the save failed: give the words back unless new ones were typed
    }
  };
  // one quiet field: the kind as a small chip inside it, the words, and Add, which only lights up once there are words
  return (
    <div
      className="flex items-center gap-1.5 h-11 pl-1.5 pr-1.5 rounded-full border border-line bg-canvas focus-within:border-ink-3 focus-within:ring-2 focus-within:ring-accent/20 transition-[box-shadow,border-color]"
      data-testid="add-fact"
    >
      <Select
        value={type}
        onChange={(e) => setType(e.target.value as never)}
        aria-label="Kind of fact"
        className="h-8 shrink-0 rounded-full border-0 bg-canvas-2 text-[12.5px] font-medium text-ink-2 [&_button]:rounded-full [&_button]:pl-3"
      >
        {MANUAL_FACT_TYPES.map((t) => (
          <option key={t} value={t}>
            {FACT_TYPE_LABELS[t]}
          </option>
        ))}
      </Select>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Something you know about them"
        aria-label="New fact"
        className="flex-1 min-w-0 h-8 bg-transparent px-2 text-[13.5px] placeholder:text-ink-3 focus:outline-none"
        onKeyDown={(e) => {
          if (e.key === 'Enter') add();
        }}
      />
      <Button
        size="sm"
        variant={text.trim() ? 'primary' : 'ghost'}
        onClick={add}
        disabled={!text.trim()}
        className="rounded-full"
      >
        Add
      </Button>
    </div>
  );
}

/** Closeness in words: the same band the closeness card names (Faint, Light, Warm, Strong, Close). */
export function closenessWord(v: number): string {
  return TIE_BAND_LABELS[tieBand(Math.round(v * 100))];
}

/**
 * Texts with them, from the Mac's Messages: how much, how lately, and the last few messages (kept in the browser that
 * read them). On another device of a signed-in student, the server's counts and dates only (plan 43 §6). Hidden while
 * Texts are off.
 */
function TextsCard({ personId, userId }: { personId: string; userId: string }) {
  const sources = useSources(userId);
  const t = useLiveQuery(() => db.textThreads.get(personId), [personId]);
  const days = useLiveQuery(() => db.textDays.where('personId').equals(personId).toArray(), [personId]);
  if (!sources?.inUse.has('imessage')) return null;
  if (!t) {
    if (!days?.length) return null;
    const total = days.reduce((n, d) => n + d.inCount + d.outCount, 0);
    const sorted = days.map((d) => d.day).sort();
    const fmt = (day: string) =>
      new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    return (
      <Card data-testid="person-texts">
        <div className="flex items-baseline justify-between gap-2">
          <div className="font-medium">Texts</div>
          <div className="text-[12.5px] text-ink-3" data-testid="person-texts-counts">
            {total} on {days.length} {days.length === 1 ? 'day' : 'days'}
          </div>
        </div>
        <p
          className="mt-2 text-[12.5px] text-ink-3"
          title="Read on another device, so only counts and dates are here."
        >
          Since {fmt(sorted[0]!)}, last {fmt(sorted.at(-1)!)}.
        </p>
      </Card>
    );
  }
  return (
    <Card data-testid="person-texts">
      <div className="flex items-baseline justify-between gap-2">
        <div className="font-medium">Texts</div>
        <div className="text-[12.5px] text-ink-3" data-testid="person-texts-counts">
          {t.inCount + t.outCount} · last {relDate(t.lastAt)}
          {t.groups ? ` · ${t.groups} ${t.groups === 1 ? 'group' : 'groups'}` : ''}
        </div>
      </div>
      <ul className="mt-3 space-y-1.5">
        {t.recent.slice(-3).map((m) => (
          <li key={m.at} className={cx('flex', m.fromMe ? 'justify-end' : 'justify-start')}>
            <span
              className={cx(
                'max-w-[85%] rounded-[14px] px-3 py-1.5 text-[13px] leading-snug',
                m.fromMe ? 'bg-accent text-white' : 'bg-canvas-2 text-ink',
              )}
              title={new Date(m.at).toLocaleString()}
            >
              {m.text}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The person's page while their record loads: the header, the tabs and the side cards in outline. */
function PersonLoading() {
  return (
    <div
      className="loading-in"
      role="status"
      aria-busy="true"
      aria-label="Loading"
      data-testid="person-loading"
    >
      <Skeleton className="h-3 w-16 mb-5" />
      <div className="flex items-center gap-4">
        <Skeleton className="w-16 h-16 rounded-full shrink-0" />
        <div className="flex-1 space-y-2.5">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
        <Skeleton className="h-9 w-28 rounded-full hidden sm:block" />
      </div>
      <div className="grid grid-cols-1 @4xl:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start mt-8">
        <div>
          <div className="flex gap-5 border-b border-line pb-2.5 mb-5">
            {[64, 70, 52, 92].map((w) => (
              <Skeleton key={w} className="h-3" style={{ width: w }} />
            ))}
          </div>
          <SkeletonRows rows={5} avatar={18} />
        </div>
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 space-y-2.5"
            >
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-2.5 w-full" />
              <Skeleton className="h-2.5 w-4/5" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
