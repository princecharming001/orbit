/**
 * "Write to Jordan" for someone with no email and no LinkedIn link: one plain question with a field, never an error.
 * Adding one carries on with the message; skipping leaves Jordan's page one tap away (V-5).
 */
import type { Person } from '@orbit/core';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { saveWayToReach } from '../../../engine/reach';
import { Avatar, Button, Input } from '../../../ui';
import { CardHead, GlassCard } from './parts';

export const needsWayQuestion = (firstName: string) =>
  `What is ${firstName}'s email or LinkedIn link? You can skip this.`;

export function NeedsWayCard({
  person,
  href,
  send,
}: {
  person: Person;
  href?: string;
  /** the message that writes to them once a way is saved */
  send: (text: string) => Promise<void> | void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const add = async () => {
    if (!text.trim() || busy || saved) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await saveWayToReach(person.id, text);
      if (!r.ok) return setError(r.error);
      setSaved(true);
      await send(`Write to ${person.displayName}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <GlassCard kind="text">
      <CardHead
        lead={<Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={24} />}
        title={person.displayName}
        href={href}
        hrefText={`${person.firstName}'s page`}
      />
      <p className="text-[13.5px] text-ink" data-testid="needs-way-question">
        {needsWayQuestion(person.firstName)}
      </p>
      {saved ? (
        <p className="mt-2 flex items-center gap-1.5 text-[13px] text-ink-3" data-testid="needs-way-saved">
          <Check size={13} aria-hidden /> Added.
        </p>
      ) : (
        <form
          className="mt-2 flex flex-wrap items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <div className="min-w-0 flex-1 basis-56">
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Email or LinkedIn link"
              aria-label={`${person.firstName}'s email or LinkedIn link`}
              aria-invalid={!!error}
              data-testid="needs-way-input"
            />
            {error && (
              <p className="mt-1 text-[13px] text-bad" role="alert" data-testid="needs-way-error">
                {error}
              </p>
            )}
          </div>
          <Button type="submit" variant="primary" disabled={!text.trim() || busy} data-testid="needs-way-add">
            Add
          </Button>
        </form>
      )}
    </GlassCard>
  );
}
