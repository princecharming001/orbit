import {
  ArrowUp,
  ChevronDown,
  FileText,
  ImagePlus,
  Linkedin,
  Mail,
  Mic,
  NotebookPen,
  Plus,
  Square,
  SquareSlash,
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
import { AddShots, DropHere, ShotStrip } from '../../components/feedback/Shots';
import { useShots } from '../../components/feedback/useShots';
import { onlyShots, type Sent } from '../../engine/feedbackShots';
import { useOnline } from '../../state/useOnline';
import { cx } from '../../ui';
import { inWalkFrame } from '../../walkFrame';
import { type AttachKind, TYPED_KINDS, typedFile, typedSaid } from '../agent/attachFile';
import { PLAIN_NOTE } from '../agent/mode';
import { prewarmChat } from '../agent/prewarm';
import { matchSlash, parseSlash, type SlashCommand } from '../commands';
import { COMMAND_LOOK, CommandMenu, commandRowId } from './CommandMenu';
import { readComposerDraft, saveComposerDrafts, writeComposerDraft } from './composerDraft';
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

/** a slash and letters and nothing after them: a command's name being typed */
const TYPING_NAME = /^\/[a-z]*$/i;
/** the same, with words after it */
const NAME_FIRST = /^\/[a-z]*(?!\S)/i;

/**
 * The command at the start of the text with the space after it ("/email "): the part the box shows as a fixed token.
 * Empty for any other text, and while the name is still being typed.
 */
function commandPrefix(text: string): string {
  return parseSlash(text) ? (/^\/[a-z]+\s/i.exec(text)?.[0] ?? '') : '';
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
  onSend: (text: string, sent?: Sent) => void;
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
  // The list of commands. By itself it opens on a name being typed; 'asked' is the "+" menu's row, which opens it in
  // front of words already in the box; 'closed' is Escape or a click elsewhere.
  const [commands, setCommands] = useState<'asked' | 'closed' | undefined>();
  const [active, setActive] = useState(0);
  /** why a screenshot was not added */
  const [shotNote, setShotNote] = useState<string | undefined>();
  // every change is kept as it is made, so a reload, a crash or a closed lid loses nothing typed
  const setText = (next: string) => {
    setTextState(next);
    writeComposerDraft(draftKey, next);
    setActive(0);
    setShotNote(undefined);
    // either choice lasts for the name it was made on
    const same = commands === 'closed' ? TYPING_NAME : NAME_FIRST;
    if (!same.test(next) || commandPrefix(next)) setCommands(undefined);
  };
  // The command's own text is never swapped for a token in the middle of a composition (an accent, or a Japanese or
  // Chinese word): that would break the word off. What was the token when it began stays the token until it ends.
  const [heldPrefix, setHeldPrefix] = useState<string | undefined>();
  const prefix = heldPrefix !== undefined && text.startsWith(heldPrefix) ? heldPrefix : commandPrefix(text);
  const command = prefix ? parseSlash(text)?.command : undefined;
  // where the caret goes once the box shows the new text, counted in the whole text
  const caret = useRef<number | undefined>(undefined);
  const place = (next: string, at: number) => {
    if (next === text) return ref.current?.setSelectionRange(at, at);
    caret.current = at;
    setText(next);
  };
  // another chat opened in the same composer: each keeps its own unsent words
  const shownKey = useRef(draftKey);
  useEffect(() => {
    if (shownKey.current === draftKey) return;
    shownKey.current = draftKey;
    setTextState(readComposerDraft(draftKey));
  }, [draftKey]);
  // leaving the page writes down what is still waiting for a pause
  useEffect(() => saveComposerDrafts, []);
  const online = useOnline();
  const waiting = needsNetwork && !online;
  const [menu, setMenu] = useState<'attach' | 'mode' | undefined>();
  const [chatMode, setMode] = useState<ChatMode>(() => getChatMode());
  // what Auto picked for the last reply, shown in the menu and nowhere else (plan 37 §5.1)
  const lastAuto = useSyncExternalStore(subscribeLastAutoChoice, getLastAutoChoice, getLastAutoChoice);
  const [listening, setListening] = useState(false);
  const [canDictate] = useState(() => !!speechApi());
  const ref = useRef<HTMLTextAreaElement>(null);
  const tokenRef = useRef<HTMLSpanElement>(null);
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
  // the token sits on the first line, so it scrolls away with it
  const followScroll = () => {
    if (ref.current && tokenRef.current)
      tokenRef.current.style.transform = `translateY(${-ref.current.scrollTop}px)`;
  };
  // the first line starts where the token ends; the box grows with the message up to a few lines, then scrolls inside
  const fit = useRef(() => {});
  fit.current = () => {
    const el = ref.current;
    if (!el) return;
    const token = tokenRef.current;
    el.style.textIndent = token ? `${token.getBoundingClientRect().width}px` : '';
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    followScroll();
  };
  useLayoutEffect(() => {
    fit.current();
    const at = caret.current;
    caret.current = undefined;
    if (at === undefined) return;
    const shown = Math.max(0, at - prefix.length);
    ref.current?.setSelectionRange(shown, shown);
  }, [text, prefix]);
  // the token is another width once the page's own font is in
  useEffect(() => {
    if (prefix) void document.fonts?.ready.then(() => fit.current());
  }, [prefix]);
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
  const typingName = !prefix && TYPING_NAME.test(text);
  const fits =
    !prefix && (typingName || commands === 'asked') ? matchSlash(/^\/[a-z]*/i.exec(text)?.[0] ?? '-') : [];
  const listOpen = fits.length > 0 && commands !== 'closed' && !menu;
  const listId = `${menuId}-commands`;
  useEffect(() => {
    if (!listOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setCommands('closed');
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [listOpen]);
  // screenshots, with any message or a "/fb": dropped anywhere on the page, pasted, or picked
  const fb = command?.name === 'fb';
  const shotInput = useRef<HTMLInputElement>(null);
  // the other commands write to people, and a screenshot has no place in that
  const refuse = command && !fb ? `Screenshots can't go with /${command.name}.` : undefined;
  const shots = useShots({
    on: true,
    of: draftKey,
    refuse,
    onAdded: () => {
      setShotNote(undefined);
      ref.current?.focus({ preventScroll: true });
    },
    onProblem: setShotNote,
  });
  const note =
    shotNote ?? (refuse && shots.count ? `${refuse} They stay here for your next message.` : undefined);
  // a command that needs words waits for them; a screenshot says enough by itself
  const ready = (t: string) => {
    const slash = parseSlash(t);
    if (shots.count && (!slash || slash.command.name === 'fb')) return true;
    return !!t && !(slash?.command.needsArgs && !slash.args);
  };
  const send = (what = text) => {
    const t = what.trim();
    // offline: the message stays in the box (and is kept), instead of failing with an error after it is gone
    if (!ready(t) || running || waiting) return;
    recog.current?.stop();
    const slash = parseSlash(t);
    const forFb = slash?.command.name === 'fb';
    const n = shots.count;
    const sent = slash && !forFb ? undefined : shots.take(forFb ? 'feedback' : 'chat');
    setText('');
    if (slash && !forFb && size === 'home') shots.moveOn();
    if (!sent) onSend(t);
    else onSend(forFb ? `/fb ${slash.args || onlyShots(n)}` : t || onlyShots(n), sent);
  };
  const pickCommand = (c: SlashCommand) => {
    const name = `/${c.name} `;
    setCommands(undefined);
    ref.current?.focus({ preventScroll: true });
    // the words that were in the box before the list was opened from the "+" menu are the command's words
    place(name + text.replace(/^\/[a-z]*\s*/i, ''), name.length);
    if (!c.needsArgs) send(name);
  };
  /** the "+" menu's row: a slash at the start, in front of any words already there */
  const askCommands = () => {
    setMenu(undefined);
    ref.current?.focus({ preventScroll: true });
    const words = prefix ? text.slice(prefix.length) : text.replace(/^\/\s+/, '');
    if (!typingName || !matchSlash(text).length) place(words ? `/ ${words}` : '/', 1);
    // last: writing the text puts the list back to opening by itself
    setCommands('asked');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Safari ends a composition before its Enter arrives, and marks that Enter with 229
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // the list takes its keys before the box does
    if (listOpen) {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step) {
        e.preventDefault();
        setActive((active + step + fits.length) % fits.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        e.preventDefault();
        pickCommand(fits[active] ?? fits[0]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setCommands('closed');
        return;
      }
    }
    const { selectionStart, selectionEnd } = e.currentTarget;
    if (prefix && e.key === 'Backspace' && selectionStart === 0 && selectionEnd === 0) {
      // held down to clear the words: it stops at the command, which has pictures with it
      if (shots.count && e.repeat) return e.preventDefault();
      // the space after the name goes, as it would in plain text: the name is typed text again
      e.preventDefault();
      setCommands(undefined);
      place(prefix.slice(0, -1) + text.slice(prefix.length), prefix.length - 1);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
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
      {listOpen && (
        <CommandMenu id={listId} commands={fits} active={active} onActive={setActive} onPick={pickCommand} />
      )}
      {shots.over && <DropHere />}
      {shots.tiles.length > 0 && (
        <div className="px-1">
          <ShotStrip
            tiles={shots.tiles}
            onRemove={(id) => {
              shots.remove(id);
              setShotNote(undefined);
              ref.current?.focus({ preventScroll: true });
            }}
          />
        </div>
      )}
      <div className="relative">
        {prefix && (
          // the box cuts its text at its own edges, so the token is cut at the same ones
          <div className="absolute inset-0 overflow-hidden pointer-events-none">
            <span
              ref={tokenRef}
              className="absolute left-1 top-1 whitespace-pre text-[16px] leading-[1.5]"
              id={`${menuId}-command`}
            >
              <span className={COMMAND_LOOK} data-testid="command-token">
                {prefix.slice(0, -1)}
              </span>{' '}
            </span>
          </div>
        )}
        <textarea
          id={`${menuId}-input`}
          ref={ref}
          value={text.slice(prefix.length)}
          onChange={(e) => {
            const typed = e.target.value;
            // a whole command pasted or filled in after the token takes its place: the name is never there twice
            const next = prefix && parseSlash(typed) ? typed : prefix + typed;
            const at = next.length - typed.length + e.target.selectionStart;
            // the caret only needs putting back when the box is about to show something other than what was typed
            const swapped = next !== prefix + typed || commandPrefix(next) !== prefix;
            if (heldPrefix === undefined && swapped) place(next, at);
            else setText(next);
            prewarmChat();
          }}
          onCompositionStart={() => setHeldPrefix(prefix)}
          onCompositionEnd={(e) => {
            setHeldPrefix(undefined);
            if (commandPrefix(text) !== prefix)
              caret.current = prefix.length + e.currentTarget.selectionStart;
          }}
          onScroll={followScroll}
          onFocus={() => prewarmChat()}
          onKeyDown={onKeyDown}
          onPaste={shots.onPaste}
          rows={1}
          placeholder={
            shots.count && !refuse ? 'Add a few words, or just send' : (command?.argHint ?? 'Message Orbit')
          }
          className={cx(
            'block w-full resize-none bg-transparent border-0 outline-none text-[16px] leading-[1.5] placeholder:text-ink-3 px-1 py-1 max-h-[200px] overflow-y-auto scroll-thin',
            typingName && matchSlash(text).length > 0 && COMMAND_LOOK,
          )}
          data-testid="composer-input"
          aria-label="Message Orbit"
          aria-describedby={prefix ? `${menuId}-command` : undefined}
          aria-autocomplete="list"
          aria-controls={listOpen ? listId : undefined}
          aria-activedescendant={listOpen ? commandRowId(listId, (fits[active] ?? fits[0]!).name) : undefined}
          enterKeyHint="send"
        />
      </div>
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
          {(mode === 'llm' || inWalkFrame) && <ModeIcon mode={chatMode} size={16} className="shrink-0" />}
          {mode === 'llm' || inWalkFrame ? MODE_LABEL[chatMode].label : 'AI off'}{' '}
          <ChevronDown size={14} aria-hidden />
        </button>
        {menu === 'attach' && (
          <div
            role="menu"
            className="glass glass-strong absolute left-0 bottom-[calc(100%+8px)] z-20 min-w-[260px] p-1.5 rounded-[6px] fade-up"
            data-testid="attach-menu"
          >
            <button
              role="menuitem"
              type="button"
              className="w-full h-11 sm:h-10 px-2.5 rounded-[6px] flex items-center gap-2.5 text-[14px] hover:bg-canvas-2 focus-visible:outline-none focus-visible:bg-accent-soft"
              onClick={() => {
                setMenu(undefined);
                shotInput.current?.click();
              }}
              data-testid="attach-shot"
            >
              <ImagePlus size={16} className="text-ink-3" aria-hidden /> Add a screenshot
            </button>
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
            <button
              role="menuitem"
              type="button"
              className="w-full h-11 sm:h-10 px-2.5 rounded-[6px] flex items-center gap-2.5 text-[14px] hover:bg-canvas-2 focus-visible:outline-none focus-visible:bg-accent-soft"
              onClick={askCommands}
              data-testid="attach-commands"
            >
              <SquareSlash size={16} className="text-ink-3" aria-hidden /> Commands
            </button>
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
                    Open AI settings
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          <AddShots
            onFiles={shots.add}
            inputRef={shotInput}
            hidden={!fb}
            size={18}
            className="w-11 h-11 sm:w-10 sm:h-10 rounded-full inline-flex items-center justify-center text-ink-2 hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 fade-up"
          />
          {ready(text.trim()) && !running && (
            <button
              type="button"
              onClick={() => send()}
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
      {note && (
        <p
          role="status"
          className="mt-2 px-1 text-[13px] leading-[1.45] text-ink-2 fade-up"
          data-testid="shot-note"
        >
          {note}
        </p>
      )}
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
