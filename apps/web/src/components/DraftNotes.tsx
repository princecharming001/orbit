import type { OutboundMessage, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { draftsInWriting } from '../engine/draftLater';
import {
  awaitsWords,
  serverCanWrite,
  wordsFailed,
  wordsWhenOpened,
  writeOnServer,
  wroteSince,
} from '../engine/serverWords';
import { useLive } from '../state/useLive';
import { Button, cx, Input } from '../ui';

const QUESTION = /\[ASK USER:\s*([^\]]+)\]/i;

/** The note of a draft that left something open (compose.ts): what Orbit did not know, in the student's terms. */
const UNKNOWN = /^Orbit doesn['’]t know (.+), so this leaves it open$/;

const link = 'font-medium text-ink-2 underline underline-offset-2 hover:text-ink disabled:opacity-50';

/**
 * One line about a draft's words, only when there is something true to say (plan 53 §4.11): what it answers first,
 * that they wrote since, why a card of Orbit's should wait, or what Orbit did not know and so left open. The draft is
 * whole either way: the student may add that one thing, and never has to. Opening the draft is also what has it written: the template a loop left is replaced from the whole conversation.
 */
export function DraftNotes({
  draft,
  user,
  first,
  body,
  setBody,
  disabled,
  className,
}: {
  draft: OutboundMessage;
  user: User;
  first: string;
  /** the words on screen, the student's edits included */
  body: string;
  setBody: (body: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [answer, setAnswer] = useState('');
  const [adding, setAdding] = useState(false);
  const writing = useLive(draftsInWriting).get(draft.id);
  const failed = useLive(wordsFailed).has(draft.id);
  const open = draft.status === 'draft';
  const can = open && serverCanWrite(user, draft.personId);
  const waits = awaitsWords(draft);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per opening and per new placeholder, not per keystroke
  useEffect(() => {
    if (can) void wordsWhenOpened(user, draft).catch(() => undefined);
  }, [can, user.id, draft.id, waits]);
  const since = useLiveQuery(
    async () => (can && !waits ? wroteSince(draft) : undefined),
    [can, waits, draft.id, draft.draftedAt, draft.createdAt],
  );
  if (!open) return null;
  const again = (o: Parameters<typeof writeOnServer>[2]) => writeOnServer(user, draft, { again: true, ...o });
  const row = cx('flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12.5px] text-ink-3', className);

  if (writing)
    return writing.phase === 'waiting' ? (
      <p className={row} role="status" data-testid="draft-writing">
        Reading your conversation with {first}…
      </p>
    ) : null;

  const question = QUESTION.exec(body);
  if (question) {
    const q = question[1]!.trim();
    const put = () => {
      const a = answer.trim();
      if (!a) return;
      setAnswer('');
      // the answer goes in where it was asked for, and the server fits the sentence around it
      setBody(body.replace(QUESTION, a));
      if (can && body === draft.bodyDraft) again({ inputs: { answer: `${q} ${a}` } });
    };
    return (
      <div className={row} data-testid="draft-question">
        <label htmlFor={`ask-${draft.id}`} className="basis-full text-ink-2">
          {q}
        </label>
        <Input
          id={`ask-${draft.id}`}
          className="!h-8 !text-[13px] min-w-0 flex-1"
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              put();
            }
          }}
          data-testid="draft-question-input"
        />
        <Button
          size="sm"
          disabled={!answer.trim() || disabled}
          onClick={put}
          data-testid="draft-question-add"
        >
          Add
        </Button>
      </div>
    );
  }
  if (draft.plan?.held && can)
    return (
      <p className={row} data-testid="draft-held">
        <span>{draft.plan.reason}.</span>
        <button type="button" className={link} disabled={disabled} onClick={() => again({})}>
          {draft.plan.held === 'ask_student' ? 'Draft an answer' : 'Write it anyway'}
        </button>
      </p>
    );
  if (since)
    return (
      <p className={row} data-testid="draft-wrote-since">
        <span>{first} wrote since this was drafted.</span>
        <button type="button" className={link} disabled={disabled} onClick={() => again({})}>
          Rewrite it
        </button>
      </p>
    );
  if (failed)
    return (
      <p className={row} data-testid="draft-template">
        <span>Orbit could not write this one just now, so this is a template.</span>
        <button type="button" className={link} disabled={disabled} onClick={() => again({})}>
          Try again
        </button>
      </p>
    );
  const line = draft.plan?.reason ? `${draft.plan.reason}.` : draft.plan?.note ? `${draft.plan.note}.` : '';
  // what Orbit did not know: the draft goes as it is, and one line from the student writes it in
  const unknown = draft.plan?.reason ? null : UNKNOWN.exec(draft.plan?.note ?? '');
  if (unknown && can && body === draft.bodyDraft) {
    const add = () => {
      const a = answer.trim();
      if (!a) return;
      setAnswer('');
      setAdding(false);
      again({ inputs: { answer: `${unknown[1]}: ${a}` } });
    };
    return (
      <div className={row} data-testid="draft-unknown">
        <span>{line}</span>
        {adding ? (
          <>
            <Input
              className="!h-8 !text-[13px] min-w-0 flex-1 basis-full sm:basis-0"
              value={answer}
              autoFocus
              aria-label={`Add ${unknown[1]}`}
              onChange={(e) => setAnswer(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
              data-testid="draft-unknown-input"
            />
            <Button
              size="sm"
              disabled={!answer.trim() || disabled}
              onClick={add}
              data-testid="draft-unknown-add"
            >
              Add
            </Button>
          </>
        ) : (
          <button type="button" className={link} disabled={disabled} onClick={() => setAdding(true)}>
            Add it
          </button>
        )}
      </div>
    );
  }
  return line ? (
    <p className={row} data-testid="draft-reason">
      {line}
    </p>
  ) : null;
}
