/**
 * The foot of a LinkedIn connection request tile on the suggestion strip, once "Do it" is pressed: the request is done
 * right here, nobody is taken anywhere and nothing opens over a profile (engine/connectDoIt.ts has the rules).
 *
 *   rest       Not now, Do it
 *   ask        "Warm up first?" with Warm up and Send now, only when a warm-up makes sense for them
 *   sending    "Sending..." (with Undo while the send is still inside its short undo window)
 *   sent       "Request sent to Lena. Your follow-up goes about 5 minutes after Lena accepts." and a quiet See it link
 *   warming    "Warming up", and the tile leaves
 *   refused    one plain line and the one useful step (Connect LinkedIn, Write a message), then Not now
 *
 * The tile stays up for a few seconds after it is done (`hold`), then leaves Drafts with the live list.
 */
import type { Person, User } from '@orbit/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { type ConnectFix, connectOffer, sendConnectionRequestNow } from '../engine/connectDoIt';
import { undoQueued } from '../engine/send';
import { cx } from '../ui';
import { useStartWarmUp } from './StartWarmUp';
import { WordButton } from './SuggestionStrip';

/** How long the result stays on the tile before it leaves. */
export const RESULT_STAYS_MS = 6000;

type Phase =
  | { kind: 'rest' }
  | { kind: 'checking' }
  | { kind: 'ask'; starting?: boolean }
  | { kind: 'sending'; undoId?: string }
  | { kind: 'sent'; text: string }
  | { kind: 'warming' }
  | { kind: 'refused'; text: string; fix?: ConnectFix };

const SMALL =
  'inline-flex h-8 items-center justify-center rounded-full px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 disabled:cursor-progress disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:px-4';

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
  person,
  dismissLabel,
  onDismiss,
  hold,
}: {
  user: User;
  person: Person;
  dismissLabel: string;
  onDismiss: () => void;
  /** keep the tile up while this is true (the list may already have dropped the action it stands for) */
  hold: (on: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'rest' });
  const nav = useNavigate();
  const warm = useStartWarmUp();
  const alive = useRef(true);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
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
  const leaveSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => hold(false), RESULT_STAYS_MS);
  };

  const send = async (blank = false) => {
    show({ kind: 'sending' });
    const r = await sendConnectionRequestNow(user, person.id, {
      blank,
      onQueued: (undoId) => show({ kind: 'sending', undoId }),
    }).catch(() => undefined);
    if (!r) {
      show({ kind: 'refused', text: 'Orbit could not send this just now. Try again in a moment.' });
      busy.current = false;
      return;
    }
    if (r.kind === 'sent') {
      show({ kind: 'sent', text: r.text });
      leaveSoon();
    } else if (r.kind === 'undone') {
      show({ kind: 'rest' });
      hold(false);
    } else show({ kind: 'refused', text: r.text, fix: r.fix });
    busy.current = false;
  };

  const press = async () => {
    // a second press while the first is working does nothing more
    if (busy.current) return;
    busy.current = true;
    hold(true);
    show({ kind: 'checking' });
    const offer = await connectOffer(user, person.id).catch(() => 'send' as const);
    if (offer === 'warm_up_first') {
      show({ kind: 'ask' });
      busy.current = false;
      return;
    }
    await send();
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
    void send();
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
        void send(true);
      }
    };
    return (
      <Small primary onClick={act} testId="connect-fix">
        {fix.label}
      </Small>
    );
  };

  const putAway = () => {
    hold(false);
    onDismiss();
  };
  const line = 'text-[12.5px] leading-snug text-ink-2';

  switch (phase.kind) {
    case 'rest':
    case 'checking':
      return (
        <div className="flex items-center gap-2 md:justify-end">
          <WordButton label={dismissLabel} onClick={putAway} testId="strip-dismiss">
            Not now
          </WordButton>
          <WordButton
            label={`Do it: LinkedIn connection request to ${first}`}
            onClick={() => void press()}
            primary
            busy={phase.kind === 'checking'}
            testId="strip-do"
          >
            Do it
          </WordButton>
        </div>
      );
    case 'ask':
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="connect-ask">
          <p className={cx(line, 'min-w-0 flex-1')}>Warm up first?</p>
          <div className="flex items-center gap-2">
            <Small onClick={() => void warmUp()} busy={phase.starting} testId="connect-warm-up">
              Warm up
            </Small>
            <Small primary onClick={sendNow} disabled={phase.starting} testId="connect-send-now">
              Send now
            </Small>
          </div>
        </div>
      );
    case 'sending':
      return (
        <div className="flex items-center justify-between gap-3" data-testid="connect-sending">
          <p className={line} role="status">
            Sending...
          </p>
          {phase.undoId && (
            <button
              type="button"
              onClick={() => void undo(phase.undoId!)}
              className="text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink pointer-coarse:min-h-11"
              data-testid="connect-undo"
            >
              Undo
            </button>
          )}
        </div>
      );
    case 'sent':
      return (
        <div className="flex items-end justify-between gap-3" data-testid="connect-sent">
          <p className={line} role="status">
            {phase.text}
          </p>
          <Link
            to={`/people/${person.id}`}
            className="shrink-0 text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
            data-testid="connect-see-it"
          >
            See it
          </Link>
        </div>
      );
    case 'warming':
      return (
        <p className={line} role="status" data-testid="connect-warming">
          Warming up
        </p>
      );
    case 'refused':
      return (
        <div className="flex flex-col gap-2" data-testid="connect-refused">
          <p className={line} role="status">
            {phase.text}
          </p>
          <div className="flex items-center gap-2 md:justify-end">
            <Small onClick={putAway} testId="strip-dismiss">
              Not now
            </Small>
            {phase.fix && fixButton(phase.fix)}
          </div>
        </div>
      );
  }
}
