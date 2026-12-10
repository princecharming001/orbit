import type { DraftNeed, OutboundMessage, Person } from '@orbit/core';
import {
  afterAcceptApproved,
  afterAcceptEdited,
  afterAcceptState,
  CHANNEL_LABELS,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  fitConnectionNote,
  LINKEDIN_NOTE_MAX,
  LINKEDIN_NOTE_TARGET,
  MESSAGE_KIND_LABELS,
  placeholderIn,
  plainWhyThem,
  researchLine,
  suggestedWhyThem,
  WHY_THEM,
  WHY_THEM_GAP,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Copy, RotateCcw, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { addressNote } from '../engine/addressNote';
import {
  approveAfterAccept,
  defaultFollowUp,
  followUpFacts,
  followUpFor,
  saveFollowUp,
} from '../engine/afterAccept';
import { forgetNoteLimit, noteLimitKnown, sendRequestWithoutNote } from '../engine/blankRequest';
import { regenerateDraft } from '../engine/brief';
import { requestWithoutNoteFrom } from '../engine/connectRequest';
import { researchOpeners } from '../engine/deepResearch';
import { restoreDraftText, saveDraftEdits as saveEdits } from '../engine/drafts';
import { saysAttached } from '../engine/files';
import { enableGmailSend } from '../engine/integrations';
import { linkedInSendWay } from '../engine/linkedinLive';
import { linkedinFactsForMany } from '../engine/linkedinReach';
import {
  LINKEDIN_BLOCKS,
  linkedinSendError,
  NOT_CONNECTED_CODE,
  requestTrouble,
} from '../engine/linkedinSendWords';
import { mailAddress } from '../engine/mailAddress';
import { whenWords } from '../engine/pickTime';
import { isScheduled } from '../engine/queue';
import { scheduleOne } from '../engine/scheduledSends';
import {
  approveAndSend,
  canSendFromOrbit,
  checkSendAllowed,
  confirmHandoff,
  type DraftIssue,
  draftEnvelope,
  emailSendsFromOrbit,
  handoffLink,
  isConnectionNote,
  openInMessages,
  pendingNoteFor,
  restorePerson,
  revertHandoff,
  reviewDraft,
  sendHandedOffFromOrbit,
  sendOnSocial,
  snapshotPerson,
  undoQueued,
  withNote,
  withoutNote,
} from '../engine/send';
import { linkedinStatus } from '../engine/serverSync';
import { PLATFORM_NAME, socialSendsHere, usePersonLinks } from '../engine/social';
import { useSources } from '../engine/sources';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { googleClientId } from '../integrations/google';
import { isServerUser } from '../integrations/orbitApi';
import { useSyncStatus } from '../state/account';
import { useSession } from '../state/session';
import { useOnline } from '../state/useOnline';
import {
  Avatar,
  Button,
  ButtonLink,
  ChannelMark,
  cx,
  Input,
  relDate,
  SendVia,
  Textarea,
  useToast,
} from '../ui';
import { IconButton } from '../ui/IconButton';
import { RowMenu, type RowMenuItem } from '../ui/RowMenu';
import { SegmentedControl } from '../ui/SegmentedControl';
import { copyText, handoffToast, openHandoff, runApproval, sendingLine } from './approve';
import { ConnectFields } from './ConnectComposer';
import { DraftFiles } from './DraftFiles';
import { ForwardNote } from './ForwardNote';
import { previewText } from './previewText';
import { RecipientCard } from './RecipientCard';
import { DraftScheduledLine, ScheduleButton, useCanSchedule } from './ScheduleSend';
import { HistoryPeek, ThreadContext } from './ThreadContext';
import { useFitHeight } from './useFitHeight';

type PromptNeed = Exclude<DraftNeed, 'post' | 'resume'>;
/** Messages that ask a favour: two of them to one person at once is too much. */
const ASK_KINDS = new Set<OutboundMessage['kind']>(['referral_ask', 'intro_request']);
const INPUT_PROMPT: Record<PromptNeed, { label: string; hint: string; placeholder: string }> = {
  connection: {
    label: WHY_THEM,
    hint: 'One line only true of them: how you found them, what you share, or something of theirs you read. You have not talked yet, so the send buttons stay off until you add it.',
    placeholder: 'e.g. I read your post about your first year at the firm',
  },
  update: {
    label: 'One real update since you last spoke',
    hint: 'What you did with their advice, or what changed. A check-in without news reads as a nudge.',
    placeholder: 'e.g. Took your advice and moved my summer to the ops role; first week was ...',
  },
  news: {
    label: 'What are you congratulating them on?',
    hint: 'Finish the sentence "Just saw the news about ...". Orbit has no job change on record for them.',
    placeholder: 'e.g. your move to Figma as a senior PM',
  },
  target: {
    label: 'Who should they introduce you to?',
    hint: 'Name, and title and company if you know them.',
    placeholder: 'e.g. Lucas Fischer, Engineering Manager at Ramp',
  },
  answer: {
    label: 'Your answer to their question',
    hint: 'Orbit never answers a question for you. One or two sentences in your own words.',
    placeholder: 'e.g. Mostly growth and onboarding, since that is what I worked on at Brex',
  },
  role: {
    label: 'Which role are you applying to?',
    hint: 'The role and the company, so the ask is a two-minute task for them. If it is not a role their part of the firm hires for, a check-in fits better than a referral ask.',
    placeholder: 'e.g. PM Intern at Notion',
  },
  mutual: {
    label: 'Who do you both know?',
    hint: 'Your line mentions someone without a name. With the name, they can place the connection.',
    placeholder: 'e.g. Jordan Lee',
  },
  posting: {
    label: 'Link to the posting',
    hint: 'They asked for the posting, so the ask goes out with it. Paste the link to the role, and name the team if they asked you to pick one.',
    placeholder: 'e.g. https://stripe.com/jobs/listing/software-engineer-intern/1234',
  },
  takeaway: {
    label: 'One thing they said that stuck with you',
    hint: 'A note without it reads like a form letter. Their advice, a story, a point they made, in a few words.',
    placeholder: 'e.g. to lead every interview answer with one project story',
  },
};

/** A way to send a draft besides its main button: the first is a button of its own, the rest wait under More. */
interface OtherWay {
  key: string;
  label: string;
  title?: string;
  disabled: boolean;
  testId: string;
  run: () => void | Promise<void>;
}

/** The chat's compact editor: a short label beside the field. */
const COMPACT_LABEL: Record<PromptNeed, string> = {
  connection: WHY_THEM,
  update: 'Your update',
  news: 'Congrats on',
  target: 'Intro to',
  answer: 'Your answer',
  role: 'Role',
  mutual: 'Who you both know',
  posting: 'Posting',
  takeaway: 'What stuck',
};

/** under a draft while there is no connection and sending it needs one */
export const OFFLINE_SEND = "You're offline. Your draft is kept, and you can send it when you're back.";

/**
 * True while there is no connection and a send would need one: every send on an Orbit account goes through its
 * server, and so does one that goes straight from Orbit (`direct`). The demo's made-up sends never do.
 */
export function useSendWaitsOffline(direct = false): boolean {
  const { user } = useSession();
  const online = useOnline();
  return !online && !!user && !usesMockConnectors(user.id) && (direct || isServerUser(user.id));
}

/** How the student last used the page: a key press or a pointer (mouse, finger). */
let lastInput: 'keyboard' | 'pointer' = 'pointer';
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (lastInput = 'keyboard'), true);
  window.addEventListener('pointerdown', () => (lastInput = 'pointer'), true);
}

export function DraftEditor({
  draft,
  onApprove,
  onCancel,
  busy,
  approveLabel,
  focusOnOpen,
  compact,
  extraActions,
  thread,
  personName,
  card,
}: {
  draft: OutboundMessage;
  /**
   * The editor as one card of its own (a person's page): a head row says who it goes to and how, with a close mark, so
   * no To line and no Close button under the message; `aside` sits in the head beside the close mark, `under` just
   * below it (the kind of message). The page draws the card's edge.
   */
  card?: { aside?: ReactNode; under?: ReactNode };
  /** who it goes to, when the caller already knows: the buttons name them from the first frame, before their record loads */
  personName?: string;
  /** what was said before, above the message (where nothing else on screen quotes it: a person's page, the chat) */
  thread?: boolean;
  /**
   * The chat's card: the missing line as one row, the message box capped in height, and at most one status line
   * (the most urgent; the rest one tap away). The pages keep the full editor.
   */
  compact?: boolean;
  /** more buttons beside the approve button (the chat's approval card puts Cancel there), or beside Close in the full editor (a card's Dismiss) */
  extraActions?: ReactNode;
  /** resolves to an error to show inline when the message was not approved */
  onApprove: (body: string, subject?: string) => Promise<string | undefined>;
  /**
   * Close the editor. An edited draft keeps the edits and offers Undo changes in a toast. `kept` says whether the draft still
   * holds the student's own words afterwards, so a page can drop a draft nobody wrote anything in.
   */
  onCancel?: (r: { kept: boolean }) => void;
  busy?: boolean;
  approveLabel?: string;
  /** opened by the student's own click or key press: the cursor goes into the message, where the keyboard was */
  focusOnOpen?: boolean;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [body, setBody] = useState(() => withoutNote(draft.bodyFinal ?? draft.bodyDraft, draft.forwardNote));
  const bodyId = useId();
  // the box grows with the message, so the whole draft (sign-off included) is visible without scrolling inside it,
  // which matters on a phone where every line wraps
  // (in the chat's card too: a draft that scrolled inside its box hid the sign-off, and the thread scrolls anyway; it
  // fits again when the box changes width, and the status too: the box mounts again when a hand-off is taken back)
  useFitHeight(bodyId, [body, draft.status, compact]);
  // the button that opened the editor is gone, so focus would fall back to the page: put it in the message instead
  // (only after a key press: a tap on a phone would pop the keyboard up over the draft the student wants to read)
  useEffect(() => {
    if (!focusOnOpen || lastInput !== 'keyboard') return;
    (document.getElementById(bodyId) as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
  }, [focusOnOpen, bodyId]);
  const [subject, setSubject] = useState(draft.subject ?? '');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [regenerating, setRegenerating] = useState(false);
  const [issues, setIssues] = useState<DraftIssue[]>([]);
  const [error, setError] = useState<string>();
  const [notAllowed, setNotAllowed] = useState<string>();
  const [envelope, setEnvelope] = useState<{ threaded: boolean; subject?: string }>({
    threaded: !!draft.externalThreadId,
  });
  const person = useLiveQuery(() => db.people.get(draft.personId), [draft.personId]);
  const [enabling, setEnabling] = useState(false);
  // how a LinkedIn message leaves Orbit (engine/linkedinLive linkedInSendWay): sent from Orbit, or, when it cannot
  // be, why and where to fix it. Looked at again whenever the server's word on the LinkedIn link changes.
  const linkStatus = linkedinStatus(useSyncStatus())?.status;
  const way = useLiveQuery(
    async () =>
      user && draft.channel === 'linkedin' ? linkedInSendWay(user, person ?? undefined, draft.id) : undefined,
    [
      user?.id,
      draft.id,
      draft.channel,
      person?.id,
      person?.linkedinMemberId,
      person?.linkedinSlug,
      linkStatus,
    ],
  );
  // whether approving an email sends it from Orbit (Google connected with send permission) or opens the mail app
  const mailDirect = useLiveQuery(
    async () => (user && draft.channel === 'gmail' ? emailSendsFromOrbit(user, draft) : false),
    [user?.id, draft.id, draft.channel],
  );
  const direct = draft.channel === 'linkedin' ? way?.inApp : mailDirect;
  // Schedule send: an email Orbit sends itself gets the clock beside Send
  const canSchedule = useCanSchedule(draft);
  // No connection: a send that goes through Orbit (or anything on an Orbit account) waits, and the button says why,
  // instead of failing after the tap. A hand-off to the mail app, and the demo's made-up sends, need no network.
  const offline = useSendWaitsOffline(direct === true);
  // An Orbit account's LinkedIn message is sent from Orbit on the tap of Send. When it cannot be, the reason and the
  // fix are on screen and pasting it into LinkedIn is the second choice, never something Send does on its own.
  const accountLinkedIn = draft.channel === 'linkedin' && !!user && isServerUser(user.id);
  const linkedInBlock = accountLinkedIn && way && !way.inApp && way.text ? way : undefined;
  const [pasting, setPasting] = useState(false);
  // LinkedIn refused a note for its monthly limit lately (engine/blankRequest): the request with no note comes first
  const noteLimit = useLiveQuery(
    async () => (user && draft.channel === 'linkedin' ? noteLimitKnown(user.id) : false),
    [user?.id, draft.channel, draft.status, draft.error],
  );
  const [requesting, setRequesting] = useState(false);
  // email that would open the mail app, in a copy of Orbit that can sign in to Google (never the made-up demo student)
  const canEnableSend =
    draft.channel === 'gmail' &&
    direct === false &&
    !!user &&
    !!googleClientId() &&
    !usesMockConnectors(user.id);
  const chats = useLiveQuery(
    () => db.chats.where('personId').equals(draft.personId).toArray(),
    [draft.personId],
  );
  // what Orbit knows about LinkedIn with them (their conversations there, Orbit's chats): the one rule reads it to
  // tell a message from a connection note (core linkedin/reach.ts). Undefined while it is read.
  const linkedinFacts = useLiveQuery(
    async () =>
      draft.channel === 'linkedin'
        ? ((await linkedinFactsForMany(draft.userId, [draft.personId])).get(draft.personId) ?? {})
        : {},
    [draft.channel, draft.userId, draft.personId],
  );
  // a second favour asked of the same person while the first is still waiting (a referral ask and an intro ask)
  const otherAsk = useLiveQuery(
    () =>
      ASK_KINDS.has(draft.kind)
        ? db.outbound
            .where('personId')
            .equals(draft.personId)
            .filter(
              (o) =>
                o.id !== draft.id &&
                ASK_KINDS.has(o.kind) &&
                (['draft', 'queued', 'handed_off'].includes(o.status) ||
                  (o.status === 'sent' &&
                    !!o.sentAt &&
                    Date.now() - new Date(o.sentAt).getTime() < 3 * 86_400_000)),
            )
            .first()
        : undefined,
    [draft.id, draft.personId, draft.kind],
  );
  // a new draft (or a redraft) replaces the text; the student's own saved edits do not reset what they are typing
  useEffect(() => {
    setBody(withoutNote(draft.bodyFinal ?? draft.bodyDraft, draft.forwardNote));
    setSubject(draft.subject ?? '');
  }, [draft.id, draft.bodyDraft]);
  // what the editor showed when it opened, so Cancel knows whether anything changed since
  const [opened] = useState(() => ({
    body: withoutNote(draft.bodyFinal ?? draft.bodyDraft, draft.forwardNote),
    subject: draft.subject ?? '',
  }));
  const [confirmingRedraft, setConfirmingRedraft] = useState(false);
  const [showAllLines, setShowAllLines] = useState(false);
  const [copying, setCopying] = useState(false);
  const [texting, setTexting] = useState(false);
  // texting is a way to send once the owner offers Texts and Orbit has their number (plan 43 §6)
  const sources = useSources(user?.id);
  const canText =
    !!person?.phones?.length && !!sources?.offered.includes('imessage') && draft.channel !== 'imessage';
  // plan 43 §4, §5: Instagram for someone with an attached account, X when they accept messages from the student
  const socialLinks = usePersonLinks(user?.id, draft.personId);
  const socialWays = socialLinks.filter(
    (l, i, all) =>
      all.findIndex((x) => x.platform === l.platform) === i &&
      draft.channel !== l.platform &&
      (l.platform === 'instagram' || l.acceptsDms === true),
  );
  const [sendingOn, setSendingOn] = useState<'instagram' | 'x'>();
  const socialHere = useLiveQuery(
    async () => (user ? socialSendsHere(user.id) : new Set<string>()),
    [user?.id, sources?.inUse.size],
  );
  // edits are kept as they are typed, so leaving the page (to check LinkedIn) and coming back loses nothing; the
  // latest text is also written when the editor closes, so a change made just before leaving is never dropped
  const latest = useRef({ body, subject, draft });
  latest.current = { ...latest.current, body, subject, draft };
  useEffect(() => {
    if (draft.status !== 'draft') return;
    const t = setTimeout(() => saveEdits(draft, body, subject), 400);
    return () => clearTimeout(t);
  }, [body, subject, draft]);
  useEffect(() => {
    const flush = () => {
      const l = latest.current;
      if (l.draft.status === 'draft') saveEdits(l.draft, l.body, l.subject);
    };
    // the tab closing or going to the background (a phone switching apps) also saves what was typed
    const hidden = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, []);
  useEffect(() => {
    let live = true;
    draftEnvelope(draft).then((e) => live && setEnvelope(e));
    return () => {
      live = false;
    };
  }, [draft]);
  // the send rules (daily cap, cooldown, declined) checked up front, so the button says why before anyone clicks
  useEffect(() => {
    if (!user || draft.status === 'sent') return;
    let live = true;
    checkSendAllowed(user.id, draft.personId, draft.channel, draft.kind, new Date(), {
      chatId: draft.chatId,
      excludeMessageId: draft.id,
    }).then((r) => live && setNotAllowed(r.allowed ? undefined : r.reason));
    return () => {
      live = false;
    };
  }, [user, draft.id, draft.personId, draft.channel, draft.kind, draft.chatId, draft.status]);
  // the core validator re-run on what the student is about to approve
  useEffect(() => {
    if (!user) return;
    let live = true;
    const t = setTimeout(() => {
      reviewDraft(user, draft, body, subject || undefined).then((x) => live && setIssues(x));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [user, draft, body, subject]);
  const edited = body.trim() !== draft.bodyDraft.trim();
  const isLinkedIn = draft.channel === 'linkedin';
  // an address Orbit built or guessed for them: said beside it, quietly, before anything is sent
  const toNote = isLinkedIn ? undefined : addressNote(person ?? undefined, draft.toEmail);
  // a message kept for after a request (engine/blankRequest): waiting for them to accept, or ready now they have.
  // Either way it is a message, not a note: no note cap, and never a second request.
  const afterAccept = afterAcceptState(draft, person ?? undefined);
  // someone the student can already write to (a connection, or an open conversation, whatever their degree) gets
  // one plain message: no note, no follow-up step, no note limit. Not called a note until the facts are read.
  const connectionNote =
    !afterAccept && !!linkedinFacts && isConnectionNote(draft, person ?? undefined, linkedinFacts);
  // what Reset goes back to: Orbit's text, and a connection note of Orbit's is never over 200 characters
  const suggested = connectionNote ? fitConnectionNote(draft.bodyDraft) : draft.bodyDraft;
  // the note's box mounts in place of the message box once the facts are read: it fits to its text then too, or a
  // long note opened cut off at its first lines
  useFitHeight(bodyId, [connectionNote]);
  // where it goes, said once at the top, wherever the editor does not already show a To line (a card names its person).
  // A LinkedIn message shows it as the blue mark on Send instead of a grey line; the words stay for a screen reader.
  // An email shows the Gmail mark and the address ("To lena@ramp.com"): the mark says it is an email, not the words.
  const where = whereLine(draft, person ?? undefined, { connectionNote });
  const isEmail = draft.channel === 'gmail';
  const whereNote = (
    <p
      className={cx(
        'mb-2 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3',
        isLinkedIn && 'sr-only',
      )}
      title={where}
      data-testid="draft-where"
    >
      {isEmail && <ChannelMark channel="gmail" size={12} />}
      <span className="truncate">
        {isEmail && <span className="sr-only">Email </span>}
        {isEmail ? where.replace(/^Email to /, 'To ') : where}
      </span>
    </p>
  );
  const needs = (draft.needsInput ?? []).filter((n): n is PromptNeed => n !== 'post' && n !== 'resume');
  // the line Orbit can stand behind (from their LinkedIn headline, else their company), already in the box
  const whyThem =
    needs.includes('connection') && person
      ? suggestedWhyThem({
          headline: person.headline,
          title: person.currentTitle,
          org: person.currentOrganizationRaw,
        })
      : undefined;
  // the opening line Orbit writes without research: their headline or company, else the plain one
  const ownLine =
    suggestedWhyThem({
      headline: person?.headline,
      title: person?.currentTitle,
      org: person?.currentOrganizationRaw,
    }) ?? plainWhyThem();
  const prefilled = useRef(false);
  useEffect(() => {
    if (!whyThem || prefilled.current) return;
    prefilled.current = true;
    setInputs((v) => (v.connection ? v : { ...v, connection: whyThem }));
  }, [whyThem]);
  // the message says a file is attached: Orbit attaches it when it sends, and the mail app gets it from the student
  const mentionsFile = !isLinkedIn && saysAttached(body);
  const fileCount = draft.attachments?.length ?? 0;
  const [attached, setAttached] = useState(false);
  const hasPlaceholder = !!placeholderIn(body);
  const missingLine =
    (needs.length > 0 && (hasPlaceholder || !edited)) || issues.some((i) => i.blocking) || !!notAllowed;
  // sent from Orbit, the file kept on the draft goes with it; the mail app opens without it, so there the student
  // says they will attach it, whatever Orbit holds
  const fileMissing = mentionsFile && (direct ? !fileCount : !attached);
  const blocked = missingLine || fileMissing;
  // Copy text is how a resume goes out with a Gmail-sent message (pasted into Gmail, where the student attaches it),
  // so only the mail-app hand-off waits for "I will attach it"
  const copyBlocked = missingLine || (mentionsFile && !direct && !attached);
  const shownError = error ?? keptSendError(draft, !!way?.inApp);
  if (['queued', 'sending', 'handed_off', 'sent'].includes(draft.status) || isScheduled(draft))
    return card ? (
      <div>
        <CardHead
          draft={draft}
          person={person ?? undefined}
          personName={personName}
          userId={user?.id}
          aside={card.aside}
          onClose={() => onCancel?.({ kept: false })}
        />
        <div className="px-4 py-4 sm:px-5">
          <OutboxStatus draft={draft} compact={compact} />
        </div>
      </div>
    ) : (
      <OutboxStatus draft={draft} onClose={onCancel && (() => onCancel({ kept: false }))} compact={compact} />
    );
  const first = person?.firstName || (person?.displayName ?? personName)?.split(/\s+/)[0] || 'them';
  // their name, linked to their page, for the lines about a request
  const firstLink = person ? (
    <Link to={`/people/${person.id}`} className="font-medium text-ink hover:underline">
      {first}
    </Link>
  ) : (
    first
  );
  // A request to them is already out (Connect, or a note that went): a note now would be a second request, which
  // LinkedIn refuses. The note is kept for when they accept instead.
  const requestPending =
    connectionNote && (chats ?? []).some((c) => !!c.connectionRequestedAt && !c.archivedAt);
  // why the last send did not go, when it was the note limit or a request already out
  const trouble = connectionNote ? requestTrouble(error ?? keptSendErrorCode(draft)) : undefined;
  // Orbit can send a request from here (LinkedIn connected live, or an account's server)
  const canRequest = connectionNote && !!way?.inApp;
  const savesForLater = trouble === 'already_invited' || requestPending;
  // "Send a request without a note": after LinkedIn refused the note, when this month's notes are known to be used up,
  // or (with a request out) "Save for when Jane accepts"
  const offerBlank = canRequest && (trouble === 'note_limit' || !!noteLimit || savesForLater);
  // the notes are used up (LinkedIn refused one lately): the note box is greyed with one line, and Send request sends
  // the request with no note, the follow-up kept for after they accept (the connect composer's rule)
  const noteGreyed = offerBlank && !savesForLater;
  const blankLabel = savesForLater ? `Save for when ${first} accepts` : 'Send request';
  /** No note, the follow-up kept: the notes are used up, or LinkedIn just refused this one (`fellBack`). */
  const sendFollowUpOnly = async (fellBack = false) => {
    if (!user) return;
    const follow = await followUpFor(draft.personId).catch(() => undefined);
    const text = follow && follow.noteDraftId === draft.id ? follow.text : '';
    const r = await requestWithoutNoteFrom(user, draft.id, text, { fellBack });
    if (!r.ok) return setError(r.error);
    setError(undefined);
    const kept = await db.outbound.get(draft.id);
    if (kept?.bodyFinal) setBody(withoutNote(kept.bodyFinal, kept.forwardNote));
    toast.push({ text: r.text, tone: 'good', ttl: 8000 });
  };
  const sendBlank = async () => {
    if (!user) return;
    setError(undefined);
    setRequesting(true);
    try {
      if (noteGreyed) return await sendFollowUpOnly();
      const r = await sendRequestWithoutNote(user, draft.id, body);
      if (!r.ok) return setError(r.error);
      // the words kept (the follow-up for after they accept joins the note): the box shows them, so the save as it
      // is typed does not put the note alone back
      const kept = await db.outbound.get(draft.id);
      if (kept?.bodyFinal) setBody(withoutNote(kept.bodyFinal, kept.forwardNote));
      toast.push({ text: r.text, tone: 'good', ttl: 8000 });
    } finally {
      setRequesting(false);
    }
  };
  // an edited follow-up: the student's own press approves the new words to go on their own once they accept
  const reapprove = async () => {
    if (!user) return;
    setError(undefined);
    setRequesting(true);
    try {
      const r = await approveAfterAccept(user, draft.id, body);
      if (!r.ok) return setError(r.error);
      toast.push({ text: `It sends on its own about 5 minutes after ${first} accepts.`, tone: 'good' });
    } finally {
      setRequesting(false);
    }
  };
  // the line that says where a kept message stands, or why the request with no note is offered
  const requestLine: ReactNode | undefined =
    afterAccept === 'waiting' && afterAcceptApproved({ ...draft, bodyFinal: body }) ? (
      <>Request sent. This sends on its own about 5 minutes after {firstLink} accepts.</>
    ) : afterAccept === 'waiting' && afterAcceptEdited({ ...draft, bodyFinal: body }) ? (
      <>
        You changed this, so it waits for your tap once {firstLink} accepts.{' '}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-ink disabled:opacity-50"
          disabled={busy || requesting || offline || !body.trim()}
          onClick={() => void reapprove()}
          data-testid="draft-after-accept-reapprove"
        >
          Send it on its own
        </button>
      </>
    ) : afterAccept === 'waiting' ? (
      <>Request sent. This message waits until {firstLink} accepts.</>
    ) : afterAccept === 'accepted' ? (
      <>{firstLink} accepted your request. Your message is ready.</>
    ) : savesForLater && trouble !== 'already_invited' ? (
      <>
        You already have a request out to {firstLink}. LinkedIn takes no second one, so this goes about 5
        minutes after they accept.
      </>
    ) : undefined;
  // the card's way to say the same for a kept follow-up: one choice, on its own or your tap, instead of a sentence
  const keptApproved = afterAccept === 'waiting' && afterAcceptApproved({ ...draft, bodyFinal: body });
  const keptEdited = afterAccept === 'waiting' && afterAcceptEdited({ ...draft, bodyFinal: body });
  const waitChoice =
    card && (keptApproved || keptEdited) ? (
      <div
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line-2 py-2.5"
        data-testid="draft-request-line"
      >
        <span className="text-[12.5px] text-ink-3">When {firstLink} accepts</span>
        <SegmentedControl
          label={`When ${first} accepts`}
          value={keptApproved ? 'auto' : 'tap'}
          onChange={(v) => {
            if (v === 'auto') void reapprove();
          }}
          options={[
            {
              value: 'auto',
              label: 'On its own',
              title: `Orbit sends it about 5 minutes after ${first} accepts`,
              disabled: busy || requesting || offline || !body.trim(),
              busy: requesting,
              testId: 'draft-after-accept-reapprove',
            },
            {
              value: 'tap',
              label: 'I send it',
              title: keptApproved
                ? 'Change the words and it waits for your tap'
                : `You changed it, so it waits for your tap once ${first} accepts`,
              disabled: keptApproved,
              testId: 'draft-after-accept-tap',
            },
          ]}
        />
      </div>
    ) : undefined;
  const pickBlank =
    canRequest && !offerBlank ? (
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink disabled:opacity-50"
        disabled={busy || requesting || offline || !body.trim()}
        title={`Send ${first} a request with no note now, and keep this message for when they accept`}
        onClick={() => void sendBlank()}
        data-testid="draft-send-without-note"
      >
        Send without a note
      </button>
    ) : noteGreyed && !trouble && user ? (
      // the notes were used up some days ago: a new month, or Premium, has them again. A quiet link: it only opens
      // the note box again (nothing is sent), and the next refusal greys it once more
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink disabled:opacity-50"
        disabled={busy || requesting}
        title="Premium accounts and a new month have notes again"
        onClick={() => void forgetNoteLimit(user.id)}
        data-testid="draft-send-with-note"
      >
        Try a note anyway
      </button>
    ) : null;
  // Copy text is a hand-off like the mail app: the message waits for "I sent it", so a Gmail user can log the send
  const copyAll = async () => {
    if (!user) return;
    // the message alone: a "Subject:" line pasted into the body would go out as its first line. The subject is
    // shown next to the I sent it step with its own Copy button.
    // the clipboard write starts inside the click; browsers drop clipboard access after a long async gap
    const copied = copyText(draft.kind === 'intro_request' ? withNote(body, draft.forwardNote) : body);
    setCopying(true);
    setError(undefined);
    try {
      const r = await approveAndSend(user, draft.id, body, subject || undefined, new Date(), { via: 'copy' });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      // the line under the message says what to do next; a toast repeating it would only cover the page
      if (!(await copied))
        toast.push({
          text: 'Select the text in the box and copy it, send it from Gmail, then press I sent it.',
          ttl: 8000,
        });
    } finally {
      setCopying(false);
    }
  };
  const dirty = body !== opened.body || subject !== opened.subject;
  const close = () => {
    saveEdits(draft, body, subject);
    onCancel?.({ kept: true });
  };
  // Close keeps what was typed (it is saved as it is typed anyway) and offers to undo the edits, rather than asking a
  // question whose obvious answer is "keep them"
  const cancel = () => {
    if (!dirty) {
      onCancel?.({ kept: !!draft.bodyFinal });
      return;
    }
    close();
    toast.push({
      text: 'Your changes are kept in the draft.',
      // one Undo for the draft's wording at a time: a newer toast about it replaces this one (PL-23)
      about: `draft-text:${draft.id}`,
      action: {
        label: 'Undo changes',
        // written as is: the draft held in this closure still has the text from before, so a diff would skip it
        onClick: () => restoreDraftText(draft, opened),
      },
      ttl: 8000,
    });
  };
  const defaultLabel = isLinkedIn
    ? direct || (accountLinkedIn && !linkedInBlock)
      ? connectionNote
        ? `Send request to ${first}`
        : `Send to ${first}`
      : connectionNote
        ? 'Copy note & open LinkedIn'
        : 'Copy & open LinkedIn'
    : draft.channel === 'imessage'
      ? `Open in Messages to ${first}`
      : draft.channel === 'instagram' || draft.channel === 'x'
        ? socialHere?.has(draft.channel)
          ? `Send to ${first} on ${PLATFORM_NAME[draft.channel]}`
          : `Open in ${PLATFORM_NAME[draft.channel]}`
        : direct
          ? `Send to ${first}`
          : `Open email to ${first}`;
  const canRegenerate = needs.every(
    (n) => (inputs[n] ?? '').trim().length >= (n === 'mutual' ? 2 : n === 'role' ? 4 : 8),
  );
  // the student's edits survive a redraft: the missing line drops into the gap in their own text, and when there is
  // no gap left to fill (they rewrote that part) Orbit asks before it rewrites the message
  const keepsMine = edited && needs.length === 1 && needs[0] === 'connection' && WHY_THEM_GAP.test(body);
  const regenerate = async (force = false) => {
    if (!user) return;
    if (edited && !keepsMine && !force) {
      setConfirmingRedraft(true);
      return;
    }
    setConfirmingRedraft(false);
    setRegenerating(true);
    const before = {
      bodyDraft: draft.bodyDraft,
      bodyFinal: edited ? body : undefined,
      subject: subject || undefined,
      needsInput: draft.needsInput,
      opening: draft.opening,
      claims: draft.claims,
    };
    let done: Awaited<ReturnType<typeof regenerateDraft>> | undefined;
    try {
      // what was typed a moment ago is stored first, so the redraft starts from the student's latest words
      await saveEdits(draft, body, subject);
      const given = Object.fromEntries(needs.map((n) => [n, inputs[n]?.trim()]).filter(([, v]) => v));
      // a redraft that throws reads as one that failed, so the button never stays on "Adding…"
      done = await regenerateDraft(user, draft.id, given, new Date(), {
        mine: keepsMine ? body : undefined,
      }).catch(() => undefined);
    } catch {
      // the save before it failed: nothing was redrafted, and the message below says so
      done = undefined;
    } finally {
      setRegenerating(false);
    }
    if (!done) {
      setError('Orbit could not redraft this message. Your text is unchanged.');
      return;
    }
    setInputs({});
    toast.push({
      text: keepsMine ? 'Added your line to your message.' : 'Redrafted with your line.',
      about: `draft-text:${draft.id}`,
      action: {
        label: 'Undo',
        onClick: () =>
          db.outbound
            .where('id')
            .equals(draft.id)
            .filter((m) => m.status === 'draft')
            .modify(before),
      },
      ttl: 8000,
    });
  };
  // the other ways to send it, besides the main button: the first is a button of its own, the rest wait under More,
  // so a draft never shows a row of five buttons (an email to someone with a phone, Instagram and X had)
  const ways: OtherWay[] = [];
  if (!isLinkedIn && draft.channel !== 'imessage' && !direct && !approveLabel)
    ways.push({
      key: 'copy',
      label: 'Copy text',
      run: copyAll,
      disabled: busy || copying || !body.trim() || copyBlocked,
      title: missingLine
        ? (notAllowed ?? issues.find((i) => i.blocking)?.text ?? 'Add the missing line first')
        : copyBlocked
          ? 'Confirm you will attach the file first'
          : 'Copy the message to paste into Gmail in your browser',
      testId: 'draft-copy',
    });
  // plan 43 §6: someone with a phone number can be texted instead. Messages opens with the draft written, and the
  // message waits for "I sent it" like any hand-off
  if (canText && !approveLabel)
    ways.push({
      key: 'messages',
      label: 'Open in Messages',
      disabled: busy || texting || !body.trim() || missingLine,
      title: missingLine
        ? (notAllowed ?? issues.find((i) => i.blocking)?.text ?? 'Add the missing line first')
        : `Open Messages with this written to ${first}`,
      run: async () => {
        if (!user) return;
        setError(undefined);
        setTexting(true);
        try {
          const r = await openInMessages(user, draft.id, body);
          if (!r.ok) setError(r.error);
          else if (r.status === 'handed_off' && openHandoff(r.handoffUrl))
            toast.push({ text: handoffToast('sms', false, false), tone: 'good', ttl: 8000 });
        } finally {
          setTexting(false);
        }
      },
      testId: 'draft-messages',
    });
  // each send on Instagram or X is its own tap, never automatic: from Orbit while it is connected, else the app's chat
  // opens with the draft copied and the message waits for "I sent it"
  if (!approveLabel)
    for (const l of socialWays) {
      const fromOrbit = !!socialHere?.has(l.platform);
      const where = PLATFORM_NAME[l.platform];
      ways.push({
        key: l.platform,
        label: fromOrbit ? `Send on ${where}` : `Open in ${where}`,
        disabled: busy || !!sendingOn || !body.trim() || missingLine,
        title:
          l.platform === 'instagram' && l.followsYou === false
            ? 'They do not follow you on Instagram, so it lands in their message requests.'
            : fromOrbit
              ? `Send to ${first} on ${where}, after a few seconds to undo`
              : `Open ${where} with this copied`,
        run: async () => {
          if (!user) return;
          setError(undefined);
          setSendingOn(l.platform);
          // the copy starts inside the tap: browsers drop clipboard access after a long wait
          const copying = fromOrbit ? Promise.resolve(false) : copyText(body);
          try {
            const r = await sendOnSocial(user, draft.id, l.platform, body);
            const copied = await copying;
            if (!r.ok) setError(r.error);
            else if (r.status === 'handed_off') {
              if (openHandoff(r.handoffUrl))
                toast.push({ text: handoffToast(r.via, copied, false), tone: 'good', ttl: 8000 });
              else
                toast.push({
                  text: `Your browser blocked ${where}, so open it here.`,
                  ttl: 15_000,
                  action: { label: `Open ${where}`, onClick: () => openHandoff(r.handoffUrl) },
                });
            } else if (r.status === 'queued')
              toast.push({
                text: `Sending to ${first} on ${where} in a few seconds.`,
                ttl: 6000,
                action: {
                  label: 'Undo',
                  onClick: () =>
                    void undoQueued(user, draft.id).then((u) =>
                      toast.push({
                        text: u ? 'Not sent. The draft is back.' : 'Too late, it already went out.',
                      }),
                    ),
                },
              });
            else toast.push({ text: `Sent to ${first} on ${where}.`, tone: 'good' });
          } finally {
            setSendingOn(undefined);
          }
        },
        testId: `draft-${l.platform}`,
      });
    }
  const requestsNote =
    socialWays.some((l) => l.platform === 'instagram' && l.followsYou === false) ||
    (draft.channel === 'instagram' &&
      socialLinks.some((l) => l.platform === 'instagram' && l.followsYou === false));
  // the reason an in-app send is off (said once, with its fix), or the note limit the greyed note box already says, is not said twice
  const blockSaid =
    (!!linkedInBlock && shownError === linkedInBlock.text) ||
    (noteGreyed && requestTrouble(shownError) === 'note_limit');
  const linkedInFix = linkedInBlock?.fix;
  // the chat's "Approve & send" card answers a question the chat asked: its own button stays the only way through
  const chatConfirm = !!compact && !!approveLabel;
  // pasting it into LinkedIn: offered beside the fix when Orbit cannot send it, and after a send from Orbit failed.
  // It is the first of the other ways when it is offered: the reason on screen points at it.
  if (
    afterAccept !== 'waiting' &&
    !noteGreyed &&
    ((accountLinkedIn && !chatConfirm && (!!linkedInBlock || !!shownError)) || offerBlank)
  )
    ways.unshift({
      key: 'paste',
      label: connectionNote ? 'Copy note & open LinkedIn' : 'Copy & open LinkedIn',
      disabled: busy || pasting || !body.trim() || missingLine,
      title: missingLine
        ? (notAllowed ?? issues.find((i) => i.blocking)?.text ?? 'Add the missing line first')
        : `Copy this and open LinkedIn to send it to ${first} yourself`,
      run: async () => {
        if (!user) return;
        setError(undefined);
        setPasting(true);
        try {
          const e = await runApproval(user, draft, body, undefined, toast, first, 'handoff');
          if (e) setError(e);
        } finally {
          setPasting(false);
        }
      },
      testId: 'draft-linkedin-paste',
    });
  const [secondWay, ...moreWays] = ways;
  const secondButton = secondWay && (
    <Button
      size="sm"
      disabled={secondWay.disabled}
      title={secondWay.title}
      onClick={() => void secondWay.run()}
      data-testid={secondWay.testId}
    >
      {secondWay.label}
    </Button>
  );
  const moreMenu = moreWays.length > 0 && (
    <RowMenu
      label="More ways to send it"
      testId="draft-more"
      align={compact ? 'left' : 'right'}
      items={moreWays.map((w) => ({
        label: w.label,
        title: w.title,
        disabled: w.disabled,
        testId: w.testId,
        onSelect: () => void w.run(),
      }))}
    />
  );
  const linkedInNotice = linkedInBlock && (
    <>
      {linkedInBlock.text}
      {linkedInFix && chatConfirm && (
        <>
          {' '}
          <Link to={linkedInFix.to} className="text-accent font-medium hover:underline">
            {linkedInFix.label}
          </Link>
        </>
      )}
    </>
  );
  // where the fix is in Settings, it is the main action here: Send would only say the same thing again
  const fixIsMain = !!linkedInFix && !chatConfirm;
  const primaryButton =
    afterAccept === 'waiting' ? null : offerBlank ? (
      <Button
        variant="primary"
        size="sm"
        disabled={busy || requesting || !body.trim() || offline}
        title={
          offline
            ? OFFLINE_SEND
            : savesForLater
              ? `Keep this message and send it once ${first} accepts`
              : `Send ${first} a request with no note now, and keep this message for when they accept`
        }
        onClick={() => void sendBlank()}
        data-testid="draft-request-without-note"
      >
        {requesting ? 'Sending…' : blankLabel}
      </Button>
    ) : fixIsMain ? (
      <ButtonLink variant="primary" size="sm" to={linkedInFix.to} data-testid="draft-linkedin-fix">
        {linkedInFix.label}
      </ButtonLink>
    ) : (
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !body.trim() || blocked || offline}
        title={
          (offline ? OFFLINE_SEND : undefined) ??
          notAllowed ??
          issues.find((i) => i.blocking)?.text ??
          (fileMissing
            ? direct
              ? 'It says a file is attached: attach it first'
              : 'Confirm you will attach the file first'
            : blocked
              ? 'Add the missing line first'
              : // which address it goes from is on the button, not a line of its own beside it (PL-43)
                !isLinkedIn && direct && user?.email
                ? `Sends from ${user.email}`
                : undefined)
        }
        onClick={async () => {
          setError(undefined);
          const e = await onApprove(body, subject || undefined);
          // LinkedIn refused the note for its monthly limit (remembered by the send): once more with no note, the
          // follow-up kept, said in one line
          if (e && connectionNote && canRequest && requestTrouble(e) === 'note_limit') {
            setRequesting(true);
            try {
              await sendFollowUpOnly(true);
            } finally {
              setRequesting(false);
            }
            return;
          }
          if (e) setError(e);
        }}
        data-testid="draft-send"
      >
        {/* where it goes, at a glance: the blue LinkedIn square, or the Gmail logo */}
        <SendVia channel={draft.channel} />
        {approveLabel ?? defaultLabel}
      </Button>
    );
  // the clock beside Send: the same checks hold it back as Send
  const scheduleButton = canSchedule && !!primaryButton && !offerBlank && !fixIsMain && user && (
    <ScheduleButton
      disabled={busy || !body.trim() || blocked || offline}
      align="left"
      onPick={async (at) => {
        setError(undefined);
        const r = await scheduleOne(user, draft.id, body, subject || undefined, at);
        if (!r.ok) return r.error;
        toast.push({ text: `Scheduled for ${whenWords(at)}.`, tone: 'good' });
        return undefined;
      }}
      testId="draft-schedule"
    />
  );
  if (compact) {
    // one status line: the most urgent of what the full editor lists one under another
    const lines: { key: string; tone: 'bad' | 'warn' | 'muted'; node: ReactNode; testId?: string }[] = [];
    if (requestLine)
      lines.push({ key: 'request', tone: 'muted', node: requestLine, testId: 'draft-request-line' });
    if (linkedInNotice)
      lines.push({ key: 'linkedin', tone: 'bad', node: linkedInNotice, testId: 'draft-linkedin-blocked' });
    if (shownError && !blockSaid) lines.push({ key: 'error', tone: 'bad', node: `Not sent: ${shownError}` });
    if (notAllowed && notAllowed !== shownError)
      lines.push({ key: 'rules', tone: 'bad', node: `Can't send this yet: ${notAllowed}` });
    for (const i of issues) {
      // the missing-line row above already says the bracketed line has to go
      if (needs.length > 0 && i.code === 'placeholder') continue;
      const fix = i.blocking || (blocked && i.code === 'placeholder');
      // only what holds Send back is said: a suggestion under every draft was noise
      if (!fix) continue;
      lines.push({
        key: `${i.code}:${i.text}`,
        tone: fix ? 'bad' : 'warn',
        node: `${fix ? 'Fix before sending: ' : 'Worth a look: '}${i.text}`,
        testId: 'draft-issues',
      });
    }
    if (draft.holdUntil && new Date(draft.holdUntil).getTime() > Date.now())
      lines.push({
        key: 'hold',
        tone: 'warn',
        testId: 'draft-hold',
        node: `You wrote to ${first} a few days ago. Wait until ${new Date(
          draft.holdUntil,
        ).toLocaleDateString('en-US', {
          weekday: 'long',
          month: 'short',
          day: 'numeric',
          timeZone: user?.timezone,
        })} to send this.`,
      });
    if (otherAsk)
      lines.push({
        key: 'ask',
        tone: 'warn',
        testId: 'draft-other-ask',
        node: `You ${otherAsk.status === 'sent' ? 'just sent' : 'also have'} ${first} a ${MESSAGE_KIND_LABELS[
          otherAsk.kind
        ].toLowerCase()}${otherAsk.status === 'sent' ? '' : ' waiting'}. Send one, the other after they answer.`,
      });
    if (canEnableSend)
      lines.push({
        key: 'gmail',
        tone: 'muted',
        testId: 'draft-enable-send',
        node: (
          <>
            Send from Orbit instead of your mail app?{' '}
            <button
              type="button"
              className="text-accent font-medium hover:underline disabled:opacity-50"
              disabled={enabling}
              onClick={async () => {
                if (!user) return;
                setEnabling(true);
                const r = await enableGmailSend(user);
                setEnabling(false);
                if (r.ok)
                  toast.push({
                    text: 'Orbit can send email for you now. Each one still waits a few seconds so you can undo.',
                    tone: 'good',
                  });
                else setError(r.message);
              }}
              data-testid="draft-enable-send-button"
            >
              {enabling ? 'Waiting for Google…' : 'Connect Gmail'}
            </button>
          </>
        ),
      });
    const rank = { bad: 0, warn: 1, muted: 2 };
    lines.sort((a, b) => (a.key === 'request' ? -1 : b.key === 'request' ? 1 : rank[a.tone] - rank[b.tone]));
    // no connection is why Send is off right now: said first, quietly (nothing is wrong with the draft)
    if (offline)
      lines.unshift({ key: 'offline', tone: 'muted', node: OFFLINE_SEND, testId: 'draft-offline' });
    const shownLines = showAllLines ? lines : lines.slice(0, 1);
    const note = isLinkedIn && connectionNote;
    return (
      <div className="text-[13.5px]">
        {draft.channel !== 'gmail' && whereNote}
        {thread && user && (
          <ThreadContext userId={user.id} personId={draft.personId} firstName={first} className="mb-2" />
        )}
        {needs.length > 0 && (
          <div className="mb-3 border-l-2 border-warn pl-3 py-0.5" data-testid="draft-needs-input">
            {needs.map((n) => (
              <div key={n} className="flex items-center gap-2 mb-1.5 last:mb-0">
                <label
                  htmlFor={`need-${draft.id}-${n}`}
                  className="text-[12.5px] font-medium text-ink shrink-0"
                >
                  {COMPACT_LABEL[n]}
                </label>
                <Input
                  id={`need-${draft.id}-${n}`}
                  className="!h-8 !text-[13px] min-w-0 flex-1"
                  value={inputs[n] ?? ''}
                  onChange={(e) => setInputs((v) => ({ ...v, [n]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canRegenerate && !regenerating) {
                      e.preventDefault();
                      void regenerate();
                    }
                  }}
                  placeholder={INPUT_PROMPT[n].placeholder}
                  aria-label={INPUT_PROMPT[n].label}
                  data-testid={`draft-input-${n}`}
                />
                {n === needs[needs.length - 1] && !confirmingRedraft && (
                  <Button
                    variant="primary"
                    size="sm"
                    className="shrink-0"
                    disabled={!canRegenerate || regenerating}
                    onClick={() => regenerate()}
                    data-testid="draft-redraft"
                  >
                    {regenerating ? 'Adding…' : keepsMine ? 'Add to my message' : 'Redraft'}
                  </Button>
                )}
              </div>
            ))}
            {confirmingRedraft ? (
              <div className="mt-1.5" role="alertdialog" aria-label="Rewrite your edited message?">
                <p className="text-[12px]" data-testid="draft-redraft-confirm">
                  Redrafting rewrites your edited message. To keep your words, write the line in yourself.
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Button size="sm" variant="primary" onClick={() => setConfirmingRedraft(false)}>
                    Keep my text
                  </Button>
                  <Button size="sm" onClick={() => regenerate(true)} data-testid="draft-redraft-anyway">
                    Redraft anyway
                  </Button>
                </div>
              </div>
            ) : (
              edited &&
              !hasPlaceholder && (
                <p className="text-[12px] text-ink-3 mt-1.5" data-testid={`draft-input-hint-${needs[0]}`}>
                  You wrote it in yourself, so it can go. Or add it here and Orbit fits it in.
                </p>
              )
            )}
          </div>
        )}
        {!isLinkedIn && !!draft.bccEmails?.length && (
          <div className="text-[12px] text-ink-3 mb-1 truncate" data-testid="draft-bcc">
            Bcc: {draft.bccEmails.join(', ')}
          </div>
        )}
        {/* an email reads as the email it will be: To, Subject, the words, hairlines between, no box in a box */}
        {!isLinkedIn && (
          <div className="divide-y divide-line-2 border-y border-line-2 -mx-1" data-testid="draft-mail">
            <div className="flex items-center gap-3 px-1 py-2">
              <span className="w-14 shrink-0 text-[12.5px] text-ink-3">To</span>
              <span className="flex min-w-0 items-center gap-2 text-[13.5px]" data-testid="draft-mail-to">
                {person && (
                  <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={22} />
                )}
                <RecipientCard
                  name={person?.displayName ?? draft.toEmail ?? first}
                  email={draft.toEmail ?? mailAddress(person)}
                  photo={person?.photoUrl}
                  personId={person?.id}
                  note={toNote}
                />
                {toNote && (
                  <span className="shrink-0 text-[12px] text-ink-3" data-testid="draft-to-note">
                    {toNote}
                  </span>
                )}
              </span>
            </div>
            {envelope.threaded && envelope.subject && (
              // a reply keeps its thread's subject: shown, not editable
              <div className="flex items-center gap-3 px-1 py-2">
                <span className="w-14 shrink-0 text-[12.5px] text-ink-3">Subject</span>
                <span
                  className="min-w-0 truncate text-[13.5px]"
                  title={envelope.subject}
                  data-testid="draft-subject-kept"
                >
                  {envelope.subject}
                </span>
              </div>
            )}
            {!envelope.threaded && (
              <div className="flex items-center gap-3 px-1 py-1">
                <label htmlFor={`subject-${draft.id}`} className="w-14 shrink-0 text-[12.5px] text-ink-3">
                  Subject
                </label>
                <Input
                  id={`subject-${draft.id}`}
                  className="!h-8 !text-[13.5px] !border-transparent !bg-transparent !px-0 focus:!ring-0 hover:!bg-canvas-2/60 focus:!bg-canvas-2/60 focus:!px-2"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject"
                />
              </div>
            )}
            <Textarea
              id={bodyId}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={7}
              className="resize-y !rounded-none !border-0 !bg-transparent !text-[14px] !leading-[1.65] !px-1 !py-3 focus:!ring-0"
              aria-label="Message body"
            />
          </div>
        )}
        {isLinkedIn && note && (
          <AfterAcceptSteps
            draft={draft}
            person={person ?? undefined}
            first={first}
            body={body}
            setBody={setBody}
            bodyId={bodyId}
            sendsNow={
              direct || (accountLinkedIn && !linkedInBlock) ? true : direct === undefined ? undefined : false
            }
            outOfNotes={noteGreyed}
            refusedNote={trouble === 'note_limit'}
          />
        )}
        {isLinkedIn && !note && (
          <Textarea
            id={bodyId}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            className="resize-y !text-[14px] !leading-[1.65] !px-3 !py-2.5"
            aria-label="Message body"
          />
        )}
        <ResearchChip personId={draft.personId} body={body} setBody={setBody} fallback={ownLine} />
        <ForwardNote draft={draft} introducer={first} />
        {user && (
          <DraftFiles
            draft={draft}
            userId={user.id}
            direct={!!direct}
            mentionsFile={mentionsFile}
            confirmed={attached}
            onConfirm={setAttached}
            className="mt-2.5"
          />
        )}
        <div className="mt-3 flex items-center gap-x-2 gap-y-1.5 flex-wrap text-[12px] text-ink-3">
          <span className="flex items-center gap-2 min-w-0 mr-auto">
            {note && (
              <span
                className={cx(
                  'tabular',
                  body.length > LINKEDIN_NOTE_MAX
                    ? 'text-bad'
                    : body.length > LINKEDIN_NOTE_TARGET && 'text-warn',
                )}
                title={
                  body.length > LINKEDIN_NOTE_MAX
                    ? 'Too long for LinkedIn: trim it'
                    : body.length > LINKEDIN_NOTE_TARGET
                      ? 'A free LinkedIn account cuts the rest: trim it unless you have Premium'
                      : 'Goes with your connection request'
                }
                data-testid="draft-char-count"
              >
                Connection note · {body.length}/{LINKEDIN_NOTE_TARGET}
              </span>
            )}
            {note && pickBlank}
            {edited && (
              <button
                type="button"
                className="underline underline-offset-2 hover:text-ink"
                title="Back to the suggested text"
                onClick={() => {
                  const mine = body;
                  setBody(suggested);
                  toast.push({
                    text: 'Back to the suggested text.',
                    about: `draft-text:${draft.id}`,
                    action: { label: 'Undo', onClick: () => setBody(mine) },
                    ttl: 8000,
                  });
                }}
              >
                Reset
              </button>
            )}
          </span>
          <span className="ml-auto flex flex-wrap justify-end gap-1.5">
            {extraActions}
            {moreMenu}
            {secondButton}
            {primaryButton}
            {scheduleButton}
          </span>
        </div>
        {requestsNote && (
          <p className="mt-1.5 text-[12px] text-ink-3" data-testid="draft-requests-note">
            {first} does not follow you on Instagram. It lands in their message requests.
          </p>
        )}
        {shownLines.length > 0 && (
          <ul className="mt-2.5 space-y-1 text-[12px]">
            {shownLines.map((l, i) => (
              <li
                key={l.key}
                className={cx(
                  'flex items-start gap-1.5',
                  l.tone === 'bad' ? 'text-bad' : l.tone === 'warn' ? 'text-warn' : 'text-ink-3',
                )}
                data-testid={l.testId}
              >
                <span className="min-w-0">{l.node}</span>
                {i === 0 && lines.length > 1 && !showAllLines && (
                  <button
                    type="button"
                    className="shrink-0 text-ink-3 underline underline-offset-2 hover:text-ink"
                    onClick={() => setShowAllLines(true)}
                    data-testid="draft-more-notes"
                  >
                    +{lines.length - 1} more
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  // the count beside the note, in the card only once it nears the limit (a short note needs no number)
  const nearLimit = body.length > LINKEDIN_NOTE_TARGET - 30;
  const cardCount =
    card && connectionNote && nearLimit ? (
      <span
        className={cx(
          'tabular text-[12px]',
          body.length > LINKEDIN_NOTE_MAX
            ? 'text-bad'
            : body.length > LINKEDIN_NOTE_TARGET
              ? 'text-warn'
              : 'text-ink-3',
        )}
        title={
          body.length > LINKEDIN_NOTE_MAX
            ? `LinkedIn takes ${LINKEDIN_NOTE_MAX} characters at most`
            : `A free LinkedIn account takes ${LINKEDIN_NOTE_TARGET} characters. Premium takes ${LINKEDIN_NOTE_MAX}.`
        }
        data-testid="draft-char-count"
      >
        {body.length > LINKEDIN_NOTE_MAX
          ? `${body.length}/${LINKEDIN_NOTE_MAX}. Too long for LinkedIn`
          : body.length > LINKEDIN_NOTE_TARGET
            ? `${body.length}/${LINKEDIN_NOTE_TARGET}. Free accounts cut the rest`
            : `${body.length}/${LINKEDIN_NOTE_TARGET}`}
      </span>
    ) : null;
  // the card's side gutter, for each part of it (the head, the message, the row of buttons, the lines under it)
  const gutter = card ? 'px-4 sm:px-5' : undefined;
  return (
    <div>
      {card && (
        <CardHead
          draft={draft}
          person={person ?? undefined}
          personName={personName}
          userId={user?.id}
          aside={card.aside}
          onClose={cancel}
        />
      )}
      {/* a card names its person but not the channel; where the To line is shown, it says it */}
      {!thread && whereNote}
      <div className={cx(gutter, card && 'pt-2')}>
        {card?.under && <div className="mb-2.5">{card.under}</div>}
        {needs.length > 0 && (
          <div
            className="mb-3 rounded-lg border border-warn/40 bg-warn/5 p-3 text-[13px]"
            data-testid="draft-needs-input"
          >
            {needs.map((n) => (
              <div key={n} className="mb-2 last:mb-0">
                <div className="font-medium">{INPUT_PROMPT[n].label}</div>
                <div className="text-ink-3 text-[12px] mb-1.5" data-testid={`draft-input-hint-${n}`}>
                  {edited && !hasPlaceholder
                    ? 'You wrote it into the message yourself, so the send buttons are on. Or type it here and Orbit redrafts around it.'
                    : INPUT_PROMPT[n].hint}
                </div>
                <Input
                  value={inputs[n] ?? ''}
                  onChange={(e) => setInputs((v) => ({ ...v, [n]: e.target.value }))}
                  placeholder={INPUT_PROMPT[n].placeholder}
                  aria-label={INPUT_PROMPT[n].label}
                  data-testid={`draft-input-${n}`}
                />
              </div>
            ))}
            {confirmingRedraft ? (
              <div className="mt-2" role="alertdialog" aria-label="Rewrite your edited message?">
                <p className="text-[12.5px]" data-testid="draft-redraft-confirm">
                  You have edited this message. Redrafting rewrites all of it, so your edits go. To keep them,
                  write the line into the message yourself instead.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" onClick={() => setConfirmingRedraft(false)}>
                    Keep my text
                  </Button>
                  <Button size="sm" onClick={() => regenerate(true)} data-testid="draft-redraft-anyway">
                    Redraft anyway
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!canRegenerate || regenerating}
                  onClick={() => regenerate()}
                  data-testid="draft-redraft"
                >
                  {regenerating ? 'Adding…' : keepsMine ? 'Add to my message' : 'Redraft with this'}
                </Button>
                {keepsMine && (
                  <span className="text-[12px] text-ink-3">
                    It goes where the bracketed line is. The rest of your text stays.
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        {draft.holdUntil && new Date(draft.holdUntil).getTime() > Date.now() && (
          <div className="text-[12px] text-warn mb-1.5" data-testid="draft-hold">
            Your last note to {person?.firstName ?? 'them'} went out only a few days ago. Wait until{' '}
            {new Date(draft.holdUntil).toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
              timeZone: user?.timezone,
            })}{' '}
            to send this one.
          </div>
        )}
        {/* who it goes to is the card it sits on; only a Bcc is worth a line */}
        {!isLinkedIn && !!draft.bccEmails?.length && (
          <div className="text-[12px] text-ink-3 mb-1.5 truncate" data-testid="draft-bcc">
            Bcc: {draft.bccEmails.join(', ')}
          </div>
        )}
        {/* the letter: who, what about and the words on hairlines, the files under them; the conversation behind it
          waits under a mark in the To line, shown on hover */}
        <div className={cx(!card && 'border-y border-line-2')} data-testid="draft-sheet">
          {/* who it goes to: a line only where the editor stands alone (a card names its person already, and the page's
            own card says it in its head) */}
          {thread && !card && (
            <div className="flex items-center gap-3 border-b border-line-2 py-1.5 text-[14px]">
              <span className="w-[62px] shrink-0 text-[13px] text-ink-3">To</span>
              {/* the name in full; a click shows the address to copy, as Gmail does (a subject line says email) */}
              <span className="min-w-0 flex-1" data-testid="draft-to">
                <RecipientCard
                  name={person?.displayName ?? draft.toEmail ?? first}
                  email={isLinkedIn ? undefined : (draft.toEmail ?? mailAddress(person))}
                  photo={person?.photoUrl}
                  personId={person?.id}
                  linkedinUrl={person?.linkedinUrl}
                  note={toNote}
                />
              </span>
              {!isLinkedIn && toNote && (
                <span className="shrink-0 text-[12px] text-ink-3" data-testid="draft-to-note">
                  {toNote}
                </span>
              )}
              {user && <HistoryPeek userId={user.id} personId={draft.personId} firstName={first} />}
            </div>
          )}
          {!isLinkedIn && envelope.threaded && envelope.subject && (
            // a reply keeps its thread's subject: shown, not editable
            <div className="flex items-center gap-3 border-b border-line-2 py-2 text-[14px]">
              <span className="w-[62px] shrink-0 text-[13px] text-ink-3">Subject</span>
              <span
                className="min-w-0 flex-1 truncate font-medium"
                title={envelope.subject}
                data-testid="draft-subject-kept"
              >
                {envelope.subject}
              </span>
            </div>
          )}
          {!isLinkedIn && !envelope.threaded && (
            <div className="flex items-center gap-3 border-b border-line-2 py-1 text-[14px]">
              <label htmlFor={`subject-${draft.id}`} className="w-[62px] shrink-0 text-[13px] text-ink-3">
                Subject
              </label>
              <input
                id={`subject-${draft.id}`}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="min-w-0 flex-1 h-9 bg-transparent font-medium outline-none placeholder:text-ink-3"
              />
            </div>
          )}
          {isLinkedIn && connectionNote ? (
            // a connection note: the note and the follow-up for when they accept, as in the connect composer
            <AfterAcceptSteps
              draft={draft}
              person={person ?? undefined}
              first={first}
              body={body}
              setBody={setBody}
              bodyId={bodyId}
              sendsNow={
                direct || (accountLinkedIn && !linkedInBlock)
                  ? true
                  : direct === undefined
                    ? undefined
                    : false
              }
              outOfNotes={noteGreyed}
              refusedNote={trouble === 'note_limit'}
              noteAria="Message body"
              edge={false}
              noteAside={card ? (cardCount ?? <span />) : undefined}
            />
          ) : (
            <textarea
              id={bodyId}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              // in the card the box is as tall as the message, from three lines: no empty block under a short one
              rows={card ? 3 : 6}
              className={cx(
                'block w-full resize-none overflow-hidden bg-transparent text-[14.5px] leading-[1.7] outline-none',
                card ? 'pt-1.5 pb-3' : 'py-3.5',
              )}
              aria-label="Message body"
            />
          )}
          <ResearchChip personId={draft.personId} body={body} setBody={setBody} fallback={ownLine} />
          <ForwardNote draft={draft} introducer={first} />
          {user && (
            <DraftFiles
              draft={draft}
              userId={user.id}
              direct={!!direct}
              mentionsFile={mentionsFile}
              confirmed={attached}
              onConfirm={setAttached}
              part="list"
              className="pb-2"
            />
          )}
        </div>
        {waitChoice}
      </div>
      {/* on a phone the row stays at the foot of the screen while a long draft is read, so Send is never below the
          fold (CA-23); it settles back into place when the draft ends */}
      <div
        className={cx(
          'flex items-center gap-3 text-[12px] text-ink-3 flex-wrap max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:bg-canvas max-sm:py-2',
          card ? 'border-t border-line-2 px-4 py-2.5 sm:px-5 rounded-b-[var(--radius-card)]' : 'mt-3',
        )}
        data-testid="draft-actions"
      >
        {/* Send first, as in Gmail, with the paperclip beside it */}
        <span className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1">
            {primaryButton}
            {scheduleButton}
          </span>
          {secondButton}
          {moreMenu}
        </span>
        {requestsNote && (
          <span className="basis-full" data-testid="draft-requests-note">
            {first} does not follow you on Instagram. It lands in their message requests.
          </span>
        )}
        {user && (
          <DraftFiles
            draft={draft}
            userId={user.id}
            direct={!!direct}
            mentionsFile={mentionsFile}
            confirmed={attached}
            onConfirm={setAttached}
            part="actions"
          />
        )}
        {isLinkedIn && connectionNote && !card && (
          <span
            className={cx(
              'tabular',
              connectionNote && body.length > LINKEDIN_NOTE_MAX
                ? 'text-bad'
                : connectionNote && body.length > LINKEDIN_NOTE_TARGET && 'text-warn',
            )}
            data-testid="draft-char-count"
          >
            {connectionNote
              ? body.length > LINKEDIN_NOTE_MAX
                ? `${body.length} / ${LINKEDIN_NOTE_MAX} characters. Too long for LinkedIn, trim it`
                : body.length > LINKEDIN_NOTE_TARGET
                  ? `${body.length} / ${LINKEDIN_NOTE_TARGET} characters. A free account cuts the rest, so trim it unless you have Premium`
                  : `${body.length} / ${LINKEDIN_NOTE_TARGET} characters`
              : null}
          </span>
        )}
        {isLinkedIn && pickBlank}
        {edited && card && (
          <IconButton
            icon={RotateCcw}
            size={15}
            label="Reset to suggested"
            className="ml-auto"
            onClick={() => {
              const mine = body;
              setBody(suggested);
              toast.push({
                text: 'Back to the suggested text.',
                about: `draft-text:${draft.id}`,
                action: { label: 'Undo', onClick: () => setBody(mine) },
                ttl: 8000,
              });
            }}
          />
        )}
        {edited && !card && (
          <button
            className="underline underline-offset-2"
            onClick={() => {
              const mine = body;
              setBody(suggested);
              toast.push({
                text: 'Back to the suggested text.',
                about: `draft-text:${draft.id}`,
                action: { label: 'Undo', onClick: () => setBody(mine) },
                ttl: 8000,
              });
            }}
          >
            Reset to suggested
          </button>
        )}
        {(!thread || (onCancel && !card) || extraActions) && (
          <span className="ml-auto flex items-center gap-2">
            {/* the card's own quiet actions (Dismiss) sit beside Close, never on a row of their own */}
            {extraActions}
            {onCancel && !card && (
              <Button variant="ghost" size="sm" onClick={cancel} data-testid="draft-cancel">
                Close
              </Button>
            )}
          </span>
        )}
      </div>
      <div className={cx(card && 'px-4 pb-3 empty:hidden sm:px-5')}>
        {offline && (
          <p className="mt-1.5 text-[12.5px] text-ink-2" role="status" data-testid="draft-offline">
            {OFFLINE_SEND}
          </p>
        )}
        {requestLine && !waitChoice && (
          <p className="mt-1.5 text-[12.5px] text-ink-2" role="status" data-testid="draft-request-line">
            {requestLine}
          </p>
        )}
        {linkedInNotice && (
          <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="draft-linkedin-blocked">
            {linkedInNotice}
          </p>
        )}
        {canEnableSend && (
          // without send permission the button opens the mail app; one click lets Orbit send it itself
          <p
            className="mt-1.5 text-[12px] text-ink-3 flex flex-wrap items-center gap-x-1.5"
            data-testid="draft-enable-send"
          >
            <span>Send it from Orbit instead of your mail app?</span>
            <button
              type="button"
              className="text-accent font-medium hover:underline disabled:opacity-50"
              disabled={enabling}
              onClick={async () => {
                if (!user) return;
                setEnabling(true);
                const r = await enableGmailSend(user);
                setEnabling(false);
                if (r.ok)
                  toast.push({
                    text: 'Orbit can send email for you now. Each one still waits a few seconds so you can undo.',
                    tone: 'good',
                  });
                else setError(r.message);
              }}
              data-testid="draft-enable-send-button"
            >
              {enabling ? 'Waiting for Google…' : 'Connect Gmail'}
            </button>
          </p>
        )}
        {otherAsk && (
          <p className="mt-1.5 text-[12px] text-warn" data-testid="draft-other-ask">
            You {otherAsk.status === 'sent' ? 'just sent' : 'also have'} {first} a{' '}
            {MESSAGE_KIND_LABELS[otherAsk.kind].toLowerCase()}
            {otherAsk.status === 'sent' ? '' : ' waiting'}. Two favours at once is a lot to ask: send one, and
            the other a few days after they answer.
          </p>
        )}
        {blocked &&
          needs.length > 0 &&
          !notAllowed &&
          !issues.some((i) => i.blocking || i.code === 'placeholder') && (
            <p className="mt-1.5 text-[12px] text-warn" data-testid="draft-blocked-hint">
              Add the missing line above, or replace the text in brackets, to send this.
            </p>
          )}
        {((shownError && !blockSaid) ||
          notAllowed ||
          issues.some((i) => i.blocking || (blocked && i.code === 'placeholder'))) && (
          <ul className="mt-2 space-y-1 text-[12.5px]" data-testid="draft-issues">
            {shownError && !blockSaid && <li className="text-bad">Not sent: {shownError}</li>}
            {notAllowed && notAllowed !== shownError && (
              <li className="text-bad">Can't send this yet: {notAllowed}</li>
            )}
            {issues
              .filter((i) => i.blocking || (blocked && i.code === 'placeholder'))
              .map((i) => (
                // a placeholder holds the button back while the line is missing, so it reads as a fix, not a suggestion
                <li
                  key={`${i.code}:${i.text}`}
                  className={i.blocking || (blocked && i.code === 'placeholder') ? 'text-bad' : 'text-warn'}
                >
                  {i.blocking || (blocked && i.code === 'placeholder')
                    ? 'Fix before sending: '
                    : 'Worth a look: '}
                  {i.text}
                </li>
              ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * The head of the editor as a card (a person's page): their photo, "To" and their name (a click shows the address to
 * copy), a quiet chip for the channel, what the page adds beside it, the conversation so far on hover, and the close
 * mark. One row, so the message starts right under it.
 */
function CardHead({
  draft,
  person,
  personName,
  userId,
  aside,
  onClose,
}: {
  draft: OutboundMessage;
  person?: Person;
  personName?: string;
  userId?: string;
  aside?: ReactNode;
  onClose: () => void;
}) {
  const isLinkedIn = draft.channel === 'linkedin';
  const name = person?.displayName ?? personName ?? draft.toEmail ?? 'them';
  const first = person?.firstName || name.split(/\s+/)[0] || 'them';
  const email = isLinkedIn ? undefined : (draft.toEmail ?? mailAddress(person));
  const toNote = isLinkedIn ? undefined : addressNote(person, draft.toEmail);
  const channel = CHANNEL_LABELS[draft.channel];
  return (
    <div
      className="flex items-center gap-2.5 border-b border-line-2 py-2.5 pl-4 pr-2.5 sm:pl-5 sm:pr-3"
      data-testid="draft-head"
    >
      <Avatar name={name} src={person?.photoUrl} id={person?.id} size={28} />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="flex min-w-0 items-center text-[14.5px]">
          <span className="mr-2 shrink-0 text-ink-3">To</span>
          <span className="min-w-0 font-medium" data-testid="draft-to">
            <RecipientCard
              name={name}
              email={email}
              photo={person?.photoUrl}
              personId={person?.id}
              linkedinUrl={person?.linkedinUrl}
              note={toNote}
            />
          </span>
        </span>
        {channel && (
          <span
            className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-canvas-2 px-2 text-[11.5px] font-medium text-ink-3"
            data-testid="draft-head-channel"
          >
            <ChannelMark channel={draft.channel} size={12} />
            <span className="max-sm:hidden" aria-hidden>
              {channel}
            </span>
          </span>
        )}
        {toNote && (
          <span className="min-w-0 truncate text-[12px] text-ink-3 max-sm:hidden" data-testid="draft-to-note">
            {toNote}
          </span>
        )}
      </div>
      {aside}
      {userId && <HistoryPeek userId={userId} personId={draft.personId} firstName={first} />}
      <IconButton icon={X} label="Close" onClick={onClose} data-testid="draft-cancel" />
    </div>
  );
}

/**
 * Why the last send of this draft did not go, as kept on it. A LinkedIn send the server stopped is kept as the
 * server's code (`unipile_422`): it is said in words, and one that only said LinkedIn was not connected is left out
 * once LinkedIn is (the reason on screen then comes from the link itself, with its fix).
 */
function keptSendError(draft: OutboundMessage, linkedInSends: boolean): string | undefined {
  const kept = keptSendErrorCode(draft);
  if (!kept || draft.channel !== 'linkedin' || !/^[a-z][a-z0-9_]*$/.test(kept)) return kept;
  if (kept === NOT_CONNECTED_CODE) return linkedInSends ? undefined : LINKEDIN_BLOCKS.not_connected.text;
  return linkedinSendError(kept);
}

/** The error kept on the draft from its last send; a message kept for after a request carries a mark, not an error. */
function keptSendErrorCode(draft: OutboundMessage): string | undefined {
  if (draft.error === DRAFT_AFTER_ACCEPT || draft.error === DRAFT_ACCEPTED) return undefined;
  return draft.status === 'failed' || draft.error ? draft.error : undefined;
}

/**
 * Where this message goes, in one quiet line above it: "Email to lena@ramp.com", "LinkedIn message to Lena Novak".
 * An email names the address (the name when there is none yet); the rest name the person, and a connection note says so.
 */
export function whereLine(
  draft: Pick<OutboundMessage, 'channel' | 'toEmail'>,
  person: Pick<Person, 'displayName' | 'firstName' | 'primaryEmail' | 'primaryEmailAsWritten'> | undefined,
  opts: { connectionNote?: boolean } = {},
): string {
  const name = person?.displayName || person?.firstName || 'them';
  switch (draft.channel) {
    case 'gmail': {
      const address = draft.toEmail ?? mailAddress(person);
      return address ? `Email to ${address}` : `Email to ${name}, no address yet`;
    }
    case 'linkedin':
      return `${opts.connectionNote ? 'LinkedIn connection note' : 'LinkedIn message'} to ${name}`;
    case 'imessage':
      return `Text to ${name}`;
    case 'instagram':
      return `Instagram message to ${name}`;
    case 'x':
      return `X message to ${name}`;
    default:
      return `Message to ${name}`;
  }
}

/** Where a message waiting for "I sent it" went: "opened in LinkedIn", "opened in your mail app", "copied for Gmail". */
export function handoffWhere(o: Pick<OutboundMessage, 'channel' | 'handoffVia'>): string {
  if (o.handoffVia === 'copy') return 'copied to paste into Gmail';
  if (o.channel === 'imessage' || o.handoffVia === 'sms') return 'opened in Messages';
  if (o.channel === 'instagram' || o.handoffVia === 'instagram_dm') return 'opened in Instagram';
  if (o.channel === 'x' || o.handoffVia === 'x_dm') return 'opened in X';
  return o.channel === 'linkedin' ? 'opened in LinkedIn' : 'opened in your mail app';
}

/** "9 days ago", "just now", "on Nov 2": when something happened, ready to follow a verb. */
function since(iso: string | undefined): string {
  const words = relDate(iso);
  return /^[A-Z]/.test(words) ? `on ${words}` : words;
}

/**
 * The one quiet line under a message that waits for "I sent it": where it went and when, and what is left to do. A
 * connection note says how to add it, since LinkedIn hides that step; the rest only ask to mark it sent once it is.
 */
export function handoffLine(
  draft: Pick<OutboundMessage, 'channel' | 'handoffVia' | 'externalThreadId' | 'approvedAt' | 'createdAt'>,
  o: { name: string; email?: string; connect?: boolean; coarse?: boolean },
): string {
  const ago = since(draft.approvedAt ?? draft.createdAt);
  if (draft.handoffVia === 'copy')
    return draft.externalThreadId
      ? `Copied ${ago}. Reply in your Gmail thread with ${o.name}, then mark it sent.`
      : `Copied ${ago}. Paste it into a new email to ${o.email ?? o.name}, then mark it sent.`;
  if (o.connect)
    return `Opened ${o.name}'s LinkedIn profile ${ago}. ${o.coarse ? 'Tap' : 'Click'} Connect, add a note and paste it, then mark it sent.`;
  const where =
    draft.channel === 'imessage' || draft.handoffVia === 'sms'
      ? 'in Messages'
      : draft.channel === 'instagram' || draft.handoffVia === 'instagram_dm'
        ? 'in Instagram'
        : draft.channel === 'x' || draft.handoffVia === 'x_dm'
          ? 'in X'
          : draft.channel === 'linkedin'
            ? 'on LinkedIn'
            : 'in your mail app';
  return `Opened ${where} ${ago}. Mark it sent once it is.`;
}

/**
 * A message that left the editor: queued behind the undo window, handed off, sending or sent.
 *
 * Handed off (opened in LinkedIn or the mail app, or copied), it leads with one action: Send, when Orbit can send it
 * itself after all, else I sent it. I sent it is the only other button; opening it again and taking it back to edit
 * wait under More, and Copy is a small mark on the message itself. One quiet line says where it went, and none when
 * Send is the way.
 */
export function OutboxStatus({
  draft,
  onClose,
  compact,
}: {
  draft: OutboundMessage;
  onClose?: () => void;
  /** the chat's card: two lines of the message instead of three, and tighter spacing */
  compact?: boolean;
}) {
  const { user } = useSession();
  const toast = useToast();
  const person = useLiveQuery(() => db.people.get(draft.personId), [draft.personId]);
  // resolved ahead of the click, so "Open again" opens inside the click and is not treated as a popup
  const link = useLiveQuery(
    async () => (user && draft.status === 'handed_off' ? handoffLink(user, draft.id) : undefined),
    [user?.id, draft.id, draft.status, draft.bodyFinal],
  );
  // Orbit can still send it itself (Gmail with send permission, LinkedIn connected), so opening it elsewhere is not
  // final; looked at again when the server's word on the LinkedIn link changes (a reconnect in Settings)
  const linkStatus = linkedinStatus(useSyncStatus())?.status;
  const sendable = useLiveQuery(
    async () => (user && draft.status === 'handed_off' ? canSendFromOrbit(user, draft) : false),
    [user?.id, draft.id, draft.status, linkStatus],
  );
  const [now, setNow] = useState(() => Date.now());
  const [working, setWorking] = useState(false);
  useEffect(() => {
    if (draft.status !== 'queued') return;
    // a countdown on screen: nothing to redraw while the tab is hidden
    const t = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, [draft.status]);
  if (!user) return null;
  const name = person?.firstName ?? 'them';
  const act = async (fn: () => Promise<unknown>) => {
    setWorking(true);
    try {
      await fn();
    } finally {
      setWorking(false);
    }
  };
  const text = draft.bodyFinal ?? draft.bodyDraft;
  const handedOff = draft.status === 'handed_off';
  let line: string | undefined;
  let actions: ReactNode = null;
  // a send waiting for a time: "Scheduled for Tue, Dec 9, 9:00 am" with Change and Cancel, not a countdown
  if (isScheduled(draft)) return <DraftScheduledLine draft={draft} className={compact ? 'mt-0.5' : 'my-1'} />;
  if (draft.status === 'queued') {
    const secs = Math.max(0, Math.ceil((new Date(draft.sendAt ?? now).getTime() - now) / 1000));
    line = sendingLine(name, secs);
    actions = (
      <Button
        size="sm"
        disabled={working}
        onClick={() =>
          act(async () => {
            const undone = await undoQueued(user, draft.id);
            toast.push({ text: undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.' });
          })
        }
      >
        Undo
      </Button>
    );
  } else if (draft.status === 'sending') {
    line = `Sending to ${name}.`;
  } else if (handedOff) {
    // on a phone the words say tap, not click
    const coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
    // nothing to say when Send is the way: the button says it
    line = sendable
      ? undefined
      : handoffLine(draft, {
          name,
          email: mailAddress(person),
          connect: link?.via === 'linkedin_connect',
          coarse,
        });
    const more: RowMenuItem[] = [];
    if (link)
      more.push({
        label:
          link.via === 'mailto' ? 'Open mail app' : link.via === 'sms' ? 'Open Messages' : 'Open LinkedIn',
        testId: 'handoff-open',
        disabled: working,
        onSelect: () => {
          // LinkedIn needs the words pasted, so opening it copies them again too
          if (draft.channel === 'linkedin') void copyText(text);
          if (!openHandoff(link.url))
            toast.push({
              text: 'Your browser blocked the new tab. Allow pop-ups for Orbit and try again.',
            });
        },
      });
    more.push({
      label: 'Edit',
      title: 'Not sent yet: make it a draft again',
      testId: 'handoff-edit',
      disabled: working,
      onSelect: () => void act(() => revertHandoff(user, draft.id)),
    });
    actions = (
      <>
        {sendable && (
          <Button
            size="sm"
            variant="primary"
            disabled={working}
            title={`Send it to ${name} from Orbit`}
            onClick={() =>
              act(async () => {
                const r = await sendHandedOffFromOrbit(user, draft.id);
                toast.push(
                  r.ok
                    ? {
                        text:
                          r.status === 'queued' ? `Sending to ${name} in a few seconds.` : `Sent to ${name}.`,
                        tone: 'good',
                      }
                    : { text: r.error, tone: 'bad' },
                );
              })
            }
            data-testid="handoff-send"
          >
            Send
          </Button>
        )}
        <Button
          size="sm"
          variant={sendable ? 'secondary' : 'primary'}
          disabled={working}
          // the name stays in what a screen reader hears, so two of these on one page are told apart
          aria-label={`I sent it to ${name}`}
          title="It went out: mark it sent"
          onClick={() =>
            act(async () => {
              // a tap before the message really went out can be taken back: everything it changed is put back
              const before = await snapshotPerson(user.id, draft.personId);
              const r = await confirmHandoff(user, draft.id);
              toast.push(
                r.ok
                  ? {
                      text: r.scheduledAt
                        ? `Logged as sent. Your chat with ${name} is booked for ${new Date(r.scheduledAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}, under Coming up in Drafts.`
                        : `Logged as sent to ${name}.`,
                      tone: 'good',
                      ttl: 8000,
                      action: {
                        label: 'Undo',
                        onClick: async () => {
                          await restorePerson(user.id, before);
                          toast.push({
                            text: `Not sent after all. The message to ${name} is waiting again.`,
                          });
                        },
                      },
                    }
                  : { text: r.error, tone: 'bad' },
              );
            })
          }
          data-testid="handoff-sent"
        >
          I sent it
        </Button>
        <RowMenu items={more} label={`More for the message to ${name}`} testId="handoff-more" />
      </>
    );
  } else {
    line = `Sent to ${name} ${relDate(draft.sentAt)}.`;
    actions = onClose ? (
      <Button size="sm" variant="ghost" onClick={onClose}>
        Close
      </Button>
    ) : null;
  }
  return (
    <div
      className={cx('rounded-lg border border-line bg-canvas-2', compact ? 'px-3 py-2' : 'p-3')}
      data-testid={`outbox-${draft.status}`}
    >
      <div className="flex items-start gap-2">
        <p
          className={cx(
            'min-w-0 flex-1 text-ink-2 whitespace-pre-line',
            compact ? 'text-[12.5px] line-clamp-2' : 'text-[13px] line-clamp-3',
          )}
        >
          {previewText(text, compact ? 140 : 240)}
        </p>
        {handedOff && (
          // the words to paste, one click away, on the words themselves
          <button
            type="button"
            className="-mr-1 -mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-ink-3 transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
            aria-label="Copy the message"
            title="Copy the message"
            onClick={async () =>
              toast.push({
                text: (await copyText(text))
                  ? draft.channel === 'gmail'
                    ? `Copied the message. Paste it into the email to ${mailAddress(person) ?? name}.`
                    : 'Copied.'
                  : 'Select the text and copy it.',
              })
            }
            data-testid="handoff-copy"
          >
            <Copy size={14} aria-hidden />
          </button>
        )}
      </div>
      {handedOff &&
        draft.channel === 'gmail' &&
        draft.subject &&
        !(draft.handoffVia === 'copy' && draft.externalThreadId) && (
          <div
            className="mt-1.5 flex items-center gap-2 text-[12.5px] text-ink-3"
            data-testid="handoff-subject"
          >
            <span className="min-w-0 truncate">Subject: {draft.subject}</span>
            <button
              type="button"
              className="shrink-0 underline underline-offset-2 hover:text-ink"
              onClick={async () =>
                toast.push({
                  text: (await copyText(draft.subject ?? ''))
                    ? 'Copied the subject.'
                    : 'Select the subject and copy it.',
                })
              }
            >
              Copy subject
            </button>
          </div>
        )}
      {handedOff ? (
        <>
          {line && (
            <p
              className={cx('text-ink-3', compact ? 'mt-1.5 text-[12px]' : 'mt-2 text-[12.5px]')}
              aria-live="polite"
              data-testid="handoff-line"
            >
              {line}
            </p>
          )}
          <div className={cx('flex items-center flex-wrap gap-2', compact ? 'mt-1.5' : 'mt-2.5')}>
            {actions}
          </div>
        </>
      ) : (
        <div
          className={cx(
            'flex items-center flex-wrap',
            compact ? 'mt-1.5 gap-1.5 text-[12.5px]' : 'mt-2 gap-2 text-[13px]',
          )}
        >
          <span className="font-medium mr-auto" aria-live="polite">
            {line}
          </span>
          {actions}
        </div>
      )}
      {draft.kind === 'intro_request' && draft.channel === 'linkedin' && (
        <NoteToSend ask={draft} name={name} />
      )}
    </div>
  );
}

/**
 * A LinkedIn intro ask went alone: the note to forward waits as a second message, sent with its own tap (every
 * LinkedIn send is a tap, plan 16 §8.3).
 */
function NoteToSend({ ask, name }: { ask: OutboundMessage; name: string }) {
  const { user } = useSession();
  const toast = useToast();
  const note = useLiveQuery(() => pendingNoteFor(ask), [ask.id, ask.status]);
  const [working, setWorking] = useState(false);
  if (!user || !note || ask.status === 'queued') return null;
  return (
    <div
      className="mt-2 pt-2 border-t border-line flex items-center gap-2 flex-wrap text-[13px]"
      data-testid="note-to-send"
    >
      <span className="mr-auto text-ink-2">The note {name} can forward is ready as a second message.</span>
      <Button
        size="sm"
        variant="primary"
        disabled={working}
        onClick={async () => {
          setWorking(true);
          try {
            const err = await runApproval(user, note, note.bodyDraft, undefined, toast, name);
            if (err) toast.push({ text: err, tone: 'bad' });
          } finally {
            setWorking(false);
          }
        }}
        data-testid="note-to-send-button"
      >
        Send the note to {name}
      </Button>
    </div>
  );
}

/**
 * The draft's line from research (docs/plan/20 §6): when the message opens with the top opener of the brief the
 * student ran on them, a chip says so, "from research [1]", linking to its source. Swap puts in the next opener the
 * support check backed fully, and after the last, the student's own line.
 */
function ResearchChip({
  personId,
  body,
  setBody,
  fallback,
}: {
  personId: string;
  body: string;
  setBody: (b: string) => void;
  /** the opening line without research: from their headline or company, else the plain one */
  fallback: string;
}) {
  const openers = useLiveQuery(() => researchOpeners(personId), [personId]) ?? [];
  const lines = openers.map((o) => researchLine(o.text) ?? o.text);
  const i = lines.findIndex((l) => body.includes(l));
  if (i < 0) return null;
  const o = openers[i]!;
  const next = i + 1 < openers.length ? lines[i + 1]! : undefined;
  // after the last opener, the line Orbit can stand behind without research (never a blank to fill)
  const swap = () => setBody(body.replace(lines[i]!, next ?? fallback));
  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-ink-3"
      data-testid="draft-research-chip"
    >
      {o.url ? (
        <a
          href={o.url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center h-6 px-2 rounded-full border border-line hover:text-ink"
          title="The opening line comes from the research brief; this is its source"
        >
          from research [{o.ref}]
        </a>
      ) : (
        <span className="inline-flex items-center h-6 px-2 rounded-full border border-line">
          from research [{o.ref}]
        </span>
      )}
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink"
        onClick={swap}
        data-testid="draft-research-swap"
      >
        {next ? 'Swap' : 'Write my own'}
      </button>
    </div>
  );
}

/** The label over a connection note: it goes from Orbit on Send, or the student sends it on LinkedIn (CA-21). */
export function noteGoes(sendsNow: boolean | undefined): string {
  if (sendsNow === undefined) return '';
  return sendsNow ? 'Sends now' : 'You send it on LinkedIn';
}

/**
 * A connection note and the follow-up after it (the chat's LinkedIn card): step 1 is the note, sent now; step 2 is the
 * ask, kept until they accept (engine/afterAccept.ts). When Orbit sends the note, the same Send approves step 2's words
 * to go on their own about 5 minutes after they accept (core linkedin/afterAccept.ts); when the student sends the note
 * on LinkedIn themselves, step 2 is drafted for a tap once they accept.
 */
function AfterAcceptSteps({
  draft,
  person,
  first,
  body,
  setBody,
  bodyId,
  sendsNow,
  outOfNotes,
  refusedNote,
  noteAria,
  edge = true,
  noteAside,
}: {
  draft: OutboundMessage;
  person?: Person;
  first: string;
  body: string;
  setBody: (v: string) => void;
  bodyId: string;
  /** Send goes from Orbit (true), or copies the note and opens LinkedIn for the student to send it (false) */
  sendsNow?: boolean;
  /** the notes are used up: the note box is greyed with one line, as in the connect composer */
  outOfNotes?: boolean;
  /** LinkedIn refused these words as a note: with no follow-up kept yet, they are kept to go once they accept */
  refusedNote?: boolean;
  /** the note box's name for a screen reader (the full editor keeps "Message body", as for any message) */
  noteAria?: string;
  /** hairlines above and below (a chat card); the full editor's sheet has its own */
  edge?: boolean;
  /** beside the note's label in place of how it goes (the page's card puts the count there, near the limit) */
  noteAside?: ReactNode;
}) {
  // null while it is read, false when none is kept yet
  const kept = useLiveQuery(
    async () => (await followUpFor(draft.personId)) ?? (false as const),
    [draft.personId],
    null,
  );
  const [follow, setFollow] = useState<string>();
  const shown =
    follow ??
    (kept
      ? kept.text
      : refusedNote && body.trim()
        ? body
        : defaultFollowUp(first, person?.currentOrganizationRaw, {
            // with the notes used up the request goes blank, so the follow-up is the whole first message
            note: outOfNotes ? '' : body,
            ...followUpFacts(person),
          }));
  // the follow-up is kept from the start, so a note sent without touching step 2 still gets it. Only once the person
  // is read: the default greets them by name, and the press that sends the note approves these exact words
  const named = !!person;
  // once per card: a send that takes the kept words away (the request with no note keeps them on the draft) does not
  // bring a second copy back
  const keptOnce = useRef(false);
  useEffect(() => {
    if (kept === false && named && !keptOnce.current) {
      keptOnce.current = true;
      void saveFollowUp(draft.personId, shown, draft.id);
    }
    if (kept) keptOnce.current = true;
  }, [kept === false, !!kept, named, draft.id]);
  // the follow-up reads whole as well, like the note above it
  useFitHeight(`${bodyId}-follow`, [shown]);
  return (
    <div className={cx(edge && 'border-y border-line-2 -mx-1 px-1')} data-testid="draft-after-accept">
      <ConnectFields
        first={first}
        note={body}
        onNote={setBody}
        followUp={shown}
        onFollowUp={(v) => {
          // kept as it is typed: the press that sends the note approves these exact words
          setFollow(v);
          void saveFollowUp(draft.personId, v, draft.id);
        }}
        onFollowBlur={() => void saveFollowUp(draft.personId, shown, draft.id)}
        outOfNotes={outOfNotes}
        idBase={bodyId}
        noteId={bodyId}
        followId={`${bodyId}-follow`}
        noteLabel="Connection note"
        noteAria={noteAria}
        flat
        noteTestId="draft-note"
        followTestId="draft-follow-up"
        noteAside={
          noteAside ?? (
            <span className="text-[12px] text-ink-3" data-testid="draft-note-goes">
              {noteGoes(sendsNow)}
            </span>
          )
        }
      />
    </div>
  );
}
