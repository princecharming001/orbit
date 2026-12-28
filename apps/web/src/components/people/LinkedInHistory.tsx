/**
 * About, first: who they are, straight from their LinkedIn profile, for everyone Orbit has found on LinkedIn (the basic
 * context; Deep research below it goes further, from the web): their work history as a timeline (current role first,
 * each with the company's LinkedIn logo, dates and how long) and their schools. Their headline and city are in the
 * page's header already, so they are not repeated here. Orbit reads the full profile when their page opens (engine/enrichment, a bounded number a day). It
 * says it is reading only while a read is going; a read that could not happen says why (LinkedIn not connected,
 * today's reads used, LinkedIn asked to slow down) or offers to try again, and someone Orbit has not matched to a
 * LinkedIn profile says so plainly.
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { BriefcaseBusiness } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { enrichOnView, type RunResult } from '../../engine/enrichment';
import { readRecord } from '../../engine/enrichment/store';
import { byRecency, roleDates, roleSpan, uniqueAffiliations } from '../../engine/roleDates';
import { useSession } from '../../state/session';
import { relDate, StateCard, type StateTone } from '../../ui';
import { CompanyLogo } from '../CompanyLogo';

/** What the last read of this page came to, when it did not read the profile. */
interface Why {
  text: string;
  /** the short title when this is the section's whole state (no history to show) */
  title: string;
  tone: StateTone;
  retry?: boolean;
  connect?: boolean;
  /** nothing the student can do about it: beside the history it is a tooltip on the heading, never a line */
  quiet?: string;
}
function whyNotRead(r: RunResult, first: string): Why {
  if (r.noLinkedIn)
    return {
      text: `Connect LinkedIn to see ${first}'s full work history.`,
      title: 'LinkedIn is not connected',
      tone: 'locked',
      connect: true,
    };
  // a daily limit or a pause needs nothing from the student: said only where there is no history to show, in a line
  if (r.limited)
    return {
      text: 'Orbit reads it tomorrow.',
      title: `${first}'s LinkedIn is not read yet`,
      tone: 'empty',
      quiet: `Orbit has read as many LinkedIn profiles as it can today. It reads ${first}'s tomorrow.`,
    };
  if (r.stopped)
    return {
      text: /tomorrow/i.test(r.stopped) ? 'Orbit reads it tomorrow.' : r.stopped,
      title: `${first}'s LinkedIn is not read yet`,
      tone: 'empty',
      quiet: r.stopped,
    };
  return {
    text: `Couldn't read ${first}'s LinkedIn just now.`,
    title: `Could not read ${first}'s LinkedIn`,
    tone: 'problem',
    retry: true,
  };
}

/** One job or school: its logo, what and where, and the dates level at the end of the line (how long is on hover). */
function HistoryRow({
  name,
  orgId,
  main,
  sub,
  when,
  long,
  testId,
}: {
  name: string;
  orgId?: string;
  main: string;
  sub?: string;
  when?: string;
  long?: string;
  testId?: string;
}) {
  return (
    <li className="flex items-center gap-3.5" data-testid={testId}>
      <CompanyLogo name={name} orgId={orgId} size={40} decorative />
      <div className="min-w-0 flex-1 @xl:flex @xl:items-center @xl:gap-6">
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-medium leading-snug">{main}</div>
          {sub && <div className="text-[14px] text-ink-2 leading-snug">{sub}</div>}
        </div>
        {when && (
          <div className="shrink-0 text-[13.5px] text-ink-3 tabular" title={long}>
            {when.replace('Present', 'now')}
          </div>
        )}
      </div>
    </li>
  );
}

export function LinkedInHistory({ person }: { person: Person }) {
  const now = new Date();
  const { user } = useSession();
  // null: no record yet; undefined: still loading
  const rec = useLiveQuery(async () => (await readRecord(person.id)) ?? null, [person.id]);
  const [attempt, setAttempt] = useState(0);
  const [run, setRun] = useState<{ personId: string; result?: RunResult }>();
  // a retry in flight: the failed state stays where it is and its button spins, instead of the section blinking
  const [retried, setRetried] = useState<{ personId: string; why: Why }>();
  const affs =
    useLiveQuery(() => db.affiliations.where('personId').equals(person.id).toArray(), [person.id]) ?? [];
  // LinkedIn's own history when Orbit has read it; what other sources said otherwise
  const linkedin = affs.filter((a) => a.source === 'linkedin_profile');
  const shown = uniqueAffiliations(linkedin.length ? linkedin : affs);
  const work = shown.filter((a) => a.kind === 'employment').sort(byRecency);
  const schools = shown.filter((a) => a.kind === 'education').sort(byRecency);
  // their full profile is not read yet, but the school they are known by is on file
  const knownSchool = schools.length ? undefined : person.school;
  const onLinkedIn = !!(person.linkedinMemberId || person.linkedinSlug || person.linkedinUrl);
  const first = person.firstName || person.displayName;
  const readAt = rec?.profileAt;
  // read the profile when the tab opens (the page asked too: both get the same read), and again on Try again
  useEffect(() => {
    if (!user || !onLinkedIn || rec === undefined) return;
    let live = true;
    setRun({ personId: person.id });
    void enrichOnView(user, person.id).then((result) => {
      if (!live) return;
      setRun({ personId: person.id, result });
      setRetried(undefined);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person.id, user?.id, onLinkedIn, rec === undefined, attempt]);
  const mine = run?.personId === person.id ? run : undefined;
  const retrying = retried?.personId === person.id && !readAt && !mine?.result;
  const reading = onLinkedIn && !readAt && (rec === undefined || !mine?.result) && !retrying;
  const why = retrying
    ? retried.why
    : onLinkedIn && !readAt && mine?.result
      ? whyNotRead(mine.result, first)
      : undefined;
  const retry = () => {
    if (why) setRetried({ personId: person.id, why });
    setAttempt((n) => n + 1);
  };

  const status = (
    <span className="text-[12px] text-ink-3" data-testid="linkedin-history-status">
      {reading ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-ink-3 animate-pulse" aria-hidden />
          Reading {first}'s LinkedIn…
        </span>
      ) : why && (why.retry || why.connect) ? (
        // only the action stays beside the history; why is on hover
        <span data-testid="linkedin-history-why" title={why.text}>
          {why.retry && (
            <button
              type="button"
              className="underline underline-offset-2 hover:text-ink"
              onClick={retry}
              disabled={retrying}
              data-testid="linkedin-history-retry"
            >
              Try again
            </button>
          )}
          {why.connect && (
            <Link to="/settings/integrations" className="underline underline-offset-2 hover:text-ink">
              Connect LinkedIn
            </Link>
          )}
        </span>
      ) : (
        ''
      )}
    </span>
  );
  // how fresh the history is, or why it is not newer: on hover over the heading
  const freshness = readAt ? `Read from LinkedIn ${relDate(readAt, now)}` : (why?.quiet ?? why?.text);
  return (
    <section className="space-y-8" data-testid="linkedin-history">
      {/* how fresh the history is, beside the first title (alone when there is no history yet) */}
      {!work.length && reading && <div className="flex items-baseline justify-between gap-3">{status}</div>}
      {/* no history because the profile could not be read: one state that says why and what to do about it */}
      {!work.length && !reading && why && (
        <StateCard
          tone={why.tone}
          size="inline"
          title={why.title}
          body={why.retry ? 'LinkedIn did not answer just now.' : why.text}
          action={
            why.retry
              ? { label: 'Try again', onClick: retry, loading: retrying, testId: 'linkedin-history-retry' }
              : why.connect
                ? { label: 'Connect LinkedIn', to: '/settings/integrations' }
                : undefined
          }
          busy={retrying}
          testId="linkedin-history-why"
        />
      )}
      {work.length > 0 && (
        <div>
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="section-title" title={freshness} data-testid="linkedin-experience-title">
              Career
            </h2>
            {status}
          </div>
          <ol className="space-y-5" data-testid="linkedin-experience">
            {work.map((a) => (
              <HistoryRow
                key={a.id}
                name={a.nameRaw}
                orgId={a.organizationId}
                main={a.title ?? a.nameRaw}
                sub={a.title ? a.nameRaw : undefined}
                when={roleDates(a)}
                long={roleSpan(a, now)}
                testId="linkedin-role"
              />
            ))}
          </ol>
        </div>
      )}
      {(schools.length > 0 || knownSchool) && (
        <div>
          <h2 className="section-title mb-4">Education</h2>
          <ul className="space-y-5" data-testid="linkedin-education">
            {schools.map((a) => (
              <HistoryRow
                key={a.id}
                name={a.nameRaw}
                orgId={a.organizationId}
                main={a.nameRaw}
                sub={[a.degree, a.field].filter(Boolean).join(', ') || undefined}
                when={roleDates(a)}
              />
            ))}
            {knownSchool && <HistoryRow name={knownSchool} main={knownSchool} />}
          </ul>
        </div>
      )}
      {!reading && !why && !work.length && !schools.length && !knownSchool && (
        <StateCard
          tone="empty"
          size="inline"
          icon={BriefcaseBusiness}
          title={onLinkedIn ? 'No work history yet' : `${first} is not matched to LinkedIn yet`}
          body={
            onLinkedIn
              ? `LinkedIn shows no work history for ${first}.`
              : 'Add their LinkedIn link to see their work history here.'
          }
          testId="linkedin-history-empty"
        />
      )}
    </section>
  );
}
