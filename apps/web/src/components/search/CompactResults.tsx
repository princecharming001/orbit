/**
 * The results of a people search inside a chat card: a quiet list on a fixed grid, one person a row. Who, the way in
 * with how close that is as rising bars, how well they match, and one button. The full sheet in Discover keeps every
 * column.
 */

import { useLiveQuery } from 'dexie-react-hooks';
import { Bookmark, BookmarkCheck, GraduationCap, Hand, Home, UserPlus, Users, Waypoints } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { connectOrWriteFor } from '../../engine/connectRequest';
import type { CriterionForm, ResultRow } from '../../engine/peopleSearch';
import { Avatar, Button, cx, GmailLogo, LinkedInGlyph, PickCircle, Spinner } from '../../ui';
import { Bars, Thumb } from '../../ui/table';
import { CompanyLogo } from '../CompanyLogo';
import { ContactLine, firstWrote, pickable, WROTE_HEADING } from './ContactBits';
import { pathTieWords, type RowAction, rowAction } from './ResultsTable';
import { type ShortWay, shortWay } from './wayWords';

/**
 * The closeness behind a row's way in: the bars the search gave it, and the score they stand for when there is a
 * person behind the path (the one to go through, or the person themself when the student knows them). The score is
 * the one Orbit already holds in this browser: nothing is worked out or fetched for it.
 */
function useTie(row: ResultRow) {
  const p = row.path;
  const whose = p?.kind === 'intro' ? p.personId : p?.kind === 'direct' ? row.personId : undefined;
  const person = useLiveQuery(async () => (whose ? ((await db.people.get(whose)) ?? null) : null), [whose]);
  const score = person
    ? Math.min(100, Math.max(0, Math.round(person.tieScore ?? (person.strength ?? 0) * 100)))
    : undefined;
  // nothing held on them scores nothing: no "0" beside a bar that says they are connected
  return { person, level: p?.level ?? 0, score: score || undefined };
}

/** The sign that leads a way in, all one size so the words after them line up. */
function WayMark({ way }: { way: ShortWay }) {
  if (way.mark === 'logo') return <CompanyLogo name={way.of} size={18} decorative />;
  const Sign = { home: Home, open: Hand, grad: GraduationCap, degree: Waypoints, other: Users }[way.mark];
  return <Sign size={14} aria-hidden />;
}

/** The way in on a chat card: a mark, then a word or two. The whole sentence is on hover. */
function WayIn({ row }: { row: ResultRow }) {
  const p = row.path;
  const { person } = useTie(row);
  const through = p?.kind === 'intro' && p.personId;
  const way: ShortWay | undefined = !p
    ? undefined
    : p.kind === 'direct'
      ? { mark: 'other', words: 'You know them' }
      : p.kind === 'second'
        ? { mark: 'degree', words: '2nd degree' }
        : p.kind === 'shared'
          ? shortWay(p.note ?? p.label)
          : { mark: 'other', words: p.label };
  const full = !p
    ? 'No one yet'
    : p.kind === 'direct'
      ? 'You know them'
      : (p.note ?? (through ? `${p.label} can introduce you` : p.label));
  return (
    <span
      className="flex items-center gap-2 min-w-0 text-[13px]"
      title={full}
      data-testid={p ? 'result-path' : 'result-path-none'}
      data-kind={p?.kind}
    >
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-ink-3">
        {through ? (
          <Avatar name={p.label} src={person?.photoUrl} id={p.personId} size={20} />
        ) : way ? (
          <WayMark way={way} />
        ) : null}
      </span>
      {through ? (
        <span className="min-w-0 truncate">
          <span className="text-ink-3">via </span>
          <Link to={`/people/${p.personId}`} className="font-medium hover:underline">
            {p.label.split(' ')[0]}
          </Link>
        </span>
      ) : (
        <span className="min-w-0 truncate text-ink-2">
          {p?.kind === 'direct' && row.personId ? (
            <Link to={`/map?reach=${row.personId}`} className="hover:underline">
              {way?.words}
            </Link>
          ) : (
            (way?.words ?? 'No one yet')
          )}
        </span>
      )}
    </span>
  );
}

/** How close, as rising bars; resting on them names the tie, whose it is, and the score. */
function Closeness({ row }: { row: ResultRow }) {
  const p = row.path;
  const { level, score } = useTie(row);
  const tie = p ? pathTieWords(level) : 'No tie yet';
  const scored = score === undefined ? tie : `${tie} · ${score}/100`;
  // through someone, the closeness is the student's to that person, and says so
  const detail = p?.kind === 'intro' ? `You and ${p.label.split(' ')[0]}: ${scored}` : scored;
  return (
    <span
      className="group/tie relative inline-flex cursor-default items-center"
      data-testid="result-closeness"
    >
      <Bars level={level} label={detail} testId="result-path-bars" />
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full right-0 z-20 mb-1.5 hidden whitespace-nowrap rounded-[6px] bg-ink px-2 py-1 text-[11.5px] font-medium text-white group-hover/tie:block"
        data-testid="tie-detail"
      >
        {detail}
      </span>
    </span>
  );
}

/** The square button a card's row ends with: a symbol, named for a screen reader and on hover. */
const ICON_BUTTON = '!h-8 !w-8 !px-0 justify-center';

/** A person with a tick that draws itself: the request went, or they are a connection already. */
function Done({ label, fresh }: { label: string; fresh?: boolean }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-8 w-8 items-center justify-center rounded-[8px] bg-accent-soft text-accent',
        fresh && 'tick-pop',
      )}
      data-testid="find-requested"
    >
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M16 11l2 2 4-4" pathLength={1} className={fresh ? 'draw-check' : undefined} />
      </svg>
    </span>
  );
}

/** Someone who is in their People already: nothing to save, so the button's place says so and opens them. */
function Saved({ personId, name, note }: { personId: string; name: string; note?: string }) {
  return (
    <Link
      to={`/people/${personId}`}
      className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] bg-accent-soft text-accent"
      title={note ?? 'In your People. Open their page'}
      aria-label={`Saved, open ${name}`}
      data-testid="find-open"
      data-state="saved"
    >
      <BookmarkCheck size={15} aria-hidden />
    </Link>
  );
}

/** Connect on someone the student already has: offered only when a request can go to them; else they are saved. */
function ConnectOwn({ personId, name, onPress }: { personId: string; name: string; onPress: () => void }) {
  const state = useLiveQuery(async () => {
    const person = await db.people.get(personId);
    return { connected: !!person?.linkedinConnectedOn, next: await connectOrWriteFor(personId) };
  }, [personId]);
  if (!state) return null;
  if (state.connected) return <Done label="Connected on LinkedIn" />;
  if (state.next !== 'connect') return <Saved personId={personId} name={name} />;
  return (
    <Button
      size="sm"
      className={ICON_BUTTON}
      onClick={onPress}
      title="Connect on LinkedIn, with no note"
      aria-label="Connect on LinkedIn"
      data-testid="find-add"
      data-action="connect"
    >
      <UserPlus size={16} aria-hidden />
    </Button>
  );
}

/** The most small answers a row shows; the rest are counted. */
const CHECKS_SHOWN = 4;
/** Narrower than this and the way in sits under the name. */
const UNDER = 520;

export interface CompactResultsProps {
  rows: ResultRow[];
  criteria: CriterionForm[];
  unchecked?: boolean;
  picked: Set<string>;
  onPick: (key: string, on: boolean, range: boolean) => void;
  onPickAll: (on: boolean) => void;
  added: Record<string, string>;
  adding?: string | ReadonlySet<string>;
  /** left out on a list that is only for choosing people: the rows end without a button */
  onAdd?: (row: ResultRow, action: RowAction, at?: HTMLElement) => void;
  canConnect?: boolean;
  requested?: Record<string, boolean>;
  sending?: ReadonlySet<string>;
  notes?: Record<string, string>;
  waiting?: ReadonlySet<string>;
  finding?: string;
  /** left out, the mail mark only says there is an address */
  onEmail?: (row: ResultRow) => void;
  noMatch?: boolean;
  /** row key → words that stand in for the way in: why someone cannot be picked, or what to know first */
  asides?: Record<string, string>;
  /** rows that cannot be picked */
  locked?: ReadonlySet<string>;
}

/** Their LinkedIn and their email, as two small marks beside the name. */
const SURENESS: Record<string, string> = {
  verified: 'verified',
  page: 'on their page',
  pattern: 'company pattern',
  guess: 'unconfirmed',
};

function Marks({
  row: r,
  finding,
  onEmail,
}: {
  row: ResultRow;
  finding?: string;
  onEmail?: (row: ResultRow) => void;
}) {
  const box = 'inline-flex h-[13px] w-[13px] shrink-0 items-center justify-center rounded-[2px]';
  const canFind = !!(r.recommendationId || r.personId);
  const sure = r.emailConfidence ? SURENESS[r.emailConfidence] : undefined;
  const address = sure ? `${r.email} (${sure})` : r.email;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {r.linkedinUrl && (
        <a
          href={r.linkedinUrl}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`${r.name} on LinkedIn`}
          title="Open on LinkedIn"
          className={box}
          data-testid="find-linkedin"
        >
          <LinkedInGlyph size={13} />
        </a>
      )}
      {!onEmail && r.email && (
        <span className={box} title={address} data-testid="find-email">
          <GmailLogo size={13} />
        </span>
      )}
      {onEmail && (r.email || canFind) && (
        <button
          type="button"
          disabled={finding === r.key}
          onClick={() => onEmail(r)}
          className={box}
          title={
            r.email
              ? `Write to ${address}`
              : r.emailStatus === 'not found'
                ? 'No email found yet. Click to look again'
                : 'Find their email and write to them'
          }
          aria-label={r.email ? `Write an email to ${r.name} at ${address}` : `Find an email for ${r.name}`}
          data-testid={
            r.email ? 'find-email' : r.emailStatus === 'not found' ? 'find-email-none' : 'find-email-lookup'
          }
        >
          {finding === r.key ? <Spinner /> : <GmailLogo size={13} muted={!r.email} />}
        </button>
      )}
    </span>
  );
}

export function CompactResults({
  rows,
  criteria,
  unchecked,
  picked,
  onPick,
  onPickAll,
  added,
  adding,
  onAdd,
  canConnect,
  requested,
  sending,
  notes,
  waiting,
  finding,
  onEmail,
  noMatch,
  asides,
  locked,
}: CompactResultsProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || undefined);
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(el);
    return () => watch?.disconnect();
  }, []);
  const under = width !== undefined && width < UNDER;
  // never narrower than its heading, which one check alone would be
  const checks =
    !under && criteria.length > 0 ? Math.max(40, Math.min(criteria.length, CHECKS_SHOWN + 1) * 24) : 0;
  // box, person, way in, the small answers, closeness, button
  const columns = [
    '20px',
    'minmax(0,2.1fr)',
    under ? undefined : 'minmax(0,1fr)',
    checks ? `${checks}px` : undefined,
    '56px',
    onAdd ? '36px' : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  const grid = { gridTemplateColumns: columns };
  const someOn = rows.some((r) => picked.has(r.key));
  const allOn = someOn && pickable(rows).every((r) => picked.has(r.key) || locked?.has(r.key));
  const headed = firstWrote(rows);
  return (
    <div
      ref={boxRef}
      data-testid="find-results"
      data-layout={`${under ? 'under' : 'column'}${checks ? ' checks' : ''}`}
    >
      <div className="grid items-center gap-x-3 text-[11px] font-medium text-ink-3" style={grid}>
        <PickCircle
          className="ml-0.5"
          checked={allOn}
          mixed={someOn && !allOn}
          onChange={onPickAll}
          label="Pick everyone on this list"
          size={16}
          testId="find-pick-all"
        />
        <span>Person</span>
        {!under && <span>Way in</span>}
        {!!checks && (
          <span
            title={
              unchecked
                ? 'Not checked yet: Orbit could not read each person against these.'
                : criteria.map((c) => c.text).join('. ')
            }
            data-testid="find-checks-head"
          >
            Checks
          </span>
        )}
        <span className="text-center">Closeness</span>
      </div>
      <ul className="mt-1 divide-y divide-line-2 border-t border-line">
        {rows.map((r) => {
          const personId = added[r.key] ?? r.personId;
          const isNew = !!r.recommendationId && !added[r.key];
          const action = rowAction(r, canConnect);
          const sent = !!requested?.[r.key];
          const isWaiting = !isNew && !added[r.key] && !!personId && !!waiting?.has(personId);
          const busy = typeof adding === 'string' ? adding === r.key : !!adding?.has(r.key);
          const on = picked.has(r.key);
          const end = !onAdd ? null : sending?.has(r.key) || sent ? (
            <Done label="Request sent on LinkedIn" fresh />
          ) : isWaiting ? (
            <Done label="Request sent on LinkedIn" />
          ) : r.connected ? (
            <Done label="Connected on LinkedIn" />
          ) : !isNew && personId && canConnect ? (
            <ConnectOwn personId={personId} name={r.name} onPress={() => onAdd(r, 'connect')} />
          ) : isNew ? (
            <Button
              size="sm"
              className={ICON_BUTTON}
              onClick={(e) => onAdd(r, action, e.currentTarget)}
              disabled={busy}
              aria-label={
                action === 'connect' ? `Connect with ${r.name} on LinkedIn` : `Save ${r.name} to People`
              }
              title={
                action === 'connect'
                  ? 'Send a LinkedIn connection request from your account, with no note'
                  : 'Add them to People, under To contact. Nothing is sent'
              }
              data-testid="find-add"
              data-action={action}
            >
              {busy ? (
                <Spinner />
              ) : action === 'connect' ? (
                <UserPlus size={15} aria-hidden />
              ) : (
                <Bookmark size={15} aria-hidden />
              )}
            </Button>
          ) : personId ? (
            <Saved personId={personId} name={r.name} note={notes?.[r.key]} />
          ) : null;
          const way = asides?.[r.key] ? (
            <span
              className={cx('block truncate text-[13px] text-ink-3', !under && 'pl-7')}
              title={asides[r.key]}
              data-testid="find-aside"
            >
              {asides[r.key]}
            </span>
          ) : (
            <WayIn row={r} />
          );
          const role = (
            <span
              className="block truncate text-[12px] leading-[1.25] text-ink-3"
              title={[r.title, r.company].filter(Boolean).join(' at ')}
              data-testid="find-role"
            >
              {r.title}
              {r.title && r.company ? ' at ' : ''}
              {r.company && (
                <Link
                  to={
                    r.companyId
                      ? `/companies/${r.companyId}`
                      : `/map?reach=1&company=${encodeURIComponent(r.company)}`
                  }
                  className="hover:underline"
                  data-testid="find-company"
                >
                  {r.company}
                </Link>
              )}
            </span>
          );
          return (
            <Fragment key={r.key}>
              {r.key === headed && (
                <li
                  className="pb-1 pt-3 text-[11.5px] font-medium text-ink-3"
                  data-testid="find-wrote-heading"
                >
                  {WROTE_HEADING}
                </li>
              )}
              <li
                // the tick says who is picked: a fill on every row made one grey slab, as most start picked
                className="grid items-center gap-x-3 py-1.5"
                style={grid}
                data-testid="find-result"
                data-own={r.personId ? 'true' : 'false'}
              >
                {locked?.has(r.key) ? (
                  <span aria-hidden />
                ) : (
                  <PickCircle
                    className="ml-0.5"
                    checked={on}
                    // the whole pick is read from the click, where Shift is known (a range pick)
                    onChange={() => {}}
                    onClick={(e) => {
                      onPick(r.key, !on, e.shiftKey);
                      // Shift-click also extends the page's text selection: not wanted here
                      if (e.shiftKey) window.getSelection()?.removeAllRanges();
                    }}
                    label={`Pick ${r.name}`}
                    size={16}
                    testId="find-pick"
                  />
                )}
                <span className="flex min-w-0 items-center gap-2.5">
                  {noMatch ? (
                    <Avatar name={r.name} src={r.photoUrl} id={personId} size={30} />
                  ) : (
                    // how well they match stays out of the way until their photo is rested on (or tapped)
                    <button
                      type="button"
                      className="group/face relative flex shrink-0 cursor-default rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                      aria-label={`${r.name}: ${r.match}% match`}
                      title={`${r.match}% match to what you asked`}
                    >
                      <Avatar name={r.name} src={r.photoUrl} id={personId} size={30} />
                      {/* the photo turns into the number, so whose it is cannot be mistaken */}
                      <span
                        className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-ink/85 text-[10.5px] font-semibold tabular-nums text-white opacity-0 transition-opacity duration-150 group-hover/face:opacity-100 group-focus/face:opacity-100"
                        data-testid="find-match"
                      >
                        {r.match}%
                      </span>
                    </button>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-medium leading-[1.25]">
                      {personId ? (
                        <Link
                          to={`/people/${personId}`}
                          className="truncate hover:underline"
                          title={r.evidence ?? r.name}
                          data-testid="find-name"
                        >
                          {r.name}
                        </Link>
                      ) : r.url ? (
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="truncate hover:underline"
                          title={r.evidence ?? r.name}
                          data-testid="find-name"
                        >
                          {r.name}
                        </a>
                      ) : (
                        <span className="truncate" title={r.evidence ?? r.name} data-testid="find-name">
                          {r.name}
                        </span>
                      )}
                      <Marks row={r} finding={finding} onEmail={onEmail} />
                    </span>
                    {role}
                    <ContactLine row={r} />
                    {under && (
                      <span className="mt-0.5 block min-w-0" data-testid="find-path-under">
                        {way}
                      </span>
                    )}
                  </span>
                </span>
                {!under && <span className="min-w-0">{way}</span>}
                {!!checks && (
                  <span className="flex items-center gap-1" data-testid="find-checks">
                    {r.checks.slice(0, CHECKS_SHOWN).map((k) => (
                      <Thumb
                        key={k.id}
                        answer={k.answer}
                        label={criteria.find((c) => c.id === k.id)?.text}
                        detail={k.evidence?.replace(/^"|"$/g, '')}
                        size="sm"
                        testId="find-thumb"
                      />
                    ))}
                    {r.checks.length > CHECKS_SHOWN && (
                      <span className="text-[12px] text-ink-3" title="More checks are on the full sheet">
                        +{r.checks.length - CHECKS_SHOWN}
                      </span>
                    )}
                  </span>
                )}
                <span className="flex justify-center">
                  <Closeness row={r} />
                </span>
                {onAdd && <span className="flex justify-end">{end}</span>}
              </li>
            </Fragment>
          );
        })}
      </ul>
    </div>
  );
}
