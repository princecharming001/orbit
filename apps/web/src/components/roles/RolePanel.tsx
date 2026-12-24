/**
 * One role, open beside the list (or as a full-height sheet on a phone), with only what a student needs to decide and
 * act, in the order they do it:
 *
 *   1. the header: the title, the company, where it is and what it pays (as the card says them), and Apply (on a
 *      phone Apply is a bar at the foot instead)
 *   2. Your way in: the people, each with one action that writes the message right here. With no way in, Orbit looks
 *      on LinkedIn by itself as the pane opens and lists who it found (useRolePeople); Search again is the one button
 *   3. Why this score: the ring and one line of fact ("Matches 4 of 6 listed requirements"), then the posting's own
 *      lists in its own words (plan 48): what it asks for and what is nice to have, a quiet check on each line the
 *      student's profile shows; a posting with no lists shows its first paragraph. The parts of the score are slim
 *      bars behind See the breakdown
 *   4. What you'd do: the posting's own lines on the work, the first four and Show all
 *   5. Dealbreakers, only when one applies to this student
 *   6. After applying: the status and a one-line note, once they said they applied
 *
 * Writing to someone never makes the company a target or starts a warm-up by itself: Add to targets is its own
 * button, with Undo.
 */
import {
  type DismissReason,
  type MatchStatus,
  normalizeCompany,
  type PostingLine,
  postingReason,
  type RoleMatch,
  type User,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bookmark, BookmarkCheck, Check, ChevronDown, ExternalLink, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePeople } from '../../db/rows';
import { db } from '../../db/schema';
import {
  type AppliedNote,
  appliedKey,
  appliedWords,
  applyWhere,
  BAND_WORDS,
  DISMISS_REASONS,
  dealbreakersOf,
  ESTIMATED_WORDS,
  partWords,
  type RoleIntro,
  type RolePath,
  saveAppliedNote,
  tieWords,
  timeSignal,
} from '../../engine/roles';
import {
  addRoleTarget,
  askIntroForRole,
  askReferral,
  findReason,
  findStep,
  introsAt,
  type RoleFind,
  type WayInResult,
  warmUpFind,
  writeFirst,
  writeToFind,
} from '../../engine/rolesWayIn';
import { removeTargetCompany } from '../../engine/settings';
import { useLinkedInFile } from '../../state/linkedinFile';
import { Avatar, Button, cx, Skeleton, useToast } from '../../ui';
import { LinkedInName } from '../../ui/LinkedInName';
import { RowMenu } from '../../ui/RowMenu';
import { CompanyLogo } from '../CompanyLogo';
import { MessagePane } from '../DraftMessage';
import { useStartWarmUp } from '../StartWarmUp';
import { FitRing, factsOf, REFER_LEVEL } from './RoleCards';
import { companyHref } from './RolesTable';
import { useRolePeople } from './useRolePeople';

const PINNED =
  'sticky top-0 z-10 pt-7 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-5 after:bg-gradient-to-b after:from-canvas after:to-transparent';
const firstName = (name: string) => name.split(' ')[0] ?? name;

export function RolePanel({
  match,
  user,
  path,
  paths,
  intros: given,
  sources,
  sheet,
  onSave,
  onStatus,
  onDismiss,
}: {
  match: RoleMatch;
  user: User;
  path: RolePath;
  paths?: Map<string, RolePath>;
  /** the intros at this company when the page has read them; read here otherwise */
  intros?: RoleIntro[];
  /** what the profile was read from: the gaps say "resume" or "profile" */
  sources?: ('resume' | 'linkedin')[];
  /** a phone's full-height sheet: the header scrolls with the rest, and Apply is a bar at the foot */
  sheet?: boolean;
  onSave: () => void;
  onStatus: (s: MatchStatus) => void;
  onDismiss: (reason: DismissReason) => void;
}) {
  const j = match.job;
  const [intros, setIntros] = useState<RoleIntro[] | undefined>(given);
  useEffect(() => {
    if (given) {
      setIntros(given);
      return;
    }
    let live = true;
    setIntros(undefined);
    void introsAt(user.id, j.companyName).then((r) => live && setIntros(r));
    return () => {
      live = false;
    };
  }, [user.id, j.companyName, given]);
  const saved = match.status !== 'new' && match.status !== 'dismissed';
  const acted = match.status === 'applied' || match.status === 'interviewing';
  const closed = !!j.closedAt || match.state === 'gone';
  // the posting's own lines on the work; a role read before plan 48 has the read's own two or three
  const work = match.posting?.work.length ? match.posting.work : (match.answers?.dayToDay ?? []);
  const [allWork, setAllWork] = useState(false);
  // where it is and what it pays, as the card says them, and when it was posted
  const facts = factsOf(match);
  const when = closed ? undefined : timeSignal(j);
  const factsLine = facts.length ? [...facts, ...(when ? [when.text] : [])].join(' · ') : '';
  const breakers = dealbreakersOf(match);
  const pad = sheet ? 'px-5' : 'px-8';
  const step = <ApplyStep match={match} closed={closed} wide={sheet} onStatus={onStatus} />;
  return (
    <div
      className={cx('role-in text-[14px] leading-[21px]', sheet && 'flex min-h-full flex-col')}
      data-testid="role-panel"
    >
      {/* beside the list the header is pinned while the rest scrolls: what passes under it fades, never cut by a line */}
      <header className={cx(pad, 'bg-canvas pb-5', sheet ? 'pt-5' : PINNED)}>
        <div className="flex items-start gap-3.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center">
            <CompanyLogo
              name={j.companyName}
              domain={j.companyDomain}
              size={40}
              decorative
              className="!rounded-[10px]"
            />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              className="text-[18px] font-semibold leading-[24px] tracking-[-0.015em]"
              data-testid="role-panel-title"
            >
              {j.title}
            </h2>
            <Link
              to={companyHref(j.companyName, paths)}
              className="mt-0.5 inline-block text-[14px] text-ink-2 hover:text-ink hover:underline"
              data-testid="role-panel-company"
            >
              {j.companyName}
            </Link>
            {factsLine && (
              <p className="mt-0.5 text-[13px] leading-[18px] text-ink-3" data-testid="role-panel-facts">
                {factsLine}
              </p>
            )}
          </div>
          <div className="-mr-2 -mt-1 flex shrink-0 items-center">
            <button
              type="button"
              onClick={onSave}
              aria-pressed={saved}
              aria-label={saved ? 'Saved' : 'Save'}
              title={saved ? 'Saved' : 'Save'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
              data-testid="role-panel-save"
            >
              {saved ? <BookmarkCheck size={17} className="text-ink" /> : <Bookmark size={17} />}
            </button>
            <RowMenu
              label="More for this role"
              items={[
                ...(match.status === 'applied'
                  ? [
                      {
                        label: 'Now interviewing',
                        onSelect: () => onStatus('interviewing'),
                        testId: 'role-status-interviewing',
                      },
                    ]
                  : []),
                ...(acted
                  ? [
                      {
                        label: 'Not applied after all',
                        onSelect: () => onStatus('saved'),
                        testId: 'role-status-saved',
                      },
                    ]
                  : []),
                ...DISMISS_REASONS.map((r) => ({
                  label: r.label,
                  onSelect: () => onDismiss(r.value),
                  testId: `role-dismiss-${r.value}`,
                })),
                ...(j.url
                  ? [
                      {
                        label: 'Open posting',
                        icon: <ExternalLink size={13} className="text-ink-3" aria-hidden />,
                        onSelect: () => window.open(j.url, '_blank', 'noopener,noreferrer'),
                      },
                    ]
                  : []),
              ]}
              testId="role-panel-dismiss"
            />
          </div>
        </div>
        {!sheet && <div className="mt-5">{step}</div>}
      </header>

      <div className={cx(pad, 'space-y-9 pb-10 pt-3', sheet && 'flex-1')}>
        <Section title="Your way in" testId="role-panel-way-in">
          <WayIn match={match} user={user} path={path} intros={intros} />
        </Section>

        <Section title="Why this score" testId="role-panel-fit">
          <WhyScore match={match} sources={sources} />
        </Section>

        {work.length > 0 && (
          <Section title="What you'd do" testId="role-panel-work">
            <ul className="space-y-2 text-ink-2">
              {(allWork ? work : work.slice(0, WORK_SHOWN)).map((w) => (
                <li key={w} className="flex gap-3">
                  <span className="mt-[10px] h-[4px] w-[4px] shrink-0 rounded-full bg-line" aria-hidden />
                  {w}
                </li>
              ))}
            </ul>
            {work.length > WORK_SHOWN && (
              <button
                type="button"
                onClick={() => setAllWork((v) => !v)}
                aria-expanded={allWork}
                className="-ml-1.5 mt-2 inline-flex h-7 items-center rounded-[6px] px-1.5 text-[13px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
                data-testid="role-panel-work-more"
              >
                {allWork ? 'Show fewer' : 'Show all'}
              </button>
            )}
          </Section>
        )}

        {breakers.length > 0 && (
          <Section title="Dealbreakers" testId="role-panel-dealbreakers">
            <ul className="space-y-2">
              {breakers.map((c) => (
                <li
                  key={c.kind}
                  className="flex items-start gap-3"
                  data-testid="role-panel-dealbreaker"
                  data-kind={c.kind}
                >
                  <TriangleAlert size={15} className="mt-[3px] shrink-0 text-warn" aria-hidden />
                  {c.label}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {acted && (
          <Section title="After applying" testId="role-panel-after">
            <AfterApplying match={match} user={user} onStatus={onStatus} />
          </Section>
        )}
      </div>

      {sheet && (
        <div className="sticky bottom-0 z-10 border-t border-line-2 bg-canvas px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {step}
        </div>
      )}
    </div>
  );
}

/** The open role before there is one to show: the pane's own shape, so nothing jumps when it arrives. */
export function RolePanelSkeleton() {
  return (
    <div className="loading-in" data-testid="role-panel-skeleton" aria-hidden>
      <div className="px-8 pb-5 pt-7">
        <div className="flex items-start gap-3.5">
          <Skeleton className="h-10 w-10 !rounded-[10px]" />
          <span className="flex-1 space-y-2 py-0.5">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-3 w-24" />
          </span>
        </div>
        <Skeleton className="mt-5 h-9 w-24" />
      </div>
      <div className="space-y-9 px-8 pt-3">
        {[3, 3, 2].map((rows, s) => (
          <div key={s}>
            <Skeleton className="mb-4 h-3.5 w-28" />
            <div className="space-y-3">
              {Array.from({ length: rows }, (_, i) => (
                <Skeleton key={i} className="h-3" style={{ width: `${70 - i * 14}%` }} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    // scrolled to (a field focused, a link to it), a section stops clear of the pinned header or the sheet's Apply bar
    <section aria-label={title} className="scroll-mb-32 scroll-mt-40" data-testid={testId}>
      <h3 className="mb-3 text-[12px] font-medium uppercase tracking-[0.06em] text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Apply, in the header (or the sheet's foot): the button with where it goes; once pressed, "Did you apply?" in the
 * same place; once they did, a quiet line saying so, with the posting one click away. `wide` (the sheet's bar) gives
 * Apply the full width.
 */
function ApplyStep({
  match,
  closed,
  wide,
  onStatus,
}: {
  match: RoleMatch;
  closed: boolean;
  wide?: boolean;
  onStatus: (s: MatchStatus) => void;
}) {
  const j = match.job;
  const apply = applyWhere(j);
  const acted = match.status === 'applied' || match.status === 'interviewing';
  const [asking, setAsking] = useState(false);
  if (acted)
    return (
      <p
        className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-ink-2"
        data-testid="role-applied-head"
      >
        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
          <Check size={15} strokeWidth={2.5} className="text-accent" aria-hidden />
          {match.status === 'interviewing' ? 'Interviewing' : 'Applied'}
        </span>
        {apply.href && (
          <a
            href={apply.href}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-[13px] text-ink-3 hover:text-ink hover:underline"
          >
            Open posting <ExternalLink size={12} aria-hidden />
          </a>
        )}
      </p>
    );
  if (closed)
    return (
      <p className="flex min-h-9 items-center text-ink-2" data-testid="role-panel-closed">
        No longer listed. The company took the posting down.
      </p>
    );
  if (asking)
    return (
      <div className="flex min-h-9 flex-wrap items-center gap-2" data-testid="role-applied-ask">
        <span className="mr-auto font-medium">Did you apply?</span>
        <Button
          size="md"
          variant="dark"
          onClick={() => {
            setAsking(false);
            onStatus('applied');
          }}
          data-testid="role-applied-yes"
        >
          Yes, I applied
        </Button>
        <Button size="md" variant="ghost" onClick={() => setAsking(false)}>
          Not yet
        </Button>
      </div>
    );
  if (!apply.href) return null;
  return (
    <div className={cx('flex min-h-9 gap-x-3 gap-y-1.5', wide ? 'flex-col' : 'flex-wrap items-center')}>
      <a
        href={apply.href}
        target="_blank"
        rel="noreferrer noopener"
        onClick={() => setAsking(true)}
        className={cx(
          'inline-flex items-center justify-center gap-1.5 rounded-[8px] bg-ink px-5 font-medium text-white hover:bg-[#262626]',
          wide ? 'h-11 text-[15px]' : 'h-9 text-[14px]',
        )}
        data-testid="role-panel-open-posting"
      >
        Apply <ExternalLink size={13} aria-hidden />
      </a>
    </div>
  );
}

/** After applying: when (or that they are interviewing) and a one-line note, kept in this browser. */
function AfterApplying({
  match,
  user,
  onStatus,
}: {
  match: RoleMatch;
  user: User;
  onStatus: (s: MatchStatus) => void;
}) {
  const kept = useLiveQuery(
    async () => ((await db.kv.get(appliedKey(user.id, match.id)))?.value ?? null) as AppliedNote | null,
    [user.id, match.id],
  );
  const [note, setNote] = useState<string>();
  const shown = note ?? kept?.note ?? '';
  const keep = () => {
    if (note !== undefined && note.trim() !== (kept?.note ?? ''))
      void saveAppliedNote(user.id, match.id, note);
  };
  return (
    <div data-testid="role-applied">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium" data-testid="role-applied-when">
          {appliedWords(match.status, kept ?? undefined)}
        </span>
        {match.status === 'applied' && (
          <button
            type="button"
            onClick={() => onStatus('interviewing')}
            className="text-[13px] text-ink-3 underline-offset-2 hover:text-ink hover:underline"
            data-testid="role-applied-interviewing"
          >
            Now interviewing
          </button>
        )}
      </div>
      <input
        value={shown}
        onChange={(e) => setNote(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        maxLength={200}
        placeholder="Add a note, like who you spoke to"
        aria-label="A note on this application"
        className="mt-2 h-9 w-full border-0 border-b border-line-2 bg-transparent px-0 text-[14px] placeholder:text-ink-3 focus:border-ink-3 focus:outline-none"
        data-testid="role-applied-note"
      />
    </div>
  );
}

/** Lines of the work shown before Show all. */
const WORK_SHOWN = 4;

/** One list of the posting's own lines, each with a quiet check when the student's profile shows it. */
function PostingList({ title, lines, testId }: { title: string; lines: PostingLine[]; testId: string }) {
  return (
    <div className="mt-5" data-testid={testId}>
      <h4 className="mb-2 text-[13px] font-medium">{title}</h4>
      <ul className="space-y-2">
        {lines.map((l) => (
          <li
            key={l.text}
            className="flex items-start gap-2.5"
            data-testid="role-panel-line"
            data-met={l.met ? 'met' : undefined}
          >
            <span className="flex h-[21px] w-[14px] shrink-0 items-center justify-center" aria-hidden>
              {l.met ? (
                <Check size={14} strokeWidth={2.5} className="text-accent" />
              ) : (
                <span className="h-[4px] w-[4px] rounded-full bg-line" />
              )}
            </span>
            <span className={cx('min-w-0', l.met ? 'text-ink' : 'text-ink-2')}>
              {l.met && <span className="sr-only">Your profile shows this: </span>}
              {l.text}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Why the score is what it is (plan 48): the ring with its band and one line of fact, then the posting's own lists in
 * its own words, each line checked when the student's profile shows it (matched in code, no model). A posting with no
 * lists shows its first paragraph, the rest a click away. The parts of the score are slim bars, closed until asked for.
 */
function WhyScore({ match, sources }: { match: RoleMatch; sources?: ('resume' | 'linkedin')[] }) {
  const f = match.fit;
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const p = match.posting;
  const thin = f?.caps.find((c) => c.kind === 'thin');
  const parts = partWords(match, sources);
  const reason = postingReason(p);
  const lists = !!p && p.ask.length + p.nice.length > 0;
  return (
    <div>
      <div className="flex items-center gap-3">
        <FitRing match={match} size={44} />
        <div className="min-w-0">
          <p className="font-medium">{f ? BAND_WORDS[f.band] : 'Not scored yet'}</p>
          {f?.estimated ? (
            <p className="text-[13px] text-ink-3" data-testid="role-panel-estimated">
              {ESTIMATED_WORDS}
            </p>
          ) : (
            reason && (
              <p className="text-[13px] text-ink-3" data-testid="role-panel-reason">
                {reason}
              </p>
            )
          )}
        </div>
      </div>
      {p && lists ? (
        <>
          {p.ask.length > 0 && (
            <PostingList title="What they ask for" lines={p.ask} testId="role-panel-ask" />
          )}
          {p.nice.length > 0 && <PostingList title="Nice to have" lines={p.nice} testId="role-panel-nice" />}
        </>
      ) : p && (p.intro || p.full) ? (
        <div className="mt-4 text-ink-2" data-testid="role-panel-intro">
          {full && p.full ? (
            <p className="whitespace-pre-line" data-testid="role-panel-full">
              {p.full}
            </p>
          ) : (
            <p>{p.intro ?? p.full?.split('\n')[0]}</p>
          )}
          {p.full && (
            <button
              type="button"
              onClick={() => setFull((v) => !v)}
              aria-expanded={full}
              className="-ml-1.5 mt-2 inline-flex h-7 items-center rounded-[6px] px-1.5 text-[13px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
              data-testid="role-panel-full-toggle"
            >
              {full ? 'Show less' : 'Show full posting'}
            </button>
          )}
        </div>
      ) : null}
      {thin && (
        <p className="mt-3 text-ink-2" data-testid="role-panel-thin">
          {thin.label}, so there is little to check you against.
        </p>
      )}
      {parts.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="-ml-1.5 mt-4 inline-flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[13px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
            data-testid="role-breakdown-toggle"
          >
            {open ? 'Hide the breakdown' : 'See the breakdown'}
            <ChevronDown size={14} className={cx('transition-transform', open && 'rotate-180')} aria-hidden />
          </button>
          {open && (
            <ul className="role-in mt-2 space-y-2" data-testid="role-panel-parts">
              {parts.map((x) => {
                const pct = x.value === undefined ? undefined : Math.round(x.value * 100);
                return (
                  <li
                    key={x.part}
                    className="grid grid-cols-[5.75rem_minmax(0,1fr)_4.25rem] items-center gap-3 text-[13px] leading-[18px]"
                    data-testid="role-panel-part"
                    data-part={x.part}
                  >
                    <span className="truncate text-ink-2">{x.name}</span>
                    <span
                      className={cx(
                        'block h-[5px] overflow-hidden rounded-full',
                        pct === undefined ? 'border border-dashed border-line' : 'bg-line-2',
                      )}
                      aria-hidden
                    >
                      {pct !== undefined && (
                        <span
                          className="block h-full rounded-full bg-accent"
                          // one colour, lighter for a lower part: never a traffic light
                          style={{ width: `${pct}%`, opacity: 0.45 + 0.55 * (x.value ?? 0) }}
                        />
                      )}
                    </span>
                    <span className="text-right tabular-nums text-ink-3" data-testid="role-panel-part-value">
                      {pct === undefined ? 'Not asked' : `${pct}%`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

type Person = { id: string; name: string; photoUrl?: string; title?: string };

/**
 * The people in, best first: the ones the student knows (a referral ask), alumni (a first message), then intros
 * through a friend (an intro request). With none of these, the people LinkedIn shows at the company, found as the
 * pane opens. One action each, the message written and shown under them.
 */
function WayIn({
  match,
  user,
  path,
  intros,
}: {
  match: RoleMatch;
  user: User;
  path: RolePath;
  intros?: RoleIntro[];
}) {
  const company = match.job.companyName;
  const toast = useToast();
  const warm = path.known.length + path.alumni.length + (intros?.length ?? 0) > 0;
  // no way in: Orbit looks on LinkedIn by itself; with one, only when asked (More people at X)
  const { look, find, again } = useRolePeople(user, match, intros === undefined ? undefined : !warm);
  // the LinkedIn file is in: "Connect LinkedIn" says what it adds, not that the upload did nothing
  const fromFile = useLinkedInFile(user.id);
  // Warm up on someone found is the one-click start, with its toast and plan (never a sheet)
  const { start: startWarmUp } = useStartWarmUp();
  // who LinkedIn found there (one empty list for none, so the query below is not asked again on each render)
  const found = look.phase === 'done' ? look.people : NO_FINDS;
  const everyone = usePeople(found.length ? user.id : undefined);
  const joined = useMemo(() => {
    if (!found.length) return new Map<string, string>();
    if (!everyone) return undefined;
    const ids = new Set(found.map((f) => f.find.memberId));
    return new Map(
      everyone.list.flatMap((p) =>
        p.linkedinMemberId && ids.has(p.linkedinMemberId) ? [[p.linkedinMemberId, p.id] as const] : [],
      ),
    );
  }, [everyone, found]);
  const target = useLiveQuery(
    () =>
      db.targetCompanies
        .where('userId')
        .equals(user.id)
        .filter((t) => normalizeCompany(t.nameRaw) === normalizeCompany(company))
        .first()
        .then((t) => t ?? null),
    [user.id, company],
  );
  const addTarget = async () => {
    const r = await addRoleTarget(user, match);
    toast.push({
      text: r.added ? `${company} is a target now.` : `${company} was a target already.`,
      tone: 'good',
      ...(r.added && r.id
        ? { action: { label: 'Undo', onClick: () => void removeTargetCompany(r.id!) } }
        : {}),
    });
  };
  type Row = {
    key: string;
    person: Person;
    href?: string;
    linked?: boolean;
    line: ReactNode;
    action: string;
    testId: string;
    buttonId: string;
    run: () => Promise<WayInResult>;
  };
  const rows: Row[] = [
    ...path.known.slice(0, 3).map((p) => {
      // only someone the student knows well enough (a Warm tie or closer) is asked to refer them, the same line the
      // card above says; a fainter tie gets a first message, the way an alum does
      const refers = p.level >= REFER_LEVEL;
      return {
        key: `k:${p.id}`,
        person: p,
        // how close they are first: it is why this person, and the part that must not be cut off
        line: [tieWords(p), p.title].filter(Boolean).join(' · '),
        action: refers ? `Ask ${firstName(p.name)} to refer you` : `Write to ${firstName(p.name)}`,
        testId: 'role-panel-known',
        buttonId: refers ? 'role-ask-referral' : 'role-write',
        run: () => (refers ? askReferral(user, match, p.id) : writeFirst(user, match, p.id)),
      };
    }),
    ...path.alumni.slice(0, 2).map((p) => ({
      key: `a:${p.id}`,
      person: p,
      line: ['Alum', p.title].filter(Boolean).join(' · '),
      action: `Write to ${firstName(p.name)}`,
      testId: 'role-panel-alum',
      buttonId: 'role-write',
      run: () => writeFirst(user, match, p.id),
    })),
    ...(intros ?? []).slice(0, 3).map((i) => ({
      key: `i:${i.via.id}:${i.to.id}`,
      person: { id: i.to.id, name: i.to.name, photoUrl: i.to.photoUrl, title: i.to.title },
      line: (
        <>
          {i.to.title ? `${i.to.title} · ` : ''}through{' '}
          <Link to={`/people/${i.via.id}`} className="hover:text-ink hover:underline">
            {i.via.name}
          </Link>
        </>
      ),
      action: `Ask ${firstName(i.via.name)} to introduce you`,
      testId: 'role-panel-intro',
      buttonId: 'role-ask-intro',
      run: () => askIntroForRole(user, match, i),
    })),
  ].slice(0, 3);
  const shown = new Set(rows.map((r) => r.person.id));
  // people LinkedIn found there: a first message when there is something to open with, a warm-up otherwise
  const finds: Row[] = found
    .map((f) => ({ f, personId: joined?.get(f.find.memberId) }))
    .filter(({ personId }) => !personId || !shown.has(personId))
    .map(({ f, personId }) => {
      const write = findStep(f) === 'write';
      return {
        key: `f:${f.id}`,
        person: { id: personId ?? f.id, name: f.name, photoUrl: f.photoUrl },
        // their LinkedIn profile until they are in Orbit, their page here after
        href: personId ? undefined : f.profileUrl,
        linked: !!personId,
        line: [findReason(f, user), f.headline].filter(Boolean).join(' · '),
        action: write ? 'Write first message' : 'Warm up',
        testId: 'role-panel-found',
        buttonId: write ? 'role-find-write' : 'role-find-warm',
        run: () =>
          write ? writeToFind(user, match, f) : warmUpFind(user, match, f, (id) => startWarmUp(id, 'reach')),
      };
    });
  const reading = intros === undefined && !warm;
  const looking = look.phase === 'looking' || (!warm && !reading && look.phase === 'idle');
  const mapHref = `/map?reach=1&company=${encodeURIComponent(company)}`;
  // what the look on LinkedIn came to, in one sentence (with no way in, it follows "No one you know is at X yet.")
  const status =
    look.phase === 'done' && finds.length === 0 ? (
      <span data-testid="role-find-none">
        LinkedIn shows nobody {warm ? 'else ' : ''}there Orbit can reach yet.{' '}
        <Link to={mapHref} className={QUIET_LINK} data-testid="role-find-map">
          Open the Map
        </Link>
      </span>
    ) : look.phase === 'failed' && look.reason === 'not_connected' ? (
      <span data-testid="role-find-connect">
        <Link to="/settings/integrations" className="font-medium text-ink underline underline-offset-2">
          Connect LinkedIn
        </Link>{' '}
        {fromFile
          ? 'to also search people you are not connected to.'
          : `and Orbit finds people at ${company}.`}
      </span>
    ) : look.phase === 'failed' && look.reason === 'limit' ? (
      <span data-testid="role-find-limit">
        Orbit has used today's LinkedIn searches. It looks again tomorrow.
      </span>
    ) : look.phase === 'failed' ? (
      <span data-testid="role-find-error">Orbit could not reach LinkedIn just now.</span>
    ) : undefined;
  return (
    <div>
      {!warm && !reading && (
        <p className="mb-3 text-ink-2" data-testid="role-panel-way-none">
          No one you know is at {company} yet.{' '}
          {looking ? 'Orbit is looking on LinkedIn.' : finds.length ? 'These people work there.' : status}
        </p>
      )}
      {rows.length + finds.length > 0 && (
        <ul className="-my-1">
          {[...rows, ...finds].map(({ key, ...r }) => (
            <WayRow key={key} {...r} />
          ))}
        </ul>
      )}
      {(reading || looking) && (
        // still reading who could introduce them, or looking on LinkedIn: rows in the shape the people will take
        <div
          className={cx('loading-in space-y-4', rows.length > 0 && 'mt-3')}
          role="status"
          aria-label={reading ? 'Looking for a way in' : `Looking for people at ${company}`}
          data-testid={reading ? 'role-panel-way-reading' : 'role-find-looking'}
        >
          {[0, 1, 2].slice(0, reading ? 2 : 3).map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-9 w-9 !rounded-full" />
              <span className="flex-1 space-y-1.5">
                <Skeleton className="h-3" style={{ width: [140, 110, 125][i] }} />
                <Skeleton className="h-2.5" style={{ width: [200, 170, 185][i] }} />
              </span>
            </div>
          ))}
        </div>
      )}
      {warm && status && <p className="mt-2 text-ink-2">{status}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 [&>*:first-child]:-ml-3">
        {warm && look.phase === 'idle' && (
          <Button variant="ghost" size="sm" onClick={find} data-testid="role-way-in">
            More people at {company}
          </Button>
        )}
        {(look.phase === 'done' || (look.phase === 'failed' && look.reason === 'unavailable')) && (
          <Button variant="ghost" size="sm" onClick={again} data-testid="role-find-again">
            Search again
          </Button>
        )}
        {target === null && (
          <Button variant="ghost" size="sm" onClick={() => void addTarget()} data-testid="role-add-target">
            Add {company} to targets
          </Button>
        )}
      </div>
    </div>
  );
}

const QUIET_LINK = 'text-ink-3 underline underline-offset-2 hover:text-ink';
const NO_FINDS: RoleFind[] = [];

function WayRow({
  person: p,
  href,
  linked = true,
  line,
  action,
  testId,
  buttonId,
  run,
}: {
  person: Person;
  /** their LinkedIn profile, for someone not in Orbit yet: the name opens it */
  href?: string;
  /** false for someone not in Orbit: the name is not a link to a page here */
  linked?: boolean;
  line: ReactNode;
  action: string;
  testId: string;
  buttonId: string;
  run: () => Promise<WayInResult>;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [doneId, setDoneId] = useState<string>();
  const [note, setNote] = useState<string>();
  // the message as it is now: sent, discarded or edited from the box under the row
  const done = useLiveQuery(() => (doneId ? db.outbound.get(doneId) : undefined), [doneId]);
  const draftPerson = useLiveQuery(() => (done ? db.people.get(done.personId) : undefined), [done?.personId]);
  const go = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const r = await run();
      if (r.kind === 'draft') setDoneId(r.draft.id);
      else setNote(r.text);
    } catch {
      toast.push({ text: 'That did not work. Try again.', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };
  const name = href ? (
    <LinkedInName url={href} name={p.name} className="align-top font-medium" testId="role-find-profile" />
  ) : linked ? (
    <Link to={`/people/${p.id}`} className="font-medium hover:underline" data-testid="role-person-link">
      {p.name}
    </Link>
  ) : (
    <span className="font-medium">{p.name}</span>
  );
  return (
    <li data-testid={testId} className="py-2">
      {/* the action sits beside the person where there is room for both, and under them where there is not */}
      <div className="flex flex-col gap-2 @[30rem]:flex-row @[30rem]:items-center @[30rem]:gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar name={p.name} src={p.photoUrl} id={p.id} size={36} />
          <div className="min-w-0 flex-1">
            <p className="truncate leading-[20px]">{name}</p>
            <p className="truncate text-[13px] leading-[18px] text-ink-3">{line}</p>
          </div>
        </div>
        {!doneId && !note && (
          <Button
            size="sm"
            variant="secondary"
            // under the person on a narrow pane, lined up with their name; beside them where there is room
            className="ml-12 shrink-0 self-start @[30rem]:ml-0 @[30rem]:self-auto"
            onClick={() => void go()}
            loading={busy}
            data-testid={buttonId}
          >
            {action}
          </Button>
        )}
      </div>
      {note && (
        <p className="ml-12 mt-1 text-[13px] text-ink-2" data-testid="role-way-note">
          {note}
        </p>
      )}
      {done && done.status !== 'cancelled' && (
        <div className="mt-3" data-testid="role-way-draft">
          <MessagePane o={done} person={draftPerson} />
        </div>
      )}
    </li>
  );
}
