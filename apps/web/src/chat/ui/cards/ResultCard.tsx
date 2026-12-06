/**
 * One card per result kind, built from the same parts (parts.tsx): one header line, compact rows, lists that fold
 * after five, at most one status line, and a row of next steps where there is an obvious one. Cards reuse the app's
 * own pieces where they exist (DraftEditor in its compact form and the approval flow for drafts, SuggestionCard
 * inside the brief, Avatar, STAGE_LABELS) and fall back to the envelope's summary when the data is not what they
 * expect.
 */
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import {
  CHANNEL_LABELS,
  MEDIUM_TIE,
  MESSAGE_KIND_LABELS,
  normalizeCompany,
  STAGE_LABELS,
  STRONG_TIE,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  Loader2,
  Map as MapIcon,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { Fragment as Frag, type ReactNode, useContext, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { copyText } from '../../../components/approve';
import { InPanel } from '../../../components/BackLink';
import { CompanyLogo, LogoText } from '../../../components/CompanyLogo';
import { CompanyPeopleFound } from '../../../components/CompanyPeopleFound';
import { ConversationPeek } from '../../../components/ConversationPeek';
import {
  DraftEditor,
  OFFLINE_SEND,
  OutboxStatus,
  useSendWaitsOffline,
} from '../../../components/DraftEditor';
import { NeedsYouCard, useAskedQuestion } from '../../../components/NeedsYouCard';
import { useOpenPrep } from '../../../components/people/PrepHost';
import { PlatformMark, SocialCheckButton, SocialCheckResult } from '../../../components/SocialPeople';
import { KIND_LABEL, SuggestionCard } from '../../../components/SuggestionCard';
import { TargetPlanCard } from '../../../components/TargetPlanCard';
import { db } from '../../../db/schema';
import { isMessageSuggestion } from '../../../engine/brief';
import { conversationWith } from '../../../engine/conversation';
import { markPrepOpened } from '../../../engine/drafts';
import { mailAddress } from '../../../engine/mailAddress';
import { lastTouch as lastTouchOf, lastWarmUpStep, linkedInConnectedWords } from '../../../engine/search';
import { connectionNoteFor } from '../../../engine/send';
import { taglineOf } from '../../../engine/tagline';
import { RETIRED_CARD_KINDS } from '../../../engine/today';
import { waitingLine } from '../../../engine/waiting';
import { introWay } from '../../../engine/warmIntros';
import { useSession } from '../../../state/session';
import { useShowReasoning } from '../../../state/showReasoning';
import { Avatar, Button, ChannelMark, Chip, cx, LinkedInMark, relDate, StateCard } from '../../../ui';
import { readClarify } from '../../clarify';
import type { ResultEnvelope, StepRun } from '../../types';
import { Markdown } from '../Markdown';
import type { ToolBlock } from '../threadStore';
import { Choices, ChoicesContext } from './Choices';
import { ClarifyCard } from './Clarify';
import { companyView } from './companyView';
import { ChatsCard, WeekCard } from './goalCards';
import { MessagesCard, readMessages } from './MessagesCard';
import { NeedsWayCard } from './NeedsWay';
import { addPicked, askForIntro, type Picked, writeTo } from './next';
import {
  ClosenessSignal,
  closenessOf,
  FoundPeopleCard,
  FoundTableCard,
  isPeopleList,
  KnownPeopleCard,
  knowsWord,
} from './PeopleCards';
import { PeopleTableCard, readTable } from './PeopleTable';
import { PlanFit } from './PlanFit';
import {
  CardHead,
  DraftOwnersContext,
  GlassCard,
  type NextStep,
  NextSteps,
  OpenInApp,
  PersonRow,
  PickBox,
  Section,
  SelectionBar,
  StepRunnerContext,
  TurnPersonCardsContext,
  useFold,
} from './parts';
import { RolesCard } from './RolesCard';
import { RoutesPlan, readSlots, StrengthBars } from './RoutesPlan';
import { SendList } from './SendList';
import { SetupCard } from './Setup';
import {
  type PersonView,
  type RouteView,
  readBriefExtras,
  readChatsCard,
  readChoices,
  readCompany,
  readConfirm,
  readDraft,
  readDrafts,
  readError,
  readFacts,
  readImport,
  readList,
  readNote,
  readPeople,
  readPeopleQuery,
  readPeopleTable,
  readPerson,
  readPipeline,
  readPrep,
  readRoutes,
  readSaid,
  readSettings,
  readSetup,
  readSkipped,
  readSuggestions,
  readText,
  readWarmIntros,
  readWeekCard,
  readWholePipeline,
  unpack,
  type WarmIntro,
} from './shapes';
import { useStepGo } from './stepGo';
import { cardSteps } from './steps';
import { readThread, ThreadCard } from './ThreadCard';

export { GlassCard, hrefLabel, OpenInApp } from './parts';
export { StrengthBars } from './RoutesPlan';

export interface CardActions {
  approve: (toolUseId: string, edited?: { body: string; subject?: string }) => Promise<string | undefined>;
  cancel: (toolUseId: string) => Promise<void>;
  /** sends text as the student's next message (a tapped choice or next step) */
  send: (text: string) => Promise<void> | void;
  /** runs a card button in place, without a turn (plan 37 §4); absent where a card cannot act (a preview) */
  runStep?: (origin: string, step: { label: string; run: StepRun }) => Promise<ResultEnvelope>;
  /**
   * Sends one draft a card holds (several drafts at once, or one written under a person on a routes card): `origin`
   * is the run that wrote it. The same send_draft confirmation and approval as a draft card's own Send; resolves to
   * the reason it did not go.
   */
  sendDraft?: (
    origin: string,
    draftId: string,
    edited?: { body: string; subject?: string },
  ) => Promise<string | undefined>;
}

/** The draft a block shows in an editor (a draft card, or a send waiting for approval), for DraftOwnersContext. */
export function editingDraftId(block: ToolBlock): string | undefined {
  const env = block.envelope;
  if (!env || block.outcome) return undefined;
  if (env.kind === 'draft') return readDraft(env.data)?.draftId;
  if (env.kind === 'needs_confirmation' && block.status === 'pending') return readConfirm(env.data).draftId;
  return undefined;
}

/** "3 people match "Dan". Check which one ..." -> "3 people match "Dan"": a summary's first sentence, as a title. */
function firstSentence(s: string): string {
  const m = s.match(/^.*?[.?!](?=\s|$)/);
  return (m ? m[0] : s).replace(/\.$/, '');
}

function closeness(strength: number): string {
  return strength >= STRONG_TIE ? 'Close' : strength >= MEDIUM_TIE ? 'Warm' : 'Weak tie';
}

const stageText = (stage?: string, label?: string) =>
  label ?? (stage ? ((STAGE_LABELS as Record<string, string>)[stage] ?? stage) : undefined);

export function ResultCard({ block, actions }: { block: ToolBlock; actions: CardActions }) {
  const env = block.envelope;
  if (!env) return null;
  const runner = actions.runStep;
  return (
    <StepRunnerContext.Provider
      value={runner ? { origin: block.toolUseId, run: (step) => runner(block.toolUseId, step) } : {}}
    >
      <Said env={env} />
      <Envelope env={env} block={block} actions={actions} />
    </StepRunnerContext.Provider>
  );
}

/** What a write just did, said once in a plain sentence above its card ("Added Priya Shah, analyst at Evercore."). */
function Said({ env }: { env: ResultEnvelope }) {
  const said = readSaid(env.data);
  if (!said) return null;
  return (
    <p className="mb-2 text-[14px] text-ink" data-testid="result-said">
      {said}
    </p>
  );
}

/**
 * A list of people, unless the turn already answered it: one person this turn shows a full card (or a draft) for, or a
 * "Which Lena?" lookup the turn went on to settle by showing one of its people in full.
 */
function KnownPeople({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const shown = useContext(TurnPersonCardsContext);
  const rows = readPeople(env.data);
  if (rows.length === 1 && shown.has(rows[0]!.person.id)) return null;
  if (readPeopleQuery(env.data).nameQuery && rows.some((r) => shown.has(r.person.id))) return null;
  return <KnownPeopleCard env={env} actions={actions} />;
}

function Envelope({ env, block, actions }: { env: ResultEnvelope; block: ToolBlock; actions: CardActions }) {
  const d = env.data;
  switch (env.kind) {
    case 'text':
      return <TextResult env={env} actions={actions} />;
    case 'person': {
      const r = readPerson(d);
      return r ? <PersonCard env={env} r={r} actions={actions} /> : <Summary env={env} />;
    }
    case 'people':
      return readPeople(d).length ? <KnownPeople env={env} actions={actions} /> : <Summary env={env} />;
    case 'people_table': {
      // the same table Discover's Find people draws, when the search came with one
      const found = readPeopleTable(d);
      if (found) return <FoundTableCard env={env} block={block} table={found} />;
      return readTable(d) ? <PeopleTableCard env={env} send={actions.send} /> : <Summary env={env} />;
    }
    case 'choices':
      return <Choices options={readChoices(d)} actions={actions} />;
    case 'clarify': {
      const c = readClarify(d);
      return c ? (
        <ClarifyCard data={c} toolUseId={block.toolUseId} actions={actions} />
      ) : (
        <Summary env={env} />
      );
    }
    case 'setup': {
      const { what, status } = readSetup(d);
      return what ? <SetupCard what={what} status={status} /> : <Summary env={env} />;
    }
    case 'draft':
      return <DraftCard block={block} env={env} actions={actions} />;
    case 'drafts':
      return <DraftsCard env={env} block={block} actions={actions} />;
    case 'pipeline':
      return <PipelineCard env={env} actions={actions} />;
    case 'routes':
      return <RoutesCard env={env} actions={actions} />;
    case 'routes_many':
      return <RoutesManyCard env={env} actions={actions} />;
    case 'brief':
      return <BriefCard env={env} />;
    case 'suggestion':
      return <OneSuggestion env={env} />;
    case 'note':
      return <NoteCard env={env} actions={actions} />;
    case 'facts':
      return <FactsCard env={env} />;
    case 'company':
      return <CompanyCard env={env} actions={actions} />;
    case 'settings':
      return <SettingsCard env={env} actions={actions} />;
    case 'setting':
      return <SettingLinkCard env={env} />;
    case 'import':
      return <ImportCard env={env} actions={actions} />;
    case 'prep':
      return <PrepCard env={env} />;
    case 'plan':
      return <PlanResult env={env} />;
    case 'roles':
      return <RolesCard env={env} send={actions.send} />;
    case 'messages':
      return readMessages(d) ? <MessagesCard env={env} send={actions.send} /> : <Summary env={env} />;
    case 'thread':
      return readThread(d) ? <ThreadCard env={env} send={actions.send} /> : <Summary env={env} />;
    case 'list':
      return <ListCard env={env} block={block} actions={actions} />;
    case 'needs_confirmation':
      return <ConfirmCard block={block} env={env} actions={actions} />;
    case 'error':
      return (
        // a step that failed: amber and calm (the turn's own Retry asks again), never an alarm
        <GlassCard kind="error" tone="warn">
          <StateCard
            tone="problem"
            size="inline"
            title="This step did not finish"
            body={plainError(readError(d) ?? env.summary)}
          />
        </GlassCard>
      );
    default:
      return <Summary env={env} />;
  }
}

/** A failed step said in plain words: Orbit's own sentence, or what to do when it reads like a machine wrote it. */
export function plainError(text: string | undefined): string {
  const m = (text ?? '').trim();
  if (
    !m ||
    /[{}<>[\]]|\b(exception|undefined|null|fetch|status|timeout|ECONN|HTTP|stack|TypeError|uuid|ids?)\b|\b\d{3}\b|_[a-z]/i.test(
      m,
    )
  )
    return 'That did not work this time. Try again, or ask it another way.';
  return m;
}

/** The plan from a posting, the same card the Map and the company page show, read live so drafting updates it. */
function PlanResult({ env }: { env: ResultEnvelope }) {
  const id = (env.data as { ui?: { planId?: string } } | undefined)?.ui?.planId;
  const plan = useLiveQuery(() => (id ? db.targetPlans.get(id) : undefined), [id]);
  if (!plan) return <Summary env={env} />;
  // plan 44: how well the student fits the posting, while Roles is on
  return (
    <div>
      <PlanFit url={plan.posting.url} />
      {/* the tool already looked on LinkedIn for a plan with nobody in the network: the card shows that, no second search */}
      <TargetPlanCard plan={plan} searchPeople={false} />
    </div>
  );
}

/** The envelope's own words, when the data is not something the UI can draw. */
function Summary({ env }: { env: ResultEnvelope }) {
  return (
    <GlassCard kind={env.kind}>
      <div className="flex items-start gap-2">
        <p className="flex-1 min-w-0">{env.summary}</p>
        <OpenInApp href={env.href} className="shrink-0 -mr-1.5 -my-1" />
      </div>
    </GlassCard>
  );
}

// ---------- person ----------

function PersonCard({ env, r, actions }: { env: ResultEnvelope; r: PersonView; actions: CardActions }) {
  const { person, chat, facts, lastTouch, stageLabel, questions, summary, timeline, connections, notes } = r;
  const stage = chat ? STAGE_LABELS[chat.stage] : stageLabel;
  // the same words as the People list and the person page: a last touch only when one was logged, else the warm-up
  // step that was done, else the day they connected on LinkedIn (never "last contact" from a connect date, NU-13)
  const touched = lastTouchOf(person);
  const step = lastWarmUpStep(chat);
  const last = touched
    ? `last touch ${relDate(touched)}`
    : step
      ? `${step.words.toLowerCase()} ${relDate(step.at)}`
      : (linkedInConnectedWords(person) ?? (lastTouch ? `last touch ${lastTouch}` : undefined));
  const role =
    person.currentTitle && person.currentOrganizationRaw
      ? `${person.currentTitle}, ${person.currentOrganizationRaw}`
      : (person.currentTitle ?? person.headline ?? person.currentOrganizationRaw);
  const factFold = useFold(facts, 3);
  const timeFold = useFold(timeline, 3);
  const whoFold = useFold(connections, 4);
  const noteFold = useFold(notes, 2);
  const steps = cardSteps('get_person', env);
  return (
    <GlassCard kind="person">
      <CardHead
        lead={<Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={36} />}
        title={person.displayName}
        chip={<Chip tone={stage ? 'accent' : 'neutral'}>{stage ?? closeness(person.strength)}</Chip>}
        sub={
          <LogoText person={person} size={13}>
            {[role, r.nextMeeting ? `meeting ${r.nextMeeting}` : last].filter(Boolean).join(' · ')}
          </LogoText>
        }
        href={env.href ?? `/people/${person.id}`}
        className="mb-1"
      />
      {facts.length > 0 ? (
        <>
          <ul className="mt-1.5 text-[13px] text-ink-2 space-y-0.5 list-disc pl-4 marker:text-ink-3">
            {factFold.shown.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          {factFold.more}
        </>
      ) : (
        summary && <p className="mt-1.5 text-[13px] text-ink-2 line-clamp-2">{summary}</p>
      )}
      {questions.length > 0 && (
        <Section title="Questions to ask">
          <ol
            className="text-[13px] list-decimal pl-5 space-y-0.5 marker:text-ink-3"
            data-testid="person-prep"
          >
            {questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </Section>
      )}
      {timeline.length > 0 && (
        <Section title="Recent">
          <ul className="space-y-0.5 text-[13px]" data-testid="person-timeline">
            {timeFold.shown.map((t, i) => (
              <li key={i} className="flex gap-2 min-w-0">
                <span className="text-ink-3 shrink-0 tabular w-[6.5rem] truncate">{t.when}</span>
                <span className="min-w-0 truncate text-ink-2" title={t.text}>
                  {t.text}
                </span>
              </li>
            ))}
          </ul>
          {timeFold.more}
        </Section>
      )}
      {connections.length > 0 && (
        <Section title={`Who ${person.firstName} knows`}>
          <div data-testid="person-connections">
            {whoFold.shown.map((c) => (
              <PersonRow key={c.person.id} person={c.person} sub={c.how} dense />
            ))}
          </div>
          {whoFold.more}
        </Section>
      )}
      {notes.length > 0 && (
        <Section title="Notes">
          <ul className="space-y-1 text-[13px]">
            {noteFold.shown.map((n, i) => (
              <li key={i}>
                {n.when && <span className="text-ink-3">{n.when} · </span>}
                <span className="text-ink-2 line-clamp-2 inline">{n.summary}</span>
              </li>
            ))}
          </ul>
          {noteFold.more}
        </Section>
      )}
      {r.ask && <AskOnce ask={r.ask} actions={actions} />}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

/** The one question under a person just added by hand: its pills while open, then only what was chosen. */
function AskOnce({ ask, actions }: { ask: NonNullable<PersonView['ask']>; actions: CardActions }) {
  const { laterUserText } = useContext(ChoicesContext);
  return (
    <div data-testid="person-ask">
      {laterUserText === undefined && <p className="mt-2 text-[13.5px] text-ink">{ask.question}</p>}
      <Choices options={ask.options} actions={actions} />
    </div>
  );
}

// ---------- people: PeopleCards.tsx ----------

/** Which rows of a card are picked: a set the checkboxes and the bar share. */
function usePicked() {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  return {
    has: (id: string) => ids.has(id),
    set: (id: string, on: boolean) =>
      setIds((cur) => {
        const next = new Set(cur);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    setAll: (all: string[]) => setIds(new Set(all)),
    clear: () => setIds(new Set()),
  };
}

// ---------- drafts ----------

const DRAFT_STATUS: Record<string, string> = {
  draft: 'Draft',
  queued: 'Sending soon',
  sending: 'Sending',
  sent: 'Sent',
  handed_off: 'Waiting for I sent it',
  failed: 'Not sent',
  cancelled: 'Discarded',
};

/** The draft as stored now, so a card shows what happened to it since (edited, handed off, sent). */
function useLiveDraft(draftId: string | undefined, given?: OutboundMessage): OutboundMessage | undefined {
  const live = useLiveQuery(
    async () => (draftId ? ((await db.outbound.get(draftId)) ?? null) : null),
    [draftId],
  );
  return live ?? given;
}

const OPEN_DRAFT = new Set(['draft', 'failed', 'cancelled']);

/** The names a drafts card is still writing to, while the panel is open on the run. */
function readWaiting(d: unknown): string[] {
  const w = (unpack(d) as { waiting?: unknown } | undefined)?.waiting;
  return Array.isArray(w) ? w.filter((x): x is string => typeof x === 'string') : [];
}

function DraftsCard({
  env,
  block,
  actions,
}: {
  env: ResultEnvelope;
  block: ToolBlock;
  actions: CardActions;
}) {
  const drafts = readDrafts(env.data);
  const skipped = readSkipped(env.data);
  const waiting = readWaiting(env.data);
  const inPanel = useContext(InPanel);
  const fold = useFold(drafts);
  // asked in words to send them all ("send them all"): the same list, with the plan for all of them already open
  const askedAll = !!(unpack(env.data) as { sendAll?: unknown } | undefined)?.sendAll;
  // the drafts still here: one the student removed no longer counts in the title, and brought back counts again
  const idsKey = drafts.map((d) => d.id).join(',');
  const kept = useLiveQuery(
    async () =>
      (await db.outbound.bulkGet(idsKey ? idsKey.split(',') : [])).filter(
        (d) => !!d && d.status !== 'cancelled',
      ).length,
    [idsKey],
  );
  if (waiting.length) return <DraftsWaiting names={waiting} />;
  if (!drafts.length && !skipped.length) return <Summary env={env} />;
  // create_drafts: a title that counts what it wrote; list_drafts: its own summary
  const made = skipped.length > 0 || /^Drafted /.test(env.summary);
  const count = kept ?? drafts.length;
  const title = made
    ? drafts.length
      ? count
        ? `Drafted ${count === 1 ? 'a message' : `${count} messages`}`
        : 'All the drafts are removed'
      : 'No drafts written'
    : firstSentence(env.summary);
  const steps = cardSteps('create_drafts', env);
  const skippedLine = skipped.length > 0 && (
    <p className="mt-2 text-[12.5px] text-ink-3" data-testid="drafts-skipped">
      Skipped{' '}
      {skipped.map((s, i) => (
        <Frag key={s.id ?? s.name}>
          {i > 0 && ', '}
          {s.id ? (
            <Link to={`/people/${s.id}`} className="underline underline-offset-2 hover:text-ink">
              {s.name}
            </Link>
          ) : (
            s.name
          )}{' '}
          ({s.why})
        </Frag>
      ))}
      .
    </p>
  );
  // what create_drafts wrote, or the drafts the student asked to send: one row each that opens in place to read,
  // change and send, and Send all for the emails at Send to many's pace. Nothing moves to another page
  if ((made || askedAll) && drafts.length)
    return (
      <GlassCard kind="drafts">
        {!inPanel && <CardHead title={title} href={askedAll ? env.href : undefined} />}
        <SendList
          ids={drafts.map((d) => d.id)}
          origin={block.toolUseId}
          actions={actions}
          sendAll={askedAll}
        />
        {skippedLine}
        <NextSteps steps={steps} send={actions.send} />
      </GlassCard>
    );
  return (
    <GlassCard kind="drafts">
      <CardHead title={title} href={env.href} />
      <ul className="divide-y divide-line-2 -mx-1.5">
        {fold.shown.map((r) => (
          <li key={r.id}>
            <Link
              to={`/inbox?draft=${r.id}`}
              className="flex items-baseline gap-2 min-w-0 px-1.5 py-1.5 rounded-[8px] hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="drafts-row"
            >
              <span className="font-medium shrink-0 max-w-[45%] truncate">{r.personName ?? 'Someone'}</span>
              {r.kindLabel && <span className="text-[12.5px] text-ink-3 shrink-0">{r.kindLabel}</span>}
              <span className="text-[12.5px] text-ink-3 truncate min-w-0 flex-1">{r.text}</span>
              {r.status && r.status !== 'draft' && (
                <Chip tone={r.status === 'sent' ? 'good' : 'warn'} className="self-center">
                  {DRAFT_STATUS[r.status] ?? r.status}
                </Chip>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {fold.more}
      {skippedLine}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

/** Drafts still being written: each person named, the message drawn quietly until it is there. */
function DraftsWaiting({ names }: { names: string[] }) {
  return (
    <GlassCard kind="drafts">
      <ul className="divide-y divide-line-2" data-testid="drafts-waiting" aria-busy="true">
        {names.map((n) => (
          <li key={n} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Avatar name={n} id={n} size={28} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-[14px] leading-tight">{n}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-ink-3">
                  <Loader2 size={11} className="animate-spin" aria-hidden />
                  Writing
                </div>
              </div>
            </div>
            <div className="mt-2 h-20 rounded-[6px] bg-line-2 animate-pulse" aria-hidden />
          </li>
        ))}
      </ul>
    </GlassCard>
  );
}

/** What an approval produced, in place of the card that asked. A sent draft draws the Inbox's own status block. */
function Outcome({ env, block, actions }: { env: ResultEnvelope; block: ToolBlock; actions: CardActions }) {
  const r = env.kind === 'draft' ? readDraft(env.data) : undefined;
  const draft = useLiveDraft(r?.draftId, r?.draft);
  if (draft && !OPEN_DRAFT.has(draft.status))
    return (
      <div className="my-2" data-testid="result-outcome">
        <OutboxStatus draft={draft} compact />
      </div>
    );
  return (
    <div data-testid="result-outcome">
      <Envelope env={env} block={{ ...block, status: 'done', outcome: undefined }} actions={actions} />
    </div>
  );
}

const FIRST_KINDS = new Set<string>(['outreach', 'first_touch', 'warm_first_touch']);

/** The header of a draft: who, the kind of message, and how it goes. */
function DraftHead({
  draft,
  name,
  person,
  href,
  aside,
}: {
  draft: OutboundMessage;
  name?: string;
  person?: Person | null;
  href?: string;
  aside?: ReactNode;
}) {
  // a "first message" to someone who has written to the student before is picking a conversation back up
  const firstKind =
    draft.kind === 'outreach' || draft.kind === 'first_touch' || draft.kind === 'warm_first_touch';
  const talked = useLiveQuery(
    async () =>
      firstKind ? (await conversationWith(draft.userId, draft.personId)).some((m) => !m.out) : false,
    [firstKind, draft.userId, draft.personId],
  );
  const profile = `/people/${draft.personId}`;
  // a connection note goes with its follow-up after they accept (DraftEditor's two steps). Someone the student can
  // already write to, a connection or an open conversation whatever their degree, gets one message (the one rule,
  // core linkedin/reach.ts)
  const asNote = useLiveQuery(
    async () =>
      draft.channel === 'linkedin' && person && FIRST_KINDS.has(draft.kind)
        ? connectionNoteFor(draft, person)
        : false,
    [draft.id, draft.channel, draft.kind, person?.id, person?.linkedinConnectedOn],
  );
  const twoSteps = !!asNote;
  return (
    <CardHead
      lead={
        name ? (
          <Link to={profile} tabIndex={-1} aria-hidden className="shrink-0">
            <Avatar name={name} src={person?.photoUrl} id={draft.personId} size={32} />
          </Link>
        ) : undefined
      }
      title={
        name ? (
          <>
            <span className="font-normal text-ink-3">{twoSteps ? 'Two messages to ' : 'To '}</span>
            <Link to={profile} className="hover:underline underline-offset-2" data-testid="draft-to">
              {name}
            </Link>
            {/* where it goes, as a mark: the same one is on Send */}
            <ChannelMark channel={draft.channel} size={13} className="ml-1.5 align-[-2px]" />
          </>
        ) : (
          'Draft'
        )
      }
      sub={[
        talked ? MESSAGE_KIND_LABELS.reengage : MESSAGE_KIND_LABELS[draft.kind],
        draft.channel === 'gmail' || draft.channel === 'linkedin' ? undefined : CHANNEL_LABELS[draft.channel],
      ]
        .filter(Boolean)
        .join(' · ')}
      href={href}
      // the address is on the To line below: no badge to say one was found
      aside={aside}
      className="mb-3"
    />
  );
}

/** The draft card: the compact editor and the approval flow; Approve goes through the engine. */
function DraftCard({ block, env, actions }: { block: ToolBlock; env: ResultEnvelope; actions: CardActions }) {
  const r = readDraft(env.data);
  const draft = useLiveDraft(r?.draftId, r?.draft);
  const owners = useContext(DraftOwnersContext);
  const person = useLiveQuery(
    async () => (draft ? ((await db.people.get(draft.personId)) ?? null) : null),
    [draft?.personId],
  );
  const [busy, setBusy] = useState(false);
  if (!r) return <Summary env={env} />;
  if (block.status === 'approved' && block.outcome)
    return <Outcome env={block.outcome} block={block} actions={actions} />;
  if (!draft) return <Summary env={env} />;
  const name = r.person?.displayName ?? person?.displayName ?? r.personName;
  // a later card in the thread holds this draft's editor: this one folds to its header
  const owner = owners.get(draft.id);
  if (owner && owner !== block.toolUseId)
    return (
      <GlassCard kind="draft" className="py-2">
        <DraftHead
          draft={draft}
          name={name}
          person={person}
          aside={<span className="text-[12px] text-ink-3 shrink-0">Continued below</span>}
        />
      </GlassCard>
    );
  if (!OPEN_DRAFT.has(draft.status))
    return (
      <GlassCard kind="draft">
        <DraftHead draft={draft} name={name} person={person} />
        <OutboxStatus draft={draft} compact />
      </GlassCard>
    );
  return (
    <GlassCard kind="draft">
      <DraftHead draft={draft} name={name} person={person} />
      <DraftEditor
        draft={draft}
        personName={name}
        busy={busy}
        compact
        thread
        onApprove={async (body, subject) => {
          setBusy(true);
          try {
            return await actions.approve(block.toolUseId, { body, subject });
          } finally {
            setBusy(false);
          }
        }}
      />
    </GlassCard>
  );
}

// ---------- pipeline ----------

function PipelineCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { items, counts } = readPipeline(env.data);
  const fold = useFold(items);
  if (!items.length && !Object.keys(counts).length) return <Summary env={env} />;
  const steps = cardSteps('list_pipeline', env);
  // the stage counts are of every chat: they belong on the whole pipeline, not on a stage or the quiet ones
  const whole =
    readWholePipeline(env.data) ??
    !/ in | went quiet|gone quiet/.test(env.summary.replace(/ in your pipeline/, ''));
  const stageCounts = whole ? Object.entries(counts).sort((a, b) => b[1] - a[1]) : [];
  return (
    <GlassCard kind="pipeline">
      <CardHead
        title={stageCounts.length || readSaid(env.data) ? 'Your chats' : firstSentence(env.summary)}
        href={env.href ?? '/people?view=board'}
      />
      {stageCounts.length > 0 && (
        <p className="text-[12.5px] text-ink-3 line-clamp-2 mb-0.5" data-testid="pipeline-counts">
          {stageCounts.map(([stage, n], i) => (
            <span key={stage}>
              {i > 0 && ' · '}
              <span className="tabular text-ink-2 font-medium">{n}</span> {stageText(stage)?.toLowerCase()}
            </span>
          ))}
        </p>
      )}
      <div className="divide-y divide-line-2">
        {fold.shown.map(({ person, stage, stageLabel, nextStep, quiet: q, youWroteOn }) => (
          <PersonRow
            key={person.id}
            person={person}
            sub={
              nextStep ? `Next: ${nextStep}` : q && youWroteOn ? `No reply since ${youWroteOn}` : undefined
            }
            aside={
              stage || stageLabel ? (
                <Chip tone={q ? 'warn' : 'neutral'}>{stageText(stage, stageLabel)}</Chip>
              ) : undefined
            }
          />
        ))}
      </div>
      {fold.more}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

// ---------- routes ----------

/** The intro chain a route or a warm intro is: "Maya Chen > Daniel Okafor", for matching one with the other. */
const chainKey = (names: string[]) =>
  names
    .filter((n) => n.toLowerCase() !== 'you')
    .map((n) => n.toLowerCase())
    .join('>');

function _RouteMeter({ score }: { score: number }) {
  return (
    <span
      className="mt-[7px] shrink-0 w-8 h-1 rounded-full bg-line-2 overflow-hidden"
      role="meter"
      aria-valuenow={Math.round(score * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Route strength"
    >
      <span
        className="block h-full bg-accent rounded-full"
        style={{ width: `${Math.max(10, Math.round(score * 100))}%` }}
      />
    </span>
  );
}

function RoutesCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const inPanel = useContext(InPanel);
  const entry = readRoutes(env.data);
  const candidates = readPeople(env.data);
  // beside the chat, one person's routes read like several people's: the way in plainly, and the draft right there
  if (inPanel && entry.to && !entry.stories.length && !candidates.length)
    return (
      <GlassCard kind="routes">
        <RoutesPlan slots={[{ entry }]} actions={actions} />
      </GlassCard>
    );
  return <RoutesList env={env} actions={actions} />;
}

/** The routes to one person in the chat: each way in as a row with its own ask. */
function RoutesList({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { to, routes, stories, warmIntros } = readRoutes(env.data);
  const candidates = readPeople(env.data);
  const sorted = [...routes].sort((a, b) => b.score - a.score);
  // a warm intro along the same chain as a route is the same way in: its warmth joins that route's row
  const warmByChain = new Map(warmIntros.map((w) => [chainKey(w.hops), w]));
  const merged = new Set<WarmIntro>();
  const rows = sorted.map((r) => {
    const w = warmByChain.get(chainKey(r.names));
    if (w) merged.add(w);
    return { r, w };
  });
  const rest = warmIntros.filter((w) => !merged.has(w));
  const routeFold = useFold(rows, 3);
  const storyFold = useFold(stories);
  const peopleFold = useFold(candidates);
  // warm intros alone are a result too (Village found paths where Orbit's own graph has none)
  if (!routes.length && !stories.length && !warmIntros.length) {
    if (!candidates.length) return <Summary env={env} />;
    return (
      <GlassCard kind="routes">
        <CardHead title={firstSentence(env.summary)} href={env.href} />
        <div className="divide-y divide-line-2">
          {peopleFold.shown.map(({ person }) => (
            <PersonRow key={person.id} person={person} />
          ))}
        </div>
        {peopleFold.more}
      </GlassCard>
    );
  }
  // each row carries its own ask; the chips below keep what is not on a row
  const rowStep = (r: RouteView): NextStep | undefined => {
    const target = to?.displayName ?? r.hops[r.hops.length - 1]?.name;
    if (!target) return undefined;
    const targetId = to?.id ?? r.hops[r.hops.length - 1]?.id;
    return r.hops.length > 1
      ? askForIntro(r.hops[0]!.name, target, r.hops[0]!.id, targetId)
      : writeTo(target, undefined, targetId);
  };
  const onRows = new Set(routeFold.shown.map(({ r }) => rowStep(r)?.message).filter(Boolean));
  const steps = cardSteps('find_routes', env).filter((s) => !onRows.has(s.message));
  return (
    <GlassCard kind="routes">
      <CardHead
        lead={to ? <Avatar name={to.displayName} src={to.photoUrl} id={to.id} size={32} /> : undefined}
        title={to ? `Routes to ${to.displayName}` : firstSentence(env.summary)}
        href={to ? `/map?reach=${encodeURIComponent(to.id)}` : env.href}
        hrefText={to ? 'Show on map' : undefined}
      />
      {routes.length > 0 && (
        <>
          <ol className="divide-y divide-line-2 mt-1">
            {routeFold.shown.map(({ r, w }, i) => (
              <RouteRow key={i} r={r} warm={w} step={rowStep(r)} primary={i === 0} send={actions.send} />
            ))}
          </ol>
          {routeFold.more}
        </>
      )}
      {stories.length > 0 && (
        <>
          <ul className="space-y-1 mt-1 text-[13px] text-ink-2">
            {storyFold.shown.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          {storyFold.more}
        </>
      )}
      {routes.length === 0 && stories.length === 0 && <p className="text-ink-2">{env.summary}</p>}
      <WarmIntros intros={rest} divided={routes.length > 0 || stories.length > 0} />
      {to && <RouteChecks to={to} />}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

/**
 * Plan 43 §3.6: "Check Instagram for Jules" under the routes, while Instagram (or X) is in use and Orbit knows their
 * account for sure, with what the check found. Nothing shows otherwise.
 */
function RouteChecks({ to }: { to: Pick<Person, 'id' | 'firstName' | 'displayName'> }) {
  const { user } = useSession();
  if (!user) return null;
  return (
    <div className="mt-2 flex flex-col gap-1.5 empty:hidden" data-testid="route-checks">
      {(['instagram', 'x'] as const).map((p) => (
        <Frag key={p}>
          <SocialCheckButton user={user} person={to} platform={p} />
          <SocialCheckResult user={user} person={to} platform={p} />
        </Frag>
      ))}
    </div>
  );
}

/**
 * One way in, as a row of one tidy list: the person to ask (with the person it reaches tucked under their face), the
 * path in small type, the strength as bars, and the one thing to do: Ask Kevin, or Write to them when it is direct.
 */
function RouteRow({
  r,
  warm,
  step,
  primary,
  send,
}: {
  r: RouteView;
  warm?: WarmIntro;
  step?: NextStep;
  primary?: boolean;
  send?: (text: string) => Promise<void> | void;
}) {
  // a direct route to someone the student barely knows is not a strong route, whatever else the path scored
  const band = r.cold
    ? 'you know them a little'
    : (r.bandLabel ?? (r.band === 'strong' ? 'strong' : r.band === 'possible' ? 'possible' : 'long shot'));
  const why = [warm?.note, ...r.text].filter(Boolean).join('. ');
  const reasons = useShowReasoning();
  const first = r.hops[0];
  const target = r.hops[r.hops.length - 1];
  const via = r.hops.length > 1 ? first : undefined;
  const face = via ?? target;
  return (
    <li className="flex items-center gap-3 min-w-0 py-2.5" data-testid={warm ? 'warm-intro' : 'route'}>
      <span className="relative h-10 w-11 shrink-0">
        {face && <Avatar name={face.name} id={face.id ?? face.name} size={34} />}
        {via && target && (
          <span className="absolute right-0 bottom-0 rounded-full ring-2 ring-canvas">
            <Avatar name={target.name} id={target.id ?? target.name} size={20} />
          </span>
        )}
      </span>
      <div className="min-w-0 flex-1">
        {/* the word for how strong it is wraps under the name when the row is narrow, so the name is never pushed out (CA-23) */}
        <div
          className="flex flex-wrap items-center gap-x-1.5 min-w-0 text-[14px]"
          data-testid="route-name-line"
        >
          <span className="font-medium truncate max-w-full">
            {face ? (
              <HopName hop={via && warm?.introducerId ? { ...face, id: warm.introducerId } : face} />
            ) : (
              'You'
            )}
          </span>
          {warm ? (
            <span className="text-[12px] text-ink-3" data-testid="warm-intro-way">
              {introWay(warm, false)}
            </span>
          ) : (
            <span className="text-[12px] text-ink-3 lowercase">{band}</span>
          )}
        </div>
        <div
          className="text-[12.5px] text-ink-3 truncate max-sm:whitespace-normal max-sm:line-clamp-2"
          title={why || undefined}
        >
          You
          {r.hops.map((h, k) => (
            <span key={`${h.id ?? h.name}-${k}`}>
              {' → '}
              {h.name}
            </span>
          ))}
        </div>
        {why && reasons && <div className="text-[12.5px] text-ink-3 line-clamp-1">{why}</div>}
        {/* plan 43 §3.7: a hop through Instagram or X always says so, and a follow alone is a weaker route */}
        {r.platforms.length > 0 && (
          <div
            className="flex items-center gap-1.5 text-[12.5px] text-ink-3 min-w-0"
            data-testid="route-platform"
          >
            {r.platforms.map((p) => (
              <PlatformMark key={p} platform={p} size={12} />
            ))}
            <span className="truncate">
              {r.text.find((t) => /\bon (Instagram|X)\b/.test(t)) ??
                `Through ${r.platforms.map((p) => (p === 'x' ? 'X' : 'Instagram')).join(' and ')}`}
            </span>
          </div>
        )}
        {r.weak && (
          <div className="text-[12px] text-ink-3" data-testid="route-weak">
            A weaker route: it rests on a follow alone.
          </div>
        )}
      </div>
      <StrengthBars score={r.score} label={`Route strength: ${band}`} />
      {step && send && <RouteAsk step={step} send={send} primary={primary} />}
    </li>
  );
}

/**
 * A route's own ask ("Ask Arnav"): the draft opens beside the chat (plan 42), and once written the button opens it
 * again instead of writing a second one.
 */
function RouteAsk({
  step,
  send,
  primary,
}: {
  step: NextStep;
  send: (text: string) => Promise<void> | void;
  primary?: boolean;
}) {
  const g = useStepGo(step, send);
  const done = g.state === 'done' && g.mode !== 'send';
  return (
    <button
      type="button"
      className={cx(
        'shrink-0 inline-flex items-center gap-1 h-8 px-3 rounded-[6px] text-[13px] font-medium transition-colors disabled:opacity-60',
        primary && !done
          ? 'bg-accent text-[#fdfcfc] hover:bg-accent-2'
          : 'border border-line bg-canvas text-ink hover:bg-canvas-2',
      )}
      onClick={g.go}
      disabled={g.blocked || g.state === 'running'}
      aria-busy={g.state === 'running'}
      title={g.mode === 'panel' ? 'Opens beside the chat' : step.message}
      // a next step like the chips below it (the chat's tests and the simulator tap it the same way)
      data-testid="next-step"
      data-role="route-ask"
      data-state={g.state}
      data-mode={g.mode}
    >
      {g.state === 'running' && <Loader2 size={13} className="animate-spin" aria-hidden />}
      {done ? 'Open draft' : step.label.replace(/ for an intro$/, '')}
    </button>
  );
}

/**
 * Routes to several people at once (the people picked on a list): RoutesPlan, a block per person with the best way
 * in and the one button to press, the draft written right under them. In the side panel the panel's title heads it.
 */
function RoutesManyCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const slots = readSlots(env.data);
  const inPanel = useContext(InPanel);
  if (!slots.length) return <Summary env={env} />;
  return (
    <GlassCard kind="routes_many">
      <RoutesPlan
        slots={slots}
        actions={actions}
        head={inPanel ? undefined : <CardHead title={`Warm routes to ${slots.length} people`} />}
      />
    </GlassCard>
  );
}

/** A name on a route: it opens their page in Orbit, or their LinkedIn profile for someone Orbit has no page for. */
function HopName({ hop }: { hop: { id?: string; name: string; linkedinUrl?: string } }) {
  if (hop.id)
    return (
      <Link to={`/people/${hop.id}`} className="hover:underline" data-testid="route-hop-person">
        {hop.name}
      </Link>
    );
  if (hop.linkedinUrl)
    return (
      <a
        href={hop.linkedinUrl}
        target="_blank"
        rel="noreferrer noopener"
        className="hover:underline"
        title={`${hop.name} on LinkedIn`}
        data-testid="route-hop-linkedin"
      >
        {hop.name}
      </a>
    );
  return <>{hop.name}</>;
}

/** "You → Grace Lopez → Jordan Moreno → Bain": each hop a small face (the company its logo), joined by arrows. */
function HopPath({ hops }: { hops: string[] }) {
  if (hops.length < 2) return null;
  return (
    <div
      role="list"
      aria-label="The path"
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-ink-2"
      data-testid="warm-intro-path"
    >
      {hops.map((h, i) => {
        const last = i === hops.length - 1;
        return (
          <span role="listitem" key={`${h}:${i}`} className="inline-flex items-center gap-1.5 min-w-0">
            {i > 0 && <ArrowRight size={12} className="text-ink-3 shrink-0" aria-hidden />}
            {h === 'You' ? (
              <span className="text-ink-3">You</span>
            ) : (
              <span className="inline-flex items-center gap-1 min-w-0">
                {last ? <CompanyLogo name={h} size={16} decorative /> : <Avatar name={h} size={16} />}
                <span className="truncate max-w-[160px]">{h}</span>
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** One intro the student could ask for, from the Warm-intro service: who introduces, how far it goes, and the hops. */
function WarmIntroRow({ w, company }: { w: WarmIntro; company?: boolean }) {
  const person = useLiveQuery(
    async () => (w.introducerId ? await db.people.get(w.introducerId) : undefined),
    [w.introducerId],
  );
  const map = w.introducerId ? `/map?reach=${encodeURIComponent(w.introducerId)}` : undefined;
  const name = w.introducerId ? (
    <Link to={`/people/${w.introducerId}`} className="font-medium hover:underline truncate">
      {w.introducer}
    </Link>
  ) : (
    <span className="font-medium truncate">{w.introducer}</span>
  );
  return (
    <li className="flex items-start gap-3 min-w-0 py-2" data-testid="warm-intro">
      {map ? (
        <Link to={map} className="shrink-0" tabIndex={-1} aria-hidden>
          <Avatar name={w.introducer} src={person?.photoUrl} id={w.introducerId} size={32} />
        </Link>
      ) : (
        <Avatar name={w.introducer} size={32} />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-w-0">
          {name}
          <span className="text-[12px] shrink-0 text-ink-3" data-testid="warm-intro-way">
            {introWay(w, !!company)}
          </span>
        </div>
        <div className="mt-1">
          <HopPath hops={w.hops} />
        </div>
        {w.note && <p className="mt-1 text-[12.5px] text-ink-3 leading-relaxed line-clamp-2">{w.note}</p>}
      </div>
    </li>
  );
}

/**
 * The Warm-intro service's intro paths, folded after three. `after` rows (a company's routes through someone the student knows
 * that no warm intro covers) follow under the same title, so two lists never name the same way in twice.
 */
function WarmIntros({
  intros,
  divided,
  after = [],
  title = 'Intros you could ask for',
  mapHref,
  company,
}: {
  intros: WarmIntro[];
  /** the intros are into a company, whose own name ends each path */
  company?: boolean;
  divided?: boolean;
  after?: { key: string; node: ReactNode }[];
  title?: string;
  /** the map focused on where these ways in lead, opened beside the chat */
  mapHref?: string;
}) {
  const rows = [
    ...intros.map((w) => ({
      key: `${w.introducer}:${w.hops.join('>')}`,
      node: <WarmIntroRow w={w} company={company} />,
    })),
    ...after,
  ];
  const fold = useFold(rows, 3);
  if (!rows.length) return null;
  return (
    <div className={cx(divided ? 'mt-4 pt-3 border-t border-line-2' : 'mt-2')} data-testid="warm-intros">
      <div className="flex items-center gap-2 mb-1">
        <div className="text-[11.5px] font-medium text-ink-3">{title}</div>
        {mapHref && (
          <Link
            to={mapHref}
            className="ml-auto inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink"
            data-testid="warm-intros-map"
          >
            <MapIcon size={13} aria-hidden /> Show on map
          </Link>
        )}
      </div>
      <ul className="divide-y divide-line-2">
        {fold.shown.map((r) => (
          <Frag key={r.key}>{r.node}</Frag>
        ))}
      </ul>
      {fold.more}
    </div>
  );
}

// ---------- brief ----------

/** A brief row's button: what opening the card does. */
function openLabel(s: Suggestion): string {
  if (s.outboundMessageId) return 'Review';
  if (s.kind === 'prep_brief') return 'Prep';
  if (s.kind.startsWith('confirm_')) return 'Answer';
  if (s.kind === 'needs_you') return 'Answer';
  return 'Open';
}

/** A row's second line: what the card is about; a question someone asked, in their words. */
function BriefReason({ s }: { s: Suggestion }) {
  if (s.kind === 'needs_you') return <AskedLine s={s} />;
  return (
    // a phone gives the line a second row before it is cut: the date at its end is the part that matters (CA-23)
    <div
      className="text-[12.5px] text-ink-3 truncate max-sm:whitespace-normal max-sm:line-clamp-2 mt-0.5"
      title={s.reasonText}
    >
      {s.reasonText}
    </div>
  );
}

/**
 * The question, once: the row's second line. Hover (a tap on a phone) shows the last few messages with them, and a
 * press inside opens the conversation. No title attribute: the browser's own tooltip lagged behind the pointer and
 * showed another row's question.
 */
function AskedLine({ s }: { s: Suggestion }) {
  const q = useAskedQuestion(s);
  const line = (
    <div
      className="text-[12.5px] text-ink-3 truncate max-sm:whitespace-normal max-sm:line-clamp-2 mt-0.5 cursor-default"
      data-testid="brief-asked"
    >
      Asked: "{q}"
    </div>
  );
  return s.personId ? (
    <ConversationPeek personId={s.personId} className="min-w-0">
      {line}
    </ConversationPeek>
  ) : (
    line
  );
}

/**
 * Questions from people whose messages read as sales: never a row or a count, one collapsed line at the end. Opening
 * it names them, each a link to their page, in case one is a real person.
 */
function SalesLine({ people }: { people: { personId: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  if (!people.length) return null;
  return (
    <div className="mt-1.5 text-[12.5px] text-ink-3" data-testid="brief-sales">
      <button
        type="button"
        className="inline-flex items-center gap-0.5 hover:text-ink"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="brief-sales-toggle"
      >
        {people.length === 1 ? '1 sales message' : `${people.length} sales messages`}
        <ChevronDown size={13} className={open ? 'rotate-180' : ''} aria-hidden />
      </button>
      {open && (
        <p className="mt-0.5" data-testid="brief-sales-list">
          {people.map((p, i) => (
            <span key={p.personId}>
              {i > 0 && ', '}
              <Link to={`/people/${p.personId}`} className="text-ink-2 hover:underline">
                {p.name}
              </Link>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** What a row opens to in place: the full card, or for a question someone asked, the answer box and the conversation. */
function BriefBody({ s }: { s: Suggestion }) {
  if (s.kind === 'needs_you' && !s.payload.closed) return <NeedsYouCard s={s} compact bare />;
  return <SuggestionCard s={s} defaultOpen />;
}

function BriefRow({ s, open, onToggle }: { s: Suggestion; open: boolean; onToggle: () => void }) {
  // undefined while the person is being read, null once the read says there is no such person
  const read = useLiveQuery(
    async () => (s.personId ? ((await db.people.get(s.personId)) ?? null) : null),
    [s.personId],
  );
  const person = read ?? undefined;
  const meta = KIND_LABEL[s.kind];
  const openPrep = useOpenPrep();
  // a card with one thing to do does it from the row: Prep opens the deck over the conversation. It does so from
  // the first moment, before the person's row is read: a press then must not open the card in place instead
  const prepId = s.kind === 'prep_brief' && s.personId && read !== null ? s.personId : undefined;
  const name = person?.displayName ?? (s.payload.personName as string | undefined);
  return (
    <li data-testid={`suggestion-${s.kind}`} className="min-w-0">
      <div className="flex items-center gap-2.5 py-1.5 min-w-0">
        {person ? (
          <Link to={`/people/${person.id}`} className="shrink-0" tabIndex={-1} aria-hidden>
            <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={28} />
          </Link>
        ) : (
          <span className="w-7 h-7 rounded-full bg-accent-soft shrink-0" aria-hidden />
        )}
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1.5 min-w-0">
            {person ? (
              <Link to={`/people/${person.id}`} className="font-medium hover:underline truncate">
                {person.displayName}
              </Link>
            ) : (
              name && <span className="font-medium truncate">{name}</span>
            )}
            {meta && <span className="shrink-0 text-[12px] text-ink-3">{meta.label}</span>}
          </div>
          <BriefReason s={s} />
        </div>
        <Button
          size="sm"
          variant={open ? 'ghost' : 'secondary'}
          className="!h-7 !px-2.5 !text-[12.5px]"
          aria-expanded={prepId ? undefined : open}
          onClick={
            prepId
              ? async () => {
                  await markPrepOpened(s.id);
                  openPrep(prepId);
                }
              : onToggle
          }
          data-testid="brief-open"
        >
          {open ? 'Close' : openLabel(s)}
        </Button>
      </div>
      {open && (
        <div className="pb-2" data-testid="brief-body">
          <BriefBody s={s} />
        </div>
      )}
    </li>
  );
}

/** "6 of 4 first messages" read wrong: past the goal, the count and the goal are said apart. */
export function weekLine(sent: number, target: number): string {
  const msgs = `first message${sent === 1 ? '' : 's'} this week`;
  return sent >= target ? `${sent} ${msgs}, goal of ${target} met` : `${sent} of ${target} ${msgs}`;
}

/** The title's count, kept to the rows the card still lists ("66 things for today" while the student works). */
function briefTitle(summary: string, left: number): string {
  const head = firstSentence(summary).replace(/, most urgent first$/, '');
  return /^\d+ things? for today$/.test(head) ? `${left} thing${left === 1 ? '' : 's'} for today` : head;
}

/**
 * The day's cards as one compact list, read live from the database; a row opens the full card in place. The title
 * says what the Drafts badge, the Home line and the morning brief say, from the same count: "6 messages to send, 4
 * things to decide" (engine/waiting.ts). A thing to decide (a stage to confirm, a question someone asked, a chat to
 * prep) is not in Drafts, so those rows come first and all show; of the messages the first few show and the link says
 * how many more are in Drafts: the message rows shown plus the link add up to the messages in the title.
 */
function BriefCard({ env }: { env: ResultEnvelope }) {
  const { suggestions, ids, todayIds, summary } = readSuggestions(env.data);
  const live = useLiveQuery(
    async () => (ids.length ? (await db.suggestions.bulkGet(ids)).filter((x): x is Suggestion => !!x) : []),
    [ids.join(',')],
  );
  const [openId, setOpenId] = useState<string>();
  // the cards as the result carried them, each replaced by its live row once read: one row per card, never both
  const byId = new Map<string, Suggestion>();
  for (const x of [...suggestions, ...(live ?? [])]) byId.set(x.id, x);
  const today = new Set(todayIds);
  const pending = [...byId.values()].filter(
    (x) => x.status === 'pending' && (!todayIds.length || today.has(x.id)) && !RETIRED_CARD_KINDS.has(x.kind),
  );
  const asks = pending.filter((x) => x.kind === 'needs_you');
  const decisions = [
    ...asks,
    ...pending.filter((x) => x.kind !== 'needs_you' && !isMessageSuggestion(x.kind)),
  ];
  const messages = pending.filter((x) => isMessageSuggestion(x.kind));
  const { nextUp, waiting, week, toSend, sales } = readBriefExtras(env.data);
  // messages with no card here (one started, one opened, a batch) are in the title's count and in Drafts, not in rows
  const messageCount = messages.length + (toSend?.extra ?? 0);
  const shownMessages = messages.slice(0, Math.max(2, 3 - decisions.length));
  const shown = [...decisions, ...shownMessages];
  const rest = messageCount - shownMessages.length;
  if (!pending.length) return <Summary env={env} />;
  // first messages and nothing else: Today names who to start with (the summary says it), not how many are waiting
  const startsWithWho =
    !decisions.length &&
    messages.length > 0 &&
    messages.every((x) => x.kind === 'new_outreach' && !!x.signals?.firstStep) &&
    /^(Start with|Next:) /.test(summary ?? env.summary);
  const title =
    toSend && !startsWithWho
      ? waitingLine({ messages: messageCount, batches: toSend.batches, decisions: decisions.length }).replace(
          /^./,
          (c) => c.toUpperCase(),
        )
      : briefTitle(summary ?? env.summary, pending.length);
  return (
    <GlassCard kind="brief">
      <CardHead
        wrap
        title={<span data-testid="brief-title">{title}</span>}
        aside={
          rest > 0 ? (
            <Link
              to="/inbox"
              className="inline-flex items-center gap-0.5 h-7 px-2 -mr-1.5 rounded-[6px] text-[12.5px] font-medium text-ink-3 hover:text-ink hover:bg-canvas-2 shrink-0"
              data-testid="brief-more"
            >
              {rest} more in Drafts
              <ArrowUpRight size={13} aria-hidden />
            </Link>
          ) : (
            <OpenInApp href={env.href} className="shrink-0 -mr-1.5" />
          )
        }
      />
      <ul className="divide-y divide-line-2">
        {shown.map((x) => (
          <BriefRow
            key={x.id}
            s={x}
            open={openId === x.id}
            onToggle={() => setOpenId((v) => (v === x.id ? undefined : x.id))}
          />
        ))}
      </ul>
      {(nextUp || waiting > 0 || week) && (
        <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="brief-extras">
          {nextUp && (
            <span data-testid="brief-coming-up">
              Coming up: <span className="text-ink-2">{nextUp.person ?? nextUp.title ?? 'A chat'}</span>,{' '}
              {new Date(nextUp.startAt).toLocaleString('en-US', {
                weekday: 'short',
                hour: 'numeric',
                minute: '2-digit',
              })}
            </span>
          )}
          {waiting > 0 && (
            <span data-testid="brief-waiting">
              {nextUp && ' · '}
              {waiting === 1 ? '1 chat' : `${waiting} chats`} waiting on a reply
            </span>
          )}
          {week && (
            <span data-testid="brief-week">
              {(nextUp || waiting > 0) && ' · '}
              {weekLine(week.sent, week.target)}
              {week.replyRate !== undefined && `, ${week.replyRate}% replied`}
            </span>
          )}
        </p>
      )}
      <SalesLine people={sales} />
    </GlassCard>
  );
}

/** One card of the day, as the app draws it. */
function OneSuggestion({ env }: { env: ResultEnvelope }) {
  const { suggestions, ids } = readSuggestions(env.data);
  const live = useLiveQuery(
    async () => (ids.length ? (await db.suggestions.bulkGet(ids)).filter((x): x is Suggestion => !!x) : []),
    [ids.join(',')],
  );
  const open = [...suggestions, ...(live ?? [])].filter(
    (x) => x.status === 'pending' && !RETIRED_CARD_KINDS.has(x.kind),
  );
  if (!open[0]) return <Summary env={env} />;
  return (
    <div className="my-2" data-testid="result-suggestion">
      {/* a question someone asked has no card of its own in Drafts: its answer box, never an empty space */}
      {open[0].kind === 'needs_you' && !open[0].payload.closed ? (
        <NeedsYouCard s={open[0]} />
      ) : (
        <SuggestionCard s={open[0]} compact />
      )}
    </div>
  );
}

// ---------- notes and facts ----------

function NoteCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const n = readNote(env.data);
  const listFold = useFold(n.notes, 3);
  const candFold = useFold(n.candidates);
  const factFold = useFold(n.facts, 4);
  if (n.notes.length)
    return (
      <GlassCard kind="note">
        <CardHead title={firstSentence(env.summary)} href={env.href} hrefText="Notes" />
        <ul className="divide-y divide-line-2">
          {listFold.shown.map((x, i) => (
            <li key={i} className="py-1.5 min-w-0">
              <div className="text-[12px] text-ink-3 truncate">
                {[x.when, x.people.join(', ')].filter(Boolean).join(' · ')}
              </div>
              {x.summary && <div className="text-[13px] line-clamp-2">{x.summary}</div>}
            </li>
          ))}
        </ul>
        {listFold.more}
      </GlassCard>
    );
  if (n.candidates.length)
    return (
      <GlassCard kind="note">
        <CardHead title="Who was this with?" sub={env.summary} href={env.href} />
        <div className="divide-y divide-line-2">
          {candFold.shown.map((p) => (
            <PersonRow key={p.id} person={p} />
          ))}
        </div>
        {candFold.more}
      </GlassCard>
    );
  const steps = cardSteps('add_note', env);
  return (
    <GlassCard kind="note">
      <CardHead
        lead={
          n.person && !n.unmatched ? (
            <Avatar name={n.person.displayName} src={n.person.photoUrl} id={n.person.id} size={24} />
          ) : undefined
        }
        // a guess is not a filing: "Note on Ethan Park" over "not on a person yet" said both (V-16c)
        title={n.person && !n.unmatched ? `Note on ${n.person.displayName}` : 'Note saved'}
        chip={n.when ? <span className="text-[12.5px] text-ink-3 shrink-0">{n.when}</span> : undefined}
        href={env.href}
      />
      <p className="text-[13px] text-ink-2 line-clamp-3 whitespace-pre-line">
        {n.summary ?? n.note?.rawText ?? env.summary}
      </p>
      {n.facts.length > 0 && (
        <>
          <ul className="mt-1.5 text-[13px] space-y-0.5">
            {factFold.shown.map((f) => (
              <li key={f} className="flex gap-1.5">
                <Check size={13} className="text-good mt-[3px] shrink-0" aria-hidden /> <span>{f}</span>
              </li>
            ))}
          </ul>
          {factFold.more}
        </>
      )}
      {n.promises.length > 0 && (
        <p className="mt-1.5 text-[12.5px] text-ink-3">You promised: {n.promises.join('; ')}</p>
      )}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

function FactsCard({ env }: { env: ResultEnvelope }) {
  const { person, facts } = readFacts(env.data);
  const fold = useFold(facts);
  if (!facts.length) return <Summary env={env} />;
  return (
    <GlassCard kind="facts">
      <CardHead
        title={person ? `What you know about ${person.firstName}` : 'What you know'}
        href={env.href}
      />
      <ul className="space-y-1">
        {fold.shown.map((f, i) => (
          <li key={i} className="flex items-start gap-2 min-w-0">
            {f.type && (
              <Chip tone="neutral" className="capitalize mt-px">
                {f.type.replace(/_/g, ' ')}
              </Chip>
            )}
            <span className="min-w-0 text-[13px]">{f.text}</span>
          </li>
        ))}
      </ul>
      {fold.more}
    </GlassCard>
  );
}

// ---------- company ----------

/** Faces of the people the student could go through, overlapping, with "+2" for the rest (the company card). */
export function FaceStack({
  people,
  max = 3,
  size = 26,
}: {
  people: { name: string; id?: string; photoUrl?: string }[];
  max?: number;
  size?: number;
}) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  const names = people.map((p) => p.name).join(', ');
  return (
    <span className="inline-flex shrink-0 items-center" title={`Through ${names}`} data-testid="face-stack">
      <span className="sr-only">Through {names}</span>
      {shown.map((p, i) => (
        <span
          key={`${p.id ?? p.name}-${i}`}
          className="rounded-full ring-2 ring-canvas"
          style={{ marginLeft: i ? -size * 0.3 : 0, zIndex: max - i }}
          aria-hidden
        >
          <Avatar name={p.name} src={p.photoUrl} id={p.id ?? p.name} size={size} />
        </span>
      ))}
      {rest > 0 && (
        <span
          className="inline-flex items-center justify-center rounded-full bg-canvas-2 text-[11px] font-medium text-ink-2 ring-2 ring-canvas"
          style={{ width: size, height: size, marginLeft: -size * 0.3 }}
          aria-hidden
        >
          +{rest}
        </span>
      )}
    </span>
  );
}

/**
 * A small company page (the student's pick, "header, numbers, people"): the logo and what the company is, three
 * numbers that matter (people you know, alumni, ways in), then the people: someone the student knows with how close,
 * someone reached through others with the faces of everyone they could go through. The warm intros keep their paths.
 */
function CompanyCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const {
    name,
    industry,
    people: peopleSaid,
    former,
    saved,
    target: wasTarget,
    via: viaSaid,
    focus,
    known: companyKnown,
    ways,
  } = readCompany(env.data);
  // each person once, under the closest tie, and the numbers count what is drawn (CH-15)
  const {
    known: people,
    reached,
    warm,
    waysIn,
  } = useMemo(() => companyView(peopleSaid, viaSaid, readWarmIntros(env.data), name), [env.data]);
  // the targets as they are now: "Add to targets" tapped on this card turns the chip to Target at once (plan 37 §4)
  const {
    organizationId,
    waysIn: pathStrength,
    longShots,
  } = (unpack(env.data) as { organizationId?: string; waysIn?: string; longShots?: string[] } | undefined) ??
  {};
  const liveTarget = useLiveQuery(async () => {
    if (!name) return false;
    const key = normalizeCompany(name);
    const all = await db.targetCompanies.toArray();
    return all.some(
      (t) => (!!organizationId && t.organizationId === organizationId) || normalizeCompany(t.nameRaw) === key,
    );
  }, [name, organizationId]);
  const target = liveTarget ?? wasTarget;
  // the people as Orbit has them now (photo, headline, closeness), and the ones a route goes through, by name
  const throughNames = [...new Set(reached.flatMap((r) => r.throughs))];
  const live = useLiveQuery(async () => {
    const rows = await db.people.bulkGet(people.map((p) => p.id));
    const byId = new Map(rows.filter((x): x is Person => !!x).map((x) => [x.id, x]));
    const byName = new Map<string, Person>();
    if (throughNames.length) {
      const wanted = new Set(throughNames);
      const all = await db.people.filter((p) => wanted.has(p.displayName)).toArray();
      for (const p of all) if (!byName.has(p.displayName)) byName.set(p.displayName, p);
    }
    return { byId, byName };
  }, [people.map((p) => p.id).join(','), throughNames.join(',')]);
  const rows = [
    ...people.map((p) => ({ kind: 'known' as const, p })),
    ...reached.map((r) => ({ kind: 'via' as const, p: r.target, throughs: r.throughs })),
  ];
  const fold = useFold(rows, 5);
  const waysFold = useFold(ways, 5);
  if (!name) return <Summary env={env} />;
  // Orbit has nothing on this name: said so, with no numbers and no way to put a slip on the targets
  const unknown = companyKnown === false;
  // an ask for a way in leads with the best ways in and how to get to each, not with who the student knows
  const intro = focus === 'intro' && ways.length > 0;
  const me = (p: Person) => ({ ...p, ...(live?.byId.get(p.id) ?? {}) }) as Person;
  const alumni = people.filter((p) => me(p).isAlumni).length;
  // everyone known here is known only slightly and the card says so once above the list: the rows keep the bars, not the
  // same word on each row (audit F-21)
  const faintOnce =
    pathStrength === 'weak' &&
    people.length > 1 &&
    people.every((p) => !me(p).isAlumni && knowsWord(closenessOf(me(p))) === 'Barely');
  // a number that is zero says nothing (the first stays: it answers the question)
  const stats = [
    { n: people.length, label: people.length === 1 ? 'person you know' : 'people you know' },
    { n: alumni, label: alumni === 1 ? 'alum' : 'alumni' },
    { n: waysIn, label: waysIn === 1 ? 'way in through others' : 'ways in through others' },
  ].filter((s, i) => i === 0 || s.n > 0);
  // the answer line leads, then the people, then where else to look: an ask for a way in names who to start with first.
  // What the answer line already says (the faint ties, once) is not said again under it
  const longShotsLeft = intro ? longShots?.filter((l) => !env.summary.includes(l)) : longShots;
  const weakPeople =
    pathStrength === 'weak' ? (
      <CompanyPeopleFound
        company={name}
        search={false}
        longShots={longShotsLeft}
        weak
        className="mt-4"
        testId="chat-company-people"
      />
    ) : null;
  const steps = cardSteps('find_routes', env);
  const subline = [
    industry,
    saved.length ? `${saved.length} saved to contact` : '',
    former.length ? `${former.length} used to work there` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <GlassCard kind="company">
      <div className="flex items-center gap-3">
        <CompanyLogo name={name} size={44} decorative />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[16.5px] font-semibold tracking-[-0.01em] truncate">{name}</span>
            {target && <Chip tone="accent">Target</Chip>}
          </div>
          {/* a phone wraps the line to a second one before it cuts any of its words (CA-23) */}
          {subline && <div className="text-[13px] text-ink-3 sm:truncate">{subline}</div>}
        </div>
        {env.href && <OpenInApp href={env.href} className="shrink-0 self-start" />}
      </div>
      {!unknown && !intro && (
        <dl className="mt-4 grid grid-cols-3 gap-3" data-testid="company-stats">
          {stats.map((s) => (
            <div key={s.label} className="min-w-0">
              <dt className="sr-only">{s.label}</dt>
              <dd className="text-[22px] font-semibold leading-none tabular">{s.n}</dd>
              <div className="mt-1 text-[12.5px] leading-snug text-ink-3 sm:truncate">{s.label}</div>
            </div>
          ))}
        </dl>
      )}
      {/* every way in is faint: the best people there to write to directly lead (from the lookup the answer ran) */}
      {!intro && weakPeople}
      {unknown ? (
        <p className="mt-3 text-ink-2" data-testid="company-unknown">
          {env.summary}
        </p>
      ) : intro ? (
        <>
          <p className="mt-3 text-[14px] text-ink" data-testid="company-intro-line">
            {env.summary}
          </p>
          <ul className="mt-3 divide-y divide-line-2 border-t border-line-2 -mx-1" data-testid="company-ways">
            {waysFold.shown.map((w) => {
              const p = me(w.person);
              // "via Kenji (a strong tie)" with the person to ask made a link to their page
              const rest = w.how.replace(/^via \S+\s*/, '');
              // "You know Chloé only slightly" on every row says what the line above already said once
              const saidAbove =
                w.kind !== 'warm' && /only slightly$/.test(w.how) && /only slightly/.test(env.summary);
              return (
                <li
                  key={p.id}
                  className="flex items-center gap-3 px-1 py-2.5"
                  data-testid={w.kind === 'warm' ? 'company-via' : 'company-known'}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />
                  <span className="min-w-0 flex-1">
                    <Link to={`/people/${p.id}`} className="text-[14px] font-medium hover:underline">
                      {p.displayName}
                    </Link>
                    {(p.headline || p.currentTitle) && (
                      <span className="text-[13px] text-ink-3" data-testid="company-known-line">
                        {' '}
                        {taglineOf({ headline: p.headline, title: p.currentTitle })}
                      </span>
                    )}
                    {!saidAbove && (
                      <span className="block text-[12.5px] text-ink-3" data-testid="company-way-how">
                        {w.kind === 'warm' && w.via ? (
                          <>
                            Through{' '}
                            <Link to={`/people/${w.via.id}`} className="hover:underline">
                              {w.via.name}
                            </Link>
                            {rest ? ` ${rest}` : ''}
                          </>
                        ) : (
                          w.how
                        )}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {waysFold.more}
          {weakPeople}
        </>
      ) : rows.length > 0 ? (
        <>
          <ul
            className="mt-4 divide-y divide-line-2 border-t border-line-2 -mx-1"
            data-testid="company-people"
          >
            {fold.shown.map((r) => {
              const p = me(r.p);
              return (
                <li
                  key={`${r.kind}:${p.id}`}
                  className="flex items-center gap-3 px-1 py-2.5"
                  data-testid={r.kind === 'via' ? 'company-via' : 'company-known'}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />
                  <span className="min-w-0 flex-1">
                    <Link
                      to={`/people/${p.id}`}
                      className="text-[14px] font-medium hover:underline"
                      data-testid="company-person-link"
                    >
                      {p.displayName}
                    </Link>
                    {/* who they say they are: everyone here works at the company, so the company is not the news */}
                    {(p.headline || p.currentTitle) && (
                      <span className="text-[13px] text-ink-3" data-testid="company-known-line">
                        {' '}
                        {taglineOf({ headline: p.headline, title: p.currentTitle })}
                      </span>
                    )}
                  </span>
                  <span>
                    {r.kind === 'via' ? (
                      <FaceStack
                        people={r.throughs.map((t) => {
                          const k = live?.byName.get(t);
                          return { name: t, id: k?.id, photoUrl: k?.photoUrl };
                        })}
                      />
                    ) : p.isAlumni ? (
                      <span className="text-[12.5px] text-ink-2">Alum</span>
                    ) : (
                      <ClosenessSignal value={closenessOf(p)} bare={faintOnce} />
                    )}
                  </span>
                  <Link
                    to={`/map?reach=${encodeURIComponent(p.id)}`}
                    className="shrink-0 text-[12.5px] text-ink-3 hover:text-ink hover:underline"
                    aria-label={`The ways to ${p.displayName}`}
                    data-testid="company-ways-in"
                  >
                    Ways in
                  </Link>
                </li>
              );
            })}
          </ul>
          {fold.more}
        </>
      ) : (
        <>
          <p className="mt-3 text-ink-2">{env.summary}</p>
          {/* no warm path: who Orbit found there on LinkedIn, from the lookup the answer already ran (never a second) */}
          {!warm.length && pathStrength !== 'weak' && (
            <CompanyPeopleFound company={name} search={false} className="mt-3" testId="chat-company-people" />
          )}
        </>
      )}
      <WarmIntros
        intros={warm}
        title="Intros you could ask for"
        company
        mapHref={`/map?reach=1&company=${encodeURIComponent(name)}`}
        divided
      />
      {/* the steps are what the student came for (write to the closest, ask for the intro); the Map is a quiet way
          to see them all, so it never sits above them as the one dark button that leaves the chat */}
      <NextSteps steps={steps} send={actions.send} />
      {(rows.length > 0 || intro) && !unknown && (
        <div className="mt-2.5">
          <Link
            to={`/map?reach=1&company=${encodeURIComponent(name)}`}
            className="text-[12.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline"
            data-testid="company-see-all"
          >
            See them on the map
          </Link>
        </div>
      )}
    </GlassCard>
  );
}

// ---------- settings, import, prep, list ----------

function SettingsCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const changes = readSettings(env.data);
  const fold = useFold(changes, 8);
  const steps = cardSteps('manage_target_company', env);
  if (!changes.length) return <Summary env={env} />;
  return (
    <GlassCard kind="settings">
      <CardHead title={firstSentence(env.summary)} href={env.href} />
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-0.5 text-[13px]">
        {fold.shown.map((c) => (
          <div key={c.label} className="flex items-baseline gap-2 min-w-0">
            <dt className="text-ink-3 shrink-0">{c.label}</dt>
            <dd className="font-medium min-w-0 truncate" title={c.to}>
              {c.from !== undefined && <span className="text-ink-3 line-through mr-1.5">{c.from}</span>}
              {c.to}
            </dd>
          </div>
        ))}
      </dl>
      {fold.more}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

/**
 * One setting and the way straight to it: what it is, what it holds now, and a single button that opens Settings at
 * that exact spot (the page scrolls to it and lights it up).
 */
function SettingLinkCard({ env }: { env: ResultEnvelope }) {
  const d = (unpack(env.data) ?? {}) as {
    id?: string;
    label?: string;
    section?: string;
    what?: string;
    now?: string;
    href?: string;
  };
  if (!d.label || !d.href) return <Summary env={env} />;
  return (
    <div
      className="my-3 flex flex-wrap items-center gap-x-4 gap-y-2.5 border-y border-line py-3 text-[13.5px]"
      data-testid="result-setting"
      data-setting={d.id}
    >
      <span
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-canvas-2 text-ink-2"
        aria-hidden
      >
        <SlidersHorizontal size={15} />
      </span>
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-ink">{d.label}</span>
          <span className="text-[12px] text-ink-3">Settings · {d.section}</span>
        </div>
        <div className="text-[12.5px] leading-[1.45] text-ink-3">
          {d.now ? <span className="text-ink-2">{d.now}. </span> : null}
          {d.what}
        </div>
      </div>
      <Link
        to={d.href}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-ink px-3.5 text-[12.5px] font-medium text-canvas hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        data-testid="setting-open"
      >
        Open {d.label} <ArrowUpRight size={13} aria-hidden />
      </Link>
    </div>
  );
}

function ImportCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { source, counts, lines } = readImport(env.data);
  const fold = useFold(lines);
  const steps = cardSteps('import_linkedin', env);
  return (
    <GlassCard kind="import">
      <CardHead
        title={source ? `Imported from ${source}` : 'Imported'}
        sub={counts.length ? firstSentence(env.summary) : undefined}
        href={env.href}
      />
      {counts.length ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {counts.map((c) => (
            <div key={c.label} className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-[16px] font-semibold tabular leading-tight">{c.value}</span>
              <span className="text-[12.5px] text-ink-3">{c.label}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-ink-2">{env.summary}</p>
      )}
      {lines.length > 0 && (
        <>
          <ul className="mt-1.5 text-[13px] text-ink-2 list-disc pl-4 space-y-0.5 marker:text-ink-3">
            {fold.shown.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {fold.more}
        </>
      )}
      <NextSteps steps={steps} send={actions.send} />
    </GlassCard>
  );
}

function PrepCard({ env }: { env: ResultEnvelope }) {
  const { person, when, summary, questions, facts } = readPrep(env.data);
  if (!person && !summary && !questions.length) return <Summary env={env} />;
  return (
    <GlassCard kind="prep">
      <CardHead
        lead={
          person ? (
            <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={24} />
          ) : undefined
        }
        title={person ? `Prep for ${person.displayName}` : 'Prep'}
        chip={
          when ? (
            <Chip tone="good">
              {new Date(when).toLocaleDateString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
              })}
            </Chip>
          ) : undefined
        }
        href={env.href}
      />
      {summary && <p className="text-[13px] text-ink-2">{summary}</p>}
      {facts.length > 0 && (
        <ul className="mt-1.5 text-[13px] text-ink-2 list-disc pl-4 space-y-0.5 marker:text-ink-3">
          {facts.slice(0, 4).map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {questions.length > 0 && (
        <Section title="Questions to ask">
          <ol className="text-[13px] list-decimal pl-5 space-y-0.5 marker:text-ink-3">
            {questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </Section>
      )}
    </GlassCard>
  );
}

function ListCard({ env, block, actions }: { env: ResultEnvelope; block: ToolBlock; actions: CardActions }) {
  const { title, items } = readList(env.data);
  const fold = useFold(items, 6);
  const picked = usePicked();
  // the chats and the week have cards of their own
  const chatRows = readChatsCard(env.data);
  if (chatRows?.length)
    return (
      <ChatsCard rows={chatRows} href={env.href} steps={cardSteps(block.toolName, env)} send={actions.send} />
    );
  const week = readWeekCard(env.data);
  if (week)
    return (
      <WeekCard week={week} href={env.href} steps={cardSteps(block.toolName, env)} send={actions.send} />
    );
  if (!items.length) return <Summary env={env} />;
  // a people search run through Find people's engine: the same table Discover draws
  const table = readPeopleTable(env.data);
  if (table) return <FoundTableCard env={env} block={block} table={table} />;
  // people found in a search: the people card's look, with the email and how sure it is
  if (isPeopleList(items))
    return <FoundPeopleCard env={env} block={block} items={items} title={title} actions={actions} />;
  const heading = title ?? firstSentence(env.summary);
  const steps = cardSteps(block.toolName, env);
  // rows that stand for people found in a search can be picked: added to People, with routes or a draft to each
  const pickable = items.filter((it) => !!it.id);
  const chosen = pickable.filter((it) => picked.has(it.id!));
  // someone found in a search goes by name alone (their title is on the card); the id finds them
  const rows: Picked[] = chosen.map((it) =>
    it.known
      ? { name: it.text, id: it.known }
      : { name: it.text.split(/,\s|\s\|\s|\s·\s/)[0]!.trim() || it.text, rec: it.id },
  );
  const pickedSteps = [addPicked(rows, 'routes'), addPicked(rows), addPicked(rows, 'drafts')].filter(
    (s): s is NextStep => !!s,
  );
  return (
    <GlassCard kind="list">
      <CardHead title={heading} href={env.href} />
      <ul className="divide-y divide-line-2" data-testid="list-rows">
        {fold.shown.map((it, i) => (
          <li
            key={i}
            className={cx('flex min-w-0 gap-2.5', it.avatar ? 'items-center py-1.5' : 'items-start py-1')}
          >
            {it.id && (
              <PickBox
                checked={picked.has(it.id)}
                onChange={(on) => picked.set(it.id!, on)}
                label={it.text}
              />
            )}
            {it.avatar ? (
              <Avatar name={it.avatar.name} src={it.avatar.src} id={`${it.avatar.name}-${i}`} size={28} />
            ) : (
              it.chip && (
                <Chip tone="neutral" className="mt-px">
                  {it.chip}
                </Chip>
              )
            )}
            <div className="min-w-0 flex-1 text-[13px] leading-snug">
              <div className="flex min-w-0 items-center gap-1.5">
                {it.href ? (
                  <Link to={it.href} className="truncate font-medium hover:underline">
                    {it.text}
                  </Link>
                ) : (
                  <span className={cx(it.avatar ? 'truncate font-medium' : 'min-w-0')}>{it.text}</span>
                )}
                {it.links.map((l) =>
                  /linkedin\.com/i.test(l.url) ? (
                    // a LinkedIn profile: its small blue mark beside the name, not a word in the line
                    <LinkedInMark key={l.url} url={l.url} name={it.text} testId="list-linkedin" />
                  ) : (
                    <a
                      key={l.url}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] text-ink-3 hover:text-ink"
                    >
                      {l.label}
                      <ArrowUpRight size={11} />
                    </a>
                  ),
                )}
              </div>
              {it.sub && <div className="line-clamp-1 text-[12.5px] text-ink-3">{it.sub}</div>}
            </div>
            {it.avatar && it.chip && <span className="label-mono shrink-0 !text-[10px]">{it.chip}</span>}
          </li>
        ))}
      </ul>
      {fold.more}
      {pickable.length > 1 && (
        <SelectionBar
          count={chosen.length}
          total={fold.shown.filter((it) => !!it.id).length}
          onAll={() => picked.setAll(fold.shown.filter((it) => !!it.id).map((it) => it.id!))}
          onClear={picked.clear}
          steps={pickedSteps}
          send={actions.send}
        />
      )}
      {!chosen.length && <NextSteps steps={steps} send={actions.send} />}
    </GlassCard>
  );
}

// ---------- text ----------

/** A plain answer, with the words to copy or the file to save when the result carries one. */
function TextResult({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { quote, file, warmUpFor, needsWay, wait } = readText(env.data);
  const [copied, setCopied] = useState(false);
  if (needsWay) return <NeedsWayCard person={needsWay} href={env.href} send={actions.send} />;
  // create_draft asks first: these say it to the student, in place of the sentence written for the model
  if (warmUpFor)
    return (
      <GlassCard kind="text">
        <CardHead
          lead={<Avatar name={warmUpFor.displayName} src={warmUpFor.photoUrl} id={warmUpFor.id} size={24} />}
          title={warmUpFor.displayName}
          chip={<Chip tone="neutral">LinkedIn only</Chip>}
          href={env.href}
        />
        <p className="text-[13px] text-ink-2">
          You have not talked yet. Cold notes get far more replies once your name is familiar, so Orbit
          suggests a short warm-up first: a few LinkedIn steps over a few days, then the message.
        </p>
        <NextSteps steps={cardSteps('create_draft', env)} send={actions.send} />
      </GlassCard>
    );
  if (wait)
    return (
      <GlassCard kind="text">
        <CardHead
          lead={
            <Avatar name={wait.person.displayName} src={wait.person.photoUrl} id={wait.person.id} size={24} />
          }
          title={wait.person.displayName}
          chip={wait.until ? <Chip tone="neutral">From {wait.until}</Chip> : undefined}
          href={env.href}
        />
        <p className="text-[13px] text-ink-2">
          {env.summary.replace(/\s*Pass a kind to write anyway\.?$/, '')}
        </p>
        <NextSteps steps={cardSteps('create_draft', env)} send={actions.send} />
      </GlassCard>
    );
  // something that needs an account: the card ends with the one thing to press (sign in, or what works without one)
  const next = (env.data as { next?: { href?: unknown; label?: unknown } } | null)?.next;
  if (next && typeof next.href === 'string' && typeof next.label === 'string')
    return (
      <GlassCard kind="text">
        <Markdown text={env.summary} className="text-[13.5px]" />
        <Link
          to={next.href}
          className="mt-2 inline-flex items-center h-8 px-3 rounded-[6px] bg-accent text-[#fdfcfc] text-[13px] font-medium hover:bg-accent-2"
          data-testid="needs-account-next"
        >
          {next.label}
        </Link>
      </GlassCard>
    );
  if (!quote && !file && !env.href) return <Markdown text={env.summary} className="my-2" />;
  return (
    <GlassCard kind="text">
      <div className="flex items-start gap-2">
        <Markdown text={env.summary} className="flex-1 min-w-0 text-[13.5px]" />
        <OpenInApp href={env.href} className="shrink-0 -mr-1.5 -my-0.5" />
      </div>
      {quote && (
        <div className="mt-1.5">
          <blockquote className="whitespace-pre-line rounded-[6px] bg-canvas-2 px-3 py-2 text-[13px]">
            {quote}
          </blockquote>
          <Button
            size="sm"
            className="mt-1.5"
            onClick={async () => setCopied(await copyText(quote))}
            data-testid="text-copy"
          >
            <Copy size={13} aria-hidden /> {copied ? 'Copied' : 'Copy text'}
          </Button>
        </div>
      )}
      {file && (
        <Button
          size="sm"
          className="mt-1.5"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([file.json], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
          data-testid="text-download"
        >
          <Download size={13} aria-hidden /> Save {file.name}
        </Button>
      )}
    </GlassCard>
  );
}

// ---------- approval ----------

/**
 * The approval sentence as a title and a line: "Send the thank-you to Lena Novak" over "opened in your mail app ...".
 * The first line of the message is left out: the message itself is right below.
 */
function splitIntent(text: string): { title: string; how?: string } {
  const at = text.indexOf(': ');
  if (at < 0) return { title: text };
  const how = text
    .slice(at + 2)
    .replace(/\.?\s*It starts: ".*$/s, '')
    .trim();
  return { title: text.slice(0, at), how: how ? how.charAt(0).toUpperCase() + how.slice(1) : undefined };
}

/**
 * A send waiting for the student (their pick, "summary with Send"): who it goes to, from where, the subject and when,
 * then Send and Not yet. The exact words open below for a read or a change before it goes.
 */
function SendSummary({
  draft,
  title,
  how,
  blocked,
  busy,
  error,
  onSend,
  cancel,
}: {
  draft: OutboundMessage;
  title: string;
  how?: string;
  blocked?: string;
  busy: boolean;
  error?: string;
  onSend: (edited?: { body: string; subject?: string }) => Promise<string | undefined>;
  cancel: ReactNode;
}) {
  const { user } = useSession();
  const person = useLiveQuery(() => db.people.get(draft.personId), [draft.personId]);
  const [open, setOpen] = useState(false);
  // no connection: Send waits and says why (the editor below says it itself once it is open)
  const offline = useSendWaitsOffline();
  const email = draft.channel === 'gmail';
  const name = person?.displayName ?? 'them';
  const rows: [string, ReactNode][] = [
    ['To', email ? (draft.toEmail ?? mailAddress(person) ?? name) : `${name} on LinkedIn`],
    ['From', email ? (user?.email ?? 'Your Gmail') : 'Your LinkedIn'],
    ...(email && draft.subject ? ([['Subject', draft.subject]] as [string, ReactNode][]) : []),
    ['When', how ?? 'Now'],
  ];
  return (
    <GlassCard kind="needs_confirmation" tone={blocked ? 'warn' : undefined}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-[15px] font-semibold leading-snug" data-testid="confirm-text" title={title}>
          {email ? `Send this email to ${name}?` : `Send this LinkedIn message to ${name}?`}
        </p>
        <Chip tone={blocked ? 'warn' : 'accent'}>Needs your approval</Chip>
      </div>
      <p className="sr-only">{title}</p>
      {blocked && (
        <p className="mt-1 text-[12.5px] text-warn flex items-start gap-1.5" data-testid="confirm-blocked">
          <TriangleAlert size={13} className="shrink-0 mt-0.5" aria-hidden /> {blocked}
        </p>
      )}
      <dl
        className="mt-3 divide-y divide-line-2 border-y border-line-2 text-[13.5px]"
        data-testid="confirm-facts"
      >
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 py-2">
            <dt className="w-20 shrink-0 text-ink-3">{k}</dt>
            <dd className="min-w-0 flex-1 truncate">{v}</dd>
          </div>
        ))}
      </dl>
      {open ? (
        <div className="mt-3" data-testid="confirm-exact">
          <DraftEditor
            draft={draft}
            compact
            thread
            busy={busy || !!blocked}
            approveLabel="Approve & send"
            onApprove={(body, subject) => onSend({ body, subject })}
            extraActions={cancel}
          />
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={!!blocked || offline}
            title={offline ? OFFLINE_SEND : undefined}
            onClick={() => void onSend()}
            data-testid="confirm-approve"
          >
            Send
          </Button>
          {cancel}
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 text-[12.5px] text-ink-2 hover:text-ink"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            data-testid="confirm-expand"
          >
            Read the exact text <ChevronDown size={13} aria-hidden />
          </button>
        </div>
      )}
      {offline && !open && (
        <p className="mt-2 text-[12.5px] text-ink-2" role="status" data-testid="confirm-offline">
          {OFFLINE_SEND}
        </p>
      )}
      {error && <p className="mt-2 text-[12.5px] text-bad">{error}</p>}
    </GlassCard>
  );
}

/** A risky action waits here: nothing runs until Approve. A blocked one says why and keeps Approve off. */
function ConfirmCard({
  block,
  env,
  actions,
}: {
  block: ToolBlock;
  env: ResultEnvelope;
  actions: CardActions;
}) {
  const c = readConfirm(env.data);
  const draft = useLiveDraft(c.draftId, c.draft);
  const owners = useContext(DraftOwnersContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const text = c.text ?? env.summary;
  if (block.status === 'approved' && block.outcome)
    return <Outcome env={block.outcome} block={block} actions={actions} />;
  const decided = block.status === 'cancelled' || block.status === 'approved';
  const owner = draft ? owners.get(draft.id) : undefined;
  const editable = !!draft && OPEN_DRAFT.has(draft.status) && (!owner || owner === block.toolUseId);
  const approve = async (edited?: { body: string; subject?: string }) => {
    setBusy(true);
    setError(undefined);
    try {
      const e = await actions.approve(block.toolUseId, edited);
      if (e) setError(e);
      return e;
    } finally {
      setBusy(false);
    }
  };
  const cancel = (
    <Button
      size="sm"
      variant={editable ? 'ghost' : 'secondary'}
      disabled={busy}
      onClick={() => actions.cancel(block.toolUseId)}
      data-testid="confirm-cancel"
    >
      Cancel
    </Button>
  );
  const { title, how } = editable ? splitIntent(text) : { title: text, how: undefined };
  if (editable && draft && !decided)
    return (
      <SendSummary
        draft={draft}
        title={title}
        how={how}
        blocked={c.blockedReason}
        busy={busy}
        error={error}
        onSend={(edited) => approve(edited)}
        cancel={cancel}
      />
    );
  return (
    <GlassCard kind="needs_confirmation" tone={c.blockedReason ? 'warn' : undefined}>
      <div className="flex items-start gap-2 mb-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Chip tone={c.blockedReason ? 'warn' : 'accent'}>Needs your approval</Chip>
          </div>
          <p
            className={cx('mt-1 font-medium', editable ? 'line-clamp-1' : !c.lines && 'line-clamp-3')}
            title={text}
            data-testid="confirm-text"
          >
            {title}
          </p>
          {c.lines && (
            <ul className="mt-1.5 space-y-0.5 text-[13px] text-ink-2" data-testid="confirm-lines">
              {c.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {how && (
            <p className="text-[12.5px] text-ink-3 line-clamp-1" title={how}>
              {how}
            </p>
          )}
          {c.blockedReason && (
            <p
              className="mt-1 text-[12.5px] text-warn flex items-start gap-1.5"
              data-testid="confirm-blocked"
            >
              <TriangleAlert size={13} className="shrink-0 mt-0.5" aria-hidden /> {c.blockedReason}
            </p>
          )}
        </div>
      </div>
      {editable && !decided && (
        <div className="mt-2">
          <DraftEditor
            draft={draft}
            compact
            thread
            busy={busy || !!c.blockedReason}
            approveLabel="Approve & send"
            onApprove={(body, subject) => approve({ body, subject })}
            extraActions={cancel}
          />
        </div>
      )}
      {decided ? (
        <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="confirm-decided">
          {block.status === 'cancelled' ? 'Cancelled. Nothing was changed.' : 'Approved.'}
        </p>
      ) : (
        (!editable || error) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {!editable && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy || !!c.blockedReason}
                title={c.blockedReason}
                onClick={() => approve()}
                data-testid="confirm-approve"
              >
                {c.approveLabel ?? 'Approve'}
              </Button>
            )}
            {!editable && cancel}
            {error && <span className="text-[12.5px] text-bad">{error}</span>}
          </div>
        )
      )}
    </GlassCard>
  );
}
