/**
 * Ask a friend for an intro (plan 29 §A1, §A4), in two steps drawn like the outreach card in the chat: who, then the
 * note the friend can forward as it is. It goes to the friend, never to the person; nothing is sent to the person
 * until the friend forwards. The ask itself goes to the friend on LinkedIn when the two are connected there, as the
 * student's own message, and the card says so before the press: the button names LinkedIn, or the foot says why it
 * waits in Orbit alone.
 *
 * Before a word is typed the first step lists who the friend is closest to: the people they can really introduce.
 * Typing searches everyone the friend shares, on the server (a name, a company or a title), so someone past the first
 * page of a large network is found like anyone else. A person already chosen (from the Map or a company page) is read
 * by id, and the card opens on their note.
 *
 * The note is written by Orbit, from the student's profile, resume and goals, and is theirs to change where it
 * stands. What they typed is kept for each person: going back to pick someone else never loses it, and never leaves
 * one person's name in another's note.
 */
import type { Friend, FriendAskNotSent, FriendShare, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, Search, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Act, Grow } from '../../chat/ui/cards/outreach/parts';
import { db } from '../../db/schema';
import { askNotSentWhy, closenessPhrase, friendShares } from '../../engine/friends';
import { checkIntroNote, introNoteBase, noteForAsk } from '../../engine/introNote';
import { Avatar, Button, cx, LinkedInMark, relDate, Skeleton, SkeletonText } from '../../ui';
import { Bars } from '../../ui/table';

const TAP = 'pointer-coarse:min-h-11';
export const ASK_NOTE_MAX = 600;
/** How many people the box lists at once. */
export const ASK_MATCHES = 6;
/** How long the box waits after a keystroke before it asks the server. */
export const ASK_SEARCH_WAIT_MS = 180;
/** How long the student has stopped typing before the note is read for what is wrong with it. */
const CHECK_WAIT_MS = 900;
/** Closeness 1 to 3 as bars out of four, as on the friend's own list. */
const BAR_LEVEL: Record<FriendShare['closeness'], number> = { 1: 2, 2: 3, 3: 4 };

/** When an ask went, never in the future: the server's clock can run ahead of the student's. */
const askedAgo = (iso: string) => relDate(new Date(Math.min(Date.parse(iso), Date.now())).toISOString());

const firstOf = (name: string) => name.split(/\s+/)[0] || name;

/** The one line under a shared person's name: their title and company, or their school when that is all there is. */
export function shareTagline(s: Pick<FriendShare, 'title' | 'company' | 'school'>): string {
  const title = s.title?.trim();
  const company = s.company?.trim();
  if (title && company)
    return title.toLowerCase().includes(company.toLowerCase()) ? title : `${title} at ${company}`;
  return title || company || s.school?.trim() || '';
}

/**
 * The title the note may say back to them ("your path to staff engineer"). A headline with a colon, a bar or a list
 * in it is not a job anyone would say, so the note asks about their work instead.
 */
export function sayableTitle(title: string | null | undefined): string | undefined {
  const t = title?.trim();
  return t && t.length <= 48 && !/[:|/•·;]/.test(t) ? t : undefined;
}

type Loaded<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; value: T };

export function AskIntroBox({
  user,
  friend,
  initialTarget,
  onSend,
  onClose,
  busy,
  inPanel,
  bare,
}: {
  user: User;
  /** who is asked: a friend's row, or the friend a route on the Map goes through */
  friend: Pick<Friend, 'userId' | 'name'>;
  /** the friend's shared person to start with (from a "Ask Ana" button on a route) */
  initialTarget?: string;
  /** `linkedin`: the card said the ask goes to the friend on LinkedIn too */
  onSend: (target: FriendShare, note: string, linkedin: boolean) => Promise<boolean>;
  onClose: () => void;
  busy?: boolean;
  /** inside a panel that has its own edge, title and close button: the card draws none */
  inPanel?: boolean;
  /** inside a card that has the outline already: the box draws none, and still closes itself */
  bare?: boolean;
}) {
  const first = firstOf(friend.name);
  const [closest, setClosest] = useState<Loaded<FriendShare[]>>({ state: 'loading' });
  // where an ask of this friend goes, once the server has said: their LinkedIn too, or Orbit alone and why
  const [goes, setGoes] = useState<{ linkedin: boolean; why?: FriendAskNotSent }>();
  // what the words in the box found, and for which words: the rows before stay, faded, while the next are fetched
  const [found, setFound] = useState<{ q: string; shares: FriendShare[]; failed?: boolean }>();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<FriendShare>();
  // someone was chosen before the card opened: it waits for them on the note's step
  const [finding, setFinding] = useState(!!initialTarget);
  const [gone, setGone] = useState(false);
  const [tries, setTries] = useState(0);
  // the student's lines about themselves, which every note starts from; empty when they could not be read
  const [base, setBase] = useState<string>();
  // what the student typed, by person
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const letter = useRef<HTMLTextAreaElement>(null);
  const seq = useRef(0);
  const moved = useRef(false);

  // who this friend was already asked for and has not answered: the server takes one ask for a person at a time
  const waiting = useLiveQuery(async () => {
    const rows = await db.friendAsks.where('ownerId').equals(user.id).toArray();
    return new Map(
      rows
        .filter(
          (a) => a.friendUserId === friend.userId && a.askerUserId !== friend.userId && a.status === 'asked',
        )
        .map((a) => [a.targetPersonId, a]),
    );
  }, [user.id, friend.userId]);

  useEffect(() => {
    let live = true;
    setClosest({ state: 'loading' });
    void friendShares(user, friend.userId).then((r) => {
      if (!live) return;
      setClosest(
        r.ok ? { state: 'ready', value: r.value.shares.slice(0, ASK_MATCHES) } : { state: 'failed' },
      );
      setGoes(
        r.ok && typeof r.value.linkedin === 'boolean'
          ? { linkedin: r.value.linkedin, ...(r.value.notOnLinkedin ? { why: r.value.notOnLinkedin } : {}) }
          : undefined,
      );
    });
    return () => {
      live = false;
    };
  }, [user.id, friend.userId, tries]);
  useEffect(() => {
    if (!initialTarget) return;
    let live = true;
    setFinding(true);
    void friendShares(user, friend.userId, { personId: initialTarget }).then((r) => {
      if (!live) return;
      const them = r.ok ? r.value.shares[0] : undefined;
      if (them) setPicked((p) => p ?? them);
      else setGone(r.ok);
      setFinding(false);
    });
    return () => {
      live = false;
    };
  }, [user.id, friend.userId, initialTarget]);
  useEffect(() => {
    let live = true;
    void introNoteBase(user)
      .then((b) => live && setBase(b.text))
      .catch(() => live && setBase(''));
    return () => {
      live = false;
    };
  }, [user.id]);

  // the words in the box, searched over everyone the friend shares
  const q = query.trim();
  useEffect(() => {
    const mine = ++seq.current;
    if (!q) {
      setFound(undefined);
      return;
    }
    const timer = window.setTimeout(() => {
      void friendShares(user, friend.userId, { q }).then((r) => {
        if (seq.current !== mine) return;
        setFound({ q, shares: r.ok ? r.value.shares.slice(0, ASK_MATCHES) : [], failed: !r.ok });
      });
    }, ASK_SEARCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [q, user.id, friend.userId, tries]);

  const atNote = !!picked || finding;
  const written =
    picked && base
      ? noteForAsk(base, user, {
          firstName: firstOf(picked.displayName),
          title: sayableTitle(picked.title),
          org: picked.company ?? undefined,
        }).slice(0, ASK_NOTE_MAX)
      : '';
  const mine = picked && typed[picked.personId];
  const note = mine ?? written;
  const asked = picked && waiting?.get(picked.personId);
  const them = picked ? firstOf(picked.displayName) : '';

  // read once they stop typing, so a half-written line is never called wrong
  useEffect(() => {
    if (!note.trim()) {
      setProblem(undefined);
      return;
    }
    const read = () => setProblem(checkIntroNote(note, user)[0]);
    const timer = window.setTimeout(read, CHECK_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [note, user]);

  // the card opens where the student can see it, ready to type in; a panel does this itself
  useEffect(() => {
    if (inPanel) return;
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    search.current?.focus({ preventScroll: true });
  }, [inPanel]);
  // changing step moves the caret with it; not on a touch screen, where that would raise the keyboard
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    if (picked) {
      const el = letter.current;
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(el.value.length, el.value.length);
    } else search.current?.focus({ preventScroll: true });
  }, [picked]);

  const pick = (s: FriendShare) => {
    moved.current = true;
    setGone(false);
    setProblem(undefined);
    setPicked(s);
    setQuery('');
  };
  const back = () => {
    moved.current = true;
    setPicked(undefined);
    setFinding(false);
  };
  const send = async () => {
    if (!picked || !note.trim() || sending) return;
    setSending(true);
    try {
      if (await onSend(picked, note.trim(), goes?.linkedin === true)) onClose();
    } finally {
      setSending(false);
    }
  };

  const pad = inPanel ? 'px-5' : 'px-4';
  const searching = !!q && found?.q !== q;
  const list = q ? found?.shares : closest.state === 'ready' ? closest.value : undefined;
  const failed = q ? !searching && found?.failed : closest.state === 'failed';

  const sharesNobody = !q && closest.state === 'ready' && !closest.value.length;

  /** The arrows walk the list from the box, as in the composer's menus. */
  const walk = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [
      ...(box.current?.querySelectorAll<HTMLButtonElement>(
        '[data-testid="friend-ask-match"]:not(:disabled)',
      ) ?? []),
    ];
    const at = i < 0 ? -1 : rows.indexOf(e.currentTarget as HTMLButtonElement);
    const to = at + (e.key === 'ArrowDown' ? 1 : -1);
    if (to < -1 || to >= rows.length) return;
    e.preventDefault();
    if (to === -1) search.current?.focus();
    else rows[to]!.focus();
  };

  const line = (words: ReactNode, testId: string, act?: ReactNode) => (
    <div
      className={cx('flex min-h-[60px] items-center justify-between gap-4 py-3 text-[13px] text-ink-3', pad)}
    >
      <span role="status" data-testid={testId}>
        {words}
      </span>
      {act}
    </div>
  );

  return (
    <div
      ref={box}
      className={cx('@container bg-canvas', !inPanel && !bare && 'rounded-[14px] border border-line')}
      data-testid="friend-ask-box"
      data-step={atNote ? 'note' : 'person'}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || inPanel) return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className={cx('flex min-h-[52px] items-center gap-3 text-[13px]', pad)}>
        <ol className="flex shrink-0 items-center gap-1.5">
          <li aria-current={atNote ? undefined : 'step'}>
            {atNote ? (
              <button
                type="button"
                onClick={back}
                className={cx(
                  'rounded-[4px] text-ink-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-2',
                  TAP,
                )}
                data-testid="friend-ask-step-person"
              >
                Person
              </button>
            ) : (
              <span className="font-semibold text-ink">Person</span>
            )}
          </li>
          <li className="flex items-center gap-1.5" aria-current={atNote ? 'step' : undefined}>
            <ChevronRight size={13} className="text-[#c9c7c2]" aria-hidden />
            <span className={atNote ? 'font-semibold text-ink' : 'text-[#a59f97]'}>Note</span>
          </li>
        </ol>
        <span className="ml-auto truncate text-ink-3" data-testid="friend-ask-through">
          {picked ? `${first} ${closenessPhrase(picked.closeness, them)}` : `Intro through ${first}`}
        </span>
        {!inPanel && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={cx(
              '-mr-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 outline-none hover:bg-canvas-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25',
              'pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:-mr-3',
            )}
            data-testid="friend-ask-close"
          >
            <X size={15} aria-hidden />
          </button>
        )}
      </div>

      {!atNote && (
        <div className="fade-up">
          {sharesNobody ? (
            <div className="border-t border-line-2" />
          ) : (
            <label className={cx('flex h-12 items-center gap-2.5 border-y border-line-2', pad)}>
              <Search size={15} className="shrink-0 text-ink-3" aria-hidden />
              <input
                ref={search}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setGone(false);
                }}
                onKeyDown={(e) => {
                  const top = !searching && list?.find((s) => !waiting?.has(s.personId));
                  if (e.key === 'Enter' && q && top) {
                    e.preventDefault();
                    pick(top);
                  } else walk(e, -1);
                }}
                placeholder={`Search everyone ${first} knows`}
                aria-label="Who to be introduced to"
                autoComplete="off"
                enterKeyHint="search"
                className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] text-ink outline-none placeholder:text-ink-3 pointer-coarse:text-[16px]"
                data-testid="friend-ask-target"
              />
            </label>
          )}
          {gone && line(`${first} no longer shares them. Pick someone else.`, 'friend-ask-gone')}
          {failed ? (
            line(
              `${first}'s people did not load.`,
              'friend-ask-failed',
              <Act
                onClick={() => {
                  setFound(undefined);
                  setTries((n) => n + 1);
                }}
                testId="friend-ask-retry"
              >
                Try again
              </Act>,
            )
          ) : !list ? (
            <div
              className="loading-in pb-1.5"
              role="status"
              aria-label="Loading"
              data-testid="friend-ask-loading"
            >
              <div className="h-[34px]" />
              {Array.from({ length: q ? 1 : 4 }, (_, i) => (
                <div key={i} className={cx('flex h-[52px] items-center gap-3', pad)}>
                  <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
                  <span className="flex-1 space-y-2">
                    <Skeleton className="h-2.5 w-32" />
                    <Skeleton className="h-2 w-52 max-w-full" />
                  </span>
                </div>
              ))}
            </div>
          ) : !list.length ? (
            q ? (
              !searching && line(`${first} does not share anyone by that name.`, 'friend-ask-none')
            ) : (
              line(`${first} is not sharing anyone yet.`, 'friend-ask-empty')
            )
          ) : (
            <div className={cx('pb-1.5 transition-opacity duration-200', searching && 'opacity-40')}>
              <div className={cx('flex items-end justify-between pt-3 pb-1.5 text-[11px] text-ink-3', pad)}>
                <span data-testid={q ? undefined : 'friend-ask-closest'}>
                  {q ? 'Person' : `${first} knows best`}
                </span>
                <span>Closeness</span>
              </div>
              <ul data-testid="friend-ask-matches">
                {list.map((s, i) => {
                  const open = waiting?.get(s.personId);
                  return (
                    <li key={s.personId} className={cx('group/li', inPanel ? 'px-2' : 'px-1')}>
                      <button
                        type="button"
                        className="relative flex min-h-[52px] w-full items-center gap-3 rounded-[8px] px-3 py-2 text-left outline-none transition-colors hover:bg-canvas-2 focus-visible:bg-canvas-2 disabled:cursor-default disabled:hover:bg-transparent"
                        onClick={() => pick(s)}
                        onKeyDown={(e) => walk(e, i)}
                        disabled={!!open}
                        data-testid="friend-ask-match"
                      >
                        <Avatar name={s.displayName} src={s.photoUrl ?? undefined} size={32} lazy />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium leading-[18px] text-ink">
                            {s.displayName}
                          </span>
                          {shareTagline(s) && (
                            <span
                              className="block truncate text-[12.5px] leading-[17px] text-ink-3"
                              data-testid="friend-ask-tagline"
                            >
                              {shareTagline(s)}
                            </span>
                          )}
                        </span>
                        {open ? (
                          <span
                            className="shrink-0 text-[12.5px] text-ink-3"
                            data-testid="friend-ask-match-asked"
                          >
                            {open.sent ? 'Sent on LinkedIn' : 'In Orbit only'}, {askedAgo(open.createdAt)}
                          </span>
                        ) : (
                          <Bars
                            level={BAR_LEVEL[s.closeness]}
                            label={`${first} ${closenessPhrase(s.closeness, firstOf(s.displayName))}`}
                            testId="friend-ask-closeness"
                          />
                        )}
                        <span
                          className="absolute inset-x-3 -bottom-px h-px bg-line-2 group-last/li:hidden"
                          aria-hidden
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {atNote && (
        <div className="fade-up">
          <div
            className={cx('flex min-h-16 items-center gap-3 border-y border-line-2 py-2.5', pad)}
            data-testid="friend-ask-picked"
          >
            {picked ? (
              <>
                <Avatar name={picked.displayName} src={picked.photoUrl ?? undefined} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[14px] font-medium leading-[18px] text-ink">
                      {picked.displayName}
                    </span>
                    {picked.linkedinSlug && (
                      <LinkedInMark
                        url={`https://www.linkedin.com/in/${picked.linkedinSlug}`}
                        name={picked.displayName}
                        testId="friend-ask-linkedin"
                      />
                    )}
                  </span>
                  {shareTagline(picked) && (
                    <span
                      className="block truncate text-[12.5px] leading-[17px] text-ink-3"
                      title={shareTagline(picked)}
                    >
                      {shareTagline(picked)}
                    </span>
                  )}
                </span>
                <Act onClick={back} testId="friend-ask-change">
                  Someone else
                </Act>
              </>
            ) : (
              <>
                <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
                <span className="flex-1 space-y-2">
                  <Skeleton className="h-2.5 w-32" />
                  <Skeleton className="h-2 w-52 max-w-full" />
                </span>
              </>
            )}
          </div>
          <div className={cx('min-h-[104px] border-b border-line-2 py-4 text-[14px] leading-[1.6]', pad)}>
            {asked ? (
              <p
                className="max-w-[620px] whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]"
                data-testid="friend-ask-sent-note"
              >
                {asked.note}
              </p>
            ) : !picked || base === undefined ? (
              <SkeletonText lines={3} className="max-w-[620px] pt-1.5" testId="friend-ask-writing" />
            ) : (
              <>
                <Grow
                  inputRef={letter}
                  value={note}
                  onChange={(e) => {
                    const text = e.target.value.slice(0, ASK_NOTE_MAX);
                    setProblem(undefined);
                    setTyped((t) => ({ ...t, [picked.personId]: text }));
                  }}
                  readOnly={sending}
                  placeholder={`Who you are, and what you would like to ask ${them}`}
                  aria-label={`The note ${first} forwards to ${them}`}
                  className="max-w-[620px] pointer-coarse:text-[16px]"
                  data-testid="friend-ask-note"
                />
                {written && mine !== undefined && mine !== written && (
                  <div className="mt-3">
                    <Act
                      quiet
                      onClick={() => setTyped(({ [picked.personId]: _, ...rest }) => rest)}
                      testId="friend-ask-restore"
                    >
                      Back to Orbit's note
                    </Act>
                  </div>
                )}
              </>
            )}
          </div>
          <div className={cx('flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2.5 py-3', pad)}>
            <span
              className={cx(
                'min-w-0 flex-1 basis-[200px] text-[13px]',
                problem && !asked ? 'text-warn' : 'text-ink-3',
              )}
              role="status"
              data-testid="friend-ask-foot"
            >
              {asked
                ? asked.sent
                  ? `Sent on LinkedIn ${askedAgo(asked.sent.at)}. Waiting on ${first}.`
                  : `In Orbit only, asked ${askedAgo(asked.createdAt)}. Waiting on ${first}.`
                : (problem ??
                  (picked &&
                    (goes?.linkedin
                      ? `Goes to ${first} on LinkedIn and in Orbit. ${first} can forward it to ${them}.`
                      : goes
                        ? `Goes to ${first} in Orbit only: ${askNotSentWhy(goes.why ?? 'not_a_connection', first)}.`
                        : `${first} can forward this to ${them}.`)))}
            </span>
            {!asked && (
              <Button
                variant="primary"
                className={cx('ml-auto', TAP)}
                disabled={!picked || !note.trim()}
                loading={busy || sending}
                onClick={() => void send()}
                data-testid="friend-ask-send"
              >
                Ask {first}
                {goes?.linkedin ? ' on LinkedIn' : ''}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
