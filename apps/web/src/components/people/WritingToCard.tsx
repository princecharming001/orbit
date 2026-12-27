/**
 * "You write to Maya: short, lower-case, no sign-off" and how the student wants to sound with them (plan 53 §4.11).
 * What Orbit read stands until they press one; Reset goes back to it.
 */
import type { Person, User, WritingTone } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { setWritingTo, writingTo } from '../../engine/writingTo';
import { Card, useToast } from '../../ui';
import { SegmentedControl } from '../../ui/SegmentedControl';

const TONES: { value: WritingTone; label: string }[] = [
  { value: 'casual', label: 'Casual' },
  { value: 'neutral', label: 'Neutral' },
  { value: 'formal', label: 'Formal' },
];

export function WritingToCard({ user, person }: { user: User; person: Person }) {
  const toast = useToast();
  const [busy, setBusy] = useState<WritingTone | 'reset'>();
  const how = useLiveQuery(
    () => writingTo({ id: user.id, firstName: user.firstName }, person.id),
    [user.id, user.firstName, person.id],
  );
  const first = person.firstName || person.displayName;
  const set = async (tone: WritingTone | null) => {
    setBusy(tone ?? 'reset');
    const r = await setWritingTo(user, person, { tone });
    setBusy(undefined);
    if (!r.ok) toast.push({ text: r.message, tone: 'bad' });
  };
  if (!how) return null;
  return (
    <Card>
      <div className="mb-1.5 font-medium">How you write to {first}</div>
      {how.words && (
        <p className="mb-2.5 text-[13.5px] text-ink-2" data-testid="writing-to-words">
          {how.words.charAt(0).toUpperCase() + how.words.slice(1)}.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedControl
          label={`How drafts to ${first} sound`}
          value={how.tone}
          onChange={set}
          options={TONES.map((t) => ({ ...t, busy: busy === t.value, disabled: !!busy }))}
          data-testid="writing-to-tone"
        />
        {(how.tone || how.length) && (
          <button
            type="button"
            className="text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink disabled:opacity-50"
            disabled={!!busy}
            onClick={() => set(null)}
            data-testid="writing-to-reset"
          >
            Reset
          </button>
        )}
      </div>
      {how.length && (
        <p className="mt-2 text-[12.5px] text-ink-3" data-testid="writing-to-length">
          You asked for {how.length} messages to {first}.
        </p>
      )}
    </Card>
  );
}
