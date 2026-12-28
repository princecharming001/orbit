/**
 * How drafts to them sound (plan 53 §4.11), one row in the photo card. "You write to Maya: short, lower-case, no
 * sign-off" is its hover text. What Orbit read ("My usual way") stands until the student picks one.
 */
import type { Person, User, WritingTone } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { setWritingTo, writingTo } from '../../engine/writingTo';
import { useToast, Working } from '../../ui';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';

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
  const items: RowMenuItem[] = [
    ...TONES.map((t) => ({
      label: t.label,
      checked: how.tone === t.value,
      onSelect: () => void set(t.value),
      testId: `writing-to-${t.value}`,
    })),
    // back to what Orbit reads from the student's own messages
    ...(how.tone || how.length
      ? [{ label: 'My usual way', onSelect: () => void set(null), testId: 'writing-to-reset' }]
      : []),
  ];
  return (
    <div
      className="flex items-center justify-between gap-3"
      title={how.words ? `You write to ${first}: ${how.words}` : undefined}
      data-testid="writing-to"
    >
      <span className="text-[14px]">Drafts</span>
      <RowMenu
        items={items}
        label={`How drafts to ${first} sound`}
        trigger={busy ? <Working /> : (TONES.find((t) => t.value === how.tone)?.label ?? 'My usual way')}
        triggerVariant="plain"
        disabled={!!busy}
        testId="writing-to-tone"
      />
    </div>
  );
}
