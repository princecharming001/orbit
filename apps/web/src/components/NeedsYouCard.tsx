/**
 * Needs you (plan 29 §B1): a reply asked something only the student knows. The card shows the question in the
 * person's words and one line to answer it; the answer drafts the reply, which then waits for the student to send it
 * like any other draft. The conversation is a hover (a tap on a phone) on the question, not a link of its own.
 */
import type { Suggestion } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { answerReply } from '../engine/answerReply';
import { instant } from '../engine/instant';
import { askedInTheirWords } from '../engine/replyFunnel';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import { Button, Chip, Input, useToast } from '../ui';
import { ConversationPeek, conversationHref } from './ConversationPeek';

export { conversationHref };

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

/**
 * One question with its answer box. `bare` leaves out the chip, the name and the question: the row above already
 * says them (the brief's "Asked: ..." line, which also shows the conversation on hover).
 */
export function NeedsYouCard({ s, compact, bare }: { s: Suggestion; compact?: boolean; bare?: boolean }) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  // kept outside the card: it leaves the screen on the press, and comes back with the answer in it if that did not go
  const [answer, setAnswer] = useViewState(`needs-you:${s.id}`, '');
  // answered, and on its way: the box is gone, but the card is not marked done until the answer is in, so a page loaded again in
  // the middle still asks
  const [sent, setSent] = useViewState(`needs-you:sent:${s.id}`, false);
  const question = useAskedQuestion(s);
  if (!user) return null;
  if (sent) return <p className="text-[13px] text-ink-2">Answered.</p>;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const send = async () => {
    if (!answer.trim()) return;
    const first = name.split(' ')[0];
    const about = `needs-you:${s.id}`;
    await instant({
      key: about,
      apply: () => {
        toast.push({ text: `Answered. Orbit is writing the reply to ${first}.`, about });
        setSent(true);
        return () => setSent(false);
      },
      run: () => answerReply(user, { suggestionId: s.id, answer }),
      refused: (r) => (r.ok ? undefined : r.message),
      settle: () => {
        setAnswer('');
        setSent(false);
        toast.push({
          text: `Drafted the reply to ${first} around your answer. It waits for your approval.`,
          about,
          ...(s.personId
            ? { action: { label: 'Open', onClick: () => nav(conversationHref(s.personId!)) } }
            : {}),
        });
      },
      failed: '',
      onFail: (why) =>
        toast.push({
          text: `Your answer to ${first} did not go through, and is still in its box. ${why}`,
          tone: 'bad',
          about,
        }),
    });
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
      {!bare &&
        (s.personId ? (
          <ConversationPeek personId={s.personId} className="mt-1">
            <p className="text-[13.5px] text-ink-2 cursor-default" data-testid="needs-you-question">
              {name.split(' ')[0]} asked: "{question}"
            </p>
          </ConversationPeek>
        ) : (
          <p className="text-[13.5px] text-ink-2 mt-1" data-testid="needs-you-question">
            {name.split(' ')[0]} asked: "{question}"
          </p>
        ))}
      <form
        className={bare ? 'flex items-center gap-2' : 'mt-2 flex items-center gap-2'}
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
        <Button size="sm" type="submit" disabled={!answer.trim()} data-testid="needs-you-send">
          Draft the reply
        </Button>
      </form>
    </div>
  );
}
