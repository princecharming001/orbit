/**
 * Drafts' Sent tab: the people the student wrote to, one line each like a messages app (who, the newest words, when),
 * with no box around them. A press opens the conversation in place as message bubbles, with the same smooth fold as the
 * conversation above a draft (ThreadContext); another press closes it. Several can be open at once.
 */
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { MESSAGE_KIND_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { conversationWith, textInstead } from '../engine/conversation';
import { type SentChat, type ThreadItem, threadOf } from '../engine/sentChats';
import { SUGGESTION_KIND_LABELS } from '../engine/today';
import { useViewState } from '../state/viewState';
import { Avatar, ChannelMark, cx, relDate } from '../ui';
import { Growing } from '../ui/Growing';
import { bubbleClass } from './Conversation';
import { conversationHref } from './ConversationPeek';
import { preview } from './ThreadContext';

/** An opened row shows the last few messages; the rest are on their page. */
const SHOWN = 8;
const CHANNEL_NAME = { gmail: 'Email', linkedin: 'LinkedIn' } as const;
const NONE: Record<string, boolean> = {};

type CardKinds = ReadonlyMap<string, Suggestion['kind']>;

/** What the message was, in the words its card used (Find a time, Confirm time), else its own kind. */
export function sentKind(o: Pick<OutboundMessage, 'kind' | 'suggestionId'>, cardKinds?: CardKinds): string {
  const card = o.suggestionId ? cardKinds?.get(o.suggestionId) : undefined;
  return card ? SUGGESTION_KIND_LABELS[card].label : MESSAGE_KIND_LABELS[o.kind];
}

export function SentChats({
  userId,
  chats,
  byId,
  cardKinds,
}: {
  userId: string;
  chats: SentChat[];
  byId: ReadonlyMap<string, Person>;
  cardKinds: CardKinds;
}) {
  // what is open stays open while the student looks at someone's page and comes back
  const [open, setOpen] = useViewState<Record<string, boolean>>(`drafts:sent-open:${userId}`, NONE);
  const toggle = useCallback((id: string) => setOpen((was) => ({ ...was, [id]: !was[id] })), [setOpen]);
  return (
    <ul className="divide-y divide-line" data-testid="sent-list">
      <Growing items={chats}>
        {(c) => (
          <SentChatRow
            key={c.personId}
            userId={userId}
            chat={c}
            person={byId.get(c.personId)}
            cardKinds={cardKinds}
            open={!!open[c.personId]}
            onToggle={toggle}
          />
        )}
      </Growing>
    </ul>
  );
}

export const SentChatRow = memo(function SentChatRow({
  userId,
  chat,
  person: p,
  cardKinds,
  open,
  onToggle,
}: {
  userId: string;
  chat: SentChat;
  person?: Person;
  cardKinds?: CardKinds;
  open: boolean;
  onToggle: (personId: string) => void;
}) {
  const { personId, own, last } = chat;
  const name = p?.displayName ?? 'Unknown';
  // the conversation is read as the pointer or the keyboard reaches the row, so it is there when the row opens
  const [near, setNear] = useState(open);
  const read = near || open;
  const reach = () => setNear(true);
  // (a tap has no pointer over the row first: what was read stays while the row folds away)
  const press = () => {
    reach();
    onToggle(personId);
  };
  const items = useLiveQuery(
    () => (read ? conversationWith(userId, personId) : undefined),
    [read, userId, personId],
  );
  const thread = useMemo(() => (read ? threadOf(own, items ?? []) : []), [read, own, items]);
  const words = preview(last.text).replace(/\s+/g, ' ');
  const channel = own[own.length - 1]!.channel;
  return (
    <li data-testid="sent-row" onPointerEnter={reach} onFocus={reach}>
      <div
        className="group flex min-h-[66px] cursor-pointer items-center gap-3 py-3"
        data-testid="sent-head"
        onClick={(e) => {
          // the name is a link and text can be selected: neither opens or closes the row
          if ((e.target as HTMLElement).closest('a,button') || window.getSelection()?.toString()) return;
          press();
        }}
      >
        <Avatar name={name} src={p?.photoUrl} id={personId} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {p ? (
              <Link
                to={`/people/${p.id}`}
                className="truncate text-[14px] font-medium hover:underline underline-offset-4"
              >
                {name}
              </Link>
            ) : (
              <span className="truncate text-[14px] font-medium">{name}</span>
            )}
            <ChannelMark channel={channel} size={13} />
            <span className="ml-auto flex shrink-0 items-center gap-2 text-[12px] text-ink-3">
              {!last.out && (
                <span className="font-medium text-good" data-testid="sent-reply">
                  Replied
                </span>
              )}
              <span>{relDate(last.at)}</span>
            </span>
          </div>
          {/* the newest words, on one line; opened, they are in the conversation under it */}
          <div className={fold(!open)} aria-hidden={open}>
            <p
              className={cx('overflow-hidden text-[13px]', last.out ? 'text-ink-3' : 'text-ink')}
              data-testid="sent-preview"
            >
              <span className="block truncate pt-0.5">{words}</span>
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={press}
          aria-expanded={open}
          aria-label={open ? `Close the messages with ${name}` : `Show the messages with ${name}`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-3 group-hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="sent-toggle"
        >
          <ChevronDown
            size={15}
            aria-hidden
            className={cx('transition-transform duration-300 ease-out', open && 'rotate-180')}
          />
        </button>
      </div>
      <div className={fold(open)} inert={!open}>
        <div className="overflow-hidden">
          {read && (
            <Thread thread={thread} personId={p?.id} firstName={p?.firstName ?? name} cardKinds={cardKinds} />
          )}
        </div>
      </div>
    </li>
  );
});

/** Folded to nothing or opened, with a smooth height and fade. */
const fold = (open: boolean) =>
  cx(
    'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
    open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
  );

const dayOf = (iso: string) => new Date(iso).toDateString();

function Thread({
  thread,
  personId,
  firstName,
  cardKinds,
}: {
  thread: ThreadItem[];
  personId?: string;
  firstName: string;
  cardKinds?: CardKinds;
}) {
  const shown = thread.slice(-SHOWN);
  const mixed = shown.some((m) => m.channel !== shown[0]!.channel);
  // a run: one side's messages in a row, the same day
  const sameRun = (a?: ThreadItem, b?: ThreadItem) =>
    !!a && !!b && a.out === b.out && a.channel === b.channel && dayOf(a.at) === dayOf(b.at);
  return (
    <div className="pb-5 pl-12 pr-10 max-sm:pl-0 max-sm:pr-0" data-testid="sent-thread">
      <ol className="space-y-0.5" aria-label={`Messages with ${firstName}`}>
        {shown.map((m, i) => {
          const starts = !sameRun(shown[i - 1], m);
          const kind = m.sent && sentKind(m.sent, cardKinds);
          return (
            <li
              key={m.id}
              className={cx('flex flex-col', m.out ? 'items-end' : 'items-start', starts && i > 0 && 'pt-3')}
              data-testid="sent-message"
              data-out={m.out}
            >
              {(starts || kind) && (
                <span className="mb-1 px-1 text-[11.5px] text-ink-3">
                  {/* a lone message's date is on the row already */}
                  {[kind, mixed && CHANNEL_NAME[m.channel], (thread.length > 1 || !kind) && relDate(m.at)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
              <div
                className={cx(
                  bubbleClass(m.out, !sameRun(m, shown[i + 1])),
                  'max-w-[min(86%,560px)] whitespace-pre-wrap text-[13.5px]',
                )}
              >
                {m.out && m.subject && <span className="mb-1 block font-medium">{m.subject}</span>}
                {m.text.trim() || textInstead(m)}
              </div>
            </li>
          );
        })}
      </ol>
      {personId && (
        <div className="mt-2 flex justify-end">
          <Link
            to={conversationHref(personId)}
            className="px-1 text-[12.5px] font-medium text-ink-2 hover:text-ink"
            data-testid="sent-open-all"
          >
            {thread.length > SHOWN ? `See all ${thread.length} messages` : `Write to ${firstName}`}
          </Link>
        </div>
      )}
    </div>
  );
}
