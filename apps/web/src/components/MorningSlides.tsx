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
  ELO_RULES,
  type EloDay,
  eloItemLabel,
  MEDAL_BY_ID,
  type MedalProgress,
  type PersonalElo,
} from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Flame, Minus } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';
import { composeDraft } from '../engine/drafts';
import type { MorningReply } from '../engine/morningExtras';
import { MedalBadge, medalTitle } from '../pages/profile/medals';
import { Avatar, Button, ChannelMark, cx, useToast } from '../ui';
import { runApproval } from './approve';
import { DraftEditor } from './DraftEditor';
import { PersonNameLink } from './MergePair';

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

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

function eloLine(e: PersonalElo): string {
  const d = e.yesterday.delta;
  if (d > 0 && e.streak >= 3) return `Up ${d} yesterday, ${e.streak} days in a row. You're on a roll.`;
  if (d >= 20) return `Up ${d} yesterday. A big day.`;
  if (d > 0) return `Up ${d} yesterday. Keep it going today.`;
  if (d < 0) return `Down ${-d} after a quiet stretch. One message today turns it around.`;
  return 'Held steady yesterday. One message today gets it moving.';
}

/** The last two weeks as a line that draws itself, today's point pulsing at its end. */
function EloLine({ days }: { days: EloDay[] }) {
  const pts = days.slice(-14);
  const vals = pts.map((d) => d.elo);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = Math.max(8, hi - lo);
  const x = (i: number) => (pts.length === 1 ? 100 : (i / (pts.length - 1)) * 100);
  const y = (v: number) => 88 - ((v - lo) / span) * 72;
  const line = pts.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(d.elo).toFixed(2)}`).join(' ');
  const area = `${line} L100,100 L0,100 Z`;
  const last = pts[pts.length - 1]!;
  const up = last.elo >= (pts[0]?.elo ?? last.elo);
  const tone = up ? 'var(--color-good)' : 'var(--color-bad)';
  return (
    <div className="relative h-[84px] mt-4" data-testid="morning-elo-line" aria-hidden>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
        <defs>
          <linearGradient id="mb-elo-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={tone} stopOpacity="0.16" />
            <stop offset="1" stopColor={tone} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#mb-elo-fill)" className="mb-fade" />
        <path
          d={line}
          fill="none"
          stroke={tone}
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          pathLength={1}
          className="mb-draw"
        />
      </svg>
      {/* the dot is drawn in HTML so it stays round however wide the line is */}
      <svg
        className="absolute -translate-x-1/2 -translate-y-1/2 overflow-visible"
        style={{ left: `${x(pts.length - 1)}%`, top: `${y(last.elo)}%` }}
        width={8}
        height={8}
      >
        <circle cx={4} cy={4} r={4} fill={tone} className="mb-pulse" />
        <circle cx={4} cy={4} r={4} fill={tone} />
      </svg>
      <div className="absolute left-0 -bottom-4 text-[11px] text-ink-3">2 weeks ago</div>
      <div className="absolute right-0 -bottom-4 text-[11px] text-ink-3">Today</div>
    </div>
  );
}

export function EloSlide({ elo }: { elo: PersonalElo }) {
  const d = elo.yesterday.delta;
  const startOfToday = elo.yesterday.elo;
  const shown = useCountUp(startOfToday - d, elo.elo);
  const next = elo.level.next;
  const toNext = next
    ? Math.max(0, Math.min(1, (elo.elo - elo.level.floor) / (next.at - elo.level.floor)))
    : 1;
  const Arrow = d > 0 ? ArrowUp : d < 0 ? ArrowDown : Minus;
  const items = elo.yesterday.items;
  return (
    <div data-testid="morning-elo" data-elo={elo.elo} data-delta={d}>
      <div className="flex items-center gap-2 mt-2">
        <span className="text-[12.5px] text-ink-3">Your ELO</span>
        <span
          className="rounded-full bg-accent-soft text-accent px-2 h-5 inline-flex items-center text-[11.5px] font-medium"
          data-testid="morning-elo-level"
        >
          {elo.level.name}
        </span>
        {elo.streak >= 2 && (
          <span
            className="ml-auto inline-flex items-center gap-1 text-[12px] text-warn"
            data-testid="morning-elo-streak"
          >
            <Flame size={13} aria-hidden /> {elo.streak} days
          </span>
        )}
      </div>
      <div className="flex items-end gap-3 mt-1">
        <span
          className="text-[56px] leading-none tracking-[-0.04em] tabular font-normal"
          data-testid="morning-elo-number"
        >
          <span aria-hidden>{shown}</span>
          <span className="sr-only">ELO {elo.elo}</span>
        </span>
        <span
          className={cx(
            'mb-2 inline-flex items-center gap-1 rounded-full h-7 px-2.5 text-[13px] font-medium tabular mb-pop',
            d > 0 ? 'bg-good-soft text-good' : d < 0 ? 'bg-bad-soft text-bad' : 'bg-canvas-2 text-ink-2',
          )}
          style={{ animationDelay: '0.9s' }}
          data-testid="morning-elo-delta"
        >
          <Arrow size={14} className={d > 0 ? 'mb-nod-up' : d < 0 ? 'mb-nod-down' : undefined} aria-hidden />
          {d === 0 ? 'Even' : signed(d)}
          <span className="font-normal opacity-75">yesterday</span>
        </span>
      </div>
      <p className="text-[14px] text-ink-2 mt-2" data-testid="morning-elo-line-text">
        {eloLine(elo)}
      </p>
      <EloLine days={elo.days} />
      <div className="mt-8">
        {items.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" data-testid="morning-elo-items">
            {items.map((it, k) => (
              <li
                key={it.kind}
                className={cx(
                  'mb-pop inline-flex items-center gap-1.5 rounded-full h-7 px-3 text-[12.5px]',
                  it.points >= 0 ? 'bg-canvas-2 text-ink-2' : 'bg-bad-soft text-bad',
                )}
                style={{ animationDelay: `${1 + k * 0.08}s` }}
              >
                {eloItemLabel(it)}
                <span className={cx('tabular font-medium', it.points >= 0 ? 'text-good' : 'text-bad')}>
                  {signed(it.points)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {next && (
          <div className="mt-4" data-testid="morning-elo-next">
            <div className="flex justify-between text-[12px] text-ink-3">
              <span>{elo.level.name}</span>
              <span className="tabular">
                {next.at - elo.elo} to {next.name}
              </span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-canvas-2 overflow-hidden">
              <div className="h-full rounded-full bg-accent mb-fill" style={{ width: `${toNext * 100}%` }} />
            </div>
          </div>
        )}
        <details className="mt-3 text-[12px] text-ink-3">
          <summary className="cursor-pointer select-none hover:text-ink-2">How ELO moves</summary>
          <p className="mt-1.5 leading-relaxed">
            Effort earns points: first messages (+{ELO_RULES.first_message.points}), follow-ups (+
            {ELO_RULES.follow_up.points}), connection requests (+{ELO_RULES.connect.points}), replies you send
            (+
            {ELO_RULES.answered.points}). What it leads to earns more: a reply (+
            {ELO_RULES.reply_earned.points}), a chat booked (+{ELO_RULES.chat_booked.points}) or had (+
            {ELO_RULES.chat_done.points}), an intro made (+
            {ELO_RULES.intro_made.points}). Days in a row add a bonus, and a few quiet days take a little off.
            Each kind counts a few times a day, so quality beats volume.
          </p>
        </details>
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
      <div className="text-[12.5px] text-ink-3 mt-2">New since yesterday</div>
      <h2 className="text-[26px] font-normal tracking-[-0.02em] leading-tight mt-0.5">
        {medals.length === 1 ? 'You earned a medal' : `You earned ${medals.length} medals`}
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
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void composeDraft(user, r.personId, 'reply', { channel: r.channel })
      .then((o) => {
        if (o.kind === 'draft') {
          setDraftId(o.draft.id);
          setPhase('ready');
        } else setPhase('none');
      })
      .catch(() => setPhase('none'));
  }, [user, r.personId, r.channel]);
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
      </div>
      {/* what they said, as a chat bubble on their side */}
      <p
        className="mt-2 mr-8 rounded-[14px] rounded-tl-[4px] bg-canvas-2 px-3 py-2 text-[13px] leading-snug text-ink-2 line-clamp-4"
        data-testid="morning-reply-theirs"
      >
        {r.snippet || 'Wrote back to you.'}
      </p>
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
      {phase === 'sent' && (
        <p className="mt-2 ml-8 flex justify-end" data-testid="morning-reply-sent">
          <span className="mb-pop rounded-[14px] rounded-tr-[4px] bg-accent text-[#fdfcfc] px-3 h-8 inline-flex items-center gap-1.5 text-[12.5px]">
            <Check size={13} aria-hidden /> Answered. Off your plate.
          </span>
        </p>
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
      <div className="text-[12.5px] text-ink-3 mt-2">Waiting on you</div>
      <h2 className="text-[26px] font-normal tracking-[-0.02em] leading-tight mt-0.5">
        {replies.length === 1 ? '1 person wrote back' : `${replies.length} people wrote back`}
      </h2>
      <p className="text-[14px] text-ink-2 mt-1">
        Orbit wrote the answers. Send them now and they're off your plate.
      </p>
      <ul className="mt-4 flex flex-col gap-3">
        {replies.map((r) => (
          <ReplyRow key={r.messageId} r={r} user={user} onSent={onSent} onLeave={onLeave} />
        ))}
      </ul>
    </div>
  );
}

/** The last step: the check in the middle, two planets going round it, and what got done. */
export function EndSlide({
  lines,
  elo,
  waitingInDrafts,
  onDrafts,
  onClose,
}: {
  lines: string[];
  elo?: PersonalElo;
  waitingInDrafts: number;
  onDrafts: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-col items-center text-center py-4" data-testid="morning-done">
      <div className="relative w-[132px] h-[132px]" aria-hidden>
        <span className="absolute inset-0 rounded-full border border-dashed border-line" />
        <span className="absolute inset-[22px] rounded-full border border-line-2" />
        <span className="mb-orbit absolute inset-0">
          <span className="absolute -top-[5px] left-1/2 -ml-[5px] w-[10px] h-[10px] rounded-full bg-[#e8a03c]" />
        </span>
        <span className="mb-orbit-slow absolute inset-[22px]">
          <span className="absolute top-1/2 -right-[4px] -mt-[4px] w-[8px] h-[8px] rounded-full bg-accent" />
        </span>
        <span
          className="check-pop absolute inset-[42px] rounded-full bg-accent-soft text-accent inline-flex items-center justify-center"
          data-testid="morning-done-check"
        >
          <svg viewBox="0 0 24 24" width={22} height={22} fill="none" aria-hidden>
            <path
              className="check-draw"
              d="M5 12.5l4.5 4.5L19 7.5"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
            />
          </svg>
        </span>
      </div>
      <h2 className="text-[24px] font-normal tracking-[-0.02em] mt-4">That's your morning</h2>
      <p className="text-[14px] text-ink-2 mt-1">
        {elo && elo.streak >= 2
          ? `${elo.streak} days in a row. Do one thing today to make it ${elo.streak + 1}.`
          : 'Do one thing today and tomorrow starts higher.'}
      </p>
      {lines.length > 0 && (
        <ul className="mt-4 flex flex-wrap justify-center gap-1.5" data-testid="morning-summary">
          {lines.map((l, k) => (
            <li
              key={l}
              className="mb-pop rounded-full bg-canvas-2 px-3 h-7 inline-flex items-center text-[12.5px] text-ink-2"
              style={{ animationDelay: `${0.4 + k * 0.08}s` }}
            >
              {l}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-6 flex gap-2">
        {waitingInDrafts > 0 && (
          <Button
            onClick={onDrafts}
            data-testid="morning-drafts"
            title="Opens Drafts and puts this brief away"
          >
            Open Drafts <ArrowUpRight size={14} />
          </Button>
        )}
        <Button variant="primary" onClick={onClose} data-testid="morning-finish" data-primary="true">
          Start the day
        </Button>
      </div>
    </div>
  );
}
