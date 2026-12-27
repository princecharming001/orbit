import type { OutboundStatus, Person, Suggestion } from '@orbit/core';
import { dateText, draftWarmUpComment, STAGE_LABELS, warmUpProgress, warmUpSendStep } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronUp, Copy, ExternalLink, UserRound } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { feedback } from '../db/repo';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import {
  ensureDrafts,
  isMessageSuggestion,
  markWarmUpAction,
  needsWarmUp,
  regenerateDraft,
  startWarmUpOrOutreach,
} from '../engine/brief';
import { quotedMessageFor, wroteWhen } from '../engine/conversation';
import { markPrepOpened } from '../engine/drafts';
import { markActionItemDone } from '../engine/facts';
import { answerHeldMeeting } from '../engine/fathom';
import { answerIntroductionQuestion } from '../engine/introductions';
import { talkedOnLinkedIn } from '../engine/linkedinReach';
import { stageNoLabel } from '../engine/morning';
import { decideMerge, mergeEvidence, mergeNames } from '../engine/people';
import { whyForRecommendation } from '../engine/personPoints';
import { undoStageMove } from '../engine/pipeline';
import { currentResumeFacets, sharesOrgNow } from '../engine/resume';
import { dismissSuggestion, restoreSuggestion, snoozeDismissed } from '../engine/send';
import { decideProposedStage } from '../engine/stages';
import { RETIRED_CARD_KINDS, SUGGESTION_KIND_LABELS } from '../engine/today';
import { orbitRunsWarmUp } from '../engine/warmupAuto';
import { DISCARD_REASONS, learnFromChange } from '../engine/writingTo';
import { useSession } from '../state/session';
import { Avatar, Button, cx, useToast, useWorking } from '../ui';
import { runApproval } from './approve';
import { CompanyLogo, PersonCompanyLogo } from './CompanyLogo';
import { DraftEditor, OutboxStatus } from './DraftEditor';
import { PickFace, StarMark } from './DraftPicks';
import { WhyThem } from './discover/parts';
import { MergePair } from './MergePair';
import { useOpenPrep } from './people/PrepHost';
import { BookCallCard, ClosedCard } from './ReplyAsks';
import { useStartWarmUp } from './StartWarmUp';
import type { RowPick } from './useDraftPicks';
import { useAutoWarmUp } from './WarmUpCard';

/** Kept here for older imports; the labels live in the engine so the chat and the cards share them. */
export const KIND_LABEL = SUGGESTION_KIND_LABELS;

export { mergeEvidence };

export function SuggestionCard({
  s,
  highlight,
  pick,
  defaultOpen,
  beside,
  bare,
  onCloseDraft,
}: {
  s: Suggestion;
  /**
   * The card is all its panel holds, so there is nothing to fold the draft back into: the draft's Close closes the
   * panel instead (edits are kept, as always), and the fold arrow is left out.
   */
  onCloseDraft?: () => void;
  /** inside a panel that already frames it: no border and no padding of its own */
  bare?: boolean;
  /** open the draft at once (Drafts' reading pane, where the card is the thing being looked at) */
  defaultOpen?: boolean;
  /** open beside a list the keys move through: the cursor stays with the list until the draft is opened by hand */
  beside?: boolean;
  /** on the person's own page; the card names them all the same, since it is read on its own like every card */
  onPersonPage?: boolean;
  /** every card is flat now; callers that ask for the compact look get the same card */
  compact?: boolean;
  /** Drafts' stacked list: the card can be picked with others, and starred */
  pick?: RowPick;
  /** scroll to this card and outline it (Drafts opened from a link that points at it) */
  highlight?: boolean;
}) {
  const { user, settings } = useSession();
  const nav = useNavigate();
  const openPrep = useOpenPrep();
  const toast = useToast();
  const [open, setOpen] = useState(!!defaultOpen);
  const wasClosed = useRef(false);
  useEffect(() => {
    if (!open) wasClosed.current = true;
  }, [open]);
  const [busy, setBusy] = useState(false);
  const oneClick = useStartWarmUp();
  // only a warm-up step card asks whether Orbit could run the rest (one small read, not one per card on the page)
  const canAutoWarmUp = useAutoWarmUp(s.kind === 'warm_up_engage' ? (user ?? undefined) : undefined);
  const working = useWorking();
  const [mergeAsk, setMergeAsk] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight]);
  const [postClaim, setPostClaim] = useState('');
  const [ownExperience, setOwnExperience] = useState('');
  // null: looked and it is not there; undefined: still loading (the card waits rather than drawing half of itself)
  const personRow = useLiveQuery(
    async () => (s.personId ? ((await db.people.get(s.personId)) ?? null) : null),
    [s.personId],
  );
  const draftRow = useLiveQuery(
    async () => (s.outboundMessageId ? ((await db.outbound.get(s.outboundMessageId)) ?? null) : null),
    [s.outboundMessageId],
  );
  const person = personRow ?? undefined;
  const draft = draftRow ?? undefined;
  // the card open in Drafts' reading pane writes its own draft at once, so it is never stuck behind the others (the
  // Drafts page drafts the rest; cards elsewhere keep their Draft button)
  const autoDraft =
    !!defaultOpen &&
    s.status === 'pending' &&
    !s.outboundMessageId &&
    s.kind !== 'new_outreach' &&
    isMessageSuggestion(s.kind);
  const [drafting, setDrafting] = useState(() => autoDraft);
  useEffect(() => {
    if (!autoDraft || !user) {
      setDrafting(false);
      return;
    }
    let live = true;
    setDrafting(true);
    ensureDrafts(user, [s.id])
      .catch(() => undefined)
      .finally(() => live && setDrafting(false));
    return () => {
      live = false;
    };
  }, [autoDraft, user, s.id]);
  const chat = useLiveQuery(() => (s.chatId ? db.chats.get(s.chatId) : undefined), [s.chatId]);
  const sharedOrgNow =
    useLiveQuery(
      async () =>
        s.kind === 'new_outreach' && person && user
          ? sharesOrgNow(person, await currentResumeFacets(user.id))
          : false,
      [s.kind, person?.currentOrganizationRaw, user?.id],
    ) ?? false;
  // a first message: why this person, as their Discover card says it (the same sentence and reasons)
  const recId = s.kind === 'new_outreach' ? (s.payload.recommendationId as string | undefined) : undefined;
  const talked = useLiveQuery(
    async () => (s.kind === 'new_outreach' && person ? talkedOnLinkedIn(person) : false),
    [s.kind, person?.id, person?.linkedinConnectedOn],
  );
  const everyone = usePeople(recId ? user?.id : undefined);
  const why = useLiveQuery(
    async () =>
      recId && person && user && everyone
        ? whyForRecommendation(user, person, recId, new Date(), everyone.byId)
        : undefined,
    [recId, person?.id, user?.id, everyone],
  );
  const other = useOther(s.payload.otherPersonId as string | undefined);
  const introducer = useOther(s.payload.introducerId as string | undefined);
  // the message the card is about: the reply it answers, or what made Orbit think the stage changed (plan 25)
  const evidence = useLiveQuery(
    () => quotedMessageFor(s),
    [s.kind, s.payload.stageEventId, s.payload.messageId, s.payload.inReplyTo],
  );
  const warmAction = chat?.warmUp?.actions.find((a) => a.id === (s.payload.actionId as string));
  const comment = useMemo(
    () =>
      warmAction?.kind === 'comment_post' && postClaim.trim().length >= 8
        ? draftWarmUpComment(postClaim, {
            seed: `${s.id}:${postClaim.length}`,
            ownExperience: ownExperience || undefined,
          })
        : undefined,
    [warmAction?.kind, postClaim, ownExperience, s.id],
  );
  if (!user) return null;
  const meta = KIND_LABEL[s.kind];
  const approve = async (body: string, subject?: string) => {
    if (!draft) return;
    setBusy(true);
    try {
      // a blocked or failed send leaves the card and its draft in place, with the reason shown in the editor
      return await runApproval(user, draft, body, subject, toast, person?.firstName);
    } finally {
      setBusy(false);
    }
  };
  const inFlight = !!draft && ['queued', 'sending', 'handed_off'].includes(draft.status);
  const first = person?.firstName ?? 'them';
  // Dismiss is one click: the card goes at once, with Undo, and "Say why" is there for whoever wants to tell Orbit
  // (audit PL-18). Why a card was put away still decides what happens next, and the toast says which (audit PP-06).
  const dismissAbout = `dismiss:${s.id}`;
  const remove = async () => {
    const draftWas: OutboundStatus | undefined = draft?.status;
    await dismissSuggestion(user.id, s, 'removed');
    toast.push({
      text: 'Removed.',
      about: dismissAbout,
      action: { label: 'Undo', onClick: () => void restoreSuggestion(s, draftWas) },
      also: { label: 'Say why', onClick: () => askWhy(draftWas) },
      ttl: 8000,
    });
  };
  const askWhy = (draftWas?: OutboundStatus) =>
    toast.push({
      text: 'Why was it not right?',
      about: dismissAbout,
      action: { label: 'Not now', onClick: () => void because('not_now', draftWas) },
      also: { label: 'Already did this', onClick: () => void because('already_did', draftWas) },
      more: [
        { label: 'Wrong person', onClick: () => void because('wrong_person', draftWas) },
        // only a card with a message can have a bad draft
        ...(draft ? [{ label: 'Bad draft', onClick: () => askWhatWasOff(draftWas) }] : []),
      ],
      ttl: 12_000,
    });
  /** What was off in the draft: the new one is written with that in mind, and so is the next one to them. */
  const askWhatWasOff = (draftWas?: OutboundStatus) => {
    const [one, two, ...rest] = DISCARD_REASONS.filter((r) => r.reason !== 'not_now').map((r) => ({
      label: r.label,
      onClick: () => void because('bad_draft', draftWas, r.change),
    }));
    toast.push({
      text: 'What was off?',
      about: dismissAbout,
      action: one,
      also: two,
      more: rest,
      ttl: 12_000,
    });
  };
  /** The reason, said after the card was already removed. */
  const because = async (reason: string, draftWas?: OutboundStatus, change?: string) => {
    if (reason === 'not_now') {
      // put off, not gone: it comes back in Drafts tomorrow (the Snoozed tab lists it until then)
      await snoozeDismissed(user.id, s, 1, draftWas);
      toast.push({
        text: `Not now. This comes back to Drafts tomorrow.`,
        about: dismissAbout,
        action: { label: 'Undo', onClick: () => restoreSuggestion(s) },
        ttl: 6000,
      });
      return;
    }
    if (reason === 'bad_draft' && draftWas === 'draft') {
      // the only way to answer this person must not vanish with a bad draft: write another one, keep the card
      await restoreSuggestion(s, draftWas);
      await feedback(user.id, 'dismiss', {
        suggestionId: s.id,
        reason: `bad_draft|${s.kind}:${s.personId ?? ''}`,
      });
      const before = {
        bodyDraft: draft!.bodyDraft,
        bodyFinal: draft!.bodyFinal,
        subject: draft!.subject,
        claims: draft!.claims,
        needsInput: draft!.needsInput,
        opening: draft!.opening,
      };
      await working.run('rewrite', `Writing a new draft for ${first}…`, async () => {
        if (change) await learnFromChange(user, draft!.personId, change);
        const next = await regenerateDraft(user, draft!.id, {});
        toast.push(
          next
            ? {
                text: `New draft for ${first}. The old one is gone.`,
                about: dismissAbout,
                action: { label: 'Undo', onClick: () => void db.outbound.update(draft!.id, before) },
                ttl: 6000,
              }
            : { text: `Could not write a new draft. The old one is still here.`, tone: 'bad' },
        );
      });
      return;
    }
    await dismissSuggestion(user.id, s, reason);
    // "Already did this" also logs what was done, so it is not offered back
    toast.push(
      reason === 'already_did'
        ? { text: 'Marked as done.', about: dismissAbout }
        : {
            text: `Removed. Orbit will not suggest this for ${first} again.`,
            about: dismissAbout,
            action: { label: 'Undo', onClick: () => restoreSuggestion(s, draftWas) },
            ttl: 6000,
          },
    );
  };
  const toStage = s.payload.toStage as keyof typeof STAGE_LABELS | undefined;
  const confirmStage = async (accept: boolean) => {
    const from = chat?.stage;
    const r = await decideProposedStage(s.payload.stageEventId as string, accept);
    toast.push({
      text: accept
        ? `Moved ${first} to ${toStage ? STAGE_LABELS[toStage] : 'the new stage'}.`
        : `Kept ${first} in ${chat ? STAGE_LABELS[chat.stage] : 'the same stage'}.`,
      // a stage the student accepted can be taken back, like a move on the Pipeline
      action:
        accept && r === 'applied' && from && s.chatId
          ? {
              label: 'Undo',
              onClick: () => void undoStageMove(s.chatId!, from),
            }
          : undefined,
      ttl: accept ? 6000 : undefined,
    });
  };
  const confirmMerge = async (accept: boolean) => {
    const r = await decideMerge(user.id, s.payload.mergeId as string, accept, { suggestionId: s.id });
    if (r === 'missing') return;
    toast.push({
      text: accept
        ? `Merged into ${person?.displayName ?? 'one record'}.`
        : 'Kept as two people. Orbit will not ask again.',
      tone: accept ? 'good' : 'neutral',
    });
  };
  const draftNow = async () => {
    setBusy(true);
    try {
      await ensureDrafts(user, [s.id]);
      setOpen(true);
    } finally {
      setBusy(false);
    }
  };
  const answerIntro = async (yes: boolean) => {
    setBusy(true);
    try {
      // the introducer by name even if their row had not loaded yet when the answer was given (a slow machine)
      const who =
        introducer ??
        (s.payload.introducerId ? await db.people.get(s.payload.introducerId as string) : undefined);
      await answerIntroductionQuestion(user, s.payload.threadId as string, yes);
      toast.push(
        yes
          ? {
              text: `Added to your pipeline, noting that ${who?.firstName ?? 'they'} introduced you.`,
              tone: 'good',
            }
          : { text: 'Got it. Orbit will not ask about this thread again.' },
      );
    } finally {
      setBusy(false);
    }
  };
  const warmDone = async (done: boolean) => {
    if (!s.chatId) return;
    await markWarmUpAction(
      user.id,
      s.chatId,
      s.payload.actionId as string,
      done,
      done ? postClaim : undefined,
    );
    // say when Orbit comes back: the next step waits for its own day, the first message for the ready date
    const after = await db.chats.get(s.chatId);
    const next = after?.warmUp?.actions.find((a) => !a.doneAt && !a.skippedAt);
    const day = (iso: string) =>
      dateText(new Date(iso), 'en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    const nextDue = next ? new Date(next.dueAt) : undefined;
    const when = next
      ? nextDue && nextDue.getTime() > Date.now()
        ? ` The next step shows in Drafts on ${day(next.dueAt)}.`
        : ' The next step is in Drafts.'
      : after?.warmUp
        ? (() => {
            const prog = warmUpProgress(after.warmUp, new Date(), user.timezone);
            return prog.ready
              ? ' Your connection request is ready in Drafts.'
              : ` The connection request is next, from ${day(prog.readyFrom)}.`;
          })()
        : '';
    toast.push({
      text: `${
        done
          ? postClaim.trim()
            ? 'Logged. Your follow-up will mention the post.'
            : 'Nice. Logged the warm-up.'
          : 'Skipped.'
      }${when}`,
      ttl: 6000,
    });
  };
  // a first message suggested from a recommendation, to someone known only from LinkedIn and never talked to: the
  // draft comes first, and a warm-up is an option beside it
  const coldStart =
    s.kind === 'new_outreach' &&
    !s.chatId &&
    !!person &&
    !person.primaryEmail &&
    !talked &&
    needsWarmUp(person, 'linkedin', settings?.warmUpEnabled ?? true, sharedOrgNow);
  const startWarmUp = async () => {
    if (!person) return;
    setBusy(true);
    try {
      // Orbit can run it: it starts in one click (the comment waits for the student's OK on the plan)
      if (await orbitRunsWarmUp(user, person.id)) {
        await oneClick.start(person.id, 'recommendation');
        return;
      }
      await startWarmUpOrOutreach(user, person.id, 'linkedin', 'recommendation');
      toast.push({
        text: `Warm-up started for ${person.firstName}. The first step is the new card in Drafts.`,
        tone: 'good',
        ttl: 6000,
      });
    } finally {
      setBusy(false);
    }
  };
  const copyComment = async () => {
    if (!comment) return;
    try {
      await navigator.clipboard.writeText(comment.text);
      toast.push({ text: 'Copied. Paste it under their post.', tone: 'good' });
    } catch {
      toast.push({ text: 'Select the comment and copy it.', tone: 'neutral' });
    }
  };
  // the person or the draft is still loading: the card keeps its place from the first frame (lists never jump), with
  // soft placeholders where the face, the name and the draft will be, never a card with them simply missing
  const loadingPerson = !!s.personId && personRow === undefined;
  const loadingDraft = !!s.outboundMessageId && draftRow === undefined;
  // a reply's question is answered in the chat now (plan 37 follow-up): no card for it on the brief or in Drafts;
  // a no that closed the chat says what Orbit did, with Undo; the cards autopilot raised are never shown
  if (s.kind === 'needs_you') return s.payload.closed ? <ClosedCard s={s} /> : null;
  if (RETIRED_CARD_KINDS.has(s.kind)) return null;
  // a time someone picked: one button books it, and nothing is booked before (engine/replyFunnel.ts)
  if (s.kind === 'book_call') return <BookCallCard s={s} />;
  // what the card offers, in one row: the kind's own actions, then Dismiss as quiet text beside them (never a row of
  // its own); a card that asks a question (did the stage change, the same person, an introduction) has no Dismiss
  const canDismiss = !['confirm_stage', 'confirm_merge', 'confirm_intro'].includes(s.kind) && !inFlight;
  const dismissControls = canDismiss ? (
    <button
      type="button"
      className={CARD_SMALL_BUTTON}
      onClick={() => void remove()}
      title="Remove this card. You can undo it, and say why if you like"
      data-testid="card-dismiss"
    >
      Dismiss
    </button>
  ) : null;
  const sm = 'sm' as const;
  // the kind's own buttons, and the test id their row carries
  let actions: ReactNode = null;
  let actionsId: string | undefined;
  if (draft && !inFlight && !open)
    actions = coldStart ? (
      <>
        <Button variant="primary" size={sm} onClick={() => setOpen(true)} data-testid="draft-review">
          Review draft
        </Button>
        <Button
          size={sm}
          variant="ghost"
          onClick={startWarmUp}
          disabled={busy}
          title={`Two days at most on LinkedIn, then the connection request to ${first}`}
          data-testid="card-warm-up-first"
        >
          Warm up first
        </Button>
      </>
    ) : (
      <Button variant="primary" size={sm} onClick={() => setOpen(true)} data-testid="draft-review">
        Review draft
      </Button>
    );
  else if (s.kind === 'warm_up_engage')
    actions = (
      <>
        <a
          href={s.payload.url as string}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-accent text-white text-[13px] font-medium hover:bg-accent-2"
        >
          Open on LinkedIn <ExternalLink size={13} />
        </a>
        <Button size={sm} onClick={() => warmDone(true)}>
          <Check size={14} /> Done
        </Button>
        <Button
          size={sm}
          variant="ghost"
          onClick={() => warmDone(false)}
          title="Move on to the next warm-up step without doing this one"
        >
          Skip this step
        </Button>
        {canAutoWarmUp && person && chat && (
          // an Orbit account with LinkedIn connected: Orbit runs the rest, the request included
          <Button
            size={sm}
            variant="ghost"
            disabled={oneClick.isBusy(person.id)}
            onClick={() => void oneClick.start(person.id, chat.source)}
            data-testid="warmup-hand-over"
          >
            Run it
          </Button>
        )}
      </>
    );
  else if (s.kind === 'prep_brief' && person)
    actions = (
      <Button
        variant="primary"
        size={sm}
        onClick={async () => {
          await markPrepOpened(s.id);
          // the deck opens over the page (or the conversation) this card is on
          openPrep(person.id);
        }}
      >
        Open prep
      </Button>
    );
  else if (s.kind === 'action_item_reminder')
    actions = (
      <>
        <Button
          variant="primary"
          size={sm}
          onClick={async () => {
            await markActionItemDone(s.payload.actionItemId as string, s.id);
            toast.push({ text: 'Marked done.', tone: 'good' });
          }}
        >
          <Check size={14} /> Done
        </Button>
        {person && (
          <Button size={sm} onClick={() => nav(`/people/${person.id}`)}>
            Open {person.firstName}
          </Button>
        )}
      </>
    );
  else if (s.kind === 'confirm_stage')
    actions = (
      <>
        <Button variant="primary" size={sm} onClick={() => confirmStage(true)}>
          Yes, mark as {toStage ? STAGE_LABELS[toStage].toLowerCase() : 'changed'}
        </Button>
        <Button size={sm} onClick={() => confirmStage(false)}>
          {stageNoLabel(toStage, first)}
        </Button>
      </>
    );
  else if (s.kind === 'confirm_intro')
    actions = (
      <>
        <Button size={sm} variant="primary" disabled={busy} onClick={() => answerIntro(true)}>
          Yes
        </Button>
        <Button size={sm} disabled={busy} onClick={() => answerIntro(false)}>
          No
        </Button>
      </>
    );
  else if (s.kind === 'confirm_note_match' && s.payload.held && user) {
    // plan 23 §4.5: a recording of people Orbit cannot tie to a chat waits for the student's word
    actionsId = 'held-meeting';
    actions = (
      <>
        <Button
          variant="primary"
          size={sm}
          disabled={busy || !!working.busy}
          loading={working.isBusy('held-yes')}
          // filing reads the recording's notes with Claude, which takes a moment
          onClick={() =>
            void working.run('held-yes', 'Filing the notes…', () => answerHeldMeeting(user, s.id, true))
          }
          data-testid="held-meeting-yes"
        >
          Yes, file it
        </Button>
        <Button
          size={sm}
          disabled={busy || !!working.busy}
          loading={working.isBusy('held-no')}
          onClick={() =>
            void working.run('held-no', 'Setting it aside…', () => answerHeldMeeting(user, s.id, false))
          }
        >
          No
        </Button>
      </>
    );
  } else if (s.kind === 'confirm_note_match')
    actions = (
      <Button
        variant="primary"
        size={sm}
        onClick={() => nav(`/notes/new?note=${s.payload.noteId as string}`)}
      >
        Pick the person
      </Button>
    );
  else if (s.kind === 'new_outreach' && !draft && person)
    actions = (
      <Button variant="primary" size={sm} onClick={() => nav(`/people/${person.id}?draft=outreach`)}>
        Write to {person.firstName}
      </Button>
    );
  else if (isMessageSuggestion(s.kind) && !draft && person && !drafting && !loadingDraft)
    actions = (
      <Button variant="primary" size={sm} onClick={draftNow} disabled={busy} data-testid="draft-now">
        {busy ? 'Drafting…' : `Draft a message to ${person.firstName}`}
      </Button>
    );
  // the open draft has its own buttons: Dismiss sits beside them
  const editorOpen = !!draft && !inFlight && open;
  // (while drafts are being picked a press picks the card, so its own buttons step aside)
  const showRow = !editorOpen && !pick?.picking && (!!actions || !!dismissControls);
  // a quote from their message, set off by a thin rule like a quoted reply
  const quote = (testId: string, lead: string, text: string, lines: 2 | 3) => (
    <blockquote className="mt-2.5 border-l-2 border-line pl-3 text-[13px] text-ink-2" data-testid={testId}>
      <span className="text-ink-3">{lead} </span>
      <span className={lines === 2 ? 'line-clamp-2' : 'line-clamp-3'}>“{text}”</span>
    </blockquote>
  );
  return (
    <div
      className={cx(
        // relative and raised while something in it has focus: an open menu or the Schedule send picker sits above the
        // cards below it
        'fade-up relative min-w-0 max-w-full break-words focus-within:z-10',
        !bare && 'bg-canvas border border-line rounded-[var(--radius-card)] p-4',
        highlight && 'ring-2 ring-accent/50 border-accent/50',
        pick && 'group/row',
      )}
      data-picked={pick?.picked || undefined}
      data-testid={`suggestion-${s.kind}`}
      data-highlight={highlight ? 'true' : undefined}
      ref={ref}
    >
      {pick?.picking && (
        // while drafts are being picked the whole card is one thing to press (its circle is the same press, named)
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className="absolute inset-0 z-[1] cursor-pointer rounded-[inherit]"
          onClick={(e) => pick.toggle(e)}
          data-testid="card-pick"
        />
      )}
      {/* who it is about, with what kind of card this is as a quiet label on the same row */}
      <div className="flex items-center gap-2.5 min-w-0" data-testid="card-head">
        {pick?.picking ? (
          <PickFace pick={pick} name={person?.displayName ?? meta.label} size={36}>
            <span className="block h-9 w-9" />
          </PickFace>
        ) : person ? (
          // the name beside it is the same link: this one is not a second stop and has no name of its own
          <Link to={`/people/${person.id}`} className="shrink-0" tabIndex={-1} aria-hidden>
            <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={36} />
          </Link>
        ) : loadingPerson ? (
          <span className="skeleton w-9 h-9 rounded-full shrink-0" aria-hidden />
        ) : (
          <span className="w-9 h-9 rounded-full bg-accent-soft inline-flex items-center justify-center text-accent shrink-0">
            <UserRound size={15} />
          </span>
        )}
        <div className="min-w-0 flex-1 leading-tight">
          {person ? (
            <Link
              to={`/people/${person.id}`}
              className="block font-medium text-[14px] hover:underline truncate"
              data-testid="card-person"
            >
              {person.displayName}
            </Link>
          ) : loadingPerson ? (
            <span className="skeleton block h-3.5 w-36" aria-hidden />
          ) : (
            <span className="block font-medium text-[14px] truncate">{meta.label}</span>
          )}
          {person && (person.currentTitle || person.currentOrganizationRaw) && (
            <span className="block mt-0.5">
              <RoleLine title={person.currentTitle} company={person.currentOrganizationRaw} person={person} />
            </span>
          )}
        </div>
        <StarMark
          pick={pick}
          name={person?.displayName ?? meta.label}
          className="relative z-[2] -my-1 -mr-1.5 self-start"
        />
        {(person || loadingPerson) && (
          <span
            className={cx(
              'shrink-0 self-start text-[12px]',
              meta.tone === 'warn' ? 'text-warn' : 'text-ink-3',
            )}
            data-testid="card-kind"
          >
            {meta.label}
          </span>
        )}
        {editorOpen && !onCloseDraft && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-2 -m-1 self-start rounded-md text-ink-3 hover:bg-canvas-2 shrink-0"
            aria-label="Close the draft"
            title="Close the draft (your edits are kept)"
          >
            <ChevronUp size={16} />
          </button>
        )}
      </div>

      {/* why: for a first message, the same sentence and reasons as the person's Discover card */}
      {why?.length ? (
        <div className="mt-2.5">
          <WhyThem reasons={why} firstName={person?.firstName} testId="card-why" />
        </div>
      ) : (
        <p className="text-[13.5px] leading-snug text-ink-2 mt-2.5" data-testid="card-reason">
          {s.reasonText}
        </p>
      )}

      {loadingDraft && <DraftComing />}
      {draft && inFlight && (
        <div className="mt-3">
          <OutboxStatus draft={draft} />
        </div>
      )}
      {draft && !inFlight && !open && (
        // the draft as a quoted message, three lines of it; a click opens the whole of it (the keyboard reaches the
        // same thing through Review draft, one stop)
        <button
          type="button"
          onClick={() => setOpen(true)}
          tabIndex={-1}
          className="group mt-2.5 block w-full text-left border-l-2 border-line pl-3 text-[13px] leading-snug text-ink-2 hover:border-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label={`Open the draft to ${first} to edit it`}
          data-testid="draft-preview"
        >
          {/* a draft still missing the student's line says so first, instead of reading like a broken message */}
          {gapLabel(draft.bodyFinal ?? draft.bodyDraft) && (
            <span className="block text-warn font-medium mb-0.5" data-testid="draft-preview-gap">
              Needs one line from you: {gapLabel(draft.bodyFinal ?? draft.bodyDraft)}
            </span>
          )}
          <span className="line-clamp-3">{withGaps(draft.bodyFinal ?? draft.bodyDraft)}</span>
          {/* an intro ask's second text: the note the introducer can forward (plan 23 §4.3) */}
          {draft.kind === 'intro_request' && draft.forwardNote && (
            <span className="block mt-1.5" data-testid="draft-preview-note">
              <span className="label-mono block mb-0.5">The note {first} can forward</span>
              <span className="line-clamp-2">{draft.forwardNote}</span>
            </span>
          )}
        </button>
      )}
      {s.kind === 'warm_up_engage' && chat?.warmUp && (
        // every step with its day, so "step 2 of 3" and the dates in the toasts add up
        <ol className="mt-2.5 text-[12px] text-ink-3 space-y-0.5" data-testid="warmup-steps">
          {chat.warmUp.actions.map((a, i) => {
            const current = a.id === (s.payload.actionId as string);
            return (
              <li key={a.id} className={cx(current && 'text-ink font-medium')}>
                {i + 1}. {WARM_STEP[a.kind] ?? a.label}
                {' · '}
                {a.doneAt ? 'done' : a.skippedAt ? 'skipped' : current ? 'now' : shortDay(a.dueAt)}
              </li>
            );
          })}
          {/* a plan from before the request was its last step */}
          {!warmUpSendStep(chat.warmUp) && (
            <li>Then your first message, from {shortDay(chat.warmUp.readyAt)}.</li>
          )}
        </ol>
      )}
      {s.kind === 'warm_up_engage' && warmAction && warmAction.kind !== 'view_profile' && (
        <div className="mt-2.5 border-l-2 border-line pl-3 text-[13px]" data-testid="warmup-helper">
          <label className="font-medium block mb-1.5" htmlFor={`warm-${s.id}`}>
            What was the post about? <span className="font-normal text-ink-3">Optional</span>
          </label>
          <input
            id={`warm-${s.id}`}
            className="w-full h-9 rounded-lg border border-line bg-canvas px-3 text-[13px]"
            value={postClaim}
            onChange={(e) => setPostClaim(e.target.value)}
            placeholder="e.g. new analysts should ship something in week one"
          />
          {warmAction.kind === 'comment_post' && (
            <input
              className="w-full h-9 mt-2 rounded-lg border border-line bg-canvas px-3 text-[13px]"
              value={ownExperience}
              onChange={(e) => setOwnExperience(e.target.value)}
              placeholder="Your own experience with it (optional)"
              aria-label="Your experience with it (optional)"
            />
          )}
          {comment && (
            <div className="mt-2 flex flex-wrap items-start gap-2">
              <p className="flex-1 text-ink-2" data-testid="warmup-comment">
                {comment.text}
              </p>
              <Button size="sm" onClick={copyComment} aria-label="Copy comment">
                <Copy size={14} /> Copy
              </Button>
            </div>
          )}
        </div>
      )}
      {s.kind === 'confirm_stage' &&
        evidence &&
        quote('stage-evidence', `${first} ${wroteWhen(evidence)}:`, evidence.text, 2)}
      {s.kind !== 'confirm_stage' &&
        s.kind !== 'confirm_intro' &&
        evidence &&
        quote('reply-quote', `${first} ${wroteWhen(evidence)}:`, evidence.text, 3)}
      {s.kind === 'confirm_merge' && person && other && (
        <MergeChoice a={person} b={other} asking={mergeAsk} onAsk={setMergeAsk} onDecide={confirmMerge} />
      )}
      {s.kind === 'confirm_intro' &&
        evidence &&
        quote(
          'intro-evidence',
          `${introducer?.firstName ?? 'They'} wrote to you both ${dateText(new Date(evidence.at), 'en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
          })}:`,
          evidence.text,
          2,
        )}
      {isMessageSuggestion(s.kind) && s.kind !== 'new_outreach' && !draft && person && drafting && (
        <DraftComing first={person.firstName} />
      )}

      {showRow && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid={actionsId ?? 'card-actions'}>
          {actions}
          {dismissControls}
        </div>
      )}
      {/* the open draft uses the card's full width; Dismiss sits beside its buttons */}
      {editorOpen && (
        <div className="mt-3">
          <DraftEditor
            draft={draft}
            onApprove={approve}
            busy={busy}
            onCancel={() => (onCloseDraft ? onCloseDraft() : setOpen(false))}
            focusOnOpen={!beside || wasClosed.current}
            extraActions={dismissControls ?? undefined}
          />
        </div>
      )}
    </div>
  );
}

/** The small secondary buttons along a card's foot (Dismiss): quiet text until hovered, so the draft leads. */
const CARD_SMALL_BUTTON =
  'px-2 h-10 @[40rem]:h-7 rounded-md text-ink-2 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40';

/** "Title · Company" where a long title gives way first: the company is the part that matters. */
export function RoleLine({
  title,
  company,
  person,
}: {
  title?: string;
  company?: string;
  /** their record, so the company's logo can come from a stored domain or their work address */
  person?: Pick<Person, 'currentOrganizationRaw' | 'currentOrganizationId' | 'emails' | 'primaryEmail'>;
}) {
  return (
    // the company is its logo (named on hover); written out only when there is no title to show. A long title wraps
    // onto a second line rather than being cut off (a phone, beside the card's kind)
    <span className="text-ink-3 text-[13px] leading-snug flex items-start gap-1.5 min-w-0 max-w-full">
      {company && (
        <span className="mt-[2px] shrink-0">
          {person ? (
            <PersonCompanyLogo person={person} size={14} />
          ) : (
            <CompanyLogo name={company} size={14} />
          )}
        </span>
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">{title ?? company}</span>
    </span>
  );
}

const WARM_STEP: Record<string, string> = {
  view_profile: 'Look at their profile',
  react_post: 'React to one of their posts',
  comment_post: 'Comment on one of their posts',
};
const shortDay = (iso: string) =>
  dateText(new Date(iso), 'en-US', { weekday: 'short', month: 'short', day: 'numeric' });

/** The first missing line of a draft, as a short label ("One real update since you last spoke"), if any. */
export function gapLabel(text: string): string | undefined {
  const m = text.match(/\[([^\]]{3,})\]/);
  if (!m) return undefined;
  return m[1]!
    .split(':')[0]!
    .replace(/\s+(with|to)\s+\p{Lu}[\p{L}'-]*$/u, '')
    .trim();
}

/**
 * A draft preview with each "[Why them: one line only true of Priya ...]" gap shown by its short name ("[Why them]"),
 * the same name the card and the editor use, so the card says a line is missing instead of showing the instruction.
 */
function withGaps(text: string): ReactNode[] {
  return text.split(/(\[[^\]]{3,}\])/).map((part, i) =>
    /^\[[^\]]+\]$/.test(part) ? (
      <mark key={i} className="rounded bg-warn-soft px-1 text-warn not-italic">
        [{gapLabel(part) ?? 'your line'}]
      </mark>
    ) : (
      part
    ),
  );
}

/** The two records side by side, what they share and where they differ, and a second step before merging. */
function MergeChoice({
  a,
  b,
  asking,
  onAsk,
  onDecide,
}: {
  a: Person;
  b: Person;
  asking: boolean;
  onAsk: (v: boolean) => void;
  onDecide: (accept: boolean) => void;
}) {
  // two records with one name are told apart by their email or job
  const names = mergeNames(a, b);
  return (
    <div className="mt-2 text-[13px]" data-testid="merge-choice">
      <MergePair a={a} b={b} />
      {asking ? (
        <div className="mt-2 rounded-lg border border-line p-3" role="alertdialog" aria-label="Confirm merge">
          <p>
            Merge {names.b} into {names.a}? Their emails, notes and chats are combined under {a.displayName}.
            This cannot be undone.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onDecide(true)} data-testid="merge-confirm">
              Merge them
            </Button>
            <Button onClick={() => onAsk(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <Button onClick={() => onAsk(true)} data-testid="merge-ask">
            Same person, merge
          </Button>
          <Button variant="primary" onClick={() => onDecide(false)}>
            Different people
          </Button>
        </div>
      )}
    </div>
  );
}

function useOther(id?: string): Person | undefined {
  return useLiveQuery(() => (id ? db.people.get(id) : undefined), [id]) ?? undefined;
}

/**
 * The draft is being written (or still loading): says which, in words, with lines where the message will be. A read
 * that answers at once never shows it (it fades in after a beat).
 */
function DraftComing({ first }: { first?: string }) {
  return (
    <div
      className={cx('mt-3 rounded-lg bg-canvas-2 px-3 py-3', !first && 'loading-in')}
      aria-busy="true"
      data-testid="draft-coming"
    >
      <p className="text-[13px] shimmer">
        {first ? `Writing your draft to ${first}…` : 'Opening the draft…'}
      </p>
      <div className="mt-2.5 space-y-1.5" aria-hidden>
        <span className="skeleton block h-2.5 w-full" />
        <span className="skeleton block h-2.5 w-11/12" />
        <span className="skeleton block h-2.5 w-3/5" />
      </div>
    </div>
  );
}
