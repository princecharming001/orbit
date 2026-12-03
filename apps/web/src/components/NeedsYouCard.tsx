/**
 * Needs you (plan 29 §B1): a reply asked something only the student knows. The card shows the question in the
 * person's words and one line to answer it; the answer drafts the reply, which then waits for the student to send it
 * like any other draft.
 */
import type { Suggestion } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { answerReply } from '../engine/answerReply';
import { askedInTheirWords } from '../engine/replyFunnel';
import { useSession } from '../state/session';
import { Button, Chip, Input, useToast } from '../ui';

/**
 * What the reply asked, in the person's words: the question in their message when this browser holds it (the card
 * may carry a summary written about it), else what the card kept, as a clean line.
 */
export function useAskedQuestion(s: Suggestion): string {
  const messageId = s.payload.messageId as string | undefined;
  const body = useLiveQuery(
    async () => (messageId ? ((await db.messages.get(messageId))?.bodyText ?? '') : ''),
    [messageId],
  );
  const kept = (s.payload.question as string | undefined) ?? undefined;
  return askedInTheirWords(body || undefined, kept) || s.reasonText;
}

/** Where the conversation with them is, with the reply composer: their page's Messages tab. */
export const conversationHref = (personId: string) => `/people/${personId}?tab=conversation`;

/** One question with its answer box. `bare` leaves out the chip and the name (a row above already says them). */
export function NeedsYouCard({ s, compact, bare }: { s: Suggestion; compact?: boolean; bare?: boolean }) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const question = useAskedQuestion(s);
  if (!user) return null;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const send = async () => {
    if (!answer.trim()) return;
    setBusy(true);
    try {
      const r = await answerReply(user, { suggestionId: s.id, answer });
      toast.push({
        text: r.ok
          ? `Drafted the reply to ${name.split(' ')[0]} around your answer. It waits for your approval.`
          : r.message,
        ...(r.ok && s.personId
          ? { action: { label: 'Open', onClick: () => nav(conversationHref(s.personId!)) } }
          : {}),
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
      {!bare && (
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
      )}
      <p
        className={bare ? 'text-[13px] text-ink-2' : 'text-[13.5px] text-ink-2 mt-1'}
        data-testid="needs-you-question"
      >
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
      {s.personId && (
        <Link
          to={conversationHref(s.personId)}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-ink-3 hover:text-ink"
          data-testid="needs-you-conversation"
        >
          See the conversation <ArrowUpRight size={13} aria-hidden />
        </Link>
      )}
    </div>
  );
}
