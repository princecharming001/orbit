import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { Users } from 'lucide-react';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { connectOrWrite } from '../../engine/connectRequest';
import type { CriterionForm, ResultRow } from '../../engine/peopleSearch';
import { Avatar, Button, cx, GmailLogo, LinkedInMark, PickCircle, Spinner } from '../../ui';
import { Bars, Clip, Table, TableBox, Td, Th, Thumb, Tr } from '../../ui/table';
import { CompanyLogo } from '../CompanyLogo';
import { ContactLine, firstWrote, pickable, WROTE_HEADING } from './ContactBits';

/**
 * How close, in the words the Map, Roles and the person page use ("Faint tie", "Light tie", "Warm tie", "Strong tie",
 * "Close tie"): the path's bars read as the score each stands for (the same rule as engine/roles' tieWords, kept here
 * so a table in a chat card does not load the Roles page's code).
 */
export function pathTieWords(level: number): string {
  const score = [0, 20, 40, 60, 80][level] ?? 20;
  return `${TIE_BAND_LABELS[tieBand(score)]} tie`;
}

function PathCell({ row }: { row: ResultRow }) {
  const p = row.path;
  // nobody the student knows leads to them, and no shared school or company either: said, not left blank
  if (!p)
    return (
      <span className="text-ink-3" data-testid="result-path-none">
        No one yet
      </span>
    );
  const strength = pathTieWords(p.level);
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
function ProfileLinks({
  row: r,
  finding,
  onEmail,
}: {
  row: ResultRow;
  finding?: string;
  onEmail: (row: ResultRow) => void;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {r.linkedinUrl ? (
        <LinkedInMark url={r.linkedinUrl} name={r.name} testId="find-linkedin" />
      ) : (
        <span className="w-[18px]" />
      )}
      <MailMark
        name={r.name}
        email={r.email}
        emailConfidence={r.emailConfidence}
        emailStatus={r.emailStatus}
        canFind={!!(r.recommendationId || r.personId)}
        busy={finding === r.key}
        onPress={() => onEmail(r)}
      />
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
  /** the mail mark was pressed: Orbit's own draft to them opens, after the address is looked up when there is none */
  onEmail: (row: ResultRow) => void;
}) {
  // every row can be picked, and none is picked until the student picks it
  const allOn = rows.length > 0 && pickable(rows).every((r) => picked.has(r.key));
  const headed = firstWrote(rows);
  const someOn = rows.some((r) => picked.has(r.key));
  return (
    <TableBox data-testid="find-results">
      <Table>
        <thead>
          <tr>
            <Th className="min-w-[200px]">
              <span className="flex items-center gap-3">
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
            <Th>Profiles</Th>
            <Th className="min-w-[170px]">Paths</Th>
            <Th>Title</Th>
            <Th>Company</Th>
            <Th aria-sort="descending">Match</Th>
            {criteria.map((c) => (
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
              <Fragment key={r.key}>
                {r.key === headed && (
                  <tr data-testid="find-wrote-heading">
                    <td
                      colSpan={7 + criteria.length}
                      className="border-b border-line-2 px-3 pb-1.5 pt-4 text-[12px] font-medium text-ink-3"
                    >
                      {WROTE_HEADING}
                    </td>
                  </tr>
                )}
                <Tr data-testid="find-result" data-own={r.personId ? 'true' : 'false'}>
                  <Td className={r.contact && 'py-1.5'}>
                    <span className="flex items-center min-w-0 gap-3">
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
                      <span className="flex min-w-0 flex-col py-0.5 leading-tight">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {personId ? (
                            <Link
                              to={`/people/${personId}`}
                              className="truncate font-medium hover:underline max-w-[260px]"
                              title={r.evidence ?? r.name}
                              data-testid="find-name"
                            >
                              {r.name}
                            </Link>
                          ) : (
                            <span
                              className="truncate font-medium max-w-[260px]"
                              title={r.evidence ?? r.name}
                              data-testid="find-name"
                            >
                              {r.name}
                            </span>
                          )}
                        </span>
                        {r.headline && (
                          // the line under their name on LinkedIn: who they say they are
                          <span
                            className="mt-0.5 truncate text-[12px] font-normal text-ink-3 max-w-[260px]"
                            title={r.headline}
                            data-testid="find-headline"
                          >
                            {r.headline}
                          </span>
                        )}
                        <ContactLine row={r} />
                      </span>
                    </span>
                  </Td>
                  <Td>
                    <ProfileLinks row={r} finding={finding} onEmail={onEmail} />
                  </Td>
                  <Td>
                    <PathCell row={r} />
                  </Td>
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
                  <Td className="tabular-nums" data-testid="find-match">
                    {r.match}%
                  </Td>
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
                    {isNew && sending?.has(r.key) ? (
                      <span
                        className="whitespace-nowrap text-[13px] font-medium text-ink-2"
                        title="Your LinkedIn connection request is on its way"
                        data-testid="find-requested"
                        data-state="sending"
                      >
                        Request sent
                      </span>
                    ) : isNew && isAdding(adding, r.key) ? (
                      // saved on the press: the link to their page follows as soon as the save has answered
                      <span
                        className="whitespace-nowrap text-[13px] font-medium text-ink-2"
                        data-testid="find-saving"
                      >
                        Saved
                      </span>
                    ) : isNew ? (
                      <Button
                        size="sm"
                        onClick={(e) => onAdd(r, action, e.currentTarget)}
                        title={
                          action === 'connect'
                            ? 'Write a note and a follow up, then send a LinkedIn connection request from your account'
                            : 'Add them to People, under To contact. Nothing is sent'
                        }
                        data-testid="find-add"
                        data-action={action}
                      >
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
              </Fragment>
            );
          })}
        </tbody>
      </Table>
    </TableBox>
  );
}
