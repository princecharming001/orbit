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
  PACING_ENABLED,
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
import {
  Fragment as Frag,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import { copyText } from '../../../components/approve';
import { InPanel } from '../../../components/BackLink';
import { CompanyLogo } from '../../../components/CompanyLogo';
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
import { KIND_LABEL, SuggestionCard } from '../../../components/SuggestionCard';
import { TargetPlanCard } from '../../../components/TargetPlanCard';
import { usePeople } from '../../../db/rows';
import { db } from '../../../db/schema';
import { isMessageSuggestion } from '../../../engine/brief';
import { contactOf } from '../../../engine/contact';
import { conversationWith } from '../../../engine/conversation';
import { markPrepOpened } from '../../../engine/drafts';
import { mailAddress } from '../../../engine/mailAddress';
import { lastTouch as lastTouchOf, lastWarmUpStep, monthAndYear } from '../../../engine/search';
import { connectionNoteFor } from '../../../engine/send';
import { taglineOf } from '../../../engine/tagline';
import { RETIRED_CARD_KINDS } from '../../../engine/today';
import { introWay } from '../../../engine/warmIntros';
import { useSession } from '../../../state/session';
import { Avatar, Button, ChannelMark, Chip, cx, LinkedInMark, relDate, StateCard } from '../../../ui';
import { readClarify } from '../../clarify';
import { readOutreachData } from '../../tools/outreach';
import type { ResultEnvelope, StepRun } from '../../types';
import { Markdown } from '../Markdown';
import type { ToolBlock } from '../threadStore';
import { Choices, ChoicesContext } from './Choices';
import { ClarifyCard } from './Clarify';
import { companyView } from './companyView';
import { DraftQueue, type Group, type QueueItem } from './DraftQueue';
import { ChatsCard, WeekCard } from './goalCards';
import { MessagesCard, readMessages } from './MessagesCard';
import { NeedsWayCard } from './NeedsWay';
import { addPicked, type Picked, writeTo } from './next';
import { OutreachCard } from './outreach/OutreachCard';
import {
  closenessOf,
  FoundPeopleCard,
  FoundTableCard,
  isPeopleList,
  KnownPeopleCard,
  knowsWord,
} from './PeopleCards';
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
import { RoutesPlan, readSlots } from './RoutesPlan';
import { SendList } from './SendList';
import { SetupCard } from './Setup';
import { CardSuggestions } from './Suggestions';
import {
  type PersonView,
  type PipelineItem,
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
  readKeptPeopleTable,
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
  unpack,
  type WarmIntro,
} from './shapes';
import { cardSteps } from './steps';
import { readThread, ThreadCard } from './ThreadCard';
import { WarmUpResult, WriteHere } from './WriteHere';

export { GlassCard, hrefLabel, OpenInApp } from './parts';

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

function _closeness(strength: number): string {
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
      return r ? <PersonResult env={env} r={r} actions={actions} /> : <Summary env={env} />;
    }
    case 'people':
      return readPeople(d).length ? <KnownPeople env={env} actions={actions} /> : <Summary env={env} />;
    case 'people_table': {
      // the same table Discover's Find people draws, when the search came with one
      // (a search kept before it carried its table is drawn as the same table: never a list card of its own)
      const found = readPeopleTable(d) ?? readKeptPeopleTable(d);
      if (found) return <FoundTableCard env={env} block={block} table={found} />;
      // nobody to list: the sentence, and the reply goes on from there
      return <Summary env={env} />;
    }
    case 'outreach': {
      const data = readOutreachData(d);
      return data ? <OutreachCard data={data} block={block} send={actions.send} /> : <Summary env={env} />;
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
      return <PipelineCard env={env} block={block} actions={actions} />;
    case 'routes':
      return <RoutesCard env={env} actions={actions} />;
    case 'routes_many':
      return <RoutesManyCard env={env} actions={actions} />;
    case 'brief':
      return <BriefCard env={env} block={block} actions={actions} />;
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
      return <PrepText env={env} />;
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

/** What the last touch was, when it only went one way. */
const LAST_WORDS: Record<string, string> = {
  reached_out: 'You wrote',
  they_wrote: 'They wrote',
  group: 'In a group',
};

/** Who they are, two lines at first. "Show more" is there only when lines are hidden at this width. */
function Bio({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [open, text]);
  return (
    <div className="mt-3 text-[13px]">
      <p
        ref={ref}
        className={cx('text-ink-2 [overflow-wrap:anywhere]', open ? 'whitespace-pre-line' : 'line-clamp-2')}
        data-testid="person-bio"
      >
        {text}
      </p>
      {(cut || open) && (
        <button
          type="button"
          className="mt-1 font-medium text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-[4px]"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          data-testid="person-bio-more"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

function PersonCard({ env, r, actions }: { env: ResultEnvelope; r: PersonView; actions: CardActions }) {
  const { person, chat, facts, stageLabel, questions, summary, timeline, connections, notes } = r;
  const stage = chat ? STAGE_LABELS[chat.stage] : stageLabel;
  // the same words as the People list and the person page: a last touch only when one was logged, else the warm-up
  // step that was done, else the day they connected on LinkedIn (never "last contact" from a connect date, NU-13)
  const touched = lastTouchOf(person);
  const step = lastWarmUpStep(chat);
  const connected = monthAndYear(person.linkedinConnectedOn);
  const when: [string, string] = r.nextMeeting
    ? ['Meeting', r.nextMeeting]
    : touched
      ? [
          LAST_WORDS[contactOf(person, chat ?? undefined).state ?? 'talked'] ?? 'Last talked',
          relDate(touched),
        ]
      : step
        ? [step.words, relDate(step.at)]
        : connected
          ? ['Connected', connected]
          : ['Last talked', 'Not yet'];
  const where: [string, string] | undefined = person.school
    ? ['School', person.school]
    : person.location
      ? ['Location', person.location]
      : undefined;
  const strip: [string, string][] = [['Stage', stage ?? 'No chat yet'], when, ...(where ? [where] : [])];
  const role =
    person.currentTitle && person.currentOrganizationRaw
      ? `${person.currentTitle} · ${person.currentOrganizationRaw}`
      : (person.currentTitle ?? person.headline ?? person.currentOrganizationRaw);
  const [allFacts, setAllFacts] = useState(false);
  const timeFold = useFold(timeline, 3);
  const whoFold = useFold(connections, 4);
  const noteFold = useFold(notes, 2);
  // the tool shortens its copy for the model; the person's own row holds the whole text
  const bio = person.summary ?? summary;
  const steps = cardSteps('get_person', env);
  const score = closenessOf(person);
  const linkedin =
    person.linkedinUrl ??
    (person.linkedinSlug ? `https://www.linkedin.com/in/${person.linkedinSlug}` : undefined);
  const email = person.primaryEmail ?? person.emails?.[0];
  const link =
    'inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-line px-3 text-[12.5px] font-medium hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40';
  return (
    <GlassCard kind="person">
      <div className="flex items-center gap-4">
        {/* how close they are, as a ring around their face with the number under it */}
        <span
          className="relative inline-flex h-[72px] w-[72px] shrink-0 items-center justify-center"
          role="img"
          aria-label={`${knowsWord(score)}: ${score} of 100`}
          data-testid="person-ring"
        >
          <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
            <circle cx="18" cy="18" r="17" fill="none" className="stroke-line-2" strokeWidth="2" />
            <circle
              cx="18"
              cy="18"
              r="17"
              fill="none"
              className="stroke-accent"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${(score / 100) * 106.8} 106.8`}
            />
          </svg>
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={60} />
          {score > 0 && (
            <span className="absolute -bottom-1.5 rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white tabular">
              {score}
            </span>
          )}
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <Link
            to={env.href ?? `/people/${person.id}`}
            className="block truncate text-[17px] font-semibold hover:underline underline-offset-2"
            data-testid="open-in-app"
          >
            {person.displayName}
          </Link>
          {role && <div className="mt-1 truncate text-[13px] text-ink-2">{role}</div>}
          {(linkedin || email) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {linkedin && (
                <a
                  href={linkedin}
                  target="_blank"
                  rel="noreferrer"
                  className={link}
                  data-testid="person-linkedin"
                >
                  <ChannelMark channel="linkedin" size={15} />
                  LinkedIn
                </a>
              )}
              {email && (
                <a
                  href={`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={link}
                  data-testid="person-gmail"
                >
                  <ChannelMark channel="gmail" size={15} />
                  Gmail
                </a>
              )}
            </div>
          )}
        </div>
        {person.currentOrganizationRaw && (
          <CompanyLogo name={person.currentOrganizationRaw} size={40} className="shrink-0" />
        )}
      </div>
      <dl
        className="mt-4 grid divide-x divide-line-2 border-y border-line-2 py-2.5 text-center"
        style={{ gridTemplateColumns: `repeat(${strip.length}, minmax(0, 1fr))` }}
        data-testid="person-strip"
      >
        {strip.map(([label, value]) => (
          <div key={label} className="min-w-0 px-2 flex flex-col-reverse">
            <dt className="text-[11px] text-ink-3">{label}</dt>
            {/* a long school or place takes a second line instead of being cut */}
            <dd className="my-auto text-[13.5px] font-semibold leading-snug [overflow-wrap:anywhere]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {facts.length > 0 ? (
        <div className="mt-3 space-y-1.5">
          <ul className="space-y-1.5">
            {(allFacts ? facts : facts.slice(0, 2)).map((f) => (
              <li key={f} className="border-l-2 border-line pl-2.5 text-[13px] text-ink-2">
                {f}
              </li>
            ))}
          </ul>
          {facts.length > 2 && (
            <button
              type="button"
              onClick={() => setAllFacts((v) => !v)}
              aria-expanded={allFacts}
              className="pl-3 text-[12.5px] text-ink-3 hover:text-ink rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="person-more-notes"
            >
              {allFacts
                ? 'Show fewer'
                : `${facts.length - 2} more ${facts.length - 2 === 1 ? 'note' : 'notes'}`}
            </button>
          )}
        </div>
      ) : (
        bio && <Bio text={bio} />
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
  // with pacing on, Send all shows its plan of days first, which the older list draws (docs/pacing.md)
  if (PACING_ENABLED && (made || askedAll) && drafts.length)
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
  // the drafts waiting, grouped by who is waiting on whom; one opens with everyone's face above it
  return (
    <>
      <DraftQueue
        kind="drafts"
        items={drafts.map((d) => ({ id: d.id, testId: 'drafts-row' }))}
        origin={block.toolUseId}
        actions={actions}
        aside={<OpenInApp href={env.href ?? '/inbox'} className="-my-1 -mr-1.5" />}
        sendAll={askedAll ? 'asked' : true}
      />
      {skippedLine}
      <NextSteps steps={steps} send={actions.send} />
    </>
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

/** The chats' headings, in the drafts list's style: who is waiting on whom, by stage. */
const CHAT_GROUPS = [
  'Gone quiet',
  'Waiting on you',
  'Booked',
  'Waiting on them',
  'Warming up',
  'Keep warm',
  'Closed',
];
function chatGroup(stage: string | undefined, quiet: boolean | undefined): string {
  if (quiet) return 'Gone quiet';
  if (stage === 'replied' || stage === 'scheduling') return 'Waiting on you';
  if (stage === 'scheduled') return 'Booked';
  if (stage === 'outreach_sent') return 'Waiting on them';
  if (stage === 'identified' || stage === 'warming') return 'Warming up';
  if (stage === 'declined' || stage === 'no_response' || stage === 'archived') return 'Closed';
  return 'Keep warm';
}

/** The chats (all of them, one stage, or the quiet ones) in the drafts list's own card: a row opens under the faces. */
function PipelineCard({
  env,
  block,
  actions,
}: {
  env: ResultEnvelope;
  block: ToolBlock;
  actions: CardActions;
}) {
  const { items } = readPipeline(env.data);
  // the chats with a message already written open as that draft, exactly as in the drafts list
  const ids = items.map((x) => x.person.id);
  const written = useLiveQuery(async () => {
    const wanted = new Set(ids);
    const cards = await db.suggestions
      .filter(
        (x) => x.status === 'pending' && !!x.outboundMessageId && !!x.personId && wanted.has(x.personId),
      )
      .toArray();
    return new Map(cards.map((x) => [x.personId!, x.outboundMessageId!]));
  }, [ids.join(',')]);
  if (!items.length) return <Summary env={env} />;
  const steps = cardSteps('list_pipeline', env);
  return (
    <>
      <DraftQueue
        kind="pipeline"
        groups={CHAT_GROUPS}
        items={items.map((x) => {
          const draft = written?.get(x.person.id);
          const group = chatGroup(x.stage, x.quiet);
          if (draft) return { id: x.person.id, draftId: draft, testId: 'pipeline-row', group };
          return {
            id: x.person.id,
            testId: 'pipeline-row',
            other: {
              personId: x.person.id,
              person: x.person,
              name: x.person.displayName,
              group,
              label: stageText(x.stage, x.stageLabel),
              body: <ChatOpen item={x} actions={actions} />,
            },
          };
        })}
        origin={block.toolUseId}
        actions={actions}
        aside={<OpenInApp href={env.href ?? '/people?view=board'} className="-my-1 -mr-1.5" />}
      />
      <NextSteps steps={steps} send={actions.send} />
    </>
  );
}

/** What an open chat has: where it stands, then its card for today (the draft included), or the way to write. */
function ChatOpen({ item, actions }: { item: PipelineItem; actions: CardActions }) {
  const { person, nextStep, quiet, youWroteOn } = item;
  // null once read and nothing is waiting, so the write button never flashes before the card
  const card = useLiveQuery(
    async () =>
      (await db.suggestions.filter((x) => x.personId === person.id && x.status === 'pending').toArray()).find(
        (x) => !RETIRED_CARD_KINDS.has(x.kind),
      ) ?? null,
    [person.id],
  );
  const line =
    quiet && youWroteOn ? `No reply since ${youWroteOn}` : nextStep ? `Next: ${nextStep}` : undefined;
  return (
    <div data-testid="chat-open">
      {line && <p className="text-[13.5px] text-ink-2">{line}</p>}
      {card ? (
        <div className="mt-2">
          <BriefOpen s={card} />
        </div>
      ) : (
        card === null && (
          <CardSuggestions
            steps={[writeTo(person.displayName, quiet ? 'bump' : undefined, person.id)]}
            send={actions.send}
          />
        )
      )}
    </div>
  );
}

// ---------- routes ----------

/**
 * One person's routes: the Map's route cards (RoutesPlan), the person once at the top. Beside the chat a button's draft
 * is written right under the person; in the thread it opens beside the chat. Intro chains and a list of people to
 * pick from (a name that fits several) keep their own list.
 */
function RoutesCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const inPanel = useContext(InPanel);
  const entry = readRoutes(env.data);
  const candidates = readPeople(env.data);
  if (entry.to && !entry.stories.length && !candidates.length)
    return (
      <GlassCard kind="routes">
        <RoutesPlan slots={[{ entry }]} actions={actions} place={inPanel ? 'inline' : 'panel'} />
      </GlassCard>
    );
  return <RoutesList env={env} actions={actions} />;
}

/** A routes answer with no one person to route to: the intro chains Orbit found, or the people a name could be. */
function RoutesList({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { to, stories, warmIntros } = readRoutes(env.data);
  const candidates = readPeople(env.data);
  const storyFold = useFold(stories);
  const peopleFold = useFold(candidates);
  if (!stories.length && !warmIntros.length) {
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
  return (
    <GlassCard kind="routes">
      <CardHead
        lead={to ? <Avatar name={to.displayName} src={to.photoUrl} id={to.id} size={32} /> : undefined}
        title={to ? `Routes to ${to.displayName}` : firstSentence(env.summary)}
        href={to ? `/map?reach=${encodeURIComponent(to.id)}` : env.href}
        hrefText={to ? 'Show on map' : undefined}
      />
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
      {stories.length === 0 && <p className="text-ink-2">{env.summary}</p>}
      <WarmIntros intros={warmIntros} divided={stories.length > 0} />
      <NextSteps steps={cardSteps('find_routes', env)} send={actions.send} />
    </GlassCard>
  );
}

/**
 * Routes to several people at once (the people picked on a list): RoutesPlan, a block per person drawn with the Map's
 * route cards, the draft written right under them. In the side panel the panel's title heads it.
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
export function WarmIntros({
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

/** Where a card of the day sits in Today's list: the same groups the drafts are sorted into. */
function briefGroup(kind: Suggestion['kind']): Group {
  if (kind === 'needs_you' || kind === 'schedule_confirm' || kind.startsWith('confirm_'))
    return 'Waiting on you';
  if (kind === 'prep_brief') return 'Prep';
  if (kind === 'new_outreach') return 'New people';
  return 'Keep warm';
}

/**
 * The question someone asked, in their words. Hover (a tap on a phone) shows the last few messages with them, and a
 * press inside opens the conversation. No title attribute: the browser's own tooltip lagged behind the pointer.
 */
function AskedLine({ s }: { s: Suggestion }) {
  const q = useAskedQuestion(s);
  const line = (
    <p className="mb-2 text-[13.5px] text-ink cursor-default" data-testid="brief-asked">
      Asked: "{q}"
    </p>
  );
  return s.personId ? (
    <ConversationPeek personId={s.personId} className="min-w-0">
      {line}
    </ConversationPeek>
  ) : (
    line
  );
}

/** What a card of the day with no draft opens to, under the faces: the prep, the question, or the card itself. */
function BriefOpen({ s }: { s: Suggestion }) {
  const openPrep = useOpenPrep();
  return (
    <div data-testid="brief-body">
      {s.kind === 'prep_brief' && s.personId ? (
        <>
          <p className="text-[13.5px] text-ink-2">{s.reasonText}</p>
          <Button
            size="sm"
            variant="primary"
            className="mt-2"
            data-testid="brief-prep"
            onClick={async () => {
              await markPrepOpened(s.id);
              openPrep(s.personId!);
            }}
          >
            Open the prep
          </Button>
        </>
      ) : s.kind === 'needs_you' && !s.payload.closed ? (
        <>
          <AskedLine s={s} />
          <NeedsYouCard s={s} compact bare />
        </>
      ) : (
        <SuggestionCard s={s} defaultOpen />
      )}
    </div>
  );
}

/**
 * The day's cards in the drafts list's own card (DraftQueue), read live from the database: the drafted messages, and
 * beside them what to decide and what to prep. It works as the drafts list does: a row opens under a row of faces.
 */
function BriefCard({ env, block, actions }: { env: ResultEnvelope; block: ToolBlock; actions: CardActions }) {
  const { suggestions, ids, todayIds } = readSuggestions(env.data);
  const live = useLiveQuery(
    async () => (ids.length ? (await db.suggestions.bulkGet(ids)).filter((x): x is Suggestion => !!x) : []),
    [ids.join(',')],
  );
  // the messages shown with their draft: one stays after it is sent, saying so, instead of vanishing
  const shownDrafts = useRef<string[]>([]);
  // the cards as the result carried them, each replaced by its live row once read: one row per card, never both
  const byId = new Map<string, Suggestion>();
  for (const x of [...suggestions, ...(live ?? [])]) byId.set(x.id, x);
  const today = new Set(todayIds);
  const pending = [...byId.values()].filter(
    (x) => x.status === 'pending' && (!todayIds.length || today.has(x.id)) && !RETIRED_CARD_KINDS.has(x.kind),
  );
  const hasDraft = (x: Suggestion) => isMessageSuggestion(x.kind) && !!x.outboundMessageId;
  for (const x of pending)
    if (hasDraft(x) && !shownDrafts.current.includes(x.id)) shownDrafts.current.push(x.id);
  const drafted = shownDrafts.current.map((id) => byId.get(id)).filter((x): x is Suggestion => !!x);
  const others = pending.filter((x) => !hasDraft(x) && !shownDrafts.current.includes(x.id));
  if (!drafted.length && !others.length) return <Summary env={env} />;
  // the questions someone asked lead their group
  const items: QueueItem[] = [
    ...others.filter((x) => x.kind === 'needs_you'),
    ...others.filter((x) => x.kind !== 'needs_you'),
  ].map((x) => ({
    id: x.id,
    testId: `suggestion-${x.kind}`,
    other: {
      personId: x.personId,
      name: x.payload.personName as string | undefined,
      group: briefGroup(x.kind),
      label: KIND_LABEL[x.kind]?.label,
      body: <BriefOpen s={x} />,
    },
  }));
  items.push(...drafted.map((x) => ({ id: x.outboundMessageId!, testId: `suggestion-${x.kind}` })));
  // messages with no card here (one started, one opened, a batch) are in Drafts
  const rest = readBriefExtras(env.data).toSend?.extra ?? 0;
  return (
    <div data-testid="result-brief">
      <DraftQueue
        kind="brief-list"
        items={items}
        origin={block.toolUseId}
        actions={actions}
        aside={
          <Link
            to="/inbox"
            className="inline-flex items-center gap-0.5 h-7 px-2 -my-1 -mr-1.5 rounded-[6px] text-[12.5px] font-medium text-ink-3 hover:text-ink hover:bg-canvas-2 shrink-0"
            data-testid="brief-more"
          >
            {rest > 0 ? `${rest} more in Drafts` : 'Drafts'}
            <ArrowUpRight size={13} aria-hidden />
          </Link>
        }
      />
    </div>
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
          className="flex rounded-full ring-2 ring-canvas"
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
/** One person on the company card, and who the student would go through to reach them. */
interface CompanyRow {
  p: Person;
  via?: { name: string; id?: string };
  cold?: boolean;
}

/** The rows the card shows before the faces of the rest. */
const COMPANY_SHOWN = 3;

function CompanyCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const { name, people: peopleSaid, via: viaSaid, focus, known: companyKnown, ways } = readCompany(env.data);
  // each person once, under the closest tie (CH-15)
  const {
    known: people,
    reached,
    warm,
  } = useMemo(() => companyView(peopleSaid, viaSaid, readWarmIntros(env.data), name), [env.data]);
  const { waysIn: pathStrength, longShots } =
    (unpack(env.data) as { waysIn?: string; longShots?: string[] } | undefined) ?? {};
  // an ask for a way in leads with the best ways in, strongest first
  const intro = focus === 'intro' && ways.length > 0;
  const rows: CompanyRow[] = intro
    ? ways.map((w) => ({
        p: w.person,
        via: w.kind === 'warm' && w.via ? w.via : undefined,
        cold: w.kind === 'cold',
      }))
    : [
        ...people.map((p) => ({ p })),
        ...reached.map((r) => ({ p: r.target, via: r.throughs[0] ? { name: r.throughs[0] } : undefined })),
      ];
  const [all, setAll] = useState(false);
  // the people as Orbit has them now (photo, title), and the ones a path goes through, by id or name
  const throughNames = [...new Set(rows.flatMap((r) => (r.via ? [r.via.name] : [])))];
  const { userId } = useSession();
  const everyone = usePeople(userId ?? undefined);
  const live = useMemo(() => {
    if (!everyone) return undefined;
    const wanted = new Set(throughNames);
    const byName = new Map<string, Person>();
    if (wanted.size)
      for (const p of everyone.list)
        if (wanted.has(p.displayName) && !byName.has(p.displayName)) byName.set(p.displayName, p);
    return { byId: everyone.byId, byName };
  }, [everyone, throughNames.join(',')]);
  if (!name) return <Summary env={env} />;
  // Orbit has nothing on this name: said in words, with no card to put a slip on
  if (companyKnown === false)
    return (
      <p className="my-2" data-testid="company-unknown">
        {env.summary}
      </p>
    );
  const me = (p: Person) => ({ ...p, ...(live?.byId.get(p.id) ?? {}) }) as Person;
  const through = (r: CompanyRow) => r.via && (live?.byName.get(r.via.name) ?? undefined);
  const throughs = rows.filter((r) => r.via).length;
  const counted =
    throughs === rows.length && throughs > 0
      ? `${throughs} warm ${throughs === 1 ? 'path' : 'paths'}`
      : throughs > 0
        ? `${rows.length} ways in`
        : `${rows.length} you know`;
  const shown = all ? rows : rows.slice(0, COMPANY_SHOWN);
  const rest = rows.slice(COMPANY_SHOWN);
  // the other places to look, when every way in is faint or there is none
  const elsewhere =
    pathStrength === 'weak' ? (
      <CompanyPeopleFound
        company={name}
        search={false}
        longShots={longShots}
        weak
        className="mt-4"
        testId="chat-company-people"
      />
    ) : !rows.length && !warm.length ? (
      <CompanyPeopleFound company={name} search={false} className="mt-3" testId="chat-company-people" />
    ) : null;
  const steps = cardSteps('find_routes', env);
  return (
    <GlassCard kind="company">
      <div className="flex items-center gap-3">
        <CompanyLogo name={name} size={28} decorative />
        {env.href ? (
          <Link
            to={env.href}
            className="min-w-0 flex-1 truncate text-[16px] font-semibold hover:underline underline-offset-2"
            data-testid="open-in-app"
          >
            {name}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[16px] font-semibold">{name}</span>
        )}
        {rows.length > 0 && (
          <span className="shrink-0 text-[13.5px] text-ink-3" data-testid="company-count">
            {counted}
          </span>
        )}
      </div>
      {rows.length > 0 ? (
        <ul className="mt-2" data-testid="company-people">
          {shown.map((r) => {
            const p = me(r.p);
            const hop = through(r);
            const role = p.currentTitle
              ? `${p.currentTitle} at ${name}`
              : p.headline
                ? taglineOf({ headline: p.headline })
                : name;
            return (
              <li
                key={p.id}
                className="flex items-center gap-3 py-2"
                data-testid={r.via ? 'company-via' : 'company-known'}
              >
                <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={48} />
                <span className="min-w-0 flex-1 leading-snug">
                  <Link
                    to={`/people/${p.id}`}
                    className="block truncate text-[15.5px] font-medium hover:underline underline-offset-2"
                    data-testid="company-person-link"
                  >
                    {p.displayName}
                  </Link>
                  <span className="block truncate text-[13.5px] text-ink-3" data-testid="company-known-line">
                    {role}
                  </span>
                </span>
                {r.via ? (
                  <span
                    className="flex shrink-0 items-center gap-2 text-[13.5px]"
                    data-testid="company-through"
                  >
                    <span className="text-ink-3">via</span>
                    <Avatar
                      name={r.via.name}
                      src={hop?.photoUrl}
                      id={hop?.id ?? r.via.id ?? r.via.name}
                      size={28}
                    />
                    {(hop?.id ?? r.via.id) ? (
                      <Link to={`/people/${hop?.id ?? r.via.id}`} className="font-medium hover:underline">
                        {r.via.name.split(' ')[0]}
                      </Link>
                    ) : (
                      <span className="font-medium">{r.via.name.split(' ')[0]}</span>
                    )}
                  </span>
                ) : (
                  <span className="shrink-0 text-[13px] text-ink-3">
                    {r.cold
                      ? 'No tie yet'
                      : p.isAlumni
                        ? 'Alum'
                        : throughs > 0
                          ? 'You know them'
                          : knowsWord(closenessOf(p))}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-3 text-ink-2">{env.summary}</p>
      )}
      {rows.length > 0 && (
        <div className="mt-2 border-t border-line-2 pt-2.5 flex items-center gap-3">
          {rest.length > 0 && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              aria-expanded={all}
              className="flex min-w-0 items-center gap-3 rounded-[8px] text-[13.5px] text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="company-more"
            >
              {all ? (
                'Show fewer'
              ) : (
                <>
                  <span className="flex shrink-0" aria-hidden>
                    {rest.slice(0, 4).map((r, i) => {
                      const p = me(r.p);
                      return (
                        <span
                          key={p.id}
                          className="flex rounded-full ring-2 ring-white"
                          style={{ marginLeft: i ? -8 : 0 }}
                        >
                          <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />
                        </span>
                      );
                    })}
                  </span>
                  <span className="truncate">{rest.length} more you can reach</span>
                </>
              )}
            </button>
          )}
          <Link
            to={`/map?reach=1&company=${encodeURIComponent(name)}`}
            className="ml-auto shrink-0 text-[12.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline"
            data-testid="company-see-all"
          >
            Map
          </Link>
        </div>
      )}
      {elsewhere}
      <WarmIntros
        intros={warm}
        title="Intros you could ask for"
        company
        mapHref={`/map?reach=1&company=${encodeURIComponent(name)}`}
        divided
      />
      <NextSteps steps={steps} send={actions.send} />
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

/** An ask to get ready for a chat: "prep me for …", "what should I ask …", "questions for …". */
const PREP_ASK = /\bprep(?:are)?\b|\bwhat (?:should|do|can) i ask\b|\bquestions? (?:to ask|for)\b/i;

/** A person looked up to prep for a chat is answered in words; asked about anyway, they are a card. */
function PersonResult({ env, r, actions }: { env: ResultEnvelope; r: PersonView; actions: CardActions }) {
  const { askText } = useContext(ChoicesContext);
  if (!r.questions.length || !PREP_ASK.test(askText ?? ''))
    return <PersonCard env={env} r={r} actions={actions} />;
  return (
    <PrepAnswer
      name={r.person.firstName}
      intro={r.summary ?? r.facts[0]}
      questions={r.questions}
      steps={cardSteps('get_person', env)}
      send={actions.send}
    />
  );
}

/** Prep in the chat is plain text, like anything else Orbit says: who they are, then what to ask. No card. */
function PrepAnswer({
  name,
  intro,
  questions,
  steps,
  send,
}: {
  name?: string;
  intro?: string;
  questions: string[];
  steps: NextStep[];
  send: CardActions['send'];
}) {
  return (
    <div className="my-2 space-y-2" data-testid="prep-answer">
      {intro && <p>{intro}</p>}
      {questions.length > 0 && (
        <>
          <p>{name ? `Questions to ask ${name}:` : 'Questions to ask:'}</p>
          <ol className="list-decimal pl-5 space-y-1 marker:text-ink-3">
            {questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </>
      )}
      <NextSteps steps={steps} send={send} />
    </div>
  );
}

/** The questions the assistant picked, in words. */
function PrepText({ env }: { env: ResultEnvelope }) {
  const { person, summary, questions } = readPrep(env.data);
  if (!summary && !questions.length) return <Summary env={env} />;
  return (
    <div data-testid="result-prep">
      <PrepAnswer
        name={person?.firstName}
        intro={summary}
        questions={questions}
        steps={[]}
        send={async () => {}}
      />
    </div>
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
  const { quote, file, warmUpFor, warmUp, needsWay, wait } = readText(env.data);
  const [copied, setCopied] = useState(false);
  if (needsWay) return <NeedsWayCard person={needsWay} href={env.href} send={actions.send} />;
  // the message, or the warm-up holding it, is always in the card itself (WriteHere.tsx)
  const draw = (written: ResultEnvelope, toolUseId: string) => (
    <DraftCard
      env={written}
      block={{ type: 'tool', toolUseId, toolName: 'create_draft', status: 'done', envelope: written }}
      actions={actions}
    />
  );
  const write = (person: Person, text: string, kind?: string) => (
    <WriteHere
      person={person}
      text={text}
      input={kind ? { kind } : {}}
      href={env.href}
      send={actions.send}
      draw={draw}
    />
  );
  if (warmUp) {
    const plain = write(warmUp.person, warmUp.started ? 'This warm-up is over.' : env.summary);
    return warmUp.started ? <WarmUpResult personId={warmUp.person.id} fallback={plain} /> : plain;
  }
  if (warmUpFor) return write(warmUpFor, 'You have not talked yet.');
  if (wait)
    return write(
      wait.person,
      env.summary.replace(/\s*Pass a kind to write anyway\.?$/, ''),
      wait.reason === 'too_soon' || wait.reason === 'away' ? 'bump' : 'nurture',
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
  // a short answer is chat text, not a card: "You already thanked Maya…", "No goals yet…", where a setting lives.
  // Its page, when it has one, is a quiet link after the words.
  if (!quote && !file)
    return (
      <div className="my-2 flex flex-wrap items-baseline gap-x-1" data-testid="text-answer">
        <Markdown text={env.summary} className="min-w-0" />
        <OpenInApp href={env.href} className="-my-1 -ml-1" />
      </div>
    );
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
