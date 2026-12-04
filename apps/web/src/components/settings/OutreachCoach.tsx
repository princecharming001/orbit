/**
 * Settings, Writing style, the top of the page: how the student's messages will sound, and how to change it. One
 * example message, written by the real draft engine in their current style and switchable between the kinds of
 * outreach (cold email, LinkedIn note, LinkedIn message, reply, follow-up); under it the controls, each one changing
 * the example at once: tone, length, and anything else in their own words ("never say 'circle back'"). Every change
 * says "Saved" with an Undo, and the full list of changes sits folded underneath. When what they actually sent shows
 * something worth changing, one line says so and opens to the fixes.
 */
import type { CoachFinding, CoachSample, CoachType, User } from '@orbit/core';
import {
  applyStyleChange,
  COACH_SAMPLE_RECIPIENT,
  COACH_TYPES,
  coachSample,
  coachTypeInfo,
  defaultStyleCard,
  reviewOutreach,
  type StylePreset,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronDown } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { db } from '../../db/schema';
import { applyCoachFeedback, claudeSampleFor, coachSampleUser, sentForCoach } from '../../engine/coach';
import {
  lengthOfCard,
  STYLE_TONES,
  type StyleLength,
  type StyleTuningEntry,
  setStyleLength,
  setStyleTone,
  styleTuningLog,
  toneOfCard,
  tuneStyle,
  undoStyleTuning,
  undoStyleTunings,
} from '../../engine/style';
import { llmEnabled, toLlmError } from '../../integrations/anthropic';
import { Button, cx, relDate, Tabs, Textarea, useToast } from '../../ui';
import { fitSample } from './exampleFit';
import { Segmented, SettingsPanel, SettingsRow } from './kit';

const LOG_PREVIEW = 6;

/** Things often asked for that tone and length do not cover; a tap adds the words to the box. */
const CHIPS = ['Different greeting', 'Different sign-off', 'Get to the ask faster', 'No exclamation marks'];

const TONE_LABEL: Record<StylePreset, string> = { warm: 'Warm', direct: 'Direct', formal: 'Formal' };
const LENGTHS: { value: StyleLength; label: string }[] = [
  { value: 'shorter', label: 'Shorter' },
  { value: 'standard', label: 'Standard' },
  { value: 'longer', label: 'Longer' },
];

const NOUNS: Record<CoachType, [string, string]> = {
  cold_email: ['cold email', 'cold emails'],
  linkedin_note: ['LinkedIn note', 'LinkedIn notes'],
  linkedin_message: ['LinkedIn message', 'LinkedIn messages'],
  reply: ['reply', 'replies'],
  follow_up: ['follow-up', 'follow-ups'],
};
/** "a cold email", "3 LinkedIn notes" */
const noun = (type: CoachType, n = 1) => NOUNS[type][n === 1 ? 0 : 1];

/** Whether the words of a chip are in the box (any case). */
export function chipOn(text: string, chip: string): boolean {
  return text.toLowerCase().includes(chip.toLowerCase());
}

/** A chip's words added to the box, or taken out again when they are already there. */
export function toggleChip(text: string, chip: string): string {
  if (!chipOn(text, chip))
    return text.trim() ? `${text.trim().replace(/[,.]$/, '')}, ${chip.toLowerCase()}` : chip;
  const at = text.toLowerCase().indexOf(chip.toLowerCase());
  const rest = `${text.slice(0, at)}${text.slice(at + chip.length)}`;
  // the comma that joined it goes too
  return rest
    .replace(/\s*,\s*,\s*/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The last change, said back with an Undo. */
type Saved = { ids: string[]; what: string } | { ids: []; what: 'already' };

export function OutreachCoach({ user }: { user: User }) {
  const toast = useToast();
  const [type, setType] = useState<CoachType>('cold_email');
  const profile = useLiveQuery(() => db.styles.get(user.id), [user.id]);
  const settings = useLiveQuery(() => db.settings.get(user.id), [user.id]);
  const goals = useLiveQuery(() => db.goals.get(user.id), [user.id]);
  const sent = useLiveQuery(() => sentForCoach(user.id), [user.id]);
  const log = useLiveQuery(() => styleTuningLog(user.id), [user.id]) ?? [];
  const card = profile?.card ?? defaultStyleCard(settings?.tonePreset ?? 'warm', user.firstName);

  // the example, from the real draft engine, rewritten whenever the card or the kind changes
  const sample = useMemo(
    () =>
      coachSample(type, {
        user: coachSampleUser(user, goals, settings),
        styleCard: card,
        now: new Date(),
      }),
    [type, card, user, goals, settings],
  );
  const review = useMemo(() => reviewOutreach(type, sent ?? [], sample), [type, sent, sample]);

  // Claude's version of the example, on request; any change to the card or the kind goes back to the template's
  const [claude, setClaude] = useState<{ key: string; sample: CoachSample }>();
  const [writing, setWriting] = useState(false);
  const sampleKey = `${type}:${profile?.updatedAt ?? ''}`;
  const claudeSample = claude?.key === sampleKey ? claude.sample : undefined;
  const claudeShown = !!claudeSample;
  const info = coachTypeInfo(type);
  // the template can run a little past its channel's limit ("317 / 300 characters"): the example stays inside it
  const fitted = useMemo(() => fitSample(sample, info), [sample, info]);
  const shown = claudeSample ?? fitted;
  const claudeOn = llmEnabled('drafts');

  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  const note = (entries: StyleTuningEntry[], what: string) =>
    setSaved(entries.length ? { ids: entries.map((e) => e.id), what } : { ids: [], what: 'already' });

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const apply = (words: string) =>
    run(async () => {
      if (!words.trim()) return;
      const r = await applyCoachFeedback(user, words, type);
      if (r.claudeError)
        toast.push({ text: `${r.claudeError} Saved it as a note for your drafts.`, ttl: 7000 });
      note(r.entries, r.entries.map((e) => e.summary).join('; '));
      setText('');
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void apply(text);
  };
  const tone = (t: StylePreset) =>
    run(async () => note(await setStyleTone(user, t), `${TONE_LABEL[t]} tone`));
  const length = (l: StyleLength) =>
    run(async () =>
      note(await setStyleLength(user, l), `${LENGTHS.find((x) => x.value === l)!.label} messages`),
    );
  const undo = () =>
    run(async () => {
      if (saved?.ids.length) await undoStyleTunings(user, saved.ids);
      setSaved(undefined);
    });
  const fix = async (f: CoachFinding) => {
    if (!f.fix) return;
    await tuneStyle(user, [f.fix.change], { by: 'coach', said: f.title, type });
  };
  const rewrite = async () => {
    setWriting(true);
    try {
      const s = await claudeSampleFor(user, type, card);
      if (s) setClaude({ key: sampleKey, sample: s });
      else toast.push({ text: 'Claude is off for drafts. Turn it on in Settings, Integrations.' });
    } catch (e) {
      toast.push({ text: toLlmError(e).message, ttl: 7000 });
    } finally {
      setWriting(false);
    }
  };

  const overLimit = info.maxChars
    ? shown.chars > info.maxChars
    : info.maxWords
      ? shown.words > info.maxWords
      : false;

  return (
    <div className="min-w-0 space-y-5" data-testid="outreach-coach">
      {/* the example: what a message sounds like now */}
      <SettingsPanel title="Your messages" description="An example in your current style.">
        <div className="space-y-3 pb-1">
          <Tabs
            value={type}
            onChange={(t) => setType(t)}
            items={COACH_TYPES.map((t) => ({ value: t.id, label: t.label }))}
          />
          <section className="rounded-[10px] bg-canvas-2/70 px-4" data-testid="coach-sample">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-line-2 py-2.5 text-[12px] text-ink-3">
              <span className="min-w-0">
                Example {noun(type)} to {COACH_SAMPLE_RECIPIENT.name}, {COACH_SAMPLE_RECIPIENT.title} at{' '}
                {COACH_SAMPLE_RECIPIENT.org}
              </span>
              <span
                className={cx('tabular shrink-0', overLimit && 'text-warn')}
                title={info.blurb}
                data-testid="coach-sample-size"
              >
                {info.maxChars ? `${shown.chars} / ${info.maxChars} characters` : `${shown.words} words`}
              </span>
            </div>
            {shown.subject && (
              <div className="border-b border-line-2 py-2 text-[13px]">
                <span className="text-ink-3">Subject </span>
                <span className="font-medium" data-testid="coach-sample-subject">
                  {shown.subject}
                </span>
              </div>
            )}
            <pre
              className="whitespace-pre-wrap break-words py-3 font-sans text-[13.5px] leading-[1.65] text-ink"
              data-testid="coach-sample-body"
            >
              {shown.body}
            </pre>
            {claudeOn && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-2 py-2 text-[12px] text-ink-3">
                {!claudeShown ? (
                  <button
                    type="button"
                    className="text-accent hover:underline disabled:opacity-50"
                    onClick={rewrite}
                    disabled={writing}
                    data-testid="coach-sample-claude"
                  >
                    {writing ? 'Writing…' : 'Write it with Claude'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => setClaude(undefined)}
                  >
                    Show the template
                  </button>
                )}
              </div>
            )}
          </section>
          {info.blurb && <p className="mt-2 text-[12.5px] text-ink-3">{info.blurb}</p>}

          {/* what they sent, read back: only when there is something to change */}
          {review.findings.length > 0 && (
            <details className="group/review mt-4" data-testid="coach-review">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[13px] text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                <span className="mr-0.5 h-1.5 w-1.5 rounded-full bg-warn" aria-hidden />
                {review.findings.length === 1
                  ? `One thing to change in your ${noun(type, 2)}`
                  : `${review.findings.length} things to change in your ${noun(type, 2)}`}
                {review.basis === 'sent' && (
                  <span className="text-ink-3 tabular" data-testid="coach-reply-rate">
                    {' '}
                    · {review.replied} of {review.sent} replied
                  </span>
                )}
                <ChevronDown
                  size={14}
                  className="transition-transform group-open/review:rotate-180"
                  aria-hidden
                />
              </summary>
              <ul className="mt-2 divide-y divide-line-2" data-testid="coach-findings">
                {review.findings.map((f) => (
                  <FindingRow
                    key={f.id}
                    f={f}
                    total={review.basis === 'sent' ? review.sent : 0}
                    done={!!f.fix && !applyStyleChange(card, f.fix.change, user.firstName)}
                    onFix={() => fix(f)}
                  />
                ))}
              </ul>
            </details>
          )}
        </div>
      </SettingsPanel>

      {/* the controls, each changing the example above */}
      <SettingsPanel
        title="Change how it sounds"
        description="Each change shows in the example above."
        data-testid="style-controls"
      >
        <SettingsRow
          label="Tone"
          data-testid="settings-tone"
          control={
            <Segmented
              label="Tone"
              value={toneOfCard(card)}
              onChange={(t) => void tone(t)}
              disabled={busy}
              options={STYLE_TONES.map((t) => ({
                value: t,
                label: TONE_LABEL[t],
                testId: `style-tone-${t}`,
              }))}
            />
          }
        />
        <SettingsRow
          label="Length"
          data-testid="settings-length"
          control={
            <Segmented
              label="Length"
              value={lengthOfCard(card)}
              onChange={(l) => void length(l)}
              disabled={busy}
              options={LENGTHS.map((l) => ({ ...l, testId: `style-length-${l.value}` }))}
            />
          }
        />
        <form onSubmit={submit} className="py-3.5" data-testid="coach-feedback">
          <label htmlFor="coach-feedback" className="block text-[14px] text-ink">
            Anything else?
          </label>
          <Textarea
            id="coach-feedback"
            rows={2}
            className="mt-2"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void apply(text);
              }
            }}
            placeholder={`e.g. never say "I hope this finds you well"`}
            data-testid="coach-feedback-input"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {CHIPS.map((c) => {
                // pressed while its words are in the box; tapping it again takes them out
                const on = chipOn(text, c);
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setText((t) => toggleChip(t, c))}
                    disabled={busy}
                    className={cx(
                      'h-7 rounded-full px-2.5 text-[12.5px] disabled:opacity-50',
                      on
                        ? 'bg-ink text-white chip-on'
                        : 'border border-line text-ink-2 hover:bg-canvas-2 hover:text-ink',
                    )}
                    data-testid={`coach-chip-${c.toLowerCase().replace(/[^a-z]+/g, '-')}`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
            <Button
              size="sm"
              variant="primary"
              type="submit"
              disabled={!text.trim() || busy}
              data-testid="coach-apply"
            >
              {busy && text.trim() ? 'Applying…' : 'Apply'}
            </Button>
          </div>
          {/* the last change, said back, and every change behind a fold */}
          {saved && (
            <p
              className="mt-3 flex flex-wrap items-baseline gap-x-2 text-[13px]"
              aria-live="polite"
              data-testid="style-saved"
            >
              {saved.what === 'already' ? (
                <span className="text-ink-3">Already set that way.</span>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1 self-center text-good">
                    <Check size={14} aria-hidden />
                    Saved
                  </span>
                  <span className="min-w-0 break-words text-ink-2">{saved.what}</span>
                  <button
                    type="button"
                    className="text-ink-3 underline underline-offset-2 hover:text-ink"
                    onClick={() => void undo()}
                    disabled={busy}
                    data-testid="style-saved-undo"
                  >
                    Undo
                  </button>
                </>
              )}
            </p>
          )}
          <TuningLog user={user} log={log} />
        </form>
      </SettingsPanel>
    </div>
  );
}

function FindingRow({
  f,
  total,
  done,
  onFix,
}: {
  f: CoachFinding;
  total: number;
  done: boolean;
  onFix: () => void;
}) {
  const dot = { high: 'bg-bad', medium: 'bg-warn', low: 'bg-ink-3' }[f.severity];
  return (
    <li className="py-3.5" data-testid={`coach-finding-${f.id}`}>
      <div className="flex items-start gap-2.5">
        <span className={cx('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', dot)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <span className="text-[13.5px] font-medium">{f.title}</span>
            {total > 1 && (
              <span className="text-[12px] text-ink-3 tabular">
                in {f.count} of {total}
              </span>
            )}
          </div>
          {f.quote && (
            <blockquote className="mt-1.5 border-l-2 border-line pl-3 text-[13px] italic leading-relaxed text-ink-2 break-words">
              {f.quote}
            </blockquote>
          )}
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{f.why}</p>
          {f.fix &&
            (done ? (
              <span className="mt-2 inline-flex items-center gap-1 text-[12px] text-good">
                <Check size={13} /> In your style now
              </span>
            ) : (
              <Button size="sm" className="mt-2" onClick={onFix} data-testid={`coach-fix-${f.id}`}>
                Fix this: {f.fix.label}
              </Button>
            ))}
        </div>
      </div>
    </li>
  );
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const same = (a: string, b: string) => plain(a) === plain(b);

/** Every change made here, newest first, each with its own Undo; folded to one line. */
function TuningLog({ user, log }: { user: User; log: StyleTuningEntry[] }) {
  const [all, setAll] = useState(false);
  if (!log.length) return null;
  const shown = all ? log : log.slice(0, LOG_PREVIEW);
  const live = log.filter((e) => !e.undoneAt).length;
  return (
    <details className="group/log mt-3" data-testid="coach-log">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
        Your changes ({live})
        <ChevronDown size={13} className="transition-transform group-open/log:rotate-180" aria-hidden />
      </summary>
      <ul className="mt-1 divide-y divide-line-2">
        {shown.map((e) => (
          <li
            key={e.id}
            className={cx(
              'flex items-start justify-between gap-3 py-2 text-[13px]',
              e.undoneAt && 'text-ink-3',
            )}
            data-testid="coach-log-entry"
          >
            <span className={cx('min-w-0 break-words', e.undoneAt && 'line-through')}>
              {/* what was asked, only where it says more than what changed ("Direct tone", not a repeat) */}
              {same(e.said, e.summary) ? null : <span className="text-ink-3">{e.said} · </span>}
              {e.summary}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-[12px] text-ink-3">
              <span className="hidden sm:inline">{relDate(e.at)}</span>
              {e.undoneAt ? (
                'Undone'
              ) : (
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => undoStyleTuning(user, e.id)}
                  data-testid="coach-log-undo"
                >
                  Undo
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {log.length > LOG_PREVIEW && (
        <button
          type="button"
          className="mt-1 text-[12px] text-ink-3 hover:text-ink"
          onClick={() => setAll((v) => !v)}
        >
          {all ? 'Show fewer' : `Show all ${log.length}`}
        </button>
      )}
    </details>
  );
}
