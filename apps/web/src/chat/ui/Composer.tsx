import {
  ArrowUp,
  ChevronDown,
  FileText,
  Linkedin,
  Mail,
  Mic,
  NotebookPen,
  Plus,
  Square,
  WifiOff,
} from 'lucide-react';
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link } from 'react-router-dom';
import { useOnline } from '../../state/useOnline';
import { cx } from '../../ui';
import { type AttachKind, TYPED_KINDS, typedFile, typedSaid } from '../agent/attachFile';
import { PLAIN_NOTE } from '../agent/mode';
import { prewarmChat } from '../agent/prewarm';
import { readComposerDraft, writeComposerDraft } from './composerDraft';
import { ModeIcon } from './modeIcons';
import {
  type ChatMode,
  getChatMode,
  getLastAutoChoice,
  MODE_LABEL,
  setChatMode,
  subscribeLastAutoChoice,
} from './prefs';

/** what the composer says while there is no connection and the answer needs one */
export const OFFLINE_HINT = "You're offline. What you type stays here until you're back.";

/** a note or an email is typed or pasted in a box; a resume or an import is a file */
const ATTACH: { kind: AttachKind; label: string; accept: string; icon: typeof Plus }[] = [
  { kind: 'note', label: 'Add a note', accept: '.txt,.md,text/plain,text/markdown', icon: NotebookPen },
  { kind: 'resume', label: 'Upload resume', accept: '.pdf,.docx,.txt,application/pdf', icon: FileText },
  { kind: 'linkedin', label: 'Import LinkedIn connections', accept: '.csv,.zip,text/csv', icon: Linkedin },
  { kind: 'email', label: 'Paste an email', accept: '.eml,.txt,message/rfc822,text/plain', icon: Mail },
];

interface Recognition extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
function speechApi(): (new () => Recognition) | undefined {
  const w = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/**
 * A menu that opens upward stays inside the page: as tall as the room between the top of the page's own area (under
 * the header and the demo banner) and its button, and it scrolls past that. Its title used to sit half under the
 * banner on a phone (CH-28).
 */
function fitAbove(el: HTMLElement | null) {
  if (!el?.parentElement) return;
  const top = (el.closest('main') ?? document.body).getBoundingClientRect().top;
  const room = el.parentElement.getBoundingClientRect().top - top - 16;
  el.style.maxHeight = `${Math.max(140, Math.floor(room))}px`;
}

export function Composer({
  onSend,
  onStop,
  onAttach,
  running,
  mode,
  modeNote,
  autoFocus,
  size = 'home',
  temporary = false,
  draftKey,
  needsNetwork = false,
}: {
  onSend: (text: string) => void;
  onStop: () => void;
  /** `said`: what the student typed, when the text came from the box and not a file */
  onAttach: (file: File, kind: AttachKind, said?: string) => void;
  running: boolean;
  mode: 'llm' | 'router';
  modeNote?: { text: string; href?: string };
  autoFocus?: boolean;
  size?: 'home' | 'thread';
  /** a temporary chat's composer has a dashed edge, like the pill's icon */
  temporary?: boolean;
  /**
   * Which chat this is, so what is typed and not sent survives a reload (kept for the tab, per chat). Left out for a
   * temporary chat, which keeps nothing.
   */
  draftKey?: string;
  /** answering takes the network (Claude, or an Orbit account): offline, Send waits and the composer says why */
  needsNetwork?: boolean;
}) {
  const [text, setTextState] = useState(() => readComposerDraft(draftKey));
  // every change is kept as it is made, so a reload, a crash or a closed lid loses nothing typed
  const setText = (next: string) => {
    setTextState(next);
    writeComposerDraft(draftKey, next);
  };
  // another chat opened in the same composer: each keeps its own unsent words
  const shownKey = useRef(draftKey);
  useEffect(() => {
    if (shownKey.current === draftKey) return;
    shownKey.current = draftKey;
    setTextState(readComposerDraft(draftKey));
  }, [draftKey]);
  const online = useOnline();
  const waiting = needsNetwork && !online;
  const [menu, setMenu] = useState<'attach' | 'mode' | undefined>();
  const [chatMode, setMode] = useState<ChatMode>(() => getChatMode());
  // what Auto picked for the last reply, shown in the menu and nowhere else (plan 37 §5.1)
  const lastAuto = useSyncExternalStore(subscribeLastAutoChoice, getLastAutoChoice, getLastAutoChoice);
  const [listening, setListening] = useState(false);
  const [canDictate] = useState(() => !!speechApi());
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingKind = useRef<AttachKind>('note');
  // the box for a note or an email typed or pasted (the "+" menu): open while text is being written
  const [typing, setTyping] = useState<{ kind: AttachKind; text: string } | undefined>();
  const typingRef = useRef<HTMLTextAreaElement>(null);
  const typingKind = typing?.kind;
  useEffect(() => {
    if (typingKind) typingRef.current?.focus({ preventScroll: true });
  }, [typingKind]);
  const recog = useRef<Recognition>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // the Templates note keeps inside the page when the page moves under it (the lines under the greeting arrive a
  // moment after the first paint, and a phone turns)
  const modeMenu = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (menu !== 'mode') return;
    const fit = () => fitAbove(modeMenu.current);
    const later = window.setTimeout(fit, 450);
    window.addEventListener('resize', fit);
    return () => {
      window.clearTimeout(later);
      window.removeEventListener('resize', fit);
    };
  }, [menu]);
  // grows with the message up to a few lines, then scrolls inside
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  // a click outside closes the open menu
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenu(undefined);
    };
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setMenu(undefined);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  useEffect(() => () => recog.current?.stop(), []);
  const send = () => {
    const t = text.trim();
    // offline: the message stays in the box (and is kept), instead of failing with an error after it is gone
    if (!t || running || waiting) return;
    recog.current?.stop();
    setText('');
    onSend(t);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };
  const dictate = () => {
    if (listening) {
      recog.current?.stop();
      return;
    }
    const Api = speechApi();
    if (!Api) return;
    const r = new Api();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    r.continuous = true;
    const base = text ? `${text.replace(/\s+$/, '')} ` : '';
    r.onresult = (e) => {
      let finals = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i]!;
        const t = res[0]?.transcript ?? '';
        if (res.isFinal) finals += t;
        else interim += t;
      }
      setText(`${base}${finals}${interim}`.replace(/\s+/g, ' '));
    };
    r.onend = () => {
      setListening(false);
      recog.current = null;
      ref.current?.focus({ preventScroll: true });
    };
    r.onerror = () => setListening(false);
    recog.current = r;
    setListening(true);
    r.start();
  };
  const pickFile = (kind: AttachKind) => {
    pendingKind.current = kind;
    setMenu(undefined);
    const input = fileRef.current;
    if (!input) return;
    input.accept = ATTACH.find((a) => a.kind === kind)?.accept ?? '';
    input.value = '';
    input.click();
  };
  const saveTyped = () => {
    const t = typing?.text.trim();
    if (!typing || !t) return;
    onAttach(typedFile(t, typing.kind), typing.kind, typedSaid(typing.kind, t));
    setTyping(undefined);
  };
  return (
    <div
      ref={rootRef}
      className={cx(
        'glass glass-lift rounded-[28px] w-full mx-auto',
        size === 'home' ? 'max-w-[980px]' : 'max-w-[800px]',
        temporary && 'border-dashed border-[#b9b5ae]',
      )}
      style={{ padding: '14px 18px 12px' }}
      data-testid="composer"
    >
      <label htmlFor={`${menuId}-input`} className="sr-only">
        Message Orbit
      </label>
      {typing && (
        <div className="mb-2 rounded-[6px] border border-line bg-canvas/60 p-3" data-testid="typed-box">
          <label htmlFor={`${menuId}-typed`} className="block text-[13px] font-medium text-ink mb-1.5">
            {typing.kind === 'email' ? 'Paste the email' : 'Add a note'}
          </label>
          <textarea
            id={`${menuId}-typed`}
            ref={typingRef}
            value={typing.text}
            onChange={(e) => setTyping({ kind: typing.kind, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setTyping(undefined);
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                saveTyped();
              }
            }}
            rows={4}
            placeholder={
              typing.kind === 'email'
                ? 'Paste the whole email here.'
                : 'Who you talked to, and what you talked about.'
            }
            className="block w-full resize-y min-h-[88px] max-h-[240px] bg-transparent border-0 outline-none text-[15px] leading-[1.5] placeholder:text-ink-3 px-0 py-0.5 scroll-thin"
            data-testid="typed-input"
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="button"
              onClick={saveTyped}
              disabled={!typing.text.trim()}
              className="h-11 sm:h-9 px-4 rounded-[6px] bg-accent text-[#fdfcfc] text-[14px] font-medium hover:bg-accent-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:bg-[#c9c7c2] disabled:cursor-not-allowed"
              data-testid="typed-save"
            >
              {typing.kind === 'email' ? 'Add email' : 'Save note'}
            </button>
            <button
              type="button"
              onClick={() => setTyping(undefined)}
              className="h-11 sm:h-9 px-3 rounded-[6px] border border-line text-[14px] text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="typed-cancel"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                const kind = typing.kind;
                setTyping(undefined);
                pickFile(kind);
              }}
              className="ml-auto min-h-11 sm:min-h-0 text-[13px] text-ink-3 underline decoration-[#cfcdc9] underline-offset-4 hover:text-ink hover:decoration-ink"
              data-testid="typed-file"
            >
              Choose a file instead
            </button>
          </div>
        </div>
      )}
      <textarea
        id={`${menuId}-input`}
        ref={ref}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          prewarmChat();
        }}
        onFocus={() => prewarmChat()}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder="Message Orbit"
        className="block w-full resize-none bg-transparent border-0 outline-none text-[16px] leading-[1.5] placeholder:text-ink-3 px-1 py-1 max-h-[200px] overflow-y-auto scroll-thin"
        data-testid="composer-input"
        aria-label="Message Orbit"
        enterKeyHint="send"
      />
      <div className="mt-2 flex items-center gap-2 relative">
        <button
          type="button"
          className={cx(
            'w-11 h-11 sm:w-10 sm:h-10 rounded-full border border-line bg-canvas/70 inline-flex items-center justify-center text-ink-2 hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
            menu === 'attach' && 'bg-canvas text-ink',
          )}
          aria-label="Add"
          aria-haspopup="menu"
          aria-expanded={menu === 'attach'}
          onClick={() => setMenu((m) => (m === 'attach' ? undefined : 'attach'))}
          data-testid="composer-add"
        >
          <Plus size={18} aria-hidden />
        </button>
        <button
          type="button"
          className={cx(
            'h-11 sm:h-10 px-3.5 rounded-[6px] border border-line bg-canvas/70 inline-flex items-center gap-1.5 text-[14px] font-medium text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
            menu === 'mode' && 'bg-canvas',
          )}
          aria-haspopup="menu"
          aria-expanded={menu === 'mode'}
          onClick={() => setMenu((m) => (m === 'mode' ? undefined : 'mode'))}
          data-testid="composer-mode"
        >
          {mode === 'llm' && <ModeIcon mode={chatMode} size={16} className="shrink-0" />}
          {mode === 'llm' ? MODE_LABEL[chatMode].label : 'AI off'} <ChevronDown size={14} aria-hidden />
        </button>
        {menu === 'attach' && (
          <div
            role="menu"
            className="glass glass-strong absolute left-0 bottom-[calc(100%+8px)] z-20 min-w-[260px] p-1.5 rounded-[6px] fade-up"
            data-testid="attach-menu"
          >
            {ATTACH.map(({ kind, label, icon: Icon }) => (
              <button
                key={kind}
                role="menuitem"
                type="button"
                className="w-full h-11 sm:h-10 px-2.5 rounded-[6px] flex items-center gap-2.5 text-[14px] hover:bg-canvas-2 focus-visible:outline-none focus-visible:bg-accent-soft"
                onClick={() => {
                  if (!TYPED_KINDS.has(kind)) return pickFile(kind);
                  setMenu(undefined);
                  setTyping({ kind, text: '' });
                }}
              >
                <Icon size={16} className="text-ink-3" aria-hidden /> {label}
              </button>
            ))}
          </div>
        )}
        {menu === 'mode' && (
          <div
            role="menu"
            ref={(el) => {
              modeMenu.current = el;
              fitAbove(el);
            }}
            className="glass glass-strong absolute left-0 bottom-[calc(100%+8px)] z-20 w-[300px] max-w-[calc(100vw-48px)] overflow-y-auto p-1.5 rounded-[6px] fade-up"
            data-testid="mode-menu"
          >
            {mode === 'llm' ? (
              (Object.keys(MODE_LABEL) as ChatMode[]).map((m) => (
                <button
                  key={m}
                  role="menuitemradio"
                  aria-checked={chatMode === m}
                  type="button"
                  className={cx(
                    'w-full px-2.5 py-2 rounded-[6px] text-left hover:bg-canvas-2 focus-visible:outline-none focus-visible:bg-canvas-2',
                    chatMode === m && 'bg-canvas-2',
                  )}
                  onClick={() => {
                    setMode(m);
                    setChatMode(m);
                    setMenu(undefined);
                  }}
                >
                  <div className="flex items-center gap-2 text-[14px] font-medium">
                    <ModeIcon mode={m} size={16} className="shrink-0 text-ink-2" />
                    {MODE_LABEL[m].label}
                  </div>
                  <div className="pl-6 text-[12.5px] text-ink-3">{MODE_LABEL[m].hint}</div>
                  {m === 'auto' && chatMode === 'auto' && lastAuto && (
                    <div className="mt-1 text-[12px] text-ink-3" data-testid="mode-last-auto">
                      Last reply: {MODE_LABEL[lastAuto].label}
                    </div>
                  )}
                </button>
              ))
            ) : (
              <div className="px-2.5 py-2 text-[13px] text-ink-2" data-testid="mode-explainer">
                <div className="font-medium text-ink">AI is off</div>
                <p className="mt-0.5">
                  {modeNote?.text
                    ? (modeNote.text.match(/^.+?[.?](?=\s|$)/)?.[0] ?? modeNote.text)
                    : PLAIN_NOTE}
                </p>
                {/* a link only where Settings can turn something on: with no Claude in this copy it cannot */}
                {modeNote?.href && (
                  <Link
                    to={modeNote.href}
                    className="inline-block mt-1.5 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink"
                  >
                    Turn on AI in Settings
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {text.trim() && !running && (
            <button
              type="button"
              onClick={send}
              disabled={waiting}
              title={waiting ? OFFLINE_HINT : undefined}
              className="w-11 h-11 sm:w-10 sm:h-10 rounded-full bg-ink text-white inline-flex items-center justify-center hover:bg-[#262626] transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 fade-up disabled:bg-[#c9c7c2] disabled:cursor-not-allowed disabled:active:scale-100"
              aria-label="Send"
              aria-describedby={waiting ? `${menuId}-offline` : undefined}
              data-testid="composer-send"
            >
              <ArrowUp size={18} aria-hidden />
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={onStop}
              className="w-11 h-11 sm:w-10 sm:h-10 rounded-full bg-accent-soft text-accent inline-flex items-center justify-center hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label="Stop"
              data-testid="composer-stop"
            >
              <Square size={14} fill="currentColor" aria-hidden />
            </button>
          ) : (
            canDictate && (
              <button
                type="button"
                onClick={dictate}
                className={cx(
                  'w-11 h-11 sm:w-10 sm:h-10 rounded-full inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                  listening ? 'bg-bad-soft text-bad' : 'text-ink-2 hover:bg-canvas hover:text-ink',
                )}
                aria-label={listening ? 'Stop dictation' : 'Dictate'}
                aria-pressed={listening}
                data-testid="composer-mic"
              >
                <Mic size={18} aria-hidden />
              </button>
            )
          )}
        </span>
      </div>
      {waiting && (
        <p
          id={`${menuId}-offline`}
          role="status"
          className="mt-2 px-1 flex items-start gap-1.5 text-[12.5px] leading-[1.45] text-ink-3"
          data-testid="composer-offline"
        >
          <WifiOff size={13} className="shrink-0 mt-[3px]" aria-hidden />
          {OFFLINE_HINT}
        </p>
      )}
      <input
        ref={fileRef}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="composer-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onAttach(f, pendingKind.current);
        }}
      />
    </div>
  );
}
