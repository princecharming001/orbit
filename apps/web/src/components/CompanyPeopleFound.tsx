/**
 * The people at a company the student has no warm path into, found on LinkedIn by Orbit without being asked
 * (state/companyPeople.ts): the default wherever a company has nobody in the network, shown in place. Each row has a
 * photo, the name (it opens their LinkedIn profile), the role, how far out they are, Alum when so, and one action:
 * Warm up (when Orbit can run warm-ups) or Write first message, or Ask {mutual} when LinkedIn names a connection the
 * two share. A quiet Save adds them to People without a pipeline card. Nobody joins Orbit until one of those.
 */
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { addCompanyFind, type CompanyFind, startFromCompanyFind } from '../engine/companyFinds';
import { FROM_FILE_LINE } from '../engine/linkedinFile';
import { taglineOf } from '../engine/tagline';
import { type CompanyPeople, useCompanyPeople } from '../state/companyPeople';
import { useLinkedInFile } from '../state/linkedinFile';
import { useSession } from '../state/session';
import { Avatar, Button, ButtonLink, cx, SkeletonRows, useToast, useWorking } from '../ui';
import { useAskIntro } from './askIntro';
import { useStartWarmUp } from './StartWarmUp';

/** Rows shown before "Show all". */
const SHOWN = 6;

const DEGREE: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd' };

export function CompanyPeopleFound({
  company,
  enabled = true,
  search = true,
  againTestId = 'company-people-again',
  longShots,
  weak,
  className,
  testId = 'company-people-found',
}: {
  /** there are ways in, all faint (said by `longShots` too): the list says it leads because of that */
  weak?: boolean;
  company: string;
  /**
   * the faint ways in, when there are some (engine/companyFinds longShots): the list leads, and each is said once under
   * it ("You know all five only slightly.", "A long shot: Anika knows Blaise a little.")
   */
  longShots?: string[];
  /** false while the company has a warm path (or that is not known yet): nothing is looked up */
  enabled?: boolean;
  /** false: show only what Orbit already found (a chat answer looked already), never search by itself */
  search?: boolean;
  /** the test id of Search again (the plan card keeps its own) */
  againTestId?: string;
  className?: string;
  testId?: string;
}) {
  const found = useCompanyPeople(company, { enabled, search });
  if (found.status === 'idle') return null;
  return (
    <section className={cx('min-w-0', className)} data-testid={testId} data-status={found.status}>
      <CompanyPeopleBody found={found} againTestId={againTestId} weak={weak ?? !!longShots?.length} />
      {longShots?.map((l) => (
        <p key={l} className="mt-2 text-[12.5px] text-ink-3" data-testid="company-people-longshot">
          {l}.
        </p>
      ))}
    </section>
  );
}

/** The list for a lookup already in hand (a page that holds the hook itself). */
export function CompanyPeopleBody({
  found,
  againTestId,
  weak,
}: {
  found: CompanyPeople;
  againTestId?: string;
  /** there are ways in, all faint: the list says it leads because of that */
  weak?: boolean;
}) {
  const name = found.company;
  // the LinkedIn file is in: its people are what is shown, and connecting adds search beyond it (never "not connected")
  const { user } = useSession();
  const fromFile = useLinkedInFile(user?.id);
  const again = found.canSearchAgain ? (
    <Button
      size="sm"
      variant="ghost"
      className="pointer-coarse:min-h-11"
      onClick={() => void found.searchAgain()}
      data-testid={againTestId}
    >
      Search again
    </Button>
  ) : undefined;
  switch (found.status) {
    case 'idle':
      return null;
    case 'not_connected':
      return (
        <Quiet
          testId="company-people-connect"
          action={
            <ButtonLink
              to="/settings/integrations"
              size="sm"
              variant="secondary"
              data-testid="company-people-connect-action"
            >
              Connect
            </ButtonLink>
          }
        >
          {fromFile ? FROM_FILE_LINE : `Connect LinkedIn and Orbit finds people at ${name}.`}
        </Quiet>
      );
    case 'budget':
      return found.people.length ? (
        <Rows found={found} weak={weak} />
      ) : (
        <Quiet testId="company-people-budget">
          Orbit has used today's LinkedIn searches. It looks for people at {name} tomorrow.
        </Quiet>
      );
    case 'error':
      return found.people.length ? (
        <Rows found={found} weak={weak} />
      ) : (
        <Quiet testId="company-people-error" action={again}>
          LinkedIn could not be searched just now.
        </Quiet>
      );
    case 'not_looked':
      return (
        <Quiet
          testId="company-people-not-looked"
          action={
            found.canSearchAgain ? (
              <Button
                size="sm"
                variant="secondary"
                className="pointer-coarse:min-h-11"
                onClick={() => void found.searchAgain()}
                data-testid={againTestId}
              >
                Find people
              </Button>
            ) : undefined
          }
        >
          Orbit has not looked for people at {name} on LinkedIn yet.
        </Quiet>
      );
    case 'none':
      return (
        <Quiet testId="company-people-none" action={again}>
          Orbit found nobody at {name} on LinkedIn yet. It looks again next week.
        </Quiet>
      );
    default:
      // looking, or the answer is in and its rows are still being read: never an empty box
      return found.status === 'searching' || !found.people.length ? (
        <div aria-busy="true" data-testid="company-people-searching">
          <p className="text-[13px] text-ink-3 mb-1">Finding people at {name}…</p>
          <SkeletonRows rows={3} avatar={34} divided />
        </div>
      ) : (
        <Rows found={found} weak={weak} />
      );
  }
}

/**
 * One calm line and at most one quiet action: flat on the page, no box. Kept small and local so the shared empty and
 * error state can replace it.
 */
function Quiet({ children, action, testId }: { children: ReactNode; action?: ReactNode; testId: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid={testId}>
      <p className="text-[13.5px] text-ink-2">{children}</p>
      {action}
    </div>
  );
}

function Rows({ found, weak }: { found: CompanyPeople; weak?: boolean }) {
  const { user } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const working = useWorking();
  const { ask } = useAskIntro(user, working);
  const { start: startWarmUp } = useStartWarmUp();
  const [all, setAll] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const shown = all ? found.people : found.people.slice(0, SHOWN);
  if (!user) return null;
  const first = (f: CompanyFind) => f.name.trim().split(/\s+/)[0] ?? f.name;
  // each row runs on its own: a press answers in that row at once, and the other rows stay pressable meanwhile
  const run = async (key: string, fn: () => Promise<void>) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setPending((s) => new Set(s).add(key));
    try {
      await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      toast.push({ text: m && m.length < 160 ? m : 'That did not work. Try again.', tone: 'bad' });
    } finally {
      inFlight.current.delete(key);
      setPending((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
    }
  };
  const start = (f: CompanyFind, step: 'warm_up' | 'write') =>
    run(`cf:${f.memberId}`, async () => {
      const r = await startFromCompanyFind(user, f, step);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      if (r.oneClick) {
        await startWarmUp(r.personId, 'reach');
        return;
      }
      if (r.draftId) nav(`/people/${r.personId}?open=${r.draftId}`);
      else
        toast.push({
          text: `Warm-up started for ${first(f)}. The first step is in Drafts.`,
          tone: 'good',
        });
    });
  const save = (f: CompanyFind) =>
    run(`cfs:${f.memberId}`, async () => {
      const r = await addCompanyFind(user, f, { pipeline: false });
      toast.push(
        r.ok ? { text: `Saved ${first(f)} to People.`, tone: 'good' } : { text: r.message, tone: 'bad' },
      );
    });
  const askThrough = async (f: CompanyFind) => {
    const via = f.through?.personId;
    if (!via) return;
    // asking for the intro is the step: only now do they join People (no pipeline card; the ask is in Drafts)
    const r = await addCompanyFind(user, f, { pipeline: false });
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      return;
    }
    await ask(via, r.personId, 0.5);
  };
  return (
    <div data-testid="company-people-list">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1">
        <h3 className="text-[13.5px] font-medium whitespace-nowrap">People at {found.company}</h3>
        <span className="text-[12.5px] text-ink-3" data-testid="company-people-why">
          {weak
            ? 'No strong way in, so these are the best people to write to directly'
            : 'On LinkedIn, best fit for your goals first'}
        </span>
      </div>
      <ul className="divide-y divide-line-2">
        {shown.map((f) => {
          const starting = pending.has(`cf:${f.memberId}`);
          const saving = pending.has(`cfs:${f.memberId}`);
          const viaFirst = f.through?.firstName;
          return (
            <li
              key={f.memberId}
              className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2"
              data-testid="company-people-row"
              data-member-id={f.memberId}
            >
              <div className="flex items-start gap-3 min-w-0 flex-1 basis-56">
                <Avatar name={f.name} src={f.pictureUrl} id={f.personId} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {f.profileUrl ? (
                      <a
                        href={f.profileUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-[14px] hover:underline truncate"
                        data-testid="company-people-name"
                      >
                        {f.name}
                      </a>
                    ) : (
                      <span className="font-medium text-[14px] truncate" data-testid="company-people-name">
                        {f.name}
                      </span>
                    )}
                    {f.distance && DEGREE[f.distance] && (
                      <span className="text-[12px] text-ink-3 tabular" data-testid="company-people-degree">
                        {DEGREE[f.distance]}
                      </span>
                    )}
                    {f.alum && (
                      <span className="text-[12px] text-ink-2" data-testid="company-people-alum">
                        Alum
                      </span>
                    )}
                  </div>
                  {/* who they say they are: the whole headline, not only the role read from it */}
                  <div className="text-[12.5px] text-ink-3 truncate" data-testid="company-people-line">
                    {taglineOf({ headline: f.headline, title: f.title })}
                  </div>
                  {f.through && (
                    <div className="text-[12.5px] text-ink-2 mt-0.5" data-testid="company-people-through">
                      Through {viaFirst}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 ml-auto">
                {f.personId ? (
                  <Link
                    to={`/people/${f.personId}`}
                    className="text-[13px] text-ink-2 underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink pointer-coarse:min-h-11 inline-flex items-center"
                    data-testid="company-people-open"
                  >
                    In your People
                  </Link>
                ) : starting || saving ? (
                  <span
                    className="text-[13px] text-ink-3 shimmer pointer-coarse:min-h-11 inline-flex items-center"
                    role="status"
                    data-testid="company-people-starting"
                  >
                    {saving ? 'Saving…' : found.warmUp ? 'Starting warm-up…' : 'Writing…'}
                  </span>
                ) : (
                  <>
                    {f.through?.personId ? (
                      <Button
                        size="sm"
                        variant="primary"
                        className="pointer-coarse:min-h-11"
                        onClick={() => void askThrough(f)}
                        data-testid="company-people-ask"
                      >
                        Ask {viaFirst}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        className="pointer-coarse:min-h-11"
                        onClick={() => void start(f, found.warmUp ? 'warm_up' : 'write')}
                        data-testid="company-people-action"
                      >
                        {found.warmUp ? 'Warm up' : 'Write first message'}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="pointer-coarse:min-h-11"
                      onClick={() => void save(f)}
                      data-testid="company-people-save"
                    >
                      Save
                    </Button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {found.people.length > SHOWN && !all && (
        <button
          type="button"
          className="mt-1 text-[12.5px] text-ink-2 underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink pointer-coarse:min-h-11"
          onClick={() => setAll(true)}
          data-testid="company-people-more"
        >
          Show all {found.people.length}
        </button>
      )}
    </div>
  );
}
