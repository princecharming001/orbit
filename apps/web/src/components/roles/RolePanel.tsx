/**
 * One role, open beside the list (or as a full-height sheet on a phone), in the order a student decides in. The
 * header (title, company, place, pay, and Apply with where it goes) stays in place while the rest scrolls. Then the
 * way in, since it is what Orbit is for: the people the student knows there, alumni, and intros through friends,
 * each with one button that writes the message right here; Find people looks on LinkedIn without leaving. Then why
 * the score is what it is (the posting's must-haves, met or missing; the parts of the score behind one click), what
 * the job is day to day, and the dealbreakers that apply to this student. After Apply the same row asks whether they
 * applied, then holds when they did and a one-line note.
 */
import type { DismissReason, MatchStatus, RoleMatch, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bookmark, BookmarkCheck, Check, ChevronDown, ExternalLink, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import type { FindStop } from '../../engine/companyFinds';
import {
  type AppliedNote,
  appliedKey,
  appliedWords,
  applyWhere,
  BAND_WORDS,
  DISMISS_REASONS,
  dealbreakersOf,
  mustHaves,
  partWords,
  type RoleIntro,
  type RolePath,
  saveAppliedNote,
} from '../../engine/roles';
import {
  askIntroForRole,
  askIntroToFind,
  askReferral,
  findPeopleAt,
  findReason,
  formerAt,
  type Introducer,
  introsAt,
  keptFindsAt,
  type RoleFind,
  type WayInResult,
  writeFirst,
  writeToFind,
} from '../../engine/rolesWayIn';
import { Avatar, Button, cx, Skeleton, useToast } from '../../ui';
import { RowMenu } from '../../ui/RowMenu';
import { CompanyLogo } from '../CompanyLogo';
import { MessagePane } from '../DraftMessage';
import { FactsLine, FitRing } from './RoleCards';
import { companyHref } from './RolesTable';

const CLOSE_WORDS = ['', 'Light tie', 'Warm tie', 'Strong tie', 'Close tie'];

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
  const work = match.answers?.dayToDay ?? [];
  const breakers = dealbreakersOf(match);
  const pad = sheet ? 'px-5' : 'px-7';
  const step = <ApplyStep match={match} user={user} closed={closed} wide={sheet} onStatus={onStatus} />;
  return (
    <div
      className={cx('role-in text-[13.5px] leading-[20px]', sheet && 'flex min-h-full flex-col')}
      data-testid="role-panel"
    >
      <header
        className={cx(
          pad,
          'border-b border-line-2 bg-canvas pb-4',
          sheet ? 'pt-4' : 'sticky top-0 z-10 pt-6',
        )}
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-canvas-2">
            <CompanyLogo name={j.companyName} domain={j.companyDomain} size={36} decorative />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              className="text-[16px] font-medium leading-[22px] tracking-[-0.01em]"
              data-testid="role-panel-title"
            >
              {j.title}
            </h2>
            <FactsLine
              match={match}
              testId="role-panel-facts"
              className="mt-0.5 text-[13px] text-ink-3"
              company={
                <Link
                  to={companyHref(j.companyName, paths)}
                  className="text-ink-2 hover:text-ink hover:underline"
                  data-testid="role-panel-company"
                >
                  {j.companyName}
                </Link>
              }
            />
          </div>
          <div className="-mr-1.5 -mt-0.5 flex shrink-0 items-center">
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
        {!sheet && <div className="mt-4">{step}</div>}
      </header>

      <div className={cx(pad, 'pb-8', sheet && 'flex-1')}>
        <Section title="Your way in" testId="role-panel-way-in" first>
          <WayIn match={match} user={user} path={path} intros={intros} />
        </Section>

        <Section title="Why this score" testId="role-panel-fit">
          {match.fit ? (
            <WhyScore match={match} sources={sources} />
          ) : (
            <p className="text-ink-2" data-testid="role-panel-rough">
              Not read closely yet.{' '}
              {match.roughFit
                ? `${Math.round(match.roughFit.skills * 100)}% of the skills it names are on your profile${
                    match.roughFit.level ? ', at your level' : ''
                  }.`
                : ''}
            </p>
          )}
        </Section>

        {work.length > 0 && (
          <Section title="What you'd do" testId="role-panel-work">
            <ul className="space-y-1.5">
              {work.map((w) => (
                <li key={w} className="flex gap-2.5">
                  <span className="mt-[9px] h-[3px] w-[3px] shrink-0 rounded-full bg-ink-3" aria-hidden />
                  {w}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {breakers.length > 0 && (
          <Section title="Dealbreakers" testId="role-panel-dealbreakers">
            <ul className="space-y-1.5">
              {breakers.map((c) => (
                <li
                  key={c.kind}
                  className="flex items-start gap-2.5"
                  title={c.quote ? `The posting says: "${c.quote}"` : undefined}
                  data-testid="role-panel-dealbreaker"
                  data-kind={c.kind}
                >
                  <TriangleAlert size={14} className="mt-[3px] shrink-0 text-warn" aria-hidden />
                  {c.label}
                </li>
              ))}
            </ul>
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
      <div className="border-b border-line-2 px-7 pb-4 pt-6">
        <div className="flex items-start gap-3">
          <Skeleton className="h-9 w-9 !rounded-[8px]" />
          <span className="flex-1 space-y-2 py-0.5">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-3 w-40" />
          </span>
        </div>
        <Skeleton className="mt-4 h-9 w-24" />
      </div>
      <div className="px-7">
        {[3, 3, 2].map((rows, s) => (
          <div key={s} className={cx('py-6', s > 0 && 'border-t border-line-2')}>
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

function Section({
  title,
  children,
  testId,
  first,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
  first?: boolean;
}) {
  return (
    <section
      className={cx('py-6', !first && 'border-t border-line-2')}
      aria-label={title}
      data-testid={testId}
    >
      <h3 className="mb-3 text-[13.5px] font-medium">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Apply, and what follows it, in one place: the button with where it goes; once pressed, "Did you apply?" in the
 * same row; once answered, when they applied and a one-line note. `wide` (the sheet's bar) gives Apply the full width.
 */
function ApplyStep({
  match,
  user,
  closed,
  wide,
  onStatus,
}: {
  match: RoleMatch;
  user: User;
  closed: boolean;
  wide?: boolean;
  onStatus: (s: MatchStatus) => void;
}) {
  const j = match.job;
  const apply = applyWhere(j);
  const acted = match.status === 'applied' || match.status === 'interviewing';
  const [asking, setAsking] = useState(false);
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
  if (acted)
    return (
      <div
        className={cx('flex min-h-9 gap-x-3 gap-y-2', wide ? 'flex-col' : 'flex-wrap items-center')}
        data-testid="role-applied"
      >
        <span
          className="inline-flex shrink-0 items-center gap-1.5 font-medium"
          data-testid="role-applied-when"
        >
          <Check size={15} strokeWidth={2.5} className="text-accent" aria-hidden />
          {appliedWords(match.status, kept ?? undefined)}
        </span>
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
          className={cx(
            'h-9 min-w-0 rounded-[6px] border border-transparent bg-canvas-2 px-3 text-[13.5px] placeholder:text-ink-3 focus:border-line focus:bg-canvas focus:outline-none',
            wide ? 'w-full shrink-0' : 'flex-1',
          )}
          data-testid="role-applied-note"
        />
      </div>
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
          'inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-ink px-4 font-medium text-white hover:bg-[#262626]',
          wide ? 'h-11 text-[15px]' : 'h-9 text-[14px]',
        )}
        data-testid="role-panel-open-posting"
      >
        Apply <ExternalLink size={13} aria-hidden />
      </a>
      <span className={cx('text-[12px] text-ink-3', wide && 'text-center')} data-testid="role-apply-where">
        Applies on {apply.words}
      </span>
    </div>
  );
}

/**
 * Why the score is what it is: the ring with its band and the strongest reason, then the posting's must-haves, each
 * met or missing. The parts of the score are one click away, closed until asked for.
 */
function WhyScore({ match, sources }: { match: RoleMatch; sources?: ('resume' | 'linkedin')[] }) {
  const f = match.fit!;
  const [open, setOpen] = useState(false);
  const musts = mustHaves(match);
  const reason = match.reason ?? match.answers?.reason;
  const thin = f.caps.find((c) => c.kind === 'thin');
  const parts = partWords(match, sources);
  return (
    <div>
      <div className="flex items-center gap-3">
        <FitRing match={match} size={44} />
        <div className="min-w-0">
          <p className="font-medium">{BAND_WORDS[f.band]}</p>
          {reason && (
            <p className="text-[13px] text-ink-2" data-testid="role-panel-reason">
              {reason}
            </p>
          )}
        </div>
      </div>
      {musts.length > 0 ? (
        <ul className="mt-4 space-y-2" data-testid="role-panel-reqs">
          {musts.map((s) => (
            <li
              key={s.name}
              className="flex items-center gap-2.5"
              data-testid="role-panel-req"
              data-have={s.met ? 'have' : 'missing'}
            >
              {s.met ? (
                <Check size={15} strokeWidth={2.5} className="shrink-0 text-accent" aria-hidden />
              ) : (
                <X size={15} strokeWidth={2.25} className="shrink-0 text-ink-3" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              <span className={cx('shrink-0 text-[12px] text-ink-3', !s.listedOnly && s.met && 'sr-only')}>
                {!s.met ? 'Missing' : s.listedOnly ? 'Listed only' : 'Met'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        thin && (
          <p className="mt-3 text-ink-2" data-testid="role-panel-thin">
            {thin.label}, so there is little to check you against.
          </p>
        )
      )}
      {parts.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="-ml-1.5 mt-3 inline-flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[13px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
            data-testid="role-breakdown-toggle"
          >
            {open ? 'Hide the breakdown' : 'See the breakdown'}
            <ChevronDown size={14} className={cx('transition-transform', open && 'rotate-180')} aria-hidden />
          </button>
          {open && (
            <ul className="role-in mt-3 grid grid-cols-2 gap-x-8 gap-y-4" data-testid="role-panel-parts">
              {parts.map((p) => (
                <li key={p.part} title={p.words} data-testid="role-panel-part" data-part={p.part}>
                  <div className="flex items-baseline justify-between text-[12.5px]">
                    <span>{p.name}</span>
                    <span className="tabular-nums text-ink-3">
                      {p.value === undefined ? 'Not asked' : `${Math.round(p.value * 100)}%`}
                    </span>
                  </div>
                  <span className="mt-1.5 block h-[4px] overflow-hidden rounded-full bg-line-2" aria-hidden>
                    {p.value !== undefined && (
                      <span
                        className="block h-full rounded-full bg-accent"
                        style={{ width: `${Math.round(p.value * 100)}%` }}
                      />
                    )}
                  </span>
                  <span className="sr-only">{p.words}</span>
                </li>
              ))}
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
 * through a friend (an intro request). One button each, the message written and shown under them.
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
  const [looked, setLooked] = useState<Looked>({ phase: 'idle' });
  const [former, setFormer] = useState<Introducer>();
  // the people found here whom the student acted on: their row stays where it is, with its message under it
  const [acted, setActed] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    // a look made earlier (this visit, or kept in this browser) shows at once: opening the role never searches
    void keptFindsAt(user.id, company).then(
      (r) => live && r?.ok && setLooked({ phase: 'done', people: r.people }),
    );
    void formerAt(user.id, company).then((f) => live && setFormer(f));
    return () => {
      live = false;
    };
  }, [user.id, company]);
  const find = async () => {
    setLooked({ phase: 'looking' });
    const r = await findPeopleAt(user, match);
    setLooked(r.ok ? { phase: 'done', people: r.people } : { phase: 'failed', reason: r.reason });
  };
  const found = looked.phase === 'done' ? looked.people : NO_FINDS;
  // the found people Orbit has (they were added from here, or were there already), by their LinkedIn member id
  const joined = useLiveQuery(async () => {
    const ids = new Set(found.map((f) => f.raw.memberId));
    if (!ids.size) return new Map<string, string>();
    const mine = await db.people
      .where('userId')
      .equals(user.id)
      .filter((p) => !!p.linkedinMemberId && ids.has(p.linkedinMemberId))
      .toArray();
    return new Map(mine.map((p) => [p.linkedinMemberId!, p.id]));
  }, [user.id, found]);
  const actedIds = new Set(acted.map((m) => joined?.get(m)).filter(Boolean));
  // who could introduce the student to a stranger there: the closest person they know there, or one who left
  const via: Introducer | undefined = path.known[0]
    ? { id: path.known[0].id, name: path.known[0].name }
    : former;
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
    ...path.known.slice(0, 3).map((p) => ({
      key: `k:${p.id}`,
      person: p,
      // how close they are first: it is why this person, and the part that must not be cut off
      line: [CLOSE_WORDS[p.level], p.title].filter(Boolean).join(' · '),
      action: 'Ask for a referral',
      testId: 'role-panel-known',
      buttonId: 'role-ask-referral',
      run: () => askReferral(user, match, p.id),
    })),
    ...path.alumni.slice(0, 2).map((p) => ({
      key: `a:${p.id}`,
      person: p,
      line: ['Alum', p.title].filter(Boolean).join(' · '),
      action: `Write to ${p.name.split(' ')[0]}`,
      testId: 'role-panel-alum',
      buttonId: 'role-write',
      run: () => writeFirst(user, match, p.id),
    })),
    ...(intros ?? []).slice(0, 3).map((i) => ({
      key: `i:${i.via.id}:${i.to.id}`,
      person: { id: i.to.id, name: i.to.name, photoUrl: i.to.photoUrl, title: i.to.title },
      line: (
        <>
          {i.to.title ? `${i.to.title} · ` : ''}via{' '}
          <Link to={`/people/${i.via.id}`} className="hover:underline">
            {i.via.name}
          </Link>
        </>
      ),
      action: `Ask ${i.via.name.split(' ')[0]} for an intro`,
      testId: 'role-panel-intro',
      buttonId: 'role-ask-intro',
      run: () => askIntroForRole(user, match, i),
    })),
  ]
    .filter((r) => !actedIds.has(r.person.id))
    .slice(0, 3);
  const shown = new Set(rows.map((r) => r.person.id));
  // people LinkedIn found there: through someone the student knows when there is one, a first message otherwise
  const finds: Row[] = found
    .map((f) => ({ f, personId: joined?.get(f.raw.memberId) }))
    .filter(({ personId }) => !personId || !shown.has(personId))
    .map(({ f, personId }) => {
      const act = <T,>(run: () => Promise<T>) => {
        setActed((a) => (a.includes(f.raw.memberId) ? a : [...a, f.raw.memberId]));
        return run();
      };
      return {
        key: `f:${f.id}`,
        person: { id: personId ?? f.id, name: f.name, photoUrl: f.photoUrl },
        // their LinkedIn profile until they are in Orbit, their page here after
        href: personId ? undefined : f.profileUrl,
        linked: !!personId,
        line: via ? (
          <>
            via{' '}
            <Link to={`/people/${via.id}`} className="hover:underline">
              {via.name}
            </Link>
            {via.former ? ', who worked there' : ''}
            {f.headline ? ` · ${f.headline}` : ''}
          </>
        ) : (
          [findReason(f, user), f.headline].filter(Boolean).join(' · ')
        ),
        action: via ? `Ask ${via.name.split(' ')[0]} for an intro` : 'Write first',
        testId: 'role-panel-found',
        buttonId: via ? 'role-find-intro' : 'role-find-write',
        run: () => act(() => (via ? askIntroToFind(user, match, f, via) : writeToFind(user, match, f))),
      };
    });
  const any = rows.length + finds.length > 0;
  const mapHref = `/map?reach=1&company=${encodeURIComponent(company)}`;
  return (
    <div>
      {rows.length === 0 && intros === undefined && looked.phase === 'idle' && (
        // who could introduce them is still being read: two rows in the shape the people will take
        <div
          className="loading-in space-y-3 py-1"
          role="status"
          aria-label="Looking for a way in"
          data-testid="role-panel-way-reading"
        >
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-8 w-8 !rounded-full" />
              <span className="flex-1 space-y-1.5">
                <Skeleton className="h-3" style={{ width: i ? 120 : 150 }} />
                <Skeleton className="h-2.5" style={{ width: i ? 180 : 210 }} />
              </span>
              <Skeleton className="h-8 w-28" />
            </div>
          ))}
        </div>
      )}
      {rows.length === 0 && intros !== undefined && !(looked.phase === 'done' && !finds.length) && (
        <p className="text-ink-2" data-testid="role-panel-way-none">
          No one you know is at {company} yet.
        </p>
      )}
      <ul className={cx('space-y-1', rows.length === 0 && finds.length > 0 && 'mt-2')}>
        {[...rows, ...finds].map(({ key, ...r }, i) => (
          <WayRow key={key} {...r} lead={i === 0} />
        ))}
      </ul>
      {(looked.phase === 'idle' || looked.phase === 'looking') && (
        <Button
          variant={rows.length ? 'ghost' : 'secondary'}
          size="sm"
          className={rows.length ? 'mt-1.5 -ml-3' : 'mt-3'}
          onClick={() => void find()}
          loading={looked.phase === 'looking'}
          data-testid="role-way-in"
        >
          {looked.phase === 'looking'
            ? 'Looking on LinkedIn…'
            : rows.length
              ? `More people at ${company}`
              : `Find people at ${company}`}
        </Button>
      )}
      {looked.phase === 'done' && finds.length === 0 && (
        <p className={cx('text-[13px] text-ink-2', any && 'mt-2')} data-testid="role-find-none">
          LinkedIn shows nobody {rows.length ? 'else ' : ''}at {company} Orbit can reach yet.{' '}
          <Link to={mapHref} className={QUIET_LINK} data-testid="role-find-map">
            Open the Map
          </Link>
        </p>
      )}
      {looked.phase === 'failed' && looked.reason === 'not_connected' && (
        <p className={cx('text-[13px] text-ink-2', any ? 'mt-2' : 'mt-1')} data-testid="role-find-connect">
          <Link to="/settings/integrations" className="text-ink underline underline-offset-2">
            Connect LinkedIn
          </Link>{' '}
          to find people at {company}.
        </p>
      )}
      {looked.phase === 'failed' && looked.reason === 'limit' && (
        <p className={cx('text-[13px] text-ink-2', any ? 'mt-2' : 'mt-1')} data-testid="role-find-limit">
          Orbit has used today's LinkedIn searches. Look again tomorrow.
        </p>
      )}
      {looked.phase === 'failed' && looked.reason === 'unavailable' && (
        <p
          className={cx('flex flex-wrap items-center gap-2 text-[13px] text-ink-2', any ? 'mt-2' : 'mt-1')}
          data-testid="role-find-error"
        >
          Orbit could not reach LinkedIn just now.
          <Button size="sm" onClick={() => void find()} data-testid="role-find-retry">
            Try again
          </Button>
        </p>
      )}
    </div>
  );
}

type Looked =
  | { phase: 'idle' | 'looking' }
  | { phase: 'done'; people: RoleFind[] }
  | { phase: 'failed'; reason: FindStop };
const NO_FINDS: RoleFind[] = [];
const QUIET_LINK = 'text-ink-3 underline underline-offset-2 hover:text-ink';

function WayRow({
  person: p,
  href,
  linked = true,
  line,
  action,
  testId,
  buttonId,
  lead,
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
  /** the first person in the list: their button is the one drawn as the step to take */
  lead?: boolean;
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
  return (
    <li data-testid={testId}>
      <div className="flex items-center gap-3 py-1.5">
        <Avatar name={p.name} src={p.photoUrl} id={p.id} size={32} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                className="truncate font-medium hover:underline"
                data-testid="role-find-profile"
              >
                {p.name}
              </a>
            ) : linked ? (
              <Link to={`/people/${p.id}`} className="truncate font-medium hover:underline">
                {p.name}
              </Link>
            ) : (
              <span className="truncate font-medium">{p.name}</span>
            )}
          </div>
          <p className="truncate text-[12.5px] leading-[18px] text-ink-3">{line}</p>
        </div>
        {!doneId && (
          <Button
            size="sm"
            variant={lead ? 'secondary' : 'ghost'}
            className={lead ? undefined : '-mr-3'}
            onClick={() => void go()}
            loading={busy}
            data-testid={buttonId}
          >
            {action}
          </Button>
        )}
      </div>
      {note && <p className="mb-2 ml-[44px] text-[12.5px] text-ink-2">{note}</p>}
      {done && done.status !== 'cancelled' && (
        <div className="mb-3 mt-1" data-testid="role-way-draft">
          <MessagePane o={done} person={draftPerson} />
        </div>
      )}
    </li>
  );
}
