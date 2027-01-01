/**
 * The morning brief's own steps after the first card: how the personal ELO moved yesterday, the medals earned, the
 * replies still waiting (each with an answer Orbit already wrote), and the last step. MorningBrief.tsx strings them
 * together with the first card and the two people to reach out to.
 *
 * Every step is one idea, said big, with one moving picture: the number counts up, the week's line draws itself, a
 * medal spins in with a burst, the reply types itself out. All of it rests still under reduced motion.
 */
import type { OutboundMessage, User } from '@orbit/core';
import {
  ELO_LEVELS,
  type EloDay,
  type EloItem,
  eloItemLabel,
  MEDAL_BY_ID,
  type MedalProgress,
  type PersonalElo,
} from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, ArrowUpRight, Flame, Minus } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';
import { composeDraft } from '../engine/drafts';
import { type Dropped, type DropReason, dropPerson, undoDrop } from '../engine/dropPerson';
import type { MorningComing, MorningReply } from '../engine/morningExtras';
import { LEVEL_ART } from '../pages/profile/art';
import { MedalBadge, medalTitle } from '../pages/profile/medals';
import { Avatar, Button, ChannelMark, cx, useToast } from '../ui';
import { RowMenu } from '../ui/RowMenu';
import { runApproval } from './approve';
import { bubbleClass } from './Conversation';
import { DraftEditor } from './DraftEditor';
import { ELO_SHADES, EloChart, signed } from './EloChart';
import type { EloIntroStep } from './eloIntro';
import { PersonNameLink } from './MergePair';
import { StringRanks } from './StringRanks';
import { ThreadContext } from './ThreadContext';

const reduced = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A number that counts from `from` to `to` once, easing out. */
function useCountUp(from: number, to: number, ms = 1100): number {
  const [v, setV] = useState(reduced() ? to : from);
  useEffect(() => {
    if (reduced() || from === to) {
      setV(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const eased = 1 - (1 - k) ** 3;
      setV(Math.round(from + (to - from) * eased));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [from, to, ms]);
  return v;
}

/** A number that counts from whatever it shows to each new `to`. */
function useCountTo(to: number, ms: number): number {
  const [v, setV] = useState(to);
  const shown = useRef(to);
  useEffect(() => {
    const from = shown.current;
    const put = (x: number) => {
      shown.current = x;
      setV(x);
    };
    if (reduced() || from === to) {
      put(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.max(0, Math.min(1, (t - t0) / ms));
      put(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

/** What earned points on a day, biggest first (a quiet day's loss is not a piece of the gain). */
const gainsOf = (items: EloItem[]) => items.filter((it) => it.points > 0);

/** The level bar, split: what was there before yesterday in the dark green, then a shade for each thing that earned. */
function LevelBar({ elo }: { elo: PersonalElo }) {
  const next = elo.level.next;
  const floor = elo.level.floor;
  const top = next?.at ?? elo.elo;
  const range = Math.max(1, top - floor);
  const gains = gainsOf(elo.yesterday.items);
  const total = gains.reduce((a, g) => a + g.points, 0);
  const base = Math.max(floor, Math.min(elo.elo, elo.elo - total));
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / range) * 100))}%`;
  // each piece of yesterday's gain, cut where it starts below this level's floor
  let cursor = elo.elo - total;
  const pieces = gains.map((g, k) => {
    const from = Math.max(floor, cursor);
    cursor += g.points;
    return {
      key: g.kind,
      width: Math.max(0, Math.min(cursor, top) - from),
      color: ELO_SHADES[Math.min(k, 3)]!,
    };
  });
  return (
    <div data-testid="morning-elo-next">
      <div className="flex items-baseline text-[13px] mb-2">
        <span className="font-medium" data-testid="morning-elo-level">
          {elo.level.name}
        </span>
        {next && (
          <span className="ml-auto text-ink-3 tabular">
            {Math.max(0, next.at - elo.elo)} to <span className="text-ink font-medium">{next.name}</span>
          </span>
        )}
      </div>
      <div className="flex gap-[3px] h-3" aria-hidden>
        <span className="h-full rounded-l-full bg-accent mb-fill" style={{ width: pct(base - floor) }} />
        {pieces
          .filter((p) => p.width > 0)
          .map((p) => (
            <span
              key={p.key}
              className="h-full rounded-[2px] mb-fill"
              style={{ width: `max(5px, ${pct(p.width)})`, background: p.color }}
            />
          ))}
        <span className="h-full flex-1 rounded-r-full bg-canvas-2" />
      </div>
      {gains.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]" data-testid="morning-elo-items">
          {gains.map((g, k) => (
            <li key={g.kind} className="inline-flex items-center gap-2 whitespace-nowrap">
              <span
                className="w-[7px] h-[7px] rounded-full"
                style={{ background: ELO_SHADES[Math.min(k, 3)] }}
              />
              <span className="text-ink-2">{eloItemLabel(g)}</span>
              <span className="font-medium tabular">{signed(g.points)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EloSlide({ elo }: { elo: PersonalElo }) {
  const d = elo.yesterday.delta;
  const shown = useCountUp(elo.elo - d, elo.elo);
  return (
    <div className="flex-1 flex flex-col" data-testid="morning-elo" data-elo={elo.elo} data-delta={d}>
      <div className="flex items-baseline gap-2.5 mt-2">
        <span
          className="text-[60px] leading-none tracking-[-0.045em] tabular font-normal"
          data-testid="morning-elo-number"
        >
          <span aria-hidden>{shown}</span>
          <span className="sr-only">{elo.elo}</span>
        </span>
        <span className="text-[19px] font-medium text-ink-3 tracking-[-0.01em]">ELO</span>
        <span
          className={cx(
            'ml-auto text-[15px] font-medium tabular mb-pop',
            d > 0 ? 'text-good' : d < 0 ? 'text-bad' : 'text-ink-3',
          )}
          style={{ animationDelay: '0.9s' }}
          data-testid="morning-elo-delta"
        >
          {d === 0 ? 'Even' : signed(d)} yesterday
        </span>
      </div>
      <div className="mt-6">
        <EloChart
          days={elo.days.slice(-14)}
          over="the last two weeks"
          className="h-[190px] md:h-[220px]"
          testId="morning-elo-line"
        />
      </div>
      <div className="mt-auto pt-6">
        <LevelBar elo={elo} />
      </div>
    </div>
  );
}

const RANK_ART = ELO_LEVELS.map((l) => LEVEL_ART[l.name]!);

/**
 * The student's first look at their ELO (eloIntro.ts): one slide a rank, in place of the usual one. It stays on the
 * page from step to step, so the string of one rank winds into the next. The words rest on the same line above the
 * buttons on every slide, however long they are.
 */
export function EloIntroSlide({ step }: { step: EloIntroStep }) {
  const shown = useCountTo(step.value, 1500);
  return (
    <div
      className="flex-1 flex flex-col min-h-[440px] md:min-h-[min(540px,calc(100dvh-200px))]"
      data-testid="morning-elo-intro"
      data-rank={ELO_LEVELS[step.rank]!.name}
    >
      <div className="flex items-baseline gap-2.5 mt-2">
        <span
          className="text-[60px] leading-none tracking-[-0.045em] tabular font-normal"
          data-testid="elo-intro-number"
        >
          <span aria-hidden>{shown}</span>
          <span className="sr-only">{step.value}</span>
        </span>
        <span className="text-[19px] font-medium text-ink-3 tracking-[-0.01em]">
          {ELO_LEVELS[step.rank]!.name}
        </span>
      </div>
      <StringRanks art={RANK_ART} rank={step.rank} className="relative flex-1 min-h-[240px] mt-2" />
      <div className="min-h-[136px] md:min-h-[104px] flex flex-col justify-end" aria-live="polite">
        <div key={step.rank} className="fade-up">
          <h2 className="text-[28px] font-normal tracking-[-0.03em] leading-[1.12] text-balance">
            {step.title}
          </h2>
          <p className="text-[16px] text-ink-2 mt-2 text-pretty">{step.text}</p>
        </div>
      </div>
    </div>
  );
}

/** Dots that fly out from behind a new medal, once. */
function Burst({ delay }: { delay: number }) {
  const dots = Array.from({ length: 10 }, (_, k) => k);
  const colors = ['#c4a04a', '#0f3d2e', '#e8a03c', '#9aa0a8', '#b48a5a'];
  return (
    <span className="absolute inset-0 pointer-events-none" aria-hidden>
      {dots.map((k) => (
        <span
          key={k}
          className="mb-burst absolute left-1/2 top-1/2 -ml-[3px] -mt-[3px] w-[6px] h-[6px] rounded-full"
          style={
            {
              background: colors[k % colors.length],
              '--a': `${k * 36}deg`,
              '--d': `${44 + (k % 3) * 8}px`,
              animationDelay: `${delay + 0.25}s`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

export function MedalsSlide({ medals }: { medals: MedalProgress[] }) {
  return (
    <div data-testid="morning-medals">
      <h2 className="text-[26px] font-normal tracking-[-0.02em] leading-tight mt-2">
        {medals.length === 1 ? 'New medal' : `${medals.length} new medals`}
      </h2>
      <ul className="mt-6 grid grid-cols-2 gap-x-3 gap-y-6 justify-items-center">
        {medals.map((m, k) => {
          const def = MEDAL_BY_ID.get(m.id);
          return (
            <li key={m.id} className="flex flex-col items-center text-center" data-testid="morning-medal">
              <span className="relative">
                <Burst delay={k * 0.18} />
                <span className="mb-medal inline-block" style={{ animationDelay: `${k * 0.18}s` }}>
                  <MedalBadge medal={m} size={76} />
                </span>
              </span>
              <span className="mt-3 text-[14px] font-medium">{medalTitle(m)}</span>
              {def?.how && <span className="text-[12px] text-ink-3 mt-0.5 max-w-[180px]">{def.how}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const ago = (iso: string, now = Date.now()) => {
  const m = Math.max(1, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
};

/** Who was dropped from this step, kept while the page is open: moving between steps keeps the Undo. */
const droppedHere = new Map<string, Dropped>();

/** Someone the student wants nothing more from: one line in place of their card, with the way back. */
function DroppedRow({
  name,
  reason,
  busy,
  onUndo,
}: {
  name: string;
  reason?: DropReason;
  busy: boolean;
  onUndo?: () => void;
}) {
  return (
    <li
      className="fade-up flex items-center gap-3 rounded-[16px] border border-line-2 px-3.5 py-2.5 text-[13px]"
      data-testid="morning-reply"
      data-phase="dropped"
    >
      <span className="min-w-0 flex-1 text-ink-3" role="status">
        <span className="text-ink-2">{name} is off your pipeline and lists.</span>{' '}
        {reason === 'selling' ? 'Marked as selling to you.' : 'Orbit won\u2019t bring them up again.'}
      </span>
      {onUndo && (
        <button
          type="button"
          disabled={busy}
          onClick={onUndo}
          className="shrink-0 rounded-sm font-medium text-ink-2 hover:text-ink disabled:opacity-50 pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="morning-reply-undo"
        >
          Undo
        </button>
      )}
    </li>
  );
}

/** One person who wrote back: what they said, and the answer Orbit wrote, ready to send or change. */
function ReplyRow({
  r,
  user,
  onSent,
  onLeave,
}: {
  r: MorningReply;
  user: User;
  onSent: (name: string) => void;
  onLeave: (to?: string) => void;
}) {
  const toast = useToast();
  const person = useLiveQuery(() => db.people.get(r.personId), [r.personId]);
  const [phase, setPhase] = useState<'drafting' | 'ready' | 'sent' | 'none'>('drafting');
  const [draftId, setDraftId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const draft = useLiveQuery(() => (draftId ? db.outbound.get(draftId) : undefined), [draftId]);
  const asked = useRef(false);
  // nothing is written to someone the student is done with, until an Undo brings them back
  const wanted = !!person && !person.hiddenAt;
  useEffect(() => {
    if (asked.current || !wanted) return;
    asked.current = true;
    void composeDraft(user, r.personId, 'reply', { channel: r.channel })
      .then((o) => {
        if (o.kind === 'draft') {
          setDraftId(o.draft.id);
          setPhase('ready');
        } else setPhase('none');
      })
      .catch(() => setPhase('none'));
  }, [user, r.personId, r.channel, wanted]);
  const first = person?.firstName ?? 'them';
  const approve = async (d: OutboundMessage, body: string, subject?: string) => {
    setBusy(true);
    try {
      const err = await runApproval(user, d, body, subject, toast, person?.firstName);
      if (!err) {
        setPhase('sent');
        onSent(first);
      }
      return err;
    } finally {
      setBusy(false);
    }
  };
  const drop = async (reason: DropReason) => {
    if (busy) return;
    setBusy(true);
    try {
      const o = await dropPerson(user, r.personId, reason);
      if (o.ok) droppedHere.set(r.personId, o.dropped);
      else toast.push({ text: o.message, tone: 'bad' });
    } catch {
      toast.push({ text: 'That did not go through. Try again.', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };
  const undo = async (d: Dropped) => {
    setBusy(true);
    try {
      await undoDrop(user, d);
      droppedHere.delete(r.personId);
    } catch {
      toast.push({ text: 'That did not go through. Try again.', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };
  if (person?.hiddenAt) {
    const d = droppedHere.get(r.personId);
    return <DroppedRow name={first} reason={d?.reason} busy={busy} onUndo={d && (() => void undo(d))} />;
  }
  return (
    <li
      className="mb-pop rounded-[16px] border border-line-2 p-3"
      data-testid="morning-reply"
      data-phase={phase}
    >
      <div className="flex items-center gap-2.5">
        {person ? (
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={32} />
        ) : (
          <span className="w-8 h-8 rounded-full bg-canvas-2" />
        )}
        <span className="min-w-0 flex-1 text-[13.5px] font-medium truncate">
          {person ? (
            <PersonNameLink person={person} onNavigate={() => onLeave()} testId="morning-reply-name" />
          ) : (
            '…'
          )}
        </span>
        <span className="shrink-0 inline-flex items-center gap-1 text-[12px] text-ink-3">
          <ChannelMark channel={r.channel} size={12} /> {ago(r.at)}
        </span>
        {person && phase !== 'sent' && (
          <RowMenu
            className="-ml-1 -mr-1.5"
            label={`Not interested in ${first}?`}
            testId="morning-reply-menu"
            disabled={busy}
            items={[
              {
                label: 'Not interested',
                title: `Take ${first} off your pipeline and lists. You can undo it`,
                testId: 'morning-reply-drop',
                onSelect: () => void drop('not_interested'),
              },
              {
                label: 'A bot or selling to me',
                title: `Take ${first} off your pipeline and lists, and mark them as selling. You can undo it`,
                testId: 'morning-reply-selling',
                onSelect: () => void drop('selling'),
              },
            ]}
          />
        )}
      </div>
      {/* what they said, on the messages before it: a tap opens the conversation, as in the chat and on their page */}
      <div className="mt-2" data-testid="morning-reply-theirs">
        <ThreadContext
          userId={user.id}
          personId={r.personId}
          firstName={first}
          undated
          clamp
          fallback={
            <p className={cx(bubbleClass(false, true), 'w-fit max-w-[86%] text-[13.5px]')}>
              <span className="line-clamp-4">{r.snippet || 'Wrote back to you.'}</span>
            </p>
          }
        />
      </div>
      {phase === 'drafting' && (
        <div className="mt-2 ml-8 flex justify-end" data-testid="morning-reply-typing">
          <span className="rounded-[14px] rounded-tr-[4px] bg-accent-soft px-3 h-8 inline-flex items-center gap-2 text-[12px] text-accent">
            <span className="mb-typing inline-flex gap-1" aria-hidden>
              <span className="w-1.5 h-1.5 rounded-full bg-accent" />
              <span className="w-1.5 h-1.5 rounded-full bg-accent" />
              <span className="w-1.5 h-1.5 rounded-full bg-accent" />
            </span>
            Writing an answer
          </span>
        </div>
      )}
      {phase === 'ready' && draft && (
        <div
          className="mt-2.5 [&_textarea]:max-h-[168px] [&_textarea]:overflow-y-auto"
          data-testid="morning-reply-composer"
        >
          <DraftEditor
            draft={draft}
            compact
            busy={busy}
            personName={first}
            onApprove={(b, subj) => approve(draft, b, subj)}
          />
        </div>
      )}
      {phase === 'none' && (
        <div className="mt-2 flex justify-end">
          <Button size="sm" onClick={() => onLeave(`/people/${r.personId}`)} data-testid="morning-reply-open">
            Answer in the conversation <ArrowUpRight size={13} />
          </Button>
        </div>
      )}
    </li>
  );
}

export function RepliesSlide({
  replies,
  user,
  onSent,
  onLeave,
}: {
  replies: MorningReply[];
  user: User;
  onSent: (name: string) => void;
  onLeave: (to?: string) => void;
}) {
  return (
    <div data-testid="morning-replies">
      <h2 className="text-[26px] font-normal tracking-[-0.02em] leading-tight mt-2">
        {replies.length === 1 ? 'You got a reply' : `${replies.length} replies in`}
      </h2>
      <ul className="mt-4 flex flex-col gap-3">
        {replies.map((r) => (
          <ReplyRow key={r.messageId} r={r} user={user} onSent={onSent} onLeave={onLeave} />
        ))}
      </ul>
    </div>
  );
}

/** "Today 3 PM", "Tomorrow 11:30 AM", "Wed 9 AM"; with `dayOnly`, "Tomorrow", "Thursday" */
export function whenLabel(iso: string, now = new Date(), dayOnly = false): string {
  const t = new Date(iso);
  const time = t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00', '');
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(t) - day(now)) / 86_400_000);
  const name =
    diff === 0
      ? 'Today'
      : diff === 1
        ? 'Tomorrow'
        : t.toLocaleDateString('en-US', { weekday: dayOnly ? 'long' : 'short' });
  return dayOnly ? name : `${name} ${time}`;
}

/** What a coming-up row says, after the face. */
function comingText(c: MorningComing, p: { displayName: string; firstName: string }): string {
  if (c.kind === 'call') return `Call with ${p.displayName}`;
  if (c.kind === 'send') return `Message to ${p.firstName} goes out`;
  return `Follow up with ${p.firstName}`;
}

/**
 * The last step: what is already lined up after today (calls on the calendar, messages set to go out), so the brief
 * ends on what comes next. The sun is up behind it (MorningBrief's Sky), so the words start under the hills.
 */
export function EndSlide({ comingUp, onClose }: { comingUp: MorningComing[]; onClose: () => void }) {
  const people = useLiveQuery(
    () => db.people.bulkGet(comingUp.map((c) => c.personId)),
    [comingUp.map((c) => c.personId).join()],
  );
  const rows = comingUp
    .map((c, k) => ({ c, p: people?.[k] }))
    .filter((r): r is { c: MorningComing; p: NonNullable<typeof r.p> } => !!r.p);
  const finish = (
    <Button
      variant="primary"
      className="w-full h-12 text-[15px]"
      onClick={onClose}
      data-testid="morning-finish"
      data-primary="true"
    >
      Start the day
    </Button>
  );
  if (!rows.length)
    return (
      <div
        className="flex-1 flex flex-col items-center justify-end text-center pt-[260px] pb-2"
        data-testid="morning-done"
      >
        <h2 className="text-[28px] font-normal tracking-[-0.03em]">You're all set</h2>
        <div className="w-full mt-8">{finish}</div>
      </div>
    );
  return (
    <div className="flex-1 flex flex-col justify-end pt-[232px] pb-2" data-testid="morning-done">
      <h2 className="text-[28px] font-normal tracking-[-0.03em]">You're all set</h2>
      <div className="mt-6" data-testid="morning-coming">
        <div className="text-[12.5px] text-ink-3 mb-1">Coming up</div>
        <ul>
          {rows.map(({ c, p }, k) => (
            <li
              key={c.personId}
              className="mb-pop flex items-center gap-3.5 py-4 border-t border-line-2"
              style={{ animationDelay: `${0.15 + k * 0.08}s` }}
            >
              <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={42} />
              <span className="min-w-0 flex-1 text-[15px] truncate">{comingText(c, p)}</span>
              <span className="shrink-0 text-[13.5px] text-ink-3 tabular">
                {whenLabel(c.at, new Date(), c.kind === 'follow_up')}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="pt-6 border-t border-line-2">{finish}</div>
    </div>
  );
}
