import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { Users } from 'lucide-react';
import { Link } from 'react-router-dom';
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

/** Their LinkedIn page and their email: the address when there is one, else a way to look it up. */
function ProfileLinks({
  row: r,
  finding,
  onFindEmail,
}: {
  row: ResultRow;
  finding?: string;
  onFindEmail: (row: ResultRow) => void;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {r.linkedinUrl ? (
        <LinkedInMark url={r.linkedinUrl} name={r.name} testId="find-linkedin" />
      ) : (
        <span className="w-[18px]" />
      )}
      {r.email ? (
        <a
          href={`mailto:${r.email}`}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded hover:bg-canvas-2"
          title={
            r.emailConfidence === 'guess'
              ? `${r.email} (a guess, not confirmed)`
              : r.emailConfidence === 'pattern'
                ? `${r.email} (the company's usual pattern)`
                : r.email
          }
          aria-label={`Email ${r.name} at ${r.email}`}
          data-testid="find-email"
        >
          <GmailLogo />
        </a>
      ) : r.recommendationId || r.personId ? (
        // no address yet: the logo greyed out, and a click looks theirs up
        <button
          type="button"
          disabled={finding === r.key}
          onClick={() => onFindEmail(r)}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded hover:bg-canvas-2 disabled:cursor-wait [&:hover_svg]:opacity-70"
          title={
            r.emailStatus === 'not found'
              ? 'No email found yet. Click to look again'
              : r.emailStatus === 'could not check'
                ? 'Could not check just now. Click to try again'
                : 'Find their email'
          }
          aria-label={
            r.emailStatus === 'not found'
              ? `No email found for ${r.name} yet. Look again`
              : r.emailStatus === 'could not check'
                ? `Could not check for the email of ${r.name} just now. Try again`
                : `Find the email of ${r.name}`
          }
          data-testid={r.emailStatus === 'not found' ? 'find-email-none' : 'find-email-lookup'}
        >
          {finding === r.key ? <Spinner /> : <GmailLogo muted />}
        </button>
      ) : (
        <span
          className="inline-flex h-[22px] w-[22px] items-center justify-center"
          title="No email yet"
          role="img"
          aria-label="No email yet"
        >
          <GmailLogo muted />
        </span>
      )}
    </span>
  );
}

/** What the button on someone new does: a LinkedIn connection request, or only saving them to People. */
export type RowAction = 'connect' | 'save';

/**
 * The button says what it does. Connect, when a request can go: Orbit sends it from the student's own LinkedIn
 * (`canConnect`), the row has a LinkedIn profile, and they are not a connection already. Otherwise Save.
 */
export function rowAction(row: ResultRow, canConnect: boolean | undefined): RowAction {
  return canConnect && row.linkedinUrl && !row.connected ? 'connect' : 'save';
}

const isAdding = (adding: string | ReadonlySet<string> | undefined, key: string) =>
  typeof adding === 'string' ? adding === key : !!adding?.has(key);

/**
 * Search results as one sheet: who, their profile, the warm path, title, company, how well they match, and a column
 * for each criterion. Someone the student already has links to their page; someone new has one button, Connect (a
 * LinkedIn connection request, and they are saved to People) or Save (saved to People, nothing sent), and after it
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
  notes,
  waiting,
  finding,
  onFindEmail,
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
  /** the button on someone new was pressed: `action` is what it said it would do */
  onAdd: (row: ResultRow, action: RowAction) => void;
  /** Orbit can send a connection request from the student's own LinkedIn: the button on someone new is Connect */
  canConnect?: boolean;
  /** row keys a connection request went out for (or was already waiting): the row reads "Request sent" */
  requested?: Record<string, boolean>;
  /** row key → why a request did not go, in words; the row was saved instead */
  notes?: Record<string, string>;
  /** people the student already has with a connection request still waiting */
  waiting?: ReadonlySet<string>;
  finding?: string;
  onFindEmail: (row: ResultRow) => void;
  /**
   * Inside a chat card, where the table has about 700px: the name, with the job and company under it and the links
   * beside it, the path, the match, one small answer for each check, and the button. Everything that matters is in
   * view without scrolling sideways; the full sheet is one tap away in Discover.
   */
  compact?: boolean;
}) {
  // every row can be picked, and none is picked until the student picks it
  const allOn = rows.length > 0 && rows.every((r) => picked.has(r.key));
  const someOn = rows.some((r) => picked.has(r.key));
  // in a chat card, a match that is the same for everyone ("100%" when nothing was checked) says nothing: left out
  const showMatch = !compact || criteria.length > 0 || new Set(rows.map((r) => r.match)).size > 1;
  // and when everyone is someone the student knows, the path says how well, not "You know them" on every row
  const knowAll = !!compact && rows.length > 0 && rows.every((r) => r.path?.kind === 'direct');
  return (
    <TableBox data-testid="find-results">
      <Table>
        <thead>
          <tr>
            <Th className={compact ? 'min-w-[190px]' : 'min-w-[200px]'}>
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
            <Th className={compact ? 'min-w-[140px]' : 'min-w-[170px]'}>Paths</Th>
            {!compact && <Th>Title</Th>}
            {!compact && <Th>Company</Th>}
            {showMatch && <Th aria-sort="descending">Match</Th>}
            {compact && criteria.length > 0 && (
              // one small answer for each check, in the order the checks were asked: the words are on hover
              <Th
                title={
                  unchecked
                    ? 'Not checked yet: Orbit could not read each person against these.'
                    : criteria.map((c) => c.text).join('. ')
                }
                data-testid="find-checks-head"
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
            <Th className="w-px">
              <span className="sr-only">Connect or save</span>
            </Th>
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
                <Td>
                  <span className={cx('flex items-center min-w-0', compact ? 'gap-2' : 'gap-3')}>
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
                    <Avatar name={r.name} src={r.photoUrl} id={personId} size={24} />
                    <span
                      className="flex min-w-0 flex-col py-0.5 leading-tight"
                      style={compact ? { maxWidth: 190 } : undefined}
                    >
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
                        {compact && <ProfileLinks row={r} finding={finding} onFindEmail={onFindEmail} />}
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
                    </span>
                  </span>
                </Td>
                {!compact && (
                  <Td>
                    <ProfileLinks row={r} finding={finding} onFindEmail={onFindEmail} />
                  </Td>
                )}
                <Td>
                  <PathCell row={r} tieOnly={knowAll} />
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
                  <Td className="tabular-nums" data-testid="find-match">
                    {r.match}%
                  </Td>
                )}
                {compact ? (
                  criteria.length > 0 && (
                    <Td data-testid="find-checks">
                      <span className="flex items-center gap-1">
                        {r.checks.map((k) => (
                          <Thumb
                            key={k.id}
                            answer={k.answer}
                            label={criteria.find((c) => c.id === k.id)?.text}
                            detail={k.evidence?.replace(/^"|"$/g, '')}
                            size="sm"
                            testId="find-thumb"
                          />
                        ))}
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
                    'w-px',
                    isNew || added[r.key] || isWaiting
                      ? 'sticky right-0 bg-canvas group-hover/row:bg-canvas-2'
                      : 'text-right',
                  )}
                >
                  {isNew ? (
                    <Button
                      size="sm"
                      onClick={() => onAdd(r, action)}
                      disabled={isAdding(adding, r.key)}
                      title={
                        action === 'connect'
                          ? 'Send a LinkedIn connection request from your account and save them to People'
                          : 'Save them to People. Nothing is sent'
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
                      className="whitespace-nowrap text-[13px] font-medium underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink"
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
