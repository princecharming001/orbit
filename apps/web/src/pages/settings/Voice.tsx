/**
 * Settings, Writing style, "Teach Orbit your voice" (plan 29 §B1, §B5): one group for everything Orbit learns from
 * the student rather than what they set. A short summary of their style in plain sentences (and, once there are
 * drafts to read, whether those drafts sound like them, in words, not a score); learning from their sent messages,
 * with when it last did and what it read; pasting a message they wrote; and what their edits to drafts showed, one
 * line each with Keep and Forget (a forgotten note is never learned again). One quiet line links to the answers in
 * Goals that drafts draw on. The same group in both modes: an account reads the server's notes, local mode this
 * browser's own.
 */
import {
  cardProse,
  decideVoiceNote,
  STYLE_SOURCE_WORDS,
  type StyleCard,
  scopeWords,
  type User,
  type VoiceNote,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { SettingsPanel, SettingsRow } from '../../components/settings/kit';
import { db } from '../../db/schema';
import { instant } from '../../engine/instant';
import { addStyleSample, learnStyle, removeStyleSample } from '../../engine/style';
import { decideNote, readVoice, relearnVoice, type VoiceView } from '../../engine/voice';
import { writingOn } from '../../engine/writingTo';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { useSession } from '../../state/session';
import { Button, relDate, Spinner, Textarea, useToast } from '../../ui';

/** Whether recent drafts sound like the student, in words; nothing before there are drafts to read. */
export function soundsLikeYouLine(score: number | null): string | undefined {
  if (score === null) return undefined;
  return score >= 2.5
    ? 'Your recent drafts sound like you.'
    : score >= 1.5
      ? 'Most of your recent drafts sound like you; a few drifted.'
      : 'Your recent drafts often did not sound like you. Orbit holds those for your tap.';
}

/** The style in two lines: the greeting and sign-off, then the "never say" list (or how they write). */
export function styleSummary(prose: string[]): string[] {
  const greet = prose.find((l) => /^You (greet|sign off)/.test(l));
  const never = prose.find((l) => l.startsWith('You never say'));
  const write = prose.find((l) => l.startsWith('You write'));
  return [greet, never ?? write].filter((l): l is string => !!l);
}

/** The same words for exactly one of them: "1 sent email", "1 example you pasted". */
const STYLE_SOURCE_ONE: Record<keyof typeof STYLE_SOURCE_WORDS, string> = {
  email: 'sent email',
  linkedin: 'LinkedIn message',
  orbit: 'message you edited in Orbit',
  pasted: 'example you pasted',
};

/** "12 sent emails and 3 LinkedIn messages", "1 example you pasted" */
export function learnedFrom(card: Pick<StyleCard, 'sources' | 'builtFromCount'>): string {
  const parts = card.sources
    ? (Object.entries(card.sources) as [keyof typeof STYLE_SOURCE_WORDS, number][])
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${n} ${n === 1 ? STYLE_SOURCE_ONE[k] : STYLE_SOURCE_WORDS[k]}`)
    : [];
  if (!parts.length)
    return `${card.builtFromCount} ${card.builtFromCount === 1 ? 'message' : 'messages'} you wrote`;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** "60 sent emails and 12 LinkedIn messages" as the start of a sentence (a count stays as it is). */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const NOTES_SHOWN = 8;
/** Where a note came from: the student's own press or ask, or the edits behind it. */
function noteFrom(n: VoiceNote): string {
  if (n.tone || n.length) return n.scope?.personId ? 'You asked for this' : 'From what you ask for';
  return `${n.keptAt ? 'Kept' : 'Learned'} from ${n.evidence.length} ${n.evidence.length === 1 ? 'edit' : 'edits'}`;
}

export function VoiceSection() {
  const { user } = useSession();
  if (!user) return null;
  return <Voice user={user} />;
}

function Voice({ user }: { user: User }) {
  const toast = useToast();
  // the voice as this page last showed it (the student's own), there at once and read again behind
  const [view, setView] = useLastAnswer<VoiceView>(`voice:${user.id}`);
  const [busy, setBusy] = useState<string>();
  const [all, setAll] = useState(false);
  const on = useLiveQuery(
    () => writingOn({ id: user.id, firstName: user.firstName }),
    [user.id, user.firstName],
  );
  const profile = useLiveQuery(() => db.styles.get(user.id), [user.id]);
  const load = useCallback(async () => setView(await readVoice(user)), [user]);
  // read again whenever the style changes (a tone, a length, a pasted message), so the summary keeps up
  useEffect(() => {
    void load();
  }, [load, profile?.updatedAt]);

  const decide = async (id: string, action: 'keep' | 'forget') => {
    const put = (note: VoiceNote | undefined, at?: number) =>
      setView((v) => {
        if (!v) return v;
        const notes = v.notes.filter((n) => n.id !== id);
        if (note) notes.splice(at ?? v.notes.findIndex((n) => n.id === id), 0, note);
        return { ...v, notes };
      });
    const at = view?.notes.findIndex((n) => n.id === id) ?? -1;
    const was = view?.notes[at];
    if (!was) return;
    const about = `voice:${id}`;
    await instant({
      key: about,
      apply: () => {
        put(action === 'forget' ? undefined : decideVoiceNote([was], id, 'keep', new Date()).note);
        toast.push({
          text:
            action === 'forget'
              ? 'Forgotten. Orbit will not learn that again.'
              : 'Kept. Your drafts follow it.',
          about,
        });
        return () => put(was, at);
      },
      run: () => decideNote(user.id, id, action),
      refused: (r) => (r.ok ? undefined : r.message),
      settle: (r) => {
        if (r.ok && action === 'keep') put(r.note);
      },
      failed: '',
      onFail: (why) =>
        toast.push({ text: `That did not change what Orbit learned. ${why}`, tone: 'bad', about }),
    });
  };

  const relearn = async () => {
    setBusy('relearn');
    const r = await relearnVoice(user);
    setBusy(undefined);
    toast.push({ text: r.message, tone: r.ok ? undefined : 'bad', ttl: r.ok ? undefined : 8000 });
    if (r.ok) await load();
  };

  if (!view) return <Spinner />;
  // the card the controls above change: this browser's when it has one, else the one read with the voice
  const card = profile?.card ?? view.card;
  const prose = profile?.card ? cardProse(profile.card) : view.cardProse;
  // a starting style is not theirs yet: drafts lean on Orbit's own wording, so the summary says that instead
  const starting = prose.some((l) => /starting style/i.test(l));
  const summary = starting
    ? ['A starting style for now. Change it above, or teach Orbit below.']
    : styleSummary(prose);
  const sounds = starting ? undefined : soundsLikeYouLine(view.soundsLikeYou);
  const learned = card.builtFromCount > 0;
  const own = view.ownWords.length;

  return (
    <SettingsPanel
      title="Teach Orbit your voice"
      description="Orbit learns how you write from what you send."
      data-testid="voice-card"
      footer={
        <p className="mr-auto text-[12.5px] text-ink-3" data-testid="voice-own-words">
          Answers your drafts use: {own || 'none yet'} ·{' '}
          <Link to="/settings/goals" className="text-ink-2 underline underline-offset-2 hover:text-ink">
            Edit in Goals
          </Link>
        </p>
      }
    >
      <div className="space-y-1 py-3 text-[13.5px] text-ink-2" data-testid="voice-summary">
        {summary.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {!starting &&
          on?.map((c) => (
            <p key={c.channel} data-testid={`voice-on-${c.channel}`}>
              {c.channel === 'gmail' ? 'By email' : 'On LinkedIn'}: {c.words}.
            </p>
          ))}
        {sounds && (
          <p className="text-ink-3" data-testid="voice-score">
            {sounds}
          </p>
        )}
      </div>
      <SettingsRow
        label="Learned from your sent messages"
        description={
          // Orbit learns this on its own, from a sample of what they sent; the button only asks for it sooner
          <span data-testid="voice-relearned">
            {learned
              ? `${sentence(learnedFrom(card))}${view.relearnedAt ? `, ${relDate(view.relearnedAt).toLowerCase()}` : ''}. Updates on its own.`
              : 'Orbit learns this on its own once you have sent a few messages.'}
          </span>
        }
        control={
          <Button size="sm" onClick={relearn} disabled={!!busy} data-testid="voice-relearn">
            {busy === 'relearn' ? 'Learning…' : learned ? 'Learn again' : 'Learn now'}
          </Button>
        }
      />
      <PasteRow user={user} samples={profile?.samples ?? []} />
      <div className="py-3.5" data-testid="voice-notes">
        <div className="text-[14px] text-ink">What your edits showed</div>
        {!view.notes.length ? (
          <p className="mt-0.5 text-[13px] text-ink-3" data-testid="voice-notes-empty">
            Nothing yet. When you edit a draft before sending, what it shows appears here.
          </p>
        ) : (
          <div className="mt-1 divide-y divide-line-2">
            {(all ? view.notes : view.notes.slice(0, NOTES_SHOWN)).map((n) => (
              <div key={n.id} className="flex flex-wrap items-center gap-3 py-2.5" data-testid="voice-note">
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] text-ink">{n.text}</div>
                  <div className="mt-0.5 text-[12px] text-ink-3">
                    {[scopeWords(n.scope), noteFrom(n)].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {!n.keptAt && !n.tone && !n.length && (
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Keep: ${n.text}`}
                    onClick={() => decide(n.id, 'keep')}
                  >
                    Keep
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-ink-3 hover:text-bad hover:bg-bad-soft"
                  aria-label={`Forget: ${n.text}`}
                  onClick={() => decide(n.id, 'forget')}
                >
                  Forget
                </Button>
              </div>
            ))}
            {view.notes.length > NOTES_SHOWN && !all && (
              <button
                type="button"
                className="py-2.5 text-[13px] text-ink-2 underline underline-offset-2 hover:text-ink"
                onClick={() => setAll(true)}
                data-testid="voice-notes-all"
              >
                Show all {view.notes.length}
              </button>
            )}
          </div>
        )}
      </div>
    </SettingsPanel>
  );
}

/** Teaching by example: a message they wrote and liked, learned from with the rest. */
function PasteRow({ user, samples }: { user: User; samples: string[] }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [paste, setPaste] = useState('');
  const [adding, setAdding] = useState(false);
  const add = async () => {
    setAdding(true);
    try {
      const r = await addStyleSample(user, paste);
      if (!r.ok) return toast.push({ text: r.reason });
      setPaste('');
      setOpen(false);
      const learned = await learnStyle(user);
      toast.push(
        learned.ok
          ? { text: 'Added. Your style now learns from it.', tone: 'good' }
          : { text: 'Added. Orbit learns once it has three messages you wrote.' },
      );
    } finally {
      setAdding(false);
    }
  };
  return (
    <SettingsRow
      label="Paste a message you wrote"
      description={
        samples.length
          ? `${samples.length} pasted so far.`
          : 'An email or message you liked. Orbit learns from it.'
      }
      control={
        <Button
          size="sm"
          variant={open ? 'ghost' : undefined}
          onClick={() => setOpen((v) => !v)}
          data-testid="coach-paste-open"
        >
          {open ? 'Close' : 'Paste'}
        </Button>
      }
    >
      {open && (
        <div className="space-y-2">
          <Textarea
            rows={4}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder="Paste an email or LinkedIn message you wrote and liked"
            aria-label="Paste a message you wrote"
            data-testid="coach-paste"
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              disabled={!paste.trim() || adding}
              onClick={add}
              data-testid="coach-paste-add"
            >
              Add
            </Button>
          </div>
          {samples.map((s, i) => (
            <div key={s} className="flex items-start gap-2 text-[12.5px] text-ink-2">
              <span className="line-clamp-2 flex-1">{s}</span>
              <button
                type="button"
                className="text-ink-3 hover:text-ink"
                onClick={() => removeStyleSample(user.id, i)}
                aria-label="Remove this example"
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </SettingsRow>
  );
}
