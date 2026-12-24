import { ArrowDown, CircleDashed } from 'lucide-react';
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import { NextChatLine } from '../../components/NextChatLine';
import {
  EMPTY_HOME_LINE,
  firstRunChips,
  firstStepId,
  useFirstTarget,
  withFirstStep,
} from '../../components/onboarding/firstStep';
import { ReadinessBanner } from '../../components/sync/ReadinessChip';
import { usePeople } from '../../db/rows';
import { isAccountMode } from '../../integrations/orbitApi';
import { subscribePrefs } from '../../integrations/prefs';
import { afterOpen } from '../../lib/afterOpen';
import { arrives } from '../../lib/arrives';
import { useSession } from '../../state/session';
import { cx, useToast } from '../../ui';
import { chipRows, homeChips } from '../agent/chipList';
import { useChatEngine } from '../engineContext';
import { Composer } from './Composer';
import { ConnectStrip, useConnectStripDismissed } from './ConnectStrip';
import { homeStatusLine, useHomeStatus } from './homeStatus';
import type { ThreadActions } from './Thread';
import { threadActions, useThread, useThreadPart } from './threadStore';
import { lastAsk, useThreadScroll } from './useThreadScroll';

// the thread carries every card the chat can show, and a new chat shows none of them: it is downloaded once the home is
// up (or at once when a chat opens on one), with the plan for a pasted job and the phone's status line
const loadThread = arrives(() => import('./Thread'), 'Thread');
const Thread = lazy(() => loadThread().then((m) => ({ default: m.Thread })));
const loadPlan = arrives(() => import('../../components/CurrentJobPlan'), 'CurrentJobPlan');
const CurrentJobPlan = lazy(() => loadPlan().then((m) => ({ default: m.CurrentJobPlan })));
const loadActivity = arrives(() => import('../../components/ActivityLine'), 'ActivityLine');
const ActivityLine = lazy(() => loadActivity().then((m) => ({ default: m.ActivityLine })));

export const DISCLAIMER = 'Orbit can make mistakes. Nothing is sent without your approval.';
export const TEMPORARY_LINE =
  'Not saved to your history, and Orbit won\u2019t remember anything from it. Gone when you close the tab.';
// a temporary chat sits on a slightly warmer page (ChatGPT dims, Claude's incognito goes dashed: this does a little of
// both); ink-3 still reads at AA on it
const TEMPORARY_PAGE = { '--color-page': '#f9f8f6' } as CSSProperties;

/** The chat home: greeting, composer and chips, then the thread once the first message is sent. */
export function ChatHome() {
  const { user } = useSession();
  const engine = useChatEngine();
  // not the turns: an answer being written draws the conversation (below), never the message box or the page around it
  const thread = useThreadPart((t) => ({
    conversation: t.conversation,
    temporary: t.temporary,
    running: t.running,
    inConversation: t.turns.length > 0,
  }));
  const toast = useToast();
  const actions = useMemo(() => threadActions(engine), [engine]);
  const status = useHomeStatus();
  const [stripDismissed, dismissStrip] = useConnectStripDismissed(user?.id);
  // an account with nobody in it gets three starter chips; the full set comes once there are people
  // with nobody in it yet, the chip for the company they named in setup comes first, filled: do this one first
  const firstTarget = useFirstTarget(user?.id);
  const chips = status.ready
    ? firstRunChips(
        withFirstStep(homeChips(engine.chips(), status.empty), status.empty, firstTarget),
        status.empty,
      )
    : [];
  const primaryChip = firstStepId(chips, status.empty && !status.demo);
  const statusLine = homeStatusLine(status);
  // nobody in the account yet (and not the sample student): one line that says what to do first
  const emptyLine = status.ready && status.empty && !status.demo ? EMPTY_HOME_LINE : undefined;
  // people who came in from a LinkedIn file mean LinkedIn is in, even before the saved record is read back (V-14)
  const imported = useImportedFromLinkedIn(user?.id);
  const linkedin = status.linkedin || imported;
  const showStrip =
    status.ready &&
    !status.demo &&
    !stripDismissed &&
    (!linkedin || (!status.gmail && status.gmailAvailable !== false));
  // the key note under the composer follows the saved key (removed or replaced in a card), which Dexie does not watch
  const [, keyChanged] = useState(0);
  useEffect(() => subscribePrefs(() => keyChanged((n) => n + 1)), []);
  const mode = engine.mode();
  const modeNote = engine.modeNote();
  const inConversation = thread.inConversation;
  // coming back to the page: pick up anything the engine stored since (a reply that finished while away)
  useEffect(() => {
    actions.refresh();
  }, [actions]);
  // what a first message needs is fetched while the home sits idle, and at the first key at the latest
  const [idleParts, setIdleParts] = useState(false);
  useEffect(
    () =>
      afterOpen(() => {
        setIdleParts(true);
        return loadThread();
      }),
    [],
  );
  const warm = useCallback(() => {
    void loadThread().catch(() => undefined);
    void engine.load?.().catch(() => undefined);
  }, [engine]);
  // The composer floats over the end of the thread. The thread keeps that much room under its last card, measured,
  // so a card that ends the thread is never left behind a composer that grew (a long message, a note under it, a
  // narrow window where its lines wrap).
  const [dockHeight, setDockHeight] = useState<number>();
  const dockWatch = useRef<ResizeObserver | undefined>(undefined);
  const dockRef = useCallback((el: HTMLDivElement | null) => {
    dockWatch.current?.disconnect();
    dockWatch.current = undefined;
    if (!el) return;
    const measure = () => setDockHeight(el.offsetHeight || undefined);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    dockWatch.current = new ResizeObserver(measure);
    dockWatch.current.observe(el);
  }, []);
  const first = user?.firstName?.trim() || 'there';
  const chipFile = useRef<HTMLInputElement | null>(null);
  const cardActions = useMemo(
    () => ({
      approve: actions.approve.bind(actions),
      cancel: actions.cancel.bind(actions),
      retry: actions.retry.bind(actions),
      send: actions.send,
      runStep: actions.runStep,
      sendDraft: actions.sendDraft.bind(actions),
    }),
    [actions],
  );
  const composer = (size: 'home' | 'thread') => (
    <Composer
      size={size}
      onSend={actions.send}
      onStop={actions.stop}
      onAttach={actions.attach}
      running={thread.running}
      mode={mode}
      modeNote={modeNote}
      autoFocus={!inConversation}
      temporary={thread.temporary}
      // what is typed and not sent is kept per student and chat, so a reload gives it back; a temporary chat keeps
      // nothing
      draftKey={thread.temporary || !user ? undefined : `${user.id}:${thread.conversation?.id ?? 'new'}`}
      // Claude answers over the network, and so does anything on an Orbit account; the templates of a copy that
      // lives only in this browser work without one
      needsNetwork={mode === 'llm' || isAccountMode()}
    />
  );
  const footer = (
    <div className="mt-2 text-center text-[12.5px] text-ink-3 space-y-0.5 px-2" data-testid="composer-footer">
      {/* on the home page the heading says it; in a conversation this line keeps saying it */}
      {thread.temporary && inConversation && (
        <p data-testid="temporary-note">Temporary chat: not saved to your history or remembered.</p>
      )}
      {modeNote?.fixKey && (
        // the saved key was turned down: the chat goes on without it, and the card to remove or replace it is one tap away
        <p data-testid="key-note">
          {firstSentence(modeNote.text)}{' '}
          <button
            type="button"
            onClick={() => void actions.runChip('fix-claude-key')}
            disabled={thread.running}
            className="inline-block py-3.5 -my-3.5 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink disabled:opacity-50"
            data-testid="key-note-fix"
          >
            Fix it
          </button>
        </p>
      )}
      {mode === 'router' && modeNote && !modeNote.fixKey && (
        // on a phone the home says it once; in a conversation the room is the thread's (CH-28)
        <p className={cx(inConversation && 'max-sm:hidden')} data-testid="router-note">
          {firstSentence(modeNote.text)}{' '}
          {modeNote.href && (
            <Link
              to={modeNote.href}
              // a tap target a thumb can hit: the line is 18px tall, the link's hit area is not
              className="inline-block py-3.5 -my-3.5 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink"
            >
              {modeNote.href === '/settings/ai' ? 'AI settings' : 'Open Settings'}
            </Link>
          )}
        </p>
      )}
    </div>
  );
  // in a conversation the pill sits in a row above the thread; it keeps its word on a phone too (the icon alone is not
  // a word a student knows)
  const temporaryPill = () => (
    <button
      type="button"
      className={cx(
        'glass glass-hover h-10 rounded-[6px] inline-flex items-center justify-center gap-2 text-[13.5px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        'px-3.5',
        // on, it is filled so the mode is plain at a glance
        thread.temporary ? 'bg-ink! border-ink! text-white hover:bg-ink-2!' : 'text-ink-2',
      )}
      aria-pressed={thread.temporary}
      onClick={() => {
        const was = actions.setTemporary(!thread.temporary);
        // a chat that was on screen is not simply dropped: say so, and give it back with one tap
        if (was.turns.length)
          toast.push({
            text: was.temporary
              ? 'Started a new chat. The temporary one is still here if you want it back.'
              : 'Started a new temporary chat. Your other chat is in History.',
            ...(was.temporary ? { action: { label: 'Go back', onClick: () => actions.goBack(was) } } : {}),
          });
      }}
      title={
        thread.temporary
          ? 'Temporary chat on: this chat is not saved. Click to turn it off'
          : 'Start a chat that is not saved to your history'
      }
      data-testid="temporary-toggle"
    >
      <CircleDashed size={16} aria-hidden /> <span>Temporary</span>
    </button>
  );
  if (!inConversation)
    return (
      <div
        className="relative h-full flex flex-col px-4 sm:px-6 bg-page transition-colors"
        style={thread.temporary ? TEMPORARY_PAGE : undefined}
        data-temporary={thread.temporary || undefined}
        data-testid="chat-home"
        onInput={warm}
      >
        <div className="absolute right-4 top-3 sm:right-6 sm:top-4 z-10">{temporaryPill()}</div>
        <div className="flex-[1.25] min-h-[56px]" />
        <div className="w-full max-w-[980px] mx-auto pt-12">
          {thread.temporary ? (
            <div className="text-center mb-6 sm:mb-7 px-2 fade-up" data-testid="temporary-heading">
              <span className="mx-auto mb-3 grid place-items-center size-11 rounded-full border border-dashed border-[#b9b5ae] text-ink-2">
                <CircleDashed size={20} aria-hidden />
              </span>
              <h1 className="type-greeting">Temporary chat</h1>
              <p className="mt-2 text-[14px] text-ink-3 max-w-[460px] mx-auto">{TEMPORARY_LINE}</p>
            </div>
          ) : (
            <h1 className="type-greeting text-center mb-6 sm:mb-7 px-2" data-testid="greeting">
              Hey {first}, what&rsquo;s on your mind today?
            </h1>
          )}
          {/* a temporary chat keeps the page to the chat: no setup lines, plans or connect strip */}
          {!thread.temporary && statusLine && (
            <p
              className="text-center text-[14px] text-ink-3 -mt-3 mb-5 sm:-mt-4 sm:mb-6"
              data-testid="home-status"
            >
              <Link to="/inbox" className="underline decoration-[#cfcdc9] underline-offset-4 hover:text-ink">
                {statusLine}
              </Link>
            </p>
          )}
          {!thread.temporary && emptyLine && (
            <p
              className="text-center text-[14px] text-ink-3 -mt-3 mb-5 sm:-mt-4 sm:mb-6"
              data-testid="home-empty"
            >
              {emptyLine}
            </p>
          )}
          {!thread.temporary && <NextChatLine />}
          {/* plan 23 §4.1: the job pasted while setting up, planned once the network is in */}
          {!thread.temporary && idleParts && user && (
            <Suspense fallback={null}>
              <CurrentJobPlan networkIn={status.ready && !status.empty && linkedin} />
            </Suspense>
          )}
          {/* plan 40: while the first import runs, what is still coming in, one tap from the checklist */}
          {!thread.temporary && <ReadinessBanner className="mb-4" />}
          {/* on a phone the status line has no sidebar: it sits here, quietly (plan 23 §4.7) */}
          <div className="md:hidden flex justify-center -mt-2 mb-3">
            <Suspense fallback={null}>
              {idleParts && <ActivityLine below className="max-w-[320px]" />}
            </Suspense>
          </div>
          {composer('home')}
          {footer}
          {showStrip && !thread.temporary && (
            <ConnectStrip
              linkedin={linkedin}
              gmail={status.gmail}
              gmailAvailable={status.gmailAvailable !== false}
              onConnect={(what) => void actions.connect(what)}
              onDismiss={dismissStrip}
              disabled={thread.running}
            />
          )}
          <div className="mt-6 sm:mt-8 space-y-2.5" data-testid="chips">
            {chipRows(chips).map((row, i) => (
              // on a phone one chip a line, so each label fits on one line in its pill (two to a line, half a
              // phone each, wrapped "Who should I message today" inside the pill at 390 and 360)
              <div
                key={i}
                className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:justify-center sm:gap-2.5"
              >
                {row.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={cx(
                      'glass glass-hover type-chip min-h-11 sm:min-h-10 px-3.5 sm:px-4 rounded-full text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 text-center',
                      c.id === primaryChip && 'bg-ink! border-ink! text-white! hover:bg-ink-2!',
                    )}
                    data-primary={c.id === primaryChip || undefined}
                    onClick={() =>
                      // a chip that needs a file opens the picker; the file then goes in like a "+" attachment
                      c.message
                        ? actions.send(c.message)
                        : c.tool === 'import_linkedin'
                          ? chipFile.current?.click()
                          : actions.runChip(c.id)
                    }
                    disabled={thread.running}
                    data-testid={`chip-${c.id}`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
          {chips.some((c) => c.tool === 'import_linkedin' && !c.message) && (
            // the chip opens a file picker: which file it wants is said before the picker opens
            <p className="mt-2.5 text-center text-[12.5px] text-ink-3" data-testid="linkedin-chip-hint">
              {chips.find((c) => c.tool === 'import_linkedin')?.label}: on a computer, open LinkedIn, then
              Settings, Data privacy, Get a copy of your data, Connections. LinkedIn emails the file in about
              ten minutes. Pick Connections.csv, or the whole zip, here.
            </p>
          )}
          <input
            ref={chipFile}
            type="file"
            accept=".csv,.zip,text/csv"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            data-testid="linkedin-chip-file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) actions.attach(f, 'linkedin');
            }}
          />
        </div>
        <div className="flex-1 min-h-[40px]" />
        <p
          className="text-center text-[12.5px] text-ink-3 max-w-[680px] mx-auto pb-5 sm:pb-7"
          data-testid="disclaimer"
        >
          {DISCLAIMER}
        </p>
      </div>
    );
  return (
    <div
      className="relative h-full flex flex-col bg-page transition-colors"
      style={thread.temporary ? TEMPORARY_PAGE : undefined}
      data-temporary={thread.temporary || undefined}
      data-testid="chat-thread"
    >
      {/* its own row above the thread, so it never sits on top of a card as the thread scrolls under it */}
      <div className="shrink-0 flex justify-end px-4 sm:px-6 pt-3 sm:pt-4 pb-1">{temporaryPill()}</div>
      <Conversation actions={cardActions} dockHeight={dockHeight}>
        <div ref={dockRef} data-testid="composer-dock">
          {composer('thread')}
          {footer}
        </div>
      </Conversation>
    </div>
  );
}

/**
 * The conversation itself: the only part of the page that follows the words of an answer as they come in. `children`
 * is the message box under it, handed in by the page so it is not drawn again with every word.
 */
function Conversation({
  actions,
  dockHeight,
  children,
}: {
  actions: ThreadActions;
  dockHeight?: number;
  children: ReactNode;
}) {
  const thread = useThread();
  // the thread lands on the question just asked, and holds there while the answer fills in under it
  const askId = useMemo(() => lastAsk(thread.turns), [thread.turns]);
  const { scrollRef, onScroll, more, jump } = useThreadScroll(thread.turns, thread.running, askId);
  const open = thread.conversation;
  const conversation = useMemo(
    () => (open ? { id: open.id, model: open.model, temporary: thread.temporary } : undefined),
    [open?.id, open?.model, thread.temporary],
  );
  return (
    <>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex-1 min-h-0 overflow-y-auto scroll-thin px-4 sm:px-6"
        data-testid="thread-scroll"
      >
        <div
          className="@container max-w-[760px] mx-auto pt-2 pb-44"
          // --composer-room: how far up the message box reaches, for a bar in a card that has to stay above it
          style={
            dockHeight
              ? ({
                  paddingBottom: threadEndRoom(dockHeight),
                  '--composer-room': `${Math.ceil(dockHeight) + 28}px`,
                } as CSSProperties)
              : undefined
          }
          data-testid="thread-column"
        >
          <Suspense fallback={null}>
            <Thread
              turns={thread.turns}
              actions={actions}
              running={thread.running}
              conversation={conversation}
            />
          </Suspense>
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 px-4 sm:px-6 pb-3 sm:pb-5 pt-6 bg-gradient-to-t from-page via-page/95 via-60% to-transparent pointer-events-none">
        <div className="pointer-events-auto max-w-[800px] mx-auto">
          {more && (
            <div className="flex justify-center mb-2">
              <button
                type="button"
                onClick={jump}
                className="glass glass-hover h-9 px-3 rounded-[6px] inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2 fade-up focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                data-testid="jump-latest"
              >
                <ArrowDown size={14} aria-hidden /> Latest
              </button>
            </div>
          )}
          {children}
        </div>
      </div>
    </>
  );
}

/** The room the thread always keeps under its last card, in px (the composer as it usually is, and air above it). */
const THREAD_END_ROOM = 176;

/**
 * The room under the thread's last card for a composer of this height: the composer, the space under it and the
 * fade above it, and never less than the usual room.
 */
export function threadEndRoom(dockHeight: number): number {
  return Math.max(THREAD_END_ROOM, Math.ceil(dockHeight) + 56);
}

/**
 * Whether anyone in this account came in from a LinkedIn file. Live, so the strip drops "Connect LinkedIn" the moment
 * an import lands, and quiet (false) where the database is not there.
 */
function useImportedFromLinkedIn(userId: string | undefined): boolean {
  const everyone = usePeople(userId);
  const found = useMemo(
    () => everyone?.list.some((p) => p.isHuman && !p.hiddenAt && (p.sources ?? []).includes('linkedin_csv')),
    [everyone],
  );
  return !!found;
}

/** The mode note's first sentence: the rest (what the commands cover) is in the AI off menu. */
function firstSentence(text: string): string {
  const m = text.match(/^.+?[.?](?=\s|$)/);
  return m ? m[0] : text;
}
