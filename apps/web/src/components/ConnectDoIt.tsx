/**
 * The foot of a LinkedIn connection request tile on the suggestion strip, once "Do it" is pressed: the request is done
 * right here, nobody is taken anywhere and nothing opens over a profile (engine/connectDoIt.ts has the rules).
 *
 *   rest       Not now, Do it
 *   ask        "Warm up first?" with Warm up and Send now, only when a warm-up makes sense for them
 *   composing  the note and the message for after they accept, written, with one Send request (ConnectComposer)
 *   sent       "Request sent to Lena. Your follow-up goes about 5 minutes after Lena accepts." and a quiet See it link,
 *              the moment Send request is pressed (with Undo beside it while the send waits out its short undo window;
 *              the tile never says "Sending")
 *   warming    "Warming up", and the tile leaves
 *   refused    one plain line and the one useful step (Connect LinkedIn, Write a message), then Not now
 *
 * The tile stays up for a few seconds after it is done (`hold`), then leaves Drafts with the live list.
 */
import type { User } from '@orbit/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  type ConnectFix,
  connectOffer,
  discardPrepared,
  type PreparedRequest,
  prepareConnectionRequest,
  sendPreparedRequest,
} from '../engine/connectDoIt';
import { sentWords } from '../engine/connectRequest';
import { lateNotice } from '../engine/lateNotice';
import { undoQueued } from '../engine/send';
import { cx } from '../ui';
import { ConnectComposer } from './ConnectComposer';
import { useStartWarmUp } from './StartWarmUp';
import { type StripItem, TileBody } from './SuggestionStrip';

/** How long the result stays on the tile before it leaves. */
export const RESULT_STAYS_MS = 6000;

type Phase =
  | { kind: 'rest' }
  | { kind: 'checking' }
  | { kind: 'ask'; starting?: boolean }
  | { kind: 'composing'; request: PreparedRequest }
  /**
   * `confirmed`: LinkedIn's answer is in (the line shows the moment Send request is pressed). `undoId`: the send waits
   * out its short undo window, and Undo sits beside the sent line until it has gone.
   */
  | { kind: 'sent'; text: string; confirmed?: boolean; undoId?: string }
  | { kind: 'warming' }
  | { kind: 'refused'; text: string; fix?: ConnectFix };

const SMALL =
  'inline-flex h-8 items-center justify-center rounded-full px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 disabled:cursor-progress disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:px-4';

function Small({
  onClick,
  primary,
  busy,
  disabled,
  testId,
  children,
}: {
  onClick: () => void;
  primary?: boolean;
  busy?: boolean;
  disabled?: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        SMALL,
        primary
          ? 'bg-accent text-[#fdfcfc] shadow-[var(--shadow-pill)] hover:bg-accent-2'
          : 'border border-line bg-canvas text-ink-2 shadow-[var(--shadow-pill)] hover:text-ink',
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

export function ConnectDoIt({
  user,
  item,
  hold,
}: {
  user: User;
  /** the tile as the strip would draw it (its person, words and Not now); this draws it with the answer in place */
  item: StripItem;
  /** keep the tile up while this is true (the list may already have dropped the action it stands for) */
  hold: (on: boolean) => void;
}) {
  const { person, onDismiss } = item;
  const [phase, setPhase] = useState<Phase>({ kind: 'rest' });
  const nav = useNavigate();
  const warm = useStartWarmUp();
  const alive = useRef(true);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** the request as last written, so "Send without a note" sends the same words */
  const written = useRef<{ request: PreparedRequest; note: string; followUp: string } | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  const first = person.firstName || person.displayName.split(/\s+/)[0] || 'them';
  const show = (p: Phase) => {
    if (alive.current) setPhase(p);
  };
  /** the result stays a moment, then the tile may leave */
  const leaveSoon = (ms = RESULT_STAYS_MS) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => hold(false), ms);
  };

  /**
   * The words are written and shown: Send request sends them as they stand (`blank`: with no note). It reads as sent
   * at once; the request itself goes behind (LinkedIn can take several seconds). A refusal that comes back while the
   * tile is still here takes the sent line's place; after the tile has gone, a toast says it.
   */
  const sendWritten = async (request: PreparedRequest, note: string, followUp: string, blank = false) => {
    written.current = { request, note, followUp };
    const text = sentWords(request.first, !!followUp.trim(), blank || request.noteLimit);
    show({ kind: 'sent', text });
    leaveSoon();
    const r = await sendPreparedRequest(
      user,
      person.id,
      { ...request, note, followUp },
      {
        blank,
        // it waits out its undo window: the sent line stays as it is, with Undo beside it, and the tile stays put
        // until the window is over (so Undo is there for exactly as long as it can work)
        onQueued: (undoId) => {
          clearTimeout(timer.current);
          show({ kind: 'sent', text, undoId });
        },
      },
    ).catch(() => undefined);
    busy.current = false;
    if (r?.kind === 'sent') {
      // the real answer: its own words (a local send that waited out its undo window shows the line now)
      show({ kind: 'sent', text: r.text, confirmed: true });
      leaveSoon();
      return;
    }
    if (r?.kind === 'undone') {
      clearTimeout(timer.current);
      show({ kind: 'rest' });
      hold(false);
      return;
    }
    const why = r ? r.text : 'Orbit could not send this just now. Try again in a moment.';
    if (alive.current) {
      clearTimeout(timer.current);
      hold(true);
      show({ kind: 'refused', text: why, fix: r?.fix });
    } else lateNotice({ text: `The request to ${request.first} did not go. ${why}`, tone: 'bad' });
  };

  /** write the request and show it in the card (or say plainly why it cannot go) */
  const compose = async () => {
    show({ kind: 'checking' });
    const prepared = await prepareConnectionRequest(user, person.id).catch(() => undefined);
    busy.current = false;
    if (!prepared) {
      show({ kind: 'refused', text: 'Orbit could not write the request just now. Try again in a moment.' });
      return;
    }
    if (prepared.kind === 'ready') show({ kind: 'composing', request: prepared.request });
    else show({ kind: 'refused', text: prepared.text, fix: prepared.fix });
  };

  const press = async () => {
    // a second press while the first is working does nothing more
    if (busy.current) return;
    busy.current = true;
    clearTimeout(timer.current);
    hold(true);
    show({ kind: 'checking' });
    const offer = await connectOffer(user, person.id).catch(() => 'send' as const);
    if (offer === 'warm_up_first') {
      show({ kind: 'ask' });
      busy.current = false;
      return;
    }
    await compose();
  };

  const warmUp = async () => {
    if (busy.current) return;
    busy.current = true;
    show({ kind: 'ask', starting: true });
    const r = await warm.start(person.id, 'manual');
    busy.current = false;
    if (r && r.kind !== 'refused') {
      show({ kind: 'warming' });
      leaveSoon();
    } else show({ kind: 'ask' });
  };

  const sendNow = () => {
    if (busy.current) return;
    busy.current = true;
    void compose();
  };

  const sendRequest = (request: PreparedRequest, note: string, followUp: string) => {
    if (busy.current) return;
    busy.current = true;
    void sendWritten(request, note, followUp);
  };

  const cancel = async (request: PreparedRequest) => {
    if (busy.current) return;
    busy.current = true;
    await discardPrepared(request).catch(() => undefined);
    show({ kind: 'rest' });
    busy.current = false;
    // the list sees the draft gone a moment later: the tile stays until it does
    leaveSoon(1500);
  };

  const undo = async (id: string) => {
    if (await undoQueued(user, id).catch(() => false)) return;
    // too late: it already went, and the line that follows says so
  };

  const fixButton = (fix: ConnectFix) => {
    const act = () => {
      if (fix.kind === 'connect_linkedin') nav(fix.to);
      else if (fix.kind === 'write_message') nav(`/people/${person.id}?draft=outreach&channel=linkedin`);
      else {
        if (busy.current) return;
        busy.current = true;
        const w = written.current;
        if (w) void sendWritten(w.request, w.note, w.followUp, true);
        else void compose();
      }
    };
    return (
      <Small onClick={act} testId="connect-fix">
        {fix.label}
      </Small>
    );
  };

  const putAway = () => {
    hold(false);
    onDismiss();
  };
  const line = 'text-[12.5px] leading-snug text-ink-2';

  const body = (status: ReactNode, done = false) => (
    <TileBody it={item} controls={null} status={status} done={done} />
  );
  switch (phase.kind) {
    case 'rest':
    case 'checking':
      return (
        <TileBody
          it={{ ...item, onDismiss: putAway, onDo: () => void press(), busy: phase.kind === 'checking' }}
        />
      );
    case 'ask':
      return body(
        <div className="flex items-center justify-between gap-2" data-testid="connect-ask">
          <p className={cx(line, 'shrink-0 whitespace-nowrap')}>Warm up first?</p>
          <div className="flex items-center gap-1.5">
            <Small onClick={() => void warmUp()} busy={phase.starting} testId="connect-warm-up">
              Warm up
            </Small>
            <Small primary onClick={sendNow} disabled={phase.starting} testId="connect-send-now">
              Send now
            </Small>
          </div>
        </div>,
      );
    case 'composing':
      return body(
        <ConnectComposer
          who={{ personId: person.id }}
          first={phase.request.first}
          inline
          prepared={{
            words: { note: phase.request.note, followUp: phase.request.followUp },
            outOfNotes: phase.request.noteLimit,
            onSend: (w) => sendRequest(phase.request, w.note || phase.request.note, w.followUp),
          }}
          onClose={() => void cancel(phase.request)}
        />,
        true,
      );
    case 'sent':
      return body(
        <div
          className="flex items-end justify-between gap-3"
          data-testid="connect-sent"
          data-confirmed={phase.confirmed ? 'true' : undefined}
        >
          <p className={line} role="status">
            {phase.text}
          </p>
          {phase.undoId && (
            <button
              type="button"
              onClick={() => void undo(phase.undoId!)}
              className="shrink-0 text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink pointer-coarse:min-h-11"
              data-testid="connect-undo"
            >
              Undo
            </button>
          )}
          <Link
            to={`/people/${person.id}`}
            className="shrink-0 text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
            data-testid="connect-see-it"
          >
            See it
          </Link>
        </div>,
        true,
      );
    case 'warming':
      return body(
        <p className={line} role="status" data-testid="connect-warming">
          Warming up
        </p>,
        true,
      );
    case 'refused':
      return body(
        <div className="flex flex-col gap-2" data-testid="connect-refused">
          <p className={line} role="status">
            {phase.text}
          </p>
          <div className="flex items-center gap-1.5">
            {phase.fix && fixButton(phase.fix)}
            <Small onClick={putAway} testId="strip-dismiss">
              Not now
            </Small>
          </div>
        </div>,
      );
  }
}
