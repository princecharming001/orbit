/**
 * The private chat of one offer on a bounty (plan 52), under a line of the card that names who it is with. The line
 * folds the chat open as Drafts' Sent tab does; inside, the words are plain lines, the student's own to the right, with
 * who and when above each run. Nothing is boxed: the card around it has the only outline.
 */
import type { Bounty, BountyChat, BountyChatWhy, CommunityMember, FriendShare, User } from '@orbit/core';
import { BOUNTY_MESSAGE_MAX } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, Flag, UserX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Act, firstName, Grow } from '../../chat/ui/cards/outreach/parts';
import { db } from '../../db/schema';
import { bountyOpen, pressBounty } from '../../engine/bounties';
import {
  bountyDraft,
  bountyThreads,
  earlierMessages,
  keepBountyDraft,
  readBountyChat,
  rememberChat,
  sendBountyMessage,
  type ThreadMessage,
  threadIn,
} from '../../engine/bountyChats';
import { blockMember } from '../../engine/community';
import { useLive } from '../../state/useLive';
import { Avatar, cx, relDate, Skeleton } from '../../ui';
import { fold } from '../../ui/fold';
import { RowMenu } from '../../ui/RowMenu';
import { AskIntroBox } from './AskIntroBox';

/** What a chat can start beside itself, the way the Members tab does. */
export interface BountyPeople {
  onAsk: (
    member: Pick<CommunityMember, 'userId' | 'name'>,
    target: FriendShare,
    note: string,
    linkedin: boolean,
  ) => Promise<boolean>;
  /** a friend request; resolves false when it did not go */
  onAdd: (member: Pick<CommunityMember, 'userId' | 'name'>) => Promise<boolean>;
  /** to the asks waiting on the student, further down the Friends page */
  onOpenAsks: () => void;
}

/** An opened chat shows the last few messages; the ones before are a press away. */
const SHOWN = 12;
const coarse = () => !!window.matchMedia?.('(pointer: coarse)').matches;

/** Why a chat can only be read, from the viewer's side. */
export function readOnlyLine(why: BountyChatWhy | undefined, role: BountyChat['role'], name: string): string {
  const who = firstName(name);
  switch (why) {
    case 'withdrawn':
      return role === 'asker' ? `${who} stepped back` : 'You stepped back';
    case 'passed':
      return role === 'asker' ? 'You went another way' : `${who} went another way`;
    case 'resolved':
      return role === 'asker'
        ? 'You found what you needed'
        : `${who} found what they needed. Thanks for offering`;
    case 'cancelled':
      return 'Cancelled';
    case 'expired':
      return 'Expired';
    case 'left':
      return `${who} left the group`;
    case 'blocked':
      return 'Blocked';
    case 'reported':
      return 'Reported';
    default:
      return 'Former member';
  }
}

/** One person's line on a card, and the chat it opens. */
export function BountyChatRow({
  user,
  b,
  claimId,
  role,
  other,
  words,
  at,
  unread,
  quiet,
  people,
  open,
  onToggle,
}: {
  user: User;
  b: Bounty;
  claimId: string;
  role: BountyChat['role'];
  other: CommunityMember;
  /** the newest words, on one line while the chat is closed */
  words: string;
  at?: string;
  unread: boolean;
  /** the offer ended: the line steps back */
  quiet?: boolean;
  people: BountyPeople;
  open: boolean;
  onToggle: () => void;
}) {
  // read as the pointer or the keyboard reaches the line, so the words are there when it opens
  const [near, setNear] = useState(open);
  const read = near || open;
  const [asking, setAsking] = useState<'report' | 'block'>();
  const who = firstName(other.name);
  const press = () => {
    setNear(true);
    onToggle();
  };
  return (
    <li
      className="border-t border-line-2"
      onPointerEnter={() => setNear(true)}
      onFocus={() => setNear(true)}
      data-testid="bounty-chat-row"
      data-claim={claimId}
      data-unread={unread || undefined}
    >
      <div
        className="group flex min-h-14 cursor-pointer items-center gap-2.5 py-2"
        onClick={(e) => {
          if (
            (e.target as HTMLElement).closest('a,button,[role="menu"]') ||
            window.getSelection()?.toString()
          )
            return;
          press();
        }}
      >
        <Avatar name={other.name} src={other.avatarUrl ?? undefined} size={28} lazy />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <span className={cx('truncate text-[13.5px] font-medium', quiet && !open && 'text-ink-2')}>
              {other.name}
            </span>
            {open && <span className="shrink-0 text-[12px] text-ink-3">{other.level}</span>}
            {!open && at && (
              <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[12px] text-ink-3">
                {unread && (
                  <span className="h-[7px] w-[7px] rounded-full bg-ember" data-testid="bounty-chat-dot">
                    <span className="sr-only">Not read</span>
                  </span>
                )}
                {relDate(at)}
              </span>
            )}
          </div>
          <div className={fold(!open)} aria-hidden={open}>
            <p className="overflow-hidden">
              <span
                className={cx(
                  'block truncate text-[13px] leading-[19px]',
                  unread ? 'font-medium text-ink' : 'text-ink-3',
                )}
                data-testid="bounty-chat-preview"
              >
                {words}
              </span>
            </p>
          </div>
        </div>
        {open && !quiet && (
          <RowMenu
            items={[
              {
                label: 'Report',
                icon: <Flag size={14} />,
                onSelect: () => setAsking('report'),
                testId: 'bounty-report',
              },
              {
                label: 'Block',
                icon: <UserX size={14} />,
                tone: 'bad',
                onSelect: () => setAsking('block'),
                testId: 'bounty-block',
              },
            ]}
            label={`More for ${other.name}`}
            testId="bounty-chat-menu"
          />
        )}
        <button
          type="button"
          onClick={press}
          aria-expanded={open}
          aria-label={open ? `Close the chat with ${other.name}` : `Open the chat with ${other.name}`}
          className="-mr-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-3 group-hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 pointer-coarse:-mr-3 pointer-coarse:h-11 pointer-coarse:w-11"
          data-testid="bounty-chat-toggle"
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
            <BountyThread
              user={user}
              b={b}
              claimId={claimId}
              role={role}
              other={other}
              people={people}
              open={open}
              asking={asking}
              onAsked={() => setAsking(undefined)}
              who={who}
            />
          )}
        </div>
      </div>
    </li>
  );
}

function BountyThread({
  user,
  b,
  claimId,
  role,
  other,
  people,
  open,
  asking,
  onAsked,
  who,
}: {
  user: User;
  b: Bounty;
  claimId: string;
  role: BountyChat['role'];
  other: CommunityMember;
  people: BountyPeople;
  open: boolean;
  /** a question the menu put: it is answered where the box stands */
  asking?: 'report' | 'block';
  onAsked: () => void;
  who: string;
}) {
  const held = threadIn(useLive(bountyThreads), user, claimId);
  const t = held && 'messages' in held ? held : undefined;
  const failed = held && 'failed' in held ? held.failed : undefined;
  const line = useLiveQuery(
    async () => (await db.bountyChats.where('claimId').equals(claimId).first())?.updatedAt,
    [claimId],
  );
  const [draft, setDraft] = useState<string>();
  const [shown, setShown] = useState(SHOWN);
  const [intro, setIntro] = useState(false);
  const [requested, setRequested] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** ended here, on the press, before the server has said so */
  const [ended, setEnded] = useState<'blocked' | 'reported'>();
  const box = useRef<HTMLDivElement>(null);
  const writing = useRef<HTMLTextAreaElement>(null);

  // the first read, and again only when the line in this browser moves
  useEffect(() => {
    void rememberChat(user, claimId, line);
  }, [user.id, claimId, line]);
  useEffect(() => {
    if (!open) return;
    // read only while it is on screen: words that arrive behind another tab wait for the student to be back
    const seen = () => {
      if (document.visibilityState !== 'hidden') void readBountyChat(claimId);
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [open, user.id, claimId, line]);
  useEffect(() => {
    let live = true;
    void bountyDraft(user, claimId).then((d) => live && setDraft((now) => now ?? d));
    return () => {
      live = false;
    };
  }, [user.id, claimId]);

  const claim = b.claims?.find((c) => c.id === claimId);
  const status = role === 'asker' ? claim?.status : b.myClaim?.status;
  // what was just pressed on the card is true here too, whatever the last answer said
  const why: BountyChatWhy | undefined =
    ended ??
    (status === 'withdrawn' || status === 'passed'
      ? status
      : status === 'active' || status === 'helped'
        ? t?.why && ['blocked', 'reported', 'former_member'].includes(t.why)
          ? t.why
          : undefined
        : (t?.why ??
          (b.status === 'done' ? 'resolved' : b.status === 'cancelled' ? 'cancelled' : 'expired')));
  const canWrite = !why;
  const ready = !!t;

  // opened to be written in: the end of the chat in view, and the caret in the box (never raising a phone's keyboard)
  useEffect(() => {
    if (!open || !ready) return;
    const timer = window.setTimeout(() => {
      if (!coarse() && !box.current?.contains(document.activeElement))
        writing.current?.focus({ preventScroll: true });
      box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [open, ready]);

  const send = useCallback(() => {
    const text = draft?.trim();
    if (!text) return;
    setDraft('');
    void keepBountyDraft(user, claimId, '');
    void sendBountyMessage(user, claimId, text);
  }, [draft, user, claimId]);

  if (failed)
    return (
      <p
        className="flex items-center gap-3 pb-4 text-[13px] text-warn"
        role="alert"
        data-testid="bounty-chat-failed"
      >
        <span className="min-w-0 flex-1">{failed}</span>
        <Act onClick={() => void rememberChat(user, claimId)}>Try again</Act>
      </p>
    );
  if (!t)
    return (
      <div className="space-y-2 pb-4" data-testid="bounty-chat-loading">
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="ml-auto h-4 w-2/5" />
      </div>
    );

  const messages = t.messages.slice(-shown);
  const more = t.more || t.messages.length > shown;
  const earlier = async () => {
    setShown((n) => n + 50);
    if (t.messages.length <= shown + 50 && t.more) setProblem(await earlierMessages(user, claimId));
  };
  const end = async (what: 'report' | 'block') => {
    onAsked();
    setProblem(undefined);
    setEnded(what === 'report' ? 'reported' : 'blocked');
    const no =
      what === 'report'
        ? await pressBounty(user, b, { move: 'report', id: b.id, claimId })
        : await blockMember(user, other.userId).then((r) => (r.ok ? undefined : r.message));
    if (no) {
      setEnded(undefined);
      setProblem(no);
    } else void rememberChat(user, claimId);
  };
  const pass = async (undo?: boolean) => {
    setProblem(undefined);
    setProblem(await pressBounty(user, b, { move: 'pass', id: b.id, helperUserId: other.userId, undo }));
  };
  const add = async () => {
    setRequested(true);
    if (!(await people.onAdd(other))) setRequested(false);
  };
  const isFriend = t.other.isFriend;
  const canAsk = role === 'asker' && t.other.shares > 0;
  const canPass = role === 'asker' && status === 'active' && bountyOpen(b);

  return (
    <div className="pb-1" data-testid="bounty-chat" data-claim={claimId}>
      {more && (
        <div className="flex justify-center pb-2">
          <Act quiet onClick={() => void earlier()} testId="bounty-chat-earlier">
            Earlier messages
          </Act>
        </div>
      )}
      <ol className="space-y-1" role="log" aria-label={`Messages with ${other.name}`}>
        {messages.map((m, i) => (
          <Message
            key={m.clientId ?? m.id}
            m={m}
            starts={!sameRun(messages[i - 1], m)}
            first={i === 0}
            who={who}
            onOpenAsks={people.onOpenAsks}
            onAgain={() => void sendBountyMessage(user, claimId, m.body, m.clientId)}
          />
        ))}
      </ol>
      <div ref={box} className="mt-3 border-t border-line-2">
        {asking ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3" data-testid="bounty-chat-ask">
            <p className="min-w-0 flex-1 basis-[180px] text-[13px] leading-snug text-ink-2">
              {asking === 'report'
                ? 'Report this chat? It closes for both of you, and Orbit looks at it.'
                : `Block ${who}? Your chats close, and you no longer see each other.`}
            </p>
            <span className="ml-auto flex items-center gap-4">
              <Act quiet onClick={onAsked} testId="bounty-chat-ask-no">
                Keep
              </Act>
              <Act onClick={() => void end(asking)} testId="bounty-chat-ask-yes">
                {asking === 'report' ? 'Report' : 'Block'}
              </Act>
            </span>
          </div>
        ) : intro ? (
          <div className="-mx-4" data-testid="bounty-chat-intro">
            <AskIntroBox
              user={user}
              friend={{ userId: other.userId, name: other.name }}
              bare
              onSend={(target, note, linkedin) => people.onAsk(other, target, note, linkedin)}
              onClose={() => setIntro(false)}
            />
          </div>
        ) : canWrite ? (
          <>
            <div className="flex items-end gap-4 py-3">
              <Grow
                inputRef={writing}
                value={draft ?? ''}
                onChange={(e) => {
                  setDraft(e.target.value);
                  void keepBountyDraft(user, claimId, e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  // Enter sends where there is a keyboard; on a phone it is a new line
                  if (e.metaKey || e.ctrlKey || (!e.shiftKey && !coarse())) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder={`Write to ${who}`}
                aria-label={`Write to ${other.name}`}
                maxLength={BOUNTY_MESSAGE_MAX}
                className="flex-1 text-[13.5px] leading-[20px] pointer-coarse:min-h-11 pointer-coarse:py-3 pointer-coarse:text-[16px]"
                data-testid="bounty-chat-write"
              />
              <Act onClick={send} disabled={!draft?.trim()} testId="bounty-chat-send">
                Send
              </Act>
            </div>
            {(canAsk || !isFriend || canPass) && (
              <div
                className="flex min-h-9 items-center gap-x-4 pb-3 pointer-coarse:pb-1"
                data-testid="bounty-chat-acts"
              >
                {canAsk && (
                  <Act onClick={() => setIntro(true)} testId="bounty-chat-intro-open">
                    Ask for the intro
                  </Act>
                )}
                {!isFriend &&
                  (requested || t.other.requested ? (
                    <span className="text-[13px] text-ink-3" data-testid="bounty-chat-requested">
                      Requested
                    </span>
                  ) : (
                    <Act onClick={() => void add()} testId="bounty-chat-add">
                      Add as a friend
                    </Act>
                  ))}
                {canPass && (
                  <span className="ml-auto flex">
                    <Act
                      quiet
                      onClick={() => void pass()}
                      label={`Pass on ${other.name}`}
                      testId="bounty-pass"
                    >
                      Pass
                    </Act>
                  </span>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="flex min-h-11 items-center gap-4 py-3">
            <p className="min-w-0 flex-1 text-[13px] text-ink-3" data-testid="bounty-chat-closed">
              {readOnlyLine(why, role, other.name)}
            </p>
            {why === 'passed' && role === 'asker' && bountyOpen(b) && (
              <Act onClick={() => void pass(true)} testId="bounty-bring-back">
                Bring back
              </Act>
            )}
          </div>
        )}
        {problem && (
          <p className="pb-3 text-[13px] text-warn" role="status" data-testid="bounty-chat-problem">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}

const dayOf = (iso: string) => new Date(iso).toDateString();
/** One side's words in a row, within the hour, read under one line of who and when. */
const sameRun = (a: ThreadMessage | undefined, m: ThreadMessage) =>
  !!a &&
  a.kind !== 'system' &&
  m.kind !== 'system' &&
  a.mine === m.mine &&
  dayOf(a.createdAt) === dayOf(m.createdAt) &&
  Date.parse(m.createdAt) - Date.parse(a.createdAt) < 3_600_000;

function Message({
  m,
  starts,
  first,
  who,
  onOpenAsks,
  onAgain,
}: {
  m: ThreadMessage;
  starts: boolean;
  first: boolean;
  who: string;
  onOpenAsks: () => void;
  onAgain: () => void;
}) {
  if (m.kind === 'system')
    return (
      <li
        className={cx('flex flex-wrap items-center gap-x-3 text-[12.5px] text-ink-3', !first && 'pt-2')}
        data-testid="bounty-message"
        data-kind="system"
      >
        <span className="min-w-0">{m.body}</span>
        {m.askId && (
          <Act onClick={onOpenAsks} testId="bounty-open-ask">
            Open the ask
          </Act>
        )}
      </li>
    );
  return (
    <li
      className={cx('flex flex-col', m.mine ? 'items-end' : 'items-start', starts && !first && 'pt-2.5')}
      data-testid="bounty-message"
      data-kind={m.kind}
      data-mine={m.mine}
      data-state={m.state}
    >
      {starts && (
        <span className="mb-0.5 text-[11.5px] text-ink-3">
          {m.mine ? 'You' : who} · {relDate(m.createdAt)}
        </span>
      )}
      <p
        className={cx(
          'max-w-[82%] whitespace-pre-wrap text-[13.5px] leading-[20px] [overflow-wrap:anywhere]',
          m.mine ? 'text-right text-ink-2' : 'text-ink',
        )}
      >
        {m.body}
      </p>
      {m.state === 'refused' && (
        <span
          className="mt-0.5 flex max-w-full flex-wrap items-center justify-end gap-x-3 text-[12.5px] text-warn"
          role="status"
          data-testid="bounty-message-refused"
        >
          <span className="min-w-0 text-right">{['Not sent.', m.reason].filter(Boolean).join(' ')}</span>
          {!m.final && (
            <Act onClick={onAgain} testId="bounty-message-again">
              Try again
            </Act>
          )}
        </span>
      )}
    </li>
  );
}
