/**
 * One bounty (plan 52), in the group's drawer: what is asked and what it is worth, a line for each person helping that
 * opens into their private chat, and a foot with the one next step. Someone else's offers "I can help"; the student's
 * own has Edit, Delete (always asked again first) and Found it. A press is true on the card at once; a refusal puts the
 * card back as it was and says why on the foot.
 */
import {
  BOUNTY_CLAIMS_MAX,
  BOUNTY_MAX,
  BOUNTY_NOTE_MAX,
  type Bounty,
  type BountyChat,
  type BountyClaim,
  type CommunityMember,
  neededWords,
  type User,
} from '@orbit/core';
import { Check, Flag } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Act, firstName, Grow } from '../../chat/ui/cards/outreach/parts';
import { companyNamed } from '../../data/companies';
import { bountyOpen, helpingCount, ownClaim, pressBounty } from '../../engine/bounties';
import type { BountyMove, BountyWords } from '../../engine/community';
import { Avatar, Button, cx, PickCircle, relDate, useToast } from '../../ui';
import { RowMenu } from '../../ui/RowMenu';
import { CompanyLogo } from '../CompanyLogo';
import { BountyForm } from './BountyForm';
import { BountyChatRow, type BountyPeople, readOnlyLine } from './BountyThread';

const TAP = 'pointer-coarse:min-h-11';
const DAY = 86_400_000;
/** How long before a bounty runs out its asker is offered to keep it open. */
const ENDS_SOON_DAYS = 3;

/** "Maya", "Maya and Leo", "Maya, Leo and Sam" */
export function namesOf(people: readonly string[]): string {
  return people.length < 2
    ? (people[0] ?? '')
    : `${people.slice(0, -1).join(', ')} and ${people[people.length - 1]}`;
}

/** The color of each urgency level, lowest first: Orbit's green up to red. */
const URGENCY = ['var(--color-accent)', '#6b8a2f', '#dba514', '#e4701b', 'var(--color-bad)'] as const;
/** How many of the five steps a price fills: one for every $10, and always at least one. */
export const urgencyOf = (reward: number) =>
  Math.min(URGENCY.length, Math.max(1, Math.ceil((reward / BOUNTY_MAX) * URGENCY.length)));

/** How urgent a bounty is, under its price: as many steps as its level, all in that level's color. */
function UrgencySteps({ reward }: { reward: number }) {
  const n = urgencyOf(reward);
  const words = `Urgency ${n} of ${URGENCY.length}`;
  return (
    <span
      className="mt-2 flex justify-end gap-[3px]"
      role="img"
      aria-label={words}
      title={words}
      data-testid="bounty-urgency"
      data-level={n}
    >
      {URGENCY.map((color, i) => (
        <span
          key={color}
          className="h-1 w-[9px] rounded-[2px] bg-line"
          style={i < n ? { background: URGENCY[n - 1] } : undefined}
        />
      ))}
    </span>
  );
}

const Row = ({ children, testId }: { children: ReactNode; testId?: string }) => (
  <div
    className="flex min-h-[52px] flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-2 py-2.5"
    data-testid={testId}
  >
    {children}
  </div>
);

export function BountyCard({
  user,
  b,
  lines,
  people,
  openChat,
  onOpen,
}: {
  user: User;
  b: Bounty;
  /** the student's own lines, by claim: newer than the list when something was just written */
  lines: ReadonlyMap<string, BountyChat>;
  people: BountyPeople;
  /** a chat to open with, from a link */
  openChat?: string;
  /** in a list: a press on the head opens the bounty on its own, the one place its bio is read. Without it, this is it */
  onOpen?: () => void;
}) {
  const toast = useToast();
  const [openClaim, setOpenClaim] = useState(openChat);
  /** chats opened here stay on the card, whatever became of them */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set(openChat ? [openChat] : []));
  const [mode, setMode] = useState<'offer' | 'edit' | 'resolve' | 'delete'>();
  const [problem, setProblem] = useState<string>();
  const [note, setNote] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [thanks, setThanks] = useState('');
  const [words, setWords] = useState<BountyWords>();
  const [reported, setReported] = useState(false);
  /** the lines keep their places while the same people are on them: none moves from under a press */
  const stood = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const card = useRef<HTMLLIElement>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!openChat) return;
    setOpenClaim(openChat);
    setOpened((was) => new Set([...was, openChat]));
    card.current?.scrollIntoView?.({ block: 'center' });
  }, [openChat]);
  useEffect(() => {
    if (mode === 'offer') noteBox.current?.focus({ preventScroll: true });
  }, [mode]);

  const now = new Date();
  const open = bountyOpen(b);
  const done = b.status === 'done';
  const own = ownClaim(b);
  const helping = helpingCount(b);
  const myName = [user.firstName, user.lastName].filter(Boolean).join(' ') || 'You';
  // the company picked, else the one the ask names: "PM @ Stripe" needs no second field
  const company = b.company || companyNamed(b.ask);
  const needed = open ? neededWords(b.neededBy, now) : undefined;

  /** One move: `mode` closes on the press and comes back, with what was in it, when the move was refused. */
  const press = async (m: Exclude<BountyMove, { move: 'new' }>, back?: typeof mode) => {
    setMode(undefined);
    setProblem(undefined);
    const no = await pressBounty(user, b, m);
    if (!no) return true;
    setProblem(no);
    if (back) setMode(back);
    return false;
  };
  const toggle = (id: string) => {
    setOpenClaim((was) => (was === id ? undefined : id));
    setOpened((was) => (was.has(id) ? was : new Set([...was, id])));
  };

  if (mode === 'edit')
    return (
      <li data-testid="bounty" data-status={b.status} data-bounty={b.id}>
        <BountyForm
          user={user}
          initial={b}
          start={words}
          problem={problem}
          onClose={() => {
            setWords(undefined);
            setProblem(undefined);
            setMode(undefined);
          }}
          onSubmit={async (v) => {
            setWords(v);
            const change = {
              ...(v.ask === b.ask ? {} : { ask: v.ask }),
              ...((v.company ?? '') === (b.company ?? '') ? {} : { company: v.company ?? '' }),
              ...((v.bio ?? '') === (b.bio ?? '') ? {} : { bio: v.bio ?? '' }),
              ...(v.reward === b.reward ? {} : { reward: v.reward }),
              ...(v.neededBy === b.neededBy ? {} : { neededBy: v.neededBy ?? null }),
            };
            if (!Object.keys(change).length) setMode(undefined);
            else if (!(await press({ move: 'edit', id: b.id, change }, 'edit'))) return undefined;
            setWords(undefined);
            return undefined;
          }}
        />
      </li>
    );

  // ---- the people
  const rowOf = (
    id: string,
    other: CommunityMember,
    status: BountyClaim['status'],
    from: Pick<BountyClaim, 'lastText' | 'lastAt' | 'unread' | 'note' | 'createdAt'> | undefined,
  ) => {
    const line = lines.get(id);
    const fresh = line && (!from?.lastAt || (line.lastAt ?? '') >= from.lastAt) ? line : undefined;
    const ended = status === 'passed' || status === 'withdrawn';
    // once it is found the foot says so: the line keeps to what this person offered
    const last = (fresh ?? from)?.lastText;
    const said = b.mine && status === 'helped' && last === 'You found it' ? from?.note || last : last;
    return {
      id,
      other,
      status,
      at: (fresh ?? from)?.lastAt ?? from?.createdAt,
      unread: !!(line ? line.unread : from?.unread) && openClaim !== id,
      words: ended
        ? readOnlyLine(status, b.mine ? 'asker' : 'helper', other.name)
        : said
          ? `${fresh?.lastMine ? 'You: ' : ''}${said}`
          : b.mine
            ? from?.note || 'Can help'
            : 'You offered to help',
    };
  };
  const rows = (
    b.mine
      ? (b.claims ?? []).map((c) => rowOf(c.id, c.helper, c.status, c))
      : own?.id
        ? [rowOf(own.id, b.author, own.status, undefined)]
        : []
  )
    .filter(
      (r) =>
        r.status === 'active' ||
        r.status === 'helped' ||
        opened.has(r.id) ||
        r.unread ||
        (b.mine ? r.status !== 'closed' && open : r.status !== 'withdrawn'),
    )
    .sort(
      (x, y) =>
        Number(x.status !== 'active' && x.status !== 'helped') -
          Number(y.status !== 'active' && y.status !== 'helped') || (y.at ?? '').localeCompare(x.at ?? ''),
    );
  const canTick = (b.claims ?? []).filter((c) => c.status === 'active' || c.status === 'helped');

  const standing = rows
    .map((r) => r.id)
    .sort()
    .join();
  if (stood.current.key !== standing) stood.current = { key: standing, ids: rows.map((r) => r.id) };
  rows.sort((x, y) => stood.current.ids.indexOf(x.id) - stood.current.ids.indexOf(y.id));

  // ---- the foot
  const thanked = (b.helpers ?? (b.helper ? [b.helper] : [])).map((h) =>
    h.userId === user.id || h.name === 'You' ? 'You' : firstName(h.name),
  );
  const daysLeft = Math.ceil((Date.parse(b.expiresAt) - now.getTime()) / DAY);
  const notice: { text: string; act?: string; id?: string; run?: () => void } | undefined =
    !b.mine || !open || mode
      ? undefined
      : b.hidden
        ? { text: 'Hidden after reports' }
        : daysLeft <= ENDS_SOON_DAYS
          ? {
              text: daysLeft <= 0 ? 'Ends today' : `Ends in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`,
              ...(b.extendsLeft === 0
                ? {}
                : { act: 'Keep it open', id: 'extend', run: () => void press({ move: 'extend', id: b.id }) }),
            }
          : needed?.passed
            ? { text: 'The day passed', act: 'Move the day', id: 'move-day', run: () => setMode('edit') }
            : undefined;
  // who, where, when: nothing the rest of the card says already (a chat's line has the name, "The day passed" the day)
  const meta: { key: string; text: string; title?: string; warn?: boolean; testId?: string }[] = [
    ...(b.mine
      ? [{ key: 'who', text: 'You' }]
      : rows.length
        ? []
        : [{ key: 'who', text: b.author.name, title: `${b.author.name}, ${b.author.level}` }]),
    ...(b.company && !b.ask.toLowerCase().includes(b.company.toLowerCase())
      ? [{ key: 'company', text: b.company }]
      : []),
    { key: 'when', text: relDate(b.createdAt) },
    ...(needed && notice?.id !== 'move-day'
      ? [{ key: 'needed', text: needed.label, warn: needed.soon, testId: 'bounty-needed' }]
      : []),
  ];
  const count = helping ? `${helping} helping` : 'No one yet';
  const said = (text: ReactNode, strong?: boolean) => (
    <span
      className={cx(
        'inline-flex min-w-0 flex-1 items-center gap-1.5 text-[13px]',
        problem ? 'text-warn' : strong ? 'font-medium text-ink-2' : 'text-ink-3',
      )}
      role={problem ? 'status' : undefined}
      data-testid={problem ? 'bounty-problem' : 'bounty-status'}
    >
      {problem ?? text}
    </span>
  );
  const found = (
    <>
      <Check size={14} className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0">{thanked.length ? `${namesOf(thanked)} helped` : 'Found'}</span>
    </>
  );

  const foot = () => {
    if (mode === 'offer')
      return (
        <div
          className="border-t border-line-2"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            setMode(undefined);
            setProblem(undefined);
          }}
          data-testid="bounty-offer-box"
        >
          <Grow
            inputRef={noteBox}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void press({ move: 'claim', id: b.id, note: note.trim() || undefined }, 'offer');
              }
            }}
            placeholder="How you can help, like: my roommate leads a team there"
            aria-label="How you can help, optional"
            maxLength={BOUNTY_NOTE_MAX}
            className="mt-3.5 text-[13.5px] leading-relaxed pointer-coarse:text-[16px]"
            data-testid="bounty-offer-note"
          />
          <div className="flex min-h-[52px] flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
            {said(`Only ${firstName(b.author.name)} sees this`)}
            <Act
              quiet
              onClick={() => {
                setMode(undefined);
                setProblem(undefined);
              }}
              testId="bounty-offer-cancel"
            >
              Cancel
            </Act>
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() =>
                void press({ move: 'claim', id: b.id, note: note.trim() || undefined }, 'offer').then(
                  (went) => went && setNote(''),
                )
              }
              data-testid="bounty-offer-send"
            >
              Offer
            </Button>
          </div>
        </div>
      );
    if (b.mine) {
      if (done || b.status === 'expired')
        return (
          <Row testId="bounty-foot">
            {done ? said(found, true) : said('Expired')}
            {b.canReopen && (
              <Act onClick={() => void press({ move: 'reopen', id: b.id })} testId="bounty-reopen">
                Reopen
              </Act>
            )}
          </Row>
        );
      if (!open) return <Row testId="bounty-foot">{said('Cancelled')}</Row>;
      // "Keep it" takes the place Delete had, so pressing twice there keeps the bounty
      if (mode === 'delete')
        return (
          <Row testId="bounty-foot">
            <span className="min-w-0 flex-1 text-[13px] text-ink-2" role="status">
              Delete this bounty?{' '}
              {helping > 1
                ? 'Its chats close too.'
                : helping
                  ? 'Its chat closes too.'
                  : 'You can’t get it back.'}
            </span>
            <Act bad onClick={() => void remove()} testId="bounty-delete-yes">
              Delete
            </Act>
            <Act quiet onClick={() => setMode(undefined)} testId="bounty-delete-no">
              Keep it
            </Act>
          </Row>
        );
      return (
        <Row testId="bounty-foot">
          {said(count)}
          <Act quiet onClick={() => setMode('edit')} testId="bounty-edit">
            Edit
          </Act>
          <Act
            quiet
            onClick={() => {
              setProblem(undefined);
              setMode('delete');
            }}
            testId="bounty-delete"
          >
            Delete
          </Act>
          {helping > 0 && (
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() => {
                setTicked(new Set());
                setProblem(undefined);
                setMode('resolve');
              }}
              data-testid="bounty-found"
            >
              Found it
            </Button>
          )}
        </Row>
      );
    }
    if (done) return <Row testId="bounty-foot">{said(found, true)}</Row>;
    if (own?.status === 'active' && open)
      return (
        <Row testId="bounty-foot">
          {said('You offered')}
          <Act quiet onClick={() => void press({ move: 'withdraw', id: b.id })} testId="bounty-withdraw">
            Withdraw
          </Act>
        </Row>
      );
    // ended for the student: the line above says how
    if (!open || own?.status === 'closed' || own?.status === 'passed')
      return problem || !rows.length ? (
        <Row testId="bounty-foot">
          {said(
            own?.status === 'passed'
              ? readOnlyLine('passed', 'helper', b.author.name)
              : b.status === 'cancelled'
                ? 'Cancelled'
                : b.status === 'expired'
                  ? 'Expired'
                  : 'Closed',
          )}
        </Row>
      ) : null;
    const full = helping >= BOUNTY_CLAIMS_MAX;
    return (
      <Row testId="bounty-foot">
        {said(
          reported
            ? 'Reported'
            : full
              ? 'Eight people are already helping'
              : own?.status === 'withdrawn'
                ? 'You stepped back'
                : count,
        )}
        {!reported && (
          <RowMenu
            items={[
              {
                label: 'Report',
                icon: <Flag size={14} />,
                onSelect: () => {
                  setReported(true);
                  void press({ move: 'report', id: b.id }).then((went) => {
                    if (!went) setReported(false);
                  });
                },
                testId: 'bounty-report-bounty',
              },
            ]}
            label={`More for ${b.author.name}'s bounty`}
            testId="bounty-menu"
          />
        )}
        {!full && !reported && (
          <Button
            size="sm"
            variant="secondary"
            className={TAP}
            onClick={() => {
              setProblem(undefined);
              setMode('offer');
            }}
            data-testid="bounty-help"
          >
            I can help
          </Button>
        )}
      </Row>
    );
  };
  const remove = async () => {
    setMode(undefined);
    setProblem(undefined);
    // the card leaves the list on the press, so a refusal is said where it can still be read
    const no = await pressBounty(user, b, { move: 'cancel', id: b.id });
    if (no) toast.push({ text: `Your bounty is still open. ${no}`, tone: 'bad' });
  };

  return (
    <li
      ref={card}
      className="rounded-[14px] border border-line bg-canvas px-4"
      data-testid="bounty"
      data-status={b.status}
      data-bounty={b.id}
    >
      <div className={cx('flex items-start gap-3 py-4', onOpen && 'group relative')}>
        {company ? (
          <CompanyLogo name={company} size={40} className="shrink-0" />
        ) : (
          <Avatar
            name={b.mine ? myName : b.author.name}
            src={b.author.avatarUrl ?? undefined}
            size={40}
            lazy
          />
        )}
        <div className="min-w-0 flex-1">
          <p
            className="text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]"
            data-testid="bounty-text"
          >
            {onOpen ? (
              // the whole head is the press; what is under it keeps its own buttons
              <button
                type="button"
                onClick={onOpen}
                className="cursor-pointer text-left underline-offset-4 outline-none after:absolute after:inset-0 after:rounded-[8px] group-hover:underline focus-visible:after:ring-2 focus-visible:after:ring-ink/25"
                data-testid="bounty-open"
              >
                {b.ask}
              </button>
            ) : (
              b.ask
            )}
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-3" data-testid="bounty-meta">
            {meta.map((part, i) => (
              <Fragment key={part.key}>
                {i > 0 && ' · '}
                <span
                  className={cx('whitespace-nowrap', part.warn && 'text-warn')}
                  title={part.title}
                  data-testid={part.testId}
                >
                  {part.text}
                </span>
              </Fragment>
            ))}
          </p>
          {!onOpen && (
            <p
              className={cx(
                'mt-2.5 whitespace-pre-line text-[13.5px] leading-relaxed [overflow-wrap:anywhere]',
                b.bio ? 'text-ink-2' : 'text-ink-3',
              )}
              data-testid="bounty-bio"
            >
              {b.bio || (b.mine ? 'No bio. Edit adds one.' : 'No bio')}
            </p>
          )}
        </div>
        <span className="shrink-0 text-right">
          <span
            className={cx('block text-[17px] font-semibold leading-none tabular', !open && 'text-ink-3')}
            title={`Worth $${b.reward}`}
            data-testid="bounty-reward"
          >
            ${b.reward}
          </span>
          {/* what is over is not urgent */}
          {open && <UrgencySteps reward={b.reward} />}
        </span>
      </div>
      {mode === 'resolve' ? (
        <div
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            setMode(undefined);
          }}
          data-testid="bounty-resolve"
        >
          <p className="border-t border-line-2 py-3 text-[14px] font-medium">Who helped?</p>
          <ul>
            {canTick.map((c) => (
              <li key={c.id} className="border-t border-line-2">
                <label className="flex min-h-[52px] cursor-pointer items-center gap-2.5">
                  <PickCircle
                    checked={ticked.has(c.helper.userId)}
                    onChange={(on) =>
                      setTicked((was) => {
                        const next = new Set(was);
                        if (on) next.add(c.helper.userId);
                        else next.delete(c.helper.userId);
                        return next;
                      })
                    }
                    label={`${c.helper.name} helped`}
                    testId="bounty-tick"
                  />
                  <Avatar name={c.helper.name} src={c.helper.avatarUrl ?? undefined} size={28} lazy />
                  <span className="min-w-0 truncate text-[13.5px] font-medium">{c.helper.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {ticked.size > 0 && (
            <div className="border-t border-line-2 py-3.5">
              <Grow
                value={thanks}
                onChange={(e) => setThanks(e.target.value)}
                placeholder="A word of thanks, optional"
                aria-label="A word of thanks, optional"
                maxLength={BOUNTY_NOTE_MAX}
                className="text-[13.5px] leading-relaxed pointer-coarse:text-[16px]"
                data-testid="bounty-thanks"
              />
            </div>
          )}
          <Row testId="bounty-foot">
            {said(ticked.size ? undefined : 'Leave blank if no one did')}
            <Act quiet onClick={() => setMode(undefined)} testId="bounty-resolve-back">
              Back
            </Act>
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() =>
                void press(
                  {
                    move: 'resolve',
                    id: b.id,
                    helped: [...ticked],
                    thanks: ticked.size ? thanks.trim() || undefined : undefined,
                  },
                  'resolve',
                )
              }
              data-testid="bounty-resolve-done"
            >
              Done
            </Button>
          </Row>
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <ul data-testid="bounty-helpers">
              {rows.map((r) => (
                <BountyChatRow
                  key={r.id}
                  user={user}
                  b={b}
                  claimId={r.id}
                  role={b.mine ? 'asker' : 'helper'}
                  other={r.other}
                  words={r.words}
                  at={r.at}
                  unread={r.unread}
                  quiet={r.status !== 'active' && r.status !== 'helped'}
                  people={people}
                  open={openClaim === r.id}
                  onToggle={() => toggle(r.id)}
                />
              ))}
            </ul>
          )}
          {notice && (
            <Row testId="bounty-notice">
              <span className="min-w-0 flex-1 text-[13px] text-ink-2">{notice.text}</span>
              {notice.run && (
                <Act onClick={notice.run} testId={`bounty-${notice.id}`}>
                  {notice.act}
                </Act>
              )}
            </Row>
          )}
          {foot()}
        </>
      )}
    </li>
  );
}
