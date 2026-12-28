/**
 * Settings, Writing style: one example message the way Orbit would write it for this student now, in the style it
 * learned from what they sent, and one box to say what to change in their own words. A change shows in the example at
 * once, is what every new draft follows from then on, and can be undone. Tone and length are only suggestions to press.
 */
import type { CoachType, StyleChange, User } from '@orbit/core';
import { COACH_TYPES, coachSample, coachTypeInfo, defaultStyleCard } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUp } from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { db } from '../../db/schema';
import { applyCoachFeedback, coachSampleUser } from '../../engine/coach';
import { otherSignoff } from '../../engine/coachTuning';
import { type StyleTuningEntry, toneChanges, tuneStyle, undoStyleTunings } from '../../engine/style';
import { catchUpStyle, shareStyleCard } from '../../engine/voice';
import { isServerUser } from '../../integrations/orbitApi';
import { Spinner, useToast } from '../../ui';
import { fitSample } from './exampleFit';
import { GlassToggle } from './GlassToggle';

const SUGGESTIONS = ['Warmer', 'Shorter', 'More direct', 'Different sign-off'];

export function OutreachCoach({ user }: { user: User }) {
  const toast = useToast();
  const [type, setType] = useState<CoachType>('cold_email');
  const profile = useLiveQuery(() => db.styles.get(user.id), [user.id]);
  const settings = useLiveQuery(() => db.settings.get(user.id), [user.id]);
  const goals = useLiveQuery(() => db.goals.get(user.id), [user.id]);
  const card = profile?.card ?? defaultStyleCard(settings?.tonePreset ?? 'warm', user.firstName);
  useEffect(() => {
    void catchUpStyle(user).catch(() => undefined);
  }, [user.id]);

  // written by the real draft engine, and kept inside its channel's limit
  const sample = useMemo(
    () =>
      fitSample(
        coachSample(type, { user: coachSampleUser(user, goals, settings), styleCard: card, now: new Date() }),
        coachTypeInfo(type),
      ),
    [type, card, user, goals, settings],
  );

  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // the last change: what it was, and the entries Undo takes back (none when it was already set that way)
  const [saved, setSaved] = useState<{ ids: string[]; what: string }>();

  // Orbit drafts on the server too: it gets the new style with every change
  const share = async () => {
    if (!isServerUser(user.id) || (await shareStyleCard(user.id).catch(() => false))) return;
    toast.push({
      text: 'Saved on this device only. Orbit could not be reached, so try that again in a moment.',
      tone: 'bad',
    });
  };
  const run = async (change: () => Promise<StyleTuningEntry[]>, what?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const entries = await change();
      setSaved({ ids: entries.map((e) => e.id), what: what ?? entries.map((e) => e.summary).join('; ') });
      if (entries.length) await share();
    } finally {
      setBusy(false);
    }
  };
  const say = (words: string) =>
    run(async () => {
      const r = await applyCoachFeedback(user, words, type);
      if (r.claudeError)
        toast.push({ text: `${r.claudeError} Saved it as a note for your drafts.`, ttl: 7000 });
      return r.entries;
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words || busy) return;
    void say(words).then(() => setText(''));
  };
  // these two go by what is on screen: a tone and fewer words, and a sign-off other than the one shown
  const changesFor = (words: string): StyleChange[] | undefined => {
    if (words === 'More direct')
      return [
        ...toneChanges('direct', user.firstName),
        { kind: 'length', words: Math.max(40, Math.round((card.avgMessageWords * 0.7) / 10) * 10) },
      ];
    if (words !== 'Different sign-off') return undefined;
    const last =
      sample.body
        .trim()
        .split(/\n{2,}/)
        .at(-1) ?? '';
    return [{ kind: 'signoff', word: otherSignoff(last.split('\n')[0]!.replace(/[,!.]+$/, '')) }];
  };
  const suggest = (words: string) =>
    run(async () => {
      const changes = changesFor(words);
      return changes
        ? (await tuneStyle(user, changes, { by: 'you', said: words, type })).entries
        : (await applyCoachFeedback(user, words, type)).entries;
    }, words.toLowerCase());
  const undo = async () => {
    if (!saved?.ids.length || busy) return;
    setBusy(true);
    try {
      await undoStyleTunings(user, saved.ids);
      setSaved(undefined);
      await share();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 pb-10" data-testid="outreach-coach">
      <GlassToggle
        label="Kind of message"
        value={type}
        onChange={setType}
        options={COACH_TYPES.map((t) => ({ value: t.id, label: t.label }))}
      />
      <div
        className="mt-[34px] min-h-[300px] text-[17px] leading-[1.6] text-ink sm:text-[18px]"
        data-testid="coach-sample"
      >
        {sample.subject && (
          <p className="mb-[22px] font-semibold" data-testid="coach-sample-subject">
            {sample.subject}
          </p>
        )}
        <div className="space-y-[18px]" data-testid="coach-sample-body">
          {sample.body
            .split(/\n{2,}/)
            .filter((p) => p.trim())
            .map((p, i) => (
              <p key={`${i}:${p}`} className="whitespace-pre-wrap break-words">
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
          placeholder="Tell Orbit what to change"
          aria-label="Tell Orbit what to change"
          className="settings-chip-input min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-3 sm:text-[15px]"
          data-testid="coach-feedback-input"
        />
        <button
          type="submit"
          disabled={!text.trim() || busy}
          aria-label="Send"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 disabled:cursor-default"
          data-testid="coach-apply"
        >
          {busy ? <Spinner className="h-4 w-4" /> : <ArrowUp size={18} strokeWidth={2} aria-hidden />}
        </button>
      </form>
      <div className="mt-2.5 flex flex-wrap gap-x-7 pl-[22px]">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => void suggest(s)}
            disabled={busy}
            className="h-10 rounded-md text-[14.5px] text-ink-2 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            data-testid={`coach-suggest-${s.toLowerCase().replace(/[^a-z]+/g, '-')}`}
          >
            {s}
          </button>
        ))}
      </div>
      <p className="mt-2 min-h-6 pl-[22px] text-[14.5px] text-ink-2" aria-live="polite">
        {saved && (
          <span data-testid="style-saved">
            {saved.ids.length ? `Saved: ${saved.what}. ` : 'Already set that way.'}
            {saved.ids.length > 0 && (
              <button
                type="button"
                className="font-medium text-ink underline-offset-4 hover:underline"
                onClick={() => void undo()}
                disabled={busy}
                data-testid="style-saved-undo"
              >
                Undo
              </button>
            )}
          </span>
        )}
      </p>
    </div>
  );
}
