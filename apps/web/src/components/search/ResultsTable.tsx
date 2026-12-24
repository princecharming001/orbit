import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { Users } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { connectOrWrite } from '../../engine/connectRequest';
import type { CriterionForm, ResultRow } from '../../engine/peopleSearch';
import { Avatar, Button, cx, GmailLogo, LinkedInMark, PickCircle, Spinner } from '../../ui';
import { Bars, Clip, Table, TableBox, Td, Th, Thumb, Tr } from '../../ui/table';
import { CompanyLogo } from '../CompanyLogo';

/**
 * How close, in the words the Map, Roles and the person page use ("Faint tie", "Light tie", "Warm tie", "Strong tie",
 * "Close tie"): the path's bars read as the score each stands for (the same rule as engine/roles' tieWords, kept here
 * so a table in a chat card does not load the Roles page's code).
 */
export function pathTieWords(level: number): string {
  const score = [0, 20, 40, 60, 80][level] ?? 20;
  return `${TIE_BAND_LABELS[tieBand(score)]} tie`;
}

function PathCell({ row, tieOnly }: { row: ResultRow; tieOnly?: boolean }) {
  const p = row.path;
  // nobody the student knows leads to them, and no shared school or company either: said, not left blank
  if (!p)
    return (
      <span className="text-ink-3" data-testid="result-path-none">
        No one yet
      </span>
    );
  const strength = pathTieWords(p.level);
  // a list of people the student knows: how well, since "You know them" would be the same on every row
  if (tieOnly && p.kind === 'direct')
    return (
      <span className="flex items-center gap-2 min-w-0" data-testid="result-path" data-kind={p.kind}>
        <span className="truncate" title={`${strength} with you`}>
          {strength}
        </span>
        <Bars level={p.level} label={`${strength} with you`} testId="result-path-bars" />
      </span>
    );
  const words =
    p.kind === 'direct'
      ? `${strength} with you`
      : p.kind === 'second'
        ? 'A connection of one of your LinkedIn connections'
        : p.kind === 'shared'
          ? (p.note ?? p.label)
          : p.kind === 'intro'
            ? `${p.note ?? `${p.label} can introduce you`}. ${strength} between you and ${p.label.split(' ')[0]}`
            : `${p.label} can introduce you. ${strength} with you`;
  return (
    <span className="flex items-center gap-2 min-w-0" data-testid="result-path" data-kind={p.kind}>
      {p.kind === 'intro' && p.personId ? (
        <Avatar name={p.label} id={p.personId} size={22} />
      ) : (
        <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-canvas-2 text-ink-3">
          <Users size={12} />
        </span>
      )}
      {p.kind === 'intro' && p.personId ? (
        <Link to={`/people/${p.personId}`} className="truncate font-medium hover:underline" title={words}>
          {p.label}
        </Link>
      ) : (
        <span className="truncate" title={words}>
          {p.label}
        </span>
      )}
      <Bars level={p.level} label={words} testId="result-path-bars" />
    </span>
  );
}

/**
 * The mail mark on a row, the same on every list of people. A press opens Orbit's own draft to them (never the
 * computer's mail app): in colour when Orbit has their address, grey when it does not, and then the press looks the
 * address up first (`canFind`). With neither, the grey mark only says there is no email yet.
 */
export function MailMark({
  name,
  email,
  emailConfidence,
  emailStatus,
  canFind,
  busy,
  onPress,
  ids = 'find',
  className,
}: {
  name: string;
  email?: string;
  emailConfidence?: ResultRow['emailConfidence'];
  emailStatus?: ResultRow['emailStatus'];
  /** no address yet, and one can be looked up for them */
  canFind?: boolean;
  /** this mark is working: looking the address up, or writing the draft */
  busy?: boolean;
  onPress: () => void;
  /** what its test ids start with: "find", "company-people" */
  ids?: string;
  className?: string;
}) {
  const look = cx(
    'inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded hover:bg-canvas-2 disabled:cursor-wait',
    className,
  );
  if (email)
    return (
      <button
        type="button"
        disabled={busy}
        onClick={onPress}
        className={look}
        title={
          emailConfidence === 'guess'
            ? `Write to ${email} (a guess, not confirmed)`
            : emailConfidence === 'pattern'
              ? `Write to ${email} (the company's usual pattern)`
              : `Write to ${email}`
        }
        aria-label={`Write an email to ${name} at ${email}`}
        data-testid={`${ids}-email`}
      >
        {busy ? <Spinner /> : <GmailLogo />}
      </button>
    );
  if (canFind)
    return (
      // no address yet: the logo greyed out, and a click looks theirs up, then opens the draft
      <button
        type="button"
        disabled={busy}
        onClick={onPress}
        className={cx(look, '[&:hover_svg]:opacity-70')}
        title={
          emailStatus === 'not found'
            ? 'No email found yet. Click to look again'
            : emailStatus === 'could not check'
              ? 'Could not check just now. Click to try again'
              : 'Find their email and write to them'
        }
        aria-label={
          emailStatus === 'not found'
            ? `No email found for ${name} yet. Look again`
            : emailStatus === 'could not check'
              ? `Could not check for the email of ${name} just now. Try again`
              : `Find the email of ${name} and write to them`
        }
        data-testid={emailStatus === 'not found' ? `${ids}-email-none` : `${ids}-email-lookup`}
      >
        {busy ? <Spinner /> : <GmailLogo muted />}
      </button>
    );
  return (
    <span
      className={cx('inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center', className)}
      title="No email yet"
      role="img"
      aria-label="No email yet"
    >
      <GmailLogo muted />
    </span>
  );
}

/** Their LinkedIn page and their email (the mail mark above). */
/** The way in to someone, or the words that matter more on this list ("No address found"). */
function PathOrAside({ aside, ...path }: { row: ResultRow; tieOnly?: boolean; aside?: string }) {
  return aside ? (
    <span className="block truncate text-ink-3" title={aside} data-testid="find-aside">
      {aside}
    </span>
  ) : (
    <PathCell {...path} />
  );
}

function ProfileLinks({
  row: r,
  finding,
  onEmail,
}: {
  row: ResultRow;
  finding?: string;
  onEmail?: (row: ResultRow) => void;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {r.linkedinUrl ? (
        <LinkedInMark url={r.linkedinUrl} name={r.name} testId="find-linkedin" />
      ) : (
        <span className="w-[18px]" />
      )}
      {onEmail ? (
        <MailMark
          name={r.name}
          email={r.email}
          emailConfidence={r.emailConfidence}
          emailStatus={r.emailStatus}
          canFind={!!(r.recommendationId || r.personId)}
          busy={finding === r.key}
          onPress={() => onEmail(r)}
        />
      ) : (
        // a list that is about to be written to as a whole: the mark only says there is an address
        r.email && (
          <span className="inline-flex h-[22px] w-[22px] items-center justify-center" title={r.email}>
            <GmailLogo />
          </span>
        )
      )}
    </span>
  );
}

/** What the button on someone new does: a LinkedIn connection request, or only saving them to People. */
export type RowAction = 'connect' | 'save';

/**
 * The button says what it does. Connect, when a request can go: Orbit sends it from the student's own LinkedIn
 * (`canConnect`) and the one rule for Connect or Write (engine/connectRequest `connectOrWrite`) says Connect: the row
 * has a LinkedIn profile and they are not a connection already. Otherwise Save. Connect opens the composer, with the
 * note and the follow-up filled in, and sends on its one button.
 */
export function rowAction(row: ResultRow, canConnect: boolean | undefined): RowAction {
  return canConnect &&
    connectOrWrite({ linkedinUrl: row.linkedinUrl, connected: row.connected }) === 'connect'
    ? 'connect'
    : 'save';
}

const isAdding = (adding: string | ReadonlySet<string> | undefined, key: string) =>
  typeof adding === 'string' ? adding === key : !!adding?.has(key);
/** The least room the name keeps in a chat card: the pick, the photo, a first name and the two links. */
const NAME_ROOM = 226;
/** The most small answers a row shows in a chat card; the rest are counted ("+2"). */
const CHECKS_SHOWN = 5;

/** How the table in a chat card is laid out: which columns it has and how wide each one is. */
export interface CompactLayout {
  /** the path has a column of its own, or sits under the name when the card is narrow */
  paths: 'column' | 'under';
  /** the small answers have a column; left out first when room runs short (they are on the full sheet) */
  checks: boolean;
  /** a phone: no photo and tighter cells, so the name, the match and the button all stay in view */
  tight: boolean;
  /** widths in px of every column but the name, which takes the rest */
  widths: { paths: number; match: number; checks: number; action: number };
}

/** The path's column in a chat card: never narrower than a name and its bars, never wider than a short line. */
const PATHS_MIN = 150;
const PATHS_MAX = 280;

/**
 * Fit the chat card's table to the room it has, so nothing is ever pushed out of the card: the name takes what is
 * left and cuts with an ellipsis, the path has a set width (a little under half of what the match and the button
 * leave, within a least and a most), and the match and the button always show. When room runs short the small
 * answers go first, then the path moves under the name. `width` is the table's box in px (unknown before it is
 * measured: everything is in its column).
 */
export function compactLayout(
  width: number | undefined,
  has: { checks: number; match: boolean; action: boolean },
): CompactLayout {
  const tight = width !== undefined && width < 380;
  const match = has.match ? (tight ? 58 : 68) : 0;
  const action = has.action ? (tight ? 98 : 112) : 0;
  // never narrower than its own heading: one check is 48 px of icons, but "Checks" itself needs more
  const checks = has.checks ? Math.max(68, Math.min(has.checks, CHECKS_SHOWN + 1) * 28 + 20) : 0;
  if (width === undefined)
    return { paths: 'column', checks: checks > 0, tight, widths: { paths: 190, match, checks, action } };
  for (const withChecks of checks ? [true, false] : [false]) {
    // what the name and the path share
    const room = width - match - action - (withChecks ? checks : 0);
    if (room - PATHS_MIN < NAME_ROOM) continue;
    const paths = Math.min(PATHS_MAX, room - NAME_ROOM, Math.max(PATHS_MIN, Math.round(room * 0.45)));
    return { paths: 'column', checks: withChecks, tight, widths: { paths, match, checks, action } };
  }
  return { paths: 'under', checks: false, tight, widths: { paths: 0, match, checks, action } };
}

/**
 * Search results as one sheet: who, their profile, the warm path, title, company, how well they match, and a column
 * for each criterion. Someone the student already has links to their page; someone new has one button, Connect (a
 * LinkedIn connection request, and they are saved) or Save (in People at To contact, nothing sent), and after it
 * the row says which happened and opens their page.
 */
export function ResultsTable({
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
  asides,
  locked,
  compact,
}: {
  rows: ResultRow[];
  criteria: CriterionForm[];
  /** the criteria could not be read against people: their header says so */
  unchecked?: boolean;
  picked: Set<string>;
  /** `range`: Shift was held, so everyone between the last row picked and this one goes the same way */
  onPick: (key: string, on: boolean, range: boolean) => void;
  onPickAll: (on: boolean) => void;
  /** row key → the person they became */
  added: Record<string, string>;
  /** the rows whose save is under way: their button waits */
  adding?: string | ReadonlySet<string>;
  /** the button on someone new was pressed: `action` is what it said it would do; `at` is the button (Connect opens
   * its composer beside it) */
  onAdd: (row: ResultRow, action: RowAction, at?: HTMLElement) => void;
  /** Orbit can send a connection request from the student's own LinkedIn: the button on someone new is Connect */
  canConnect?: boolean;
  /** row keys a connection request went out for (or was already waiting): the row reads "Request sent" */
  requested?: Record<string, boolean>;
  /** row keys whose Send request was just pressed: the row reads "Request sent" at once, before LinkedIn answers */
  sending?: ReadonlySet<string>;
  /** row key → why a request did not go, in words; the row was saved instead */
  notes?: Record<string, string>;
  /** people the student already has with a connection request still waiting */
  waiting?: ReadonlySet<string>;
  /** the row whose mail mark is working: looking the address up, or writing the draft */
  finding?: string;
  /** the mail mark was pressed: Orbit's own draft to them opens, after the address is looked up when there is none.
   * Left out, the mark only says whether there is an address */
  onEmail?: (row: ResultRow) => void;
  /** row key → words that stand in for the path: why someone cannot be picked, or what to know first */
  asides?: Record<string, string>;
  /** rows that cannot be picked */
  locked?: ReadonlySet<string>;
  /**
   * Inside a chat card, where the table has about 700px or far less: the name, with the job and company under it and
   * the links beside it, the path, the match, one small answer for each check, and the button. The columns have set
   * widths that fit the card (`compactLayout`), so nothing is pushed out of it and nothing scrolls sideways; the full
   * sheet is one tap away in Discover.
   */
  compact?: boolean;
}) {
  // every row can be picked, and none is picked until the student picks it
  const allOn =
    rows.some((r) => picked.has(r.key)) && rows.every((r) => picked.has(r.key) || locked?.has(r.key));
  const someOn = rows.some((r) => picked.has(r.key));
  // in a chat card, a match that is the same for everyone ("100%" when nothing was checked) says nothing: left out
  const showMatch = !compact || criteria.length > 0 || new Set(rows.map((r) => r.match)).size > 1;
  // and when everyone is someone the student knows, the path says how well, not "You know them" on every row
  const knowAll = !!compact && rows.length > 0 && rows.every((r) => r.path?.kind === 'direct');
  // a row with something to press or open at its end: a list where no row has one has no such column in a chat card
  const anyAction = rows.some((r) => {
    const id = added[r.key] ?? r.personId;
    return !!r.recommendationId || !!added[r.key] || (!!id && !!waiting?.has(id));
  });
  // the card's table is measured, and laid out for the room it has
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState<number>();
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!compact || !el) return;
    const measure = () => setBoxWidth(el.clientWidth || undefined);
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(el);
    return () => watch?.disconnect();
  }, [compact]);
  const fit = compact
    ? compactLayout(boxWidth, { checks: criteria.length, match: showMatch, action: anyAction })
    : undefined;
  const pathsUnder = fit?.paths === 'under';
  // in the card every cell keeps to its column: what does not fit is cut, never pushed sideways
  const cell = fit ? cx('overflow-hidden', fit.tight && 'px-2') : undefined;
  return (
    <TableBox
      boxRef={boxRef}
      data-testid="find-results"
      data-layout={fit ? `${fit.paths}${fit.checks ? ' checks' : ''}` : undefined}
    >
      <Table className={fit ? 'table-fixed' : undefined}>
        <thead>
          <tr>
            <Th className={fit ? cell : 'min-w-[200px]'}>
              <span className={cx('flex items-center', compact ? 'gap-2' : 'gap-3')}>
                <PickCircle
                  checked={allOn}
                  mixed={someOn && !allOn}
                  onChange={onPickAll}
                  label="Pick everyone on this list"
                  size={18}
                  testId="find-pick-all"
                />
                Name
              </span>
            </Th>
            {!compact && <Th>Profiles</Th>}
            <Th
              className={fit ? cx(cell, pathsUnder && 'hidden') : 'min-w-[170px]'}
              style={fit ? { width: fit.widths.paths } : undefined}
            >
              Paths
            </Th>
            {!compact && <Th>Title</Th>}
            {!compact && <Th>Company</Th>}
            {showMatch && (
              <Th
                aria-sort="descending"
                className={cell}
                style={fit ? { width: fit.widths.match } : undefined}
              >
                Match
              </Th>
            )}
            {fit?.checks && (
              // one small answer for each check, in the order the checks were asked: the words are on hover
              <Th
                title={
                  unchecked
                    ? 'Not checked yet: Orbit could not read each person against these.'
                    : criteria.map((c) => c.text).join('. ')
                }
                data-testid="find-checks-head"
                className={cx(cell, 'px-2')}
                style={{ width: fit.widths.checks }}
              >
                Checks
              </Th>
            )}
            {(compact ? [] : criteria).map((c) => (
              <Th
                key={c.id}
                wrap
                className="w-[220px] min-w-[180px] max-w-[260px]"
                title={unchecked ? 'Not checked yet: Orbit could not read each person against this.' : c.text}
                data-testid="find-criterion-head"
              >
                {/* two lines at most, the whole of it on hover: a long criterion does not make the header tall */}
                <span className="line-clamp-2">{c.text}</span>
                {c.need === 'nice' && (
                  <span className="block text-[12px] font-normal text-ink-3">Nice to have</span>
                )}
              </Th>
            ))}
            {(!fit || anyAction) && (
              <Th className={fit ? cell : 'w-px'} style={fit ? { width: fit.widths.action } : undefined}>
                <span className="sr-only">Connect or save</span>
              </Th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const personId = added[r.key] ?? r.personId;
            const isNew = !!r.recommendationId && !added[r.key];
            const action = rowAction(r, canConnect);
            // a request is out to them: sent from this row, or still waiting with someone the student already has
            const sent = !!requested?.[r.key];
            const isWaiting = !isNew && !added[r.key] && !!personId && !!waiting?.has(personId);
            return (
              <Tr key={r.key} data-testid="find-result" data-own={r.personId ? 'true' : 'false'}>
                <Td className={cx(cell, pathsUnder && 'h-auto py-1.5')}>
                  <span className={cx('flex items-center min-w-0', compact ? 'gap-2' : 'gap-3')}>
                    {locked?.has(r.key) ? (
                      <span className="w-[18px] shrink-0" aria-hidden />
                    ) : (
                      <PickCircle
                        checked={picked.has(r.key)}
                        // the whole pick is read from the click, where Shift is known (a range pick)
                        onChange={() => {}}
                        onClick={(e) => {
                          onPick(r.key, !picked.has(r.key), e.shiftKey);
                          // Shift-click also extends the page's text selection: not wanted here
                          if (e.shiftKey) window.getSelection()?.removeAllRanges();
                        }}
                        label={`Pick ${r.name}`}
                        size={18}
                        testId="find-pick"
                      />
                    )}
                    {!fit?.tight && <Avatar name={r.name} src={r.photoUrl} id={personId} size={24} />}
                    <span className={cx('flex min-w-0 flex-col py-0.5 leading-tight', compact && 'flex-1')}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        {personId ? (
                          <Link
                            to={`/people/${personId}`}
                            className={cx(
                              'truncate font-medium hover:underline',
                              compact ? 'min-w-0' : 'max-w-[260px]',
                            )}
                            title={r.evidence ?? r.name}
                            data-testid="find-name"
                          >
                            {r.name}
                          </Link>
                        ) : (
                          <span
                            className={cx('truncate font-medium', compact ? 'min-w-0' : 'max-w-[260px]')}
                            title={r.evidence ?? r.name}
                            data-testid="find-name"
                          >
                            {r.name}
                          </span>
                        )}
                        {compact && <ProfileLinks row={r} finding={finding} onEmail={onEmail} />}
                      </span>
                      {compact && (r.title || r.company) ? (
                        // the job and the company under the name, where the full sheet has a column for each
                        <span
                          className="mt-0.5 truncate text-[12px] font-normal text-ink-3"
                          title={[r.title, r.company].filter(Boolean).join(' at ')}
                          data-testid="find-role"
                        >
                          {r.title}
                          {r.title && r.company ? ' at ' : ''}
                          {r.company ? (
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
                          ) : null}
                        </span>
                      ) : (
                        r.headline && (
                          // the line under their name on LinkedIn: who they say they are
                          <span
                            className="mt-0.5 truncate text-[12px] font-normal text-ink-3 max-w-[260px]"
                            title={r.headline}
                            data-testid="find-headline"
                          >
                            {r.headline}
                          </span>
                        )
                      )}
                      {pathsUnder && (
                        // a narrow card has no room for a path column: the way in sits under the job
                        <span
                          className="mt-1 block min-w-0 text-[12px] text-ink-2"
                          data-testid="find-path-under"
                        >
                          <PathOrAside row={r} tieOnly={knowAll} aside={asides?.[r.key]} />
                        </span>
                      )}
                    </span>
                  </span>
                </Td>
                {!compact && (
                  <Td>
                    <ProfileLinks row={r} finding={finding} onEmail={onEmail} />
                  </Td>
                )}
                <Td className={cx(cell, pathsUnder && 'hidden')}>
                  <PathOrAside row={r} tieOnly={knowAll} aside={asides?.[r.key]} />
                </Td>
                {!compact && (
                  <>
                    <Td className="text-ink-3">
                      <Clip title={r.title} max={300}>
                        {r.title ?? ''}
                      </Clip>
                    </Td>
                    <Td>
                      {r.company ? (
                        // the company's page when the student has it; else who they know there, on the map
                        <Link
                          to={
                            r.companyId
                              ? `/companies/${r.companyId}`
                              : `/map?reach=1&company=${encodeURIComponent(r.company)}`
                          }
                          className="group/co flex items-center gap-2 min-w-0"
                          data-testid="find-company"
                        >
                          <CompanyLogo name={r.company} size={16} decorative />
                          <Clip title={r.company} max={170} className="group-hover/co:underline">
                            {r.company}
                          </Clip>
                        </Link>
                      ) : null}
                    </Td>
                  </>
                )}
                {showMatch && (
                  <Td className={cx('tabular-nums', cell)} data-testid="find-match">
                    {r.match}%
                  </Td>
                )}
                {fit ? (
                  fit.checks && (
                    <Td className={cell} data-testid="find-checks">
                      <span className="flex items-center gap-1">
                        {r.checks
                          .slice(0, r.checks.length > CHECKS_SHOWN + 1 ? CHECKS_SHOWN : undefined)
                          .map((k) => (
                            <Thumb
                              key={k.id}
                              answer={k.answer}
                              label={criteria.find((c) => c.id === k.id)?.text}
                              detail={k.evidence?.replace(/^"|"$/g, '')}
                              size="sm"
                              testId="find-thumb"
                            />
                          ))}
                        {r.checks.length > CHECKS_SHOWN + 1 && (
                          // more checks than fit: the rest are counted, and on the full sheet in Discover
                          <span className="text-[12px] text-ink-3" title="More checks are on the full sheet">
                            +{r.checks.length - CHECKS_SHOWN}
                          </span>
                        )}
                      </span>
                    </Td>
                  )
                ) : (
                  <>
                    {r.checks.map((k) => (
                      <Td key={k.id} data-testid="find-check">
                        <span className="flex items-center gap-2 min-w-0">
                          <Thumb answer={k.answer} detail={k.evidence} testId="find-thumb" />
                          {/* the words the answer rests on, so a thumb is never taken on trust */}
                          {k.evidence && (k.answer === 'yes' || k.answer === 'likely') ? (
                            <Clip title={k.evidence} max={200} className="text-[12.5px] text-ink-3">
                              {k.evidence.replace(/^"|"$/g, '')}
                            </Clip>
                          ) : null}
                        </span>
                      </Td>
                    ))}
                  </>
                )}
                {/* a row with its button (or the link it becomes) keeps it in reach however many columns the search
                  has: the cell rides the right edge. A row with neither has nothing to keep, and covers nothing. */}
                <Td
                  className={cx(
                    fit ? cx(cell, !anyAction && 'hidden') : 'w-px',
                    isNew || added[r.key] || isWaiting
                      ? 'sticky right-0 bg-canvas group-hover/row:bg-canvas-2'
                      : 'text-right',
                  )}
                >
                  {isNew && sending?.has(r.key) ? (
                    <span
                      className="whitespace-nowrap text-[13px] font-medium text-ink-2"
                      title="Your LinkedIn connection request is on its way"
                      data-testid="find-requested"
                      data-state="sending"
                    >
                      Request sent
                    </span>
                  ) : isNew ? (
                    <Button
                      size="sm"
                      onClick={(e) => onAdd(r, action, e.currentTarget)}
                      disabled={isAdding(adding, r.key)}
                      title={
                        action === 'connect'
                          ? 'Write a note and a follow up, then send a LinkedIn connection request from your account'
                          : 'Add them to People, under To contact. Nothing is sent'
                      }
                      data-testid="find-add"
                      data-action={action}
                    >
                      {isAdding(adding, r.key) ? <Spinner /> : null}{' '}
                      {action === 'connect' ? 'Connect' : 'Save'}
                    </Button>
                  ) : added[r.key] ? (
                    <Link
                      to={`/people/${added[r.key]}`}
                      className={cx(
                        'text-[13px] font-medium underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink',
                        // in a chat card the column has a set width: the longer words take a second line
                        fit ? 'block whitespace-normal leading-tight' : 'whitespace-nowrap',
                      )}
                      // why a request did not go stays on the row after its toast has gone
                      title={notes?.[r.key]}
                      data-testid="find-open"
                      data-state={sent ? 'requested' : 'saved'}
                    >
                      {sent ? 'Request sent, open' : 'Saved, open'}
                    </Link>
                  ) : isWaiting ? (
                    <span
                      className="whitespace-nowrap text-[13px] text-ink-3"
                      title="Your LinkedIn connection request is waiting with them"
                      data-testid="find-requested"
                    >
                      Request sent
                    </span>
                  ) : null}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </TableBox>
  );
}
