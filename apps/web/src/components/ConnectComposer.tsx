/**
 * The connection request composer: the one way a student sends a LinkedIn connection request by a press, wherever
 * they press Connect (engine/connectRequest.ts). Small and calm: two boxes, one button, one optional line.
 *
 *   Note              filled in already, at most 200 characters, with the count. Edit it or clear it (empty sends the
 *                     request with no note). Greyed out, with one line, when the notes are used up for now.
 *   When they accept  the follow-up, filled in already. It goes on its own about 5 to 15 minutes after they accept;
 *                     pressing Send request approves these exact words. Clear it to send none.
 *   Send request      one click sends both as they read. Escape or the quiet x closes it; nothing is sent.
 *
 * Both boxes show at once with the template's words; a better version from the model swaps in only while the student
 * has not typed. Beside a row's button it opens as a small panel anchored to it; in a card it sits inline; on a
 * phone it is a sheet from the bottom with the same content.
 *
 * `ConnectFields` is the two boxes alone, so the chat's two-step draft card (DraftEditor) looks and behaves the same.
 */
import type { User } from '@orbit/core';
import { LINKEDIN_NOTE_MAX, LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { defaultFollowUp, type FollowUpExtras, followUpFor, saveFollowUp } from '../engine/afterAccept';
import {
  betterConnectWords,
  type ConnectResult,
  type ConnectState,
  type ConnectWho,
  type ConnectWords,
  connectOrWriteFor,
  connectState,
  connectWords,
  sendConnectRequestSoon,
} from '../engine/connectRequest';
import { useSession } from '../state/session';
import { Button, ButtonLink, cx, Textarea, useDialog, useToast } from '../ui';

/** The two boxes: the note and the follow-up for when they accept. */
export function ConnectFields({
  first,
  note,
  onNote,
  followUp,
  onFollowUp,
  outOfNotes,
  idBase,
  noteLabel = 'Note',
  noteAria,
  noteAside,
  followAside,
  followLine,
  flat,
  tile,
  noteTestId = 'connect-note',
  followTestId = 'connect-follow-up',
  onFollowBlur,
  autoFocusNote,
  noteId = `${idBase}-note`,
  followId = `${idBase}-follow`,
}: {
  first: string;
  note: string;
  onNote: (v: string) => void;
  followUp: string;
  onFollowUp: (v: string) => void;
  /** the notes are used up: no note box shows, and the request goes without one */
  outOfNotes?: boolean;
  idBase: string;
  noteLabel?: string;
  /** the note box's name for a screen reader, when it differs from the label shown */
  noteAria?: string;
  /** beside the note's label, right: the count by default */
  noteAside?: ReactNode;
  /** beside the follow-up's label, right */
  followAside?: ReactNode;
  /** one quiet line under the follow-up (the draft card says how it goes) */
  followLine?: ReactNode;
  /** borderless boxes on hairlines, as in the draft card */
  flat?: boolean;
  /** on a suggestion tile: a quiet label and one white field that grows with its words, nothing boxed around it */
  tile?: boolean;
  noteTestId?: string;
  followTestId?: string;
  onFollowBlur?: () => void;
  autoFocusNote?: boolean;
  /** the boxes' ids, when the page measures them (the draft card fits them to their text) */
  noteId?: string;
  followId?: string;
}) {
  const box = flat
    ? 'mt-1 resize-none !rounded-none !border-0 !bg-transparent !text-[14px] !leading-[1.6] !px-0 !py-1 focus:!ring-0'
    : tile
      ? // the whole message reads without scrolling: the field is as tall as its words
        'mt-1.5 resize-none !rounded-[10px] !border-line-2 !px-3 !py-2.5 !text-[13.5px] !leading-[1.55] max-sm:!text-[16px] [field-sizing:content] min-h-[4.5rem] max-h-[22rem]'
      : // each box as tall as its words (a whole note reads without scrolling), within bounds
        'mt-1 resize-none !text-[14px] !leading-[1.55] max-sm:!text-[16px] [field-sizing:content] min-h-[5.5rem] max-h-[13rem]';
  const count = note.length;
  const counter = (
    <span
      className={cx(
        'tabular text-[12px]',
        count > LINKEDIN_NOTE_MAX ? 'text-bad' : count > LINKEDIN_NOTE_TARGET ? 'text-warn' : 'text-ink-3',
      )}
      title={
        count > LINKEDIN_NOTE_TARGET
          ? 'A free LinkedIn account takes 200 characters. Orbit cuts it at a sentence when it goes.'
          : 'Goes with your connection request'
      }
      data-testid={`${noteTestId}-count`}
    >
      {count}/{LINKEDIN_NOTE_TARGET}
    </span>
  );
  return (
    <div className={cx(flat ? 'divide-y divide-line-2' : 'space-y-3')}>
      {/* out of notes: no note box at all, the request goes without one and only the follow-up shows */}
      {!outOfNotes && (
        <div className={flat ? 'py-3' : undefined}>
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={noteId} className={tile ? 'text-[12px] text-ink-3' : 'text-[13px] font-medium'}>
              {noteLabel}
            </label>
            {noteAside ?? counter}
          </div>
          <Textarea
            id={noteId}
            value={note}
            onChange={(e) => onNote(e.target.value)}
            // a note is at most what a free account takes; the draft card shows the count and cuts it at a sentence
            maxLength={flat ? undefined : LINKEDIN_NOTE_TARGET}
            rows={flat ? 2 : 4}
            autoFocus={autoFocusNote}
            placeholder="No note"
            className={box}
            aria-label={noteAria ?? noteLabel}
            data-testid={noteTestId}
          />
        </div>
      )}
      <div className={flat ? 'py-3' : undefined}>
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={followId} className={tile ? 'text-[12px] text-ink-3' : 'text-[13px] font-medium'}>
            When {first} accepts
          </label>
          {followAside}
        </div>
        <Textarea
          id={followId}
          value={followUp}
          onChange={(e) => onFollowUp(e.target.value)}
          onBlur={onFollowBlur}
          rows={flat ? 2 : 4}
          placeholder="No follow up"
          className={box}
          aria-label={`Message when ${first} accepts`}
          data-testid={followTestId}
        />
        {followLine}
      </div>
    </div>
  );
}

/** A phone's width: the composer is a sheet from the bottom there. */
function usePhone(): boolean {
  const query = '(max-width: 639px)';
  const [on, setOn] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const change = () => setOn(mq.matches);
    mq.addEventListener?.('change', change);
    return () => mq.removeEventListener?.('change', change);
  }, []);
  return on;
}

const PANEL_WIDTH = 380;

/** Where the panel sits beside its button: below it, right edges lined up, or above when there is no room below. */
function placeBeside(anchor: HTMLElement | null | undefined, height: number): CSSProperties {
  const r = anchor?.getBoundingClientRect();
  if (!r) return { top: 80, left: Math.max(16, (window.innerWidth - PANEL_WIDTH) / 2) };
  const left = Math.min(Math.max(16, r.right - PANEL_WIDTH), window.innerWidth - PANEL_WIDTH - 16);
  const below = r.bottom + 6;
  const top =
    below + height > window.innerHeight - 8 && r.top - height - 6 > 8
      ? r.top - height - 6
      : Math.min(below, Math.max(8, window.innerHeight - height - 8));
  return { top, left };
}

/**
 * Words already written by a flow of its own (the suggestion tile's Do it, engine/connectDoIt.ts): the composer shows
 * them and hands the press back, instead of writing and sending through engine/connectRequest itself.
 */
export interface PreparedWords {
  words: ConnectWords;
  outOfNotes: boolean;
  /** Send request, with the words as they stand */
  onSend: (words: ConnectWords) => void;
  busy?: boolean;
}

/**
 * The composer. `anchor`: the button it opens beside (a table row); `inline`: in the flow of a card instead. On a
 * phone either one opens as a sheet from the bottom. `prepared`: the words come from the caller, and Send request is
 * the caller's to carry out; Cancel (onClose) takes the header's place.
 */
export function ConnectComposer({
  who,
  first,
  anchor,
  inline,
  onClose,
  onSent,
  onSaved,
  onSending,
  onDone,
  prepared,
  testId = 'connect-composer',
}: {
  who: ConnectWho;
  /** their first name, for the labels */
  first: string;
  anchor?: HTMLElement | null;
  inline?: boolean;
  onClose: () => void;
  /** the request went (or one was already waiting) */
  onSent?: (r: Extract<ConnectResult, { ok: true }>) => void;
  /** a search row was saved to People on the way, whatever happened next */
  onSaved?: (personId: string) => void;
  /** Send request was pressed and the request is on its way: the button it came from reads as sent at once */
  onSending?: () => void;
  /** the real end of it, gone or refused, after onSaved and onSent */
  onDone?: (r: ConnectResult) => void;
  prepared?: PreparedWords;
  testId?: string;
}) {
  const { user } = useSession();
  const phone = usePhone();
  const sheet = phone;
  const floating = !inline || sheet;
  const [note, setNote] = useState(prepared?.words.note ?? '');
  const [followUp, setFollowUp] = useState(prepared?.words.followUp ?? '');
  const [filled, setFilled] = useState(!!prepared);
  const [state, setState] = useState<ConnectState | undefined>(
    prepared ? { outOfNotes: prepared.outOfNotes } : undefined,
  );
  // two fast presses land before the button is drawn as busy: the second one sends nothing
  const pressed = useRef(false);
  const typed = useRef(false);
  const idBase = useRef(`connect-${Math.random().toString(36).slice(2, 8)}`).current;

  // both boxes at once from the template, then the model's words if they come before the student types
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled once per composer, for who it opened on
  useEffect(() => {
    if (!user || prepared) return;
    let live = true;
    const me = user as User;
    void connectWords(me, who)
      .catch(() => ({ note: '', followUp: '' }))
      .then((w) => {
        if (!live) return;
        setFilled(true);
        // the student was quicker: their words stay
        if (typed.current) return;
        setNote(w.note);
        setFollowUp(w.followUp);
        void betterConnectWords(me, who)
          .catch(() => undefined)
          .then((b) => {
            if (live && b && !typed.current) setNote(b.note);
          });
      });
    void connectState(me, who)
      .catch(() => ({ outOfNotes: false }))
      .then((s) => {
        if (live) setState(s);
      });
    return () => {
      live = false;
    };
  }, [user?.id]);

  const edit = (set: (v: string) => void) => (v: string) => {
    typed.current = true;
    set(v);
  };

  const toast = useToast();
  // Send request feels instant: the composer closes and says it went at once, while the request itself goes behind
  // (LinkedIn can take several seconds). A refusal that comes back later is told in a toast of its own.
  const send = () => {
    if (prepared) return prepared.onSend({ note: state?.outOfNotes ? '' : note, followUp });
    if (!user || pressed.current) return;
    pressed.current = true;
    const to = who;
    const shown = sendConnectRequestSoon(
      user as User,
      to,
      // with the notes used up the note box is hidden, so whatever it was filled with is not the student's
      { note: state?.outOfNotes ? '' : note, followUp },
      { first, outOfNotes: !!state?.outOfNotes },
      (r) => {
        if (r.personId && 'recommendationId' in to) onSaved?.(r.personId);
        if (!r.ok)
          toast.push({ text: `The request to ${first} did not go. ${r.error}`, tone: 'bad', ttl: 12000 });
        else onSent?.(r);
        onDone?.(r);
      },
    );
    if (shown) {
      onSending?.();
      toast.push({ text: shown.text, tone: 'good', ttl: 8000 });
    }
    onClose();
  };

  const block = state?.block;
  const line = block?.text;
  const panelRef = useDialog(floating, onClose);
  const inlineRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!floating || sheet) return;
    const at = () => setPlace(placeBeside(anchor, panelRef.current?.offsetHeight ?? 360));
    at();
    window.addEventListener('resize', at);
    window.addEventListener('scroll', at, true);
    return () => {
      window.removeEventListener('resize', at);
      window.removeEventListener('scroll', at, true);
    };
  }, [floating, sheet, anchor, filled, line]);
  // a click outside closes an untouched panel; one the student typed in stays until Escape, x or Send
  useEffect(() => {
    if (!floating || sheet) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || anchor?.contains(t)) return;
      if (!typed.current) onClose();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [floating, sheet, anchor, onClose]);

  const onKey = (e: KeyboardEvent) => {
    // inline, Escape is the composer's own (a floating one is closed by the dialog's keys)
    if (!floating && e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  const main = block?.fix ? (
    <ButtonLink
      variant="primary"
      size="sm"
      to={block.fix.to}
      className="max-sm:h-11"
      data-testid="connect-fix"
    >
      {block.fix.label}
    </ButtonLink>
  ) : (
    <Button
      variant="primary"
      size="sm"
      className="max-sm:h-11 max-sm:w-full"
      onClick={() => void send()}
      loading={!!prepared?.busy}
      // the tile's flow sends a note with every request it can (a bare one goes when the notes are used up)
      disabled={!filled || !!block || !state || (!!prepared && !state.outOfNotes && !note.trim())}
      data-testid="connect-send"
    >
      Send request
    </Button>
  );

  // on a suggestion tile: the tile is the card, so the fields sit on it with nothing boxed around them
  const onTile = !!prepared && !floating;
  const body = (
    <>
      {!prepared && (
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold">Connect with {first}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-ink-3 hover:bg-canvas-2 hover:text-ink max-sm:h-11 max-sm:w-11"
            data-testid="connect-close"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      )}
      <ConnectFields
        first={first}
        note={note}
        onNote={edit(setNote)}
        followUp={followUp}
        onFollowUp={edit(setFollowUp)}
        outOfNotes={state?.outOfNotes}
        idBase={idBase}
        tile={onTile}
      />
      {line && (
        <p className="mt-2 text-[12.5px] text-ink-2" data-testid="connect-line">
          {line}
        </p>
      )}
      <div className={cx('mt-3 flex items-center gap-2', prepared ? 'justify-between' : 'justify-end')}>
        {prepared && (
          <button
            type="button"
            onClick={onClose}
            disabled={prepared.busy}
            className="rounded-[6px] px-1.5 -ml-1.5 py-1 text-[13px] text-ink-3 hover:text-ink disabled:opacity-60 max-sm:min-h-11"
            data-testid="connect-cancel"
          >
            Cancel
          </button>
        )}
        {main}
      </div>
    </>
  );

  if (!floating)
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Escape inside the inline composer closes it
      <div
        ref={inlineRef}
        onKeyDown={onKey}
        className={onTile ? 'mt-3' : 'rounded-[var(--radius-card)] border border-line bg-canvas p-3'}
        data-testid={testId}
        data-mode="inline"
      >
        {body}
      </div>
    );

  return createPortal(
    sheet ? (
      <div className="fixed inset-0 z-50" data-testid={`${testId}-sheet`}>
        <button
          type="button"
          aria-label="Close"
          tabIndex={-1}
          className="absolute inset-0 bg-ink/20"
          onClick={() => onClose()}
        />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={`Connect with ${first}`}
          className="absolute inset-x-0 bottom-0 max-h-[90vh] overflow-y-auto rounded-t-[14px] border-t border-line bg-canvas px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_30px_rgba(0,0,0,0.08)]"
          data-testid={testId}
          data-mode="sheet"
        >
          {body}
        </div>
      </div>
    ) : (
      <div
        ref={panelRef}
        role="dialog"
        aria-label={`Connect with ${first}`}
        style={{ position: 'fixed', width: PANEL_WIDTH, zIndex: 50, ...(place ?? { visibility: 'hidden' }) }}
        className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 shadow-[0_8px_30px_rgba(0,0,0,0.08)]"
        data-testid={testId}
        data-mode="popover"
      >
        {body}
      </div>
    ),
    document.body,
  );
}

/**
 * Connect, for someone in People: shown only when the one rule says Connect (engine/connectRequest `connectOrWrite`:
 * on LinkedIn, not a connection, no LinkedIn thread, no request waiting). It opens the composer beside itself.
 */
export function ConnectButton({
  personId,
  first,
  size = 'md',
  variant = 'secondary',
  className,
  inline,
  onSent,
  testId = 'connect-open',
}: {
  personId: string;
  first: string;
  size?: 'sm' | 'md';
  variant?: 'primary' | 'secondary' | 'glass';
  className?: string;
  /** the composer opens in the flow under the button (a card) instead of beside it */
  inline?: boolean;
  onSent?: (r: Extract<ConnectResult, { ok: true }>) => void;
  testId?: string;
}) {
  const decided = useLiveQuery(() => connectOrWriteFor(personId), [personId]);
  const [open, setOpen] = useState(false);
  // Send request was pressed: the button reads as sent at once, while LinkedIn takes its seconds behind it
  const [going, setGoing] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const toast = useToast();
  if (going)
    return (
      <span
        className={cx('inline-flex items-center whitespace-nowrap text-[13px] text-ink-3', className)}
        title="Your LinkedIn connection request is on its way"
        data-testid={`${testId}-sent`}
      >
        Request sent
      </span>
    );
  if (decided !== 'connect' && !open) return null;
  return (
    <>
      <Button
        ref={ref}
        size={size}
        variant={variant}
        className={className}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        data-testid={testId}
      >
        Connect
      </Button>
      {open && (
        <ConnectComposer
          who={{ personId }}
          first={first}
          anchor={ref.current}
          inline={inline}
          onClose={() => setOpen(false)}
          onSending={() => setGoing(true)}
          // the composer says it went the moment Send request is pressed; this hears the real end of it
          onSent={(r) => onSent?.(r)}
          // a refusal puts the button back (its toast says why)
          onDone={(r) => {
            if (!r.ok) setGoing(false);
          }}
        />
      )}
    </>
  );
}

/**
 * The second box alone, for a connection note written somewhere else (a chat card's list of drafts, Send to many):
 * the follow-up for when they accept, kept with the note as it is typed (engine/afterAccept.ts) and filled in with
 * the same words the composer starts with. The press that sends the note from Orbit approves these exact words.
 */
export function KeptFollowUpBox({
  draftId,
  personId,
  first,
  company,
  disabled,
  testId = 'connect-follow-up',
  extras,
}: {
  draftId: string;
  personId: string;
  first: string;
  company?: string;
  disabled?: boolean;
  testId?: string;
  /** what else the default may use: the note it follows, their title, a shared school (engine/afterAccept.ts) */
  extras?: FollowUpExtras;
}) {
  // null while it is read, false when none is kept yet
  const kept = useLiveQuery(async () => (await followUpFor(personId)) ?? (false as const), [personId], null);
  const [text, setText] = useState<string>();
  const shown =
    text ?? (kept && kept.noteDraftId === draftId ? kept.text : defaultFollowUp(first, company, extras));
  const once = useRef(false);
  useEffect(() => {
    if (kept === null || once.current) return;
    once.current = true;
    if (!kept || kept.noteDraftId !== draftId) void saveFollowUp(personId, shown, draftId);
  }, [kept, draftId, personId, shown]);
  const id = useRef(`follow-${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div>
      <label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">
        When {first} accepts
      </label>
      <Textarea
        id={id}
        value={shown}
        disabled={disabled}
        rows={3}
        placeholder="No follow up"
        onChange={(e) => {
          setText(e.target.value);
          void saveFollowUp(personId, e.target.value, draftId);
        }}
        className="mt-1 resize-none !text-[13.5px] max-sm:!text-[16px]"
        aria-label={`Message when ${first} accepts`}
        data-testid={testId}
      />
    </div>
  );
}
