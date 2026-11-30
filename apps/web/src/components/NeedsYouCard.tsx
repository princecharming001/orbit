/**
 * Needs you (plan 29 §B1): a reply asked something only the student knows. The card shows the question in the
 * person's words and one line to answer it; the answer drafts the reply, which then waits for the student to send it
 * like any other draft.
 */
import type { Suggestion } from '@orbit/core';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { answerReply } from '../engine/answerReply';
import { useSession } from '../state/session';
import { Button, Chip, Input, useToast } from '../ui';

/** One question with its answer box. */
export function NeedsYouCard({ s, compact }: { s: Suggestion; compact?: boolean }) {
  const { user } = useSession();
  const toast = useToast();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const question = (s.payload.question as string | undefined) ?? s.reasonText;
  const send = async () => {
    if (!answer.trim()) return;
    setBusy(true);
    try {
      const r = await answerReply(user, { suggestionId: s.id, answer });
      toast.push({
        text: r.ok
          ? `Drafted the reply to ${name.split(' ')[0]} around your answer. It waits for your approval.`
          : r.message,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={compact ? 'py-2.5' : 'bg-canvas border border-line rounded-[var(--radius-card)] p-4 fade-up'}
      data-testid="needs-you-item"
    >
      <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
        <Chip tone="accent">Needs you</Chip>
        {s.personId ? (
          <Link to={`/people/${s.personId}`} className="font-medium hover:underline">
            {name}
          </Link>
        ) : (
          <span className="font-medium">{name}</span>
        )}
        {s.payload.company ? <span className="text-ink-3">{String(s.payload.company)}</span> : null}
      </div>
      <p className="text-[13.5px] text-ink-2 mt-1" data-testid="needs-you-question">
        {name.split(' ')[0]} asked: "{question}"
      </p>
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Input
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="Your answer, in a line"
          aria-label={`Your answer to ${name}`}
          className="flex-1"
          data-testid="needs-you-answer"
        />
        <Button size="sm" type="submit" disabled={busy || !answer.trim()} data-testid="needs-you-send">
          Draft the reply
        </Button>
      </form>
    </div>
  );
}
