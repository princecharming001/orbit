/**
 * Settings, Writing style: one example message the way Orbit would write it for this student now, in the style it
 * learned from what they sent, and one box to say what to change in their own words. Orbit writes the message again as
 * asked, every new draft follows it from then on, and Undo and Redo go through the changes one at a time. Tone and
 * length are only suggestions to press. While Orbit writes, the send button is a stop button: a change that is stopped
 * saves nothing.
 */
import type { CoachType, StyleCard, StyleChange, User } from '@orbit/core';
import { COACH_TYPES, coachSample, coachTypeInfo, defaultStyleCard } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUp, Redo2, Square, Undo2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../../db/schema';
import { coachSampleUser } from '../../engine/coach';
import { interpretFeedback, otherSignoff } from '../../engine/coachTuning';
import { toneChanges } from '../../engine/style';
import {
  ASK_MAX,
  canWriteExample,
  changeStyle,
  type ExampleText,
  exampleOf,
  hasNotes,
  redoStep,
  styleBook,
  styleKey,
  undoStep,
  writeExample,
} from '../../engine/styleExample';
import { catchUpStyle, shareStyleCard } from '../../engine/voice';
import { isServerUser } from '../../integrations/orbitApi';
import { cx, useToast } from '../../ui';
import { fitSample } from './exampleFit';
import { GlassToggle } from './GlassToggle';

const SUGGESTIONS = ['Warmer', 'Shorter', 'More direct', 'Different sign-off'];

/** What Orbit is writing now, and the kind it is for. `own`: the student asked; otherwise Orbit is catching up. */
interface Run {
  type: CoachType;
  own: boolean;
  text?: Partial<ExampleText>;
}

export function OutreachCoach({ user }: { user: User }) {
  const toast = useToast();
  const [type, setType] = useState<CoachType>('cold_email');
  // the style and the examples in one read, so the page never shows one without the other
  const kept = useLiveQuery(async () => {
    const [profile, settings, goals, book] = await Promise.all([
      db.styles.get(user.id),
      db.settings.get(user.id),
      db.goals.get(user.id),
      styleBook(user.id),
    ]);
    return { profile, settings, goals, book };
  }, [user.id]);
  const { settings, goals, book } = kept ?? {};
  const card = kept?.profile?.card ?? defaultStyleCard(settings?.tonePreset ?? 'warm', user.firstName);
  useEffect(() => {
    void catchUpStyle(user).catch(() => undefined);
  }, [user.id]);

  // written by the real draft engine, and kept inside its channel's limit
  const plainIn = (styleCard: StyleCard) =>
    fitSample(
      coachSample(type, { user: coachSampleUser(user, goals, settings), styleCard, now: new Date() }),
      coachTypeInfo(type),
    );
  const plain = useMemo(() => plainIn(card), [type, card, user, goals, settings]);
  const written = book && exampleOf(book, type, card);

  const [text, setText] = useState('');
  const [run, setRun] = useState<Run>();
  const [note, setNote] = useState<string>();
  // what was just written, until the page has read it back
  const [fresh, setFresh] = useState<{ type: CoachType; rev: number; text: ExampleText }>();
  const held = fresh && fresh.type === type && (book?.rev ?? 0) < fresh.rev ? fresh.text : undefined;
  const sample: ExampleText = held ?? written ?? plain;
  const writing = run?.type === type ? run : undefined;
  const words = writing?.text?.body?.trim();
  const shown: ExampleText = words
    ? { subject: writing?.text?.subject ?? sample.subject, body: words }
    : sample;

  const going = useRef<AbortController>(undefined);
  const busy = !!run?.own;
  const stop = () => going.current?.abort();

  // Orbit drafts on the server too: it gets the new style with every change, behind the page
  const share = async () => {
    if (!isServerUser(user.id) || (await shareStyleCard(user.id).catch(() => false))) return;
    toast.push({
      text: 'Saved on this device only. Orbit could not be reached, so try that again in a moment.',
      tone: 'bad',
    });
  };

  /** One thing is written at a time: what was going on is stopped, and only the newest may touch the page. */
  const begin = (own: boolean) => {
    stop();
    const c = new AbortController();
    going.current = c;
    setRun({ type, own });
    const mine = () => going.current === c;
    return {
      signal: c.signal,
      onText: (t: Partial<ExampleText>) => mine() && setRun({ type, own, text: t }),
      end: () => {
        if (!mine()) return;
        going.current = undefined;
        setRun(undefined);
      },
    };
  };

  const change = async (said: string, fixed?: StyleChange[]) => {
    if (busy || !kept) return false;
    setNote(undefined);
    const w = begin(true);
    const was = sample;
    try {
      const r = await changeStyle(
        user,
        { said, type, message: { subject: was.subject, body: was.body }, fixed },
        { signal: w.signal, onText: w.onText },
      );
      if (r.ok) {
        if (r.text) setFresh({ type, rev: r.rev, text: r.text });
        else if (plainIn(r.card).body === was.body)
          setNote('Saved for your drafts. This example could not be rewritten right now.');
        void share();
        return true;
      }
      if (r.why === 'failed') setNote(r.message);
      if (r.why === 'same')
        setNote(fixed ? 'Already set that way.' : 'Nothing to change there. Try saying it another way.');
      return false;
    } catch (e) {
      console.warn('writing style', e);
      setNote('That did not save. Try again.');
      return false;
    } finally {
      w.end();
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const asked = text.trim();
    if (!asked || busy || !kept) return;
    setText('');
    // stopped or refused: their words come back, unless they have begun on others
    void change(asked).then((ok) => !ok && setText((now) => now || asked));
  };
  // what each suggestion sets, by what is on screen: fewer words, a tone, a sign-off other than the one shown
  const fixedFor = (s: string): StyleChange[] => {
    if (s === 'More direct')
      return [
        ...toneChanges('direct', user.firstName),
        { kind: 'length', words: Math.max(40, Math.round((card.avgMessageWords * 0.7) / 10) * 10) },
      ];
    if (s === 'Different sign-off') {
      const last =
        sample.body
          .trim()
          .split(/\n{2,}/)
          .at(-1) ?? '';
      return [{ kind: 'signoff', word: otherSignoff(last.split('\n')[0]!.replace(/[,!.]+$/, '')) }];
    }
    return interpretFeedback(s, card).changes;
  };
  const suggest = (s: string) => {
    const fixed = fixedFor(s);
    const word = fixed.find((c) => c.kind === 'signoff');
    void change(s === 'Different sign-off' && word ? `Sign off with "${word.word}"` : s, fixed);
  };
  const step = async (go: typeof undoStep) => {
    if (busy) return;
    stop();
    setNote(undefined);
    setFresh(undefined);
    // the page follows what the step was about, so what comes back is seen
    const s = await go(user);
    if (!s) return;
    setType(s.type);
    void share();
  };

  // a change made on another kind, or notes the plain example cannot show: this one is written again in the style as
  // it is now, once for each style
  const tried = useRef(new Set<string>());
  const style = styleKey(card);
  const behind = !!kept && !written && !held && !busy && hasNotes(card);
  useEffect(() => {
    const key = `${type}:${style}`;
    if (!behind || tried.current.has(key) || !isServerUser(user.id) || !canWriteExample()) return;
    tried.current.add(key);
    const w = begin(false);
    void writeExample(user, type, { subject: plain.subject, body: plain.body }, w)
      .then((r) => r && setFresh({ type, ...r }))
      .catch(() => undefined)
      .finally(w.end);
  }, [behind, type, style]);
  // another kind was opened: what Orbit was writing by itself for the last one is not waited for
  useEffect(() => {
    if (run && !run.own && run.type !== type) {
      tried.current.delete(`${run.type}:${style}`);
      stop();
    }
  }, [type]);
  useEffect(
    () => () => {
      stop();
    },
    [],
  );

  return (
    <div className="min-w-0 pb-10" data-testid="outreach-coach">
      <GlassToggle
        label="Kind of message"
        value={type}
        onChange={setType}
        options={COACH_TYPES.map((t) => ({ value: t.id, label: t.label }))}
      />
      <div
        className={cx(
          'mt-[34px] min-h-[300px] text-[17px] leading-[1.6] text-ink transition-opacity duration-200 sm:text-[18px]',
          // read, and about to be written over
          writing && !words && 'opacity-40',
        )}
        aria-busy={!!writing}
        data-testid="coach-sample"
      >
        {shown.subject && (
          <p className="mb-[22px] font-semibold" data-testid="coach-sample-subject">
            {shown.subject}
          </p>
        )}
        <div className="space-y-[18px]" data-testid="coach-sample-body">
          {shown.body
            .split(/\n{2,}/)
            .filter((p) => p.trim())
            .map((p, i) => (
              <p key={i} className="whitespace-pre-wrap break-words">
                {p}
              </p>
            ))}
        </div>
      </div>
      <form
        onSubmit={submit}
        className="mt-9 flex h-[52px] items-center rounded-full bg-white pr-2 pl-[22px] shadow-[0_0_0_1px_#e4e1dd] focus-within:shadow-[0_0_0_1.5px_var(--color-accent)]"
        data-testid="coach-feedback"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={ASK_MAX}
          placeholder="Tell Orbit what to change"
          aria-label="Tell Orbit what to change"
          className="settings-chip-input min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-3 sm:text-[15px]"
          data-testid="coach-feedback-input"
        />
        {run ? (
          <button
            type="button"
            onClick={stop}
            aria-label="Stop"
            title="Stop"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2"
            data-testid="coach-stop"
          >
            <Square size={13} fill="currentColor" aria-hidden />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!text.trim()}
            aria-label="Send"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 disabled:cursor-default"
            data-testid="coach-apply"
          >
            <ArrowUp size={18} strokeWidth={2} aria-hidden />
          </button>
        )}
      </form>
      <div className="mt-2.5 flex items-start justify-between gap-4 pr-2 pl-[22px]">
        <div className="flex flex-wrap gap-x-7">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => suggest(s)}
              disabled={busy}
              className="h-10 rounded-md text-[14.5px] text-ink-2 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-default disabled:opacity-40"
              data-testid={`coach-suggest-${s.toLowerCase().replace(/[^a-z]+/g, '-')}`}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 gap-1">
          <StepButton
            label="Undo"
            disabled={busy || !book?.at}
            onClick={() => void step(undoStep)}
            testId="coach-undo"
          >
            <Undo2 size={18} strokeWidth={1.8} aria-hidden />
          </StepButton>
          <StepButton
            label="Redo"
            disabled={busy || !book || book.at >= book.steps.length}
            onClick={() => void step(redoStep)}
            testId="coach-redo"
          >
            <Redo2 size={18} strokeWidth={1.8} aria-hidden />
          </StepButton>
        </div>
      </div>
      <p
        className="mt-2 min-h-6 pl-[22px] text-[14.5px] text-ink-2"
        aria-live="polite"
        data-testid="coach-note"
      >
        {note}
      </p>
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  testId,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="grid h-10 w-10 place-items-center rounded-full text-ink-2 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-default disabled:bg-transparent disabled:text-ink-3 disabled:opacity-40"
      data-testid={testId}
    >
      {children}
    </button>
  );
}
