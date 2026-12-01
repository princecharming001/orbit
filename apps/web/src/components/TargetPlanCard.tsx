/**
 * The plan (plan 23 §4.1), one card wherever it opens (the Map, the company page, Discover, the chat home): the
 * posting in one line with its link and where the application stands, up to three people each with their role in
 * the plan, the way in as the Map shows it and the day, then Draft all three or Pick who. Nothing is drafted until
 * the student says so, and nothing is sent without their approval.
 */
import { normalizeCompany, type TargetPlan, type TargetPlanStep } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { planPathsWeak } from '../engine/companyFinds';
import { keptMatches } from '../engine/roles';
import { removeTargetCompany } from '../engine/settings';
import { draftPlan, makePlanTarget, postingLine, whenText } from '../engine/targetPlan';
import { useSession } from '../state/session';
import { Avatar, Button, Card, cx, useToast, useWorking } from '../ui';
import { CompanyLogo } from './CompanyLogo';
import { CompanyPeopleFound } from './CompanyPeopleFound';
import { RouteBadge } from './map/RouteBadge';
import { useOpenNextStep } from './people/NextStep';

const STEP_STATUS: Record<TargetPlanStep['status'], string | undefined> = {
  proposed: undefined,
  drafted: 'drafted, in Drafts',
  held: undefined,
  done: 'started',
};

export function TargetPlanCard({
  plan,
  className,
  hideTarget,
  hidePeopleFound,
  searchPeople = true,
  reviewHere,
}: {
  /** the page shows drafts in its own panel (it mounts StepDrawers): a drafted step is reviewed there, in place */
  reviewHere?: boolean;
  plan: TargetPlan;
  className?: string;
  /** the page already shows where the application stands and its deadline (the company page) */
  hideTarget?: boolean;
  /** the page already lists the people Orbit found at the company on LinkedIn (the company page) */
  hidePeopleFound?: boolean;
  /** false: show only who Orbit already found there, never search by itself (a chat answer looked already) */
  searchPeople?: boolean;
}) {
  const { user } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const openStep = useOpenNextStep();
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Claude writes each draft, which takes a few seconds: the button spins and a working toast says so meanwhile
  const { busy, run } = useWorking();
  // null: read, and the company is not one of the student's targets (a plan from "I'm applying to Stripe" in the
  // chat shows who can help without adding the target; the button below adds it)
  const targetRow = useLiveQuery(
    async () => (await db.targetCompanies.get(plan.targetCompanyId)) ?? null,
    [plan.targetCompanyId],
  );
  const target = targetRow ?? undefined;
  const people =
    useLiveQuery(
      async () =>
        new Map(
          (
            await db.people.bulkGet([
              ...plan.steps.map((s) => s.personId),
              ...plan.inPipeline.map((p) => p.personId),
            ])
          )
            .filter((p) => !!p)
            .map((p) => [p!.id, p!]),
        ),
      [plan.id, plan.builtAt],
    ) ?? new Map();
  const org = useLiveQuery(
    () => (target?.organizationId ? db.organizations.get(target.organizationId) : undefined),
    [target?.organizationId],
  );
  // the open roles Orbit found for the student at this company (Roles), so the plan and the roles meet
  const roles = useLiveQuery(async () => {
    if (!user) return 0;
    const key = normalizeCompany(plan.posting.company);
    return (await keptMatches(user.id)).filter(
      (r) =>
        r.match.status !== 'dismissed' &&
        r.match.state !== 'gone' &&
        !r.match.job.closedAt &&
        normalizeCompany(r.match.job.companyName) === key,
    ).length;
  }, [user?.id, plan.posting.company]);
  if (!user) return null;
  const now = new Date();
  const tz = user.timezone;
  const nameOf = (id: string) => people.get(id)?.firstName ?? 'them';
  const p = plan.posting;
  const open = plan.steps.filter((s) => s.status === 'proposed' || s.status === 'held');
  const draftAll = async (which?: string[]) => {
    const n = which?.length ?? open.length;
    await run(
      'draft',
      n === 1 ? `Writing to ${nameOf(which?.[0] ?? open[0]!.personId)}…` : 'Drafting your messages…',
      async () => {
        try {
          const r = await draftPlan(user, plan.id, which);
          toast.push({
            text:
              r.drafted === 0
                ? 'Nothing new to draft.'
                : `Drafted ${r.drafted === 1 ? 'one message' : `${r.drafted} messages`}${r.held ? `; ${r.held === 1 ? 'one waits' : `${r.held} wait`} for a reply first` : ''}. Nothing is sent until you approve it.`,
            tone: 'good',
            ttl: 7000,
            // the student stays with the plan: each drafted row has its own Review, and Drafts holds them all
            ...(r.drafted ? { action: { label: 'Review all in Drafts', onClick: () => nav('/inbox') } } : {}),
          });
        } finally {
          setPicking(false);
        }
      },
    );
  };
  const makeTarget = () =>
    run('target', `Adding ${p.company} to your targets…`, async () => {
      const made = await makePlanTarget(user, plan.id);
      if (!made) return;
      toast.push({
        text: `${p.company} is a target now.`,
        tone: 'good',
        ttl: 7000,
        action: { label: 'Undo', onClick: () => void removeTargetCompany(made.id) },
      });
    });
  const due = target?.deadline
    ? new Date(`${target.deadline}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : undefined;
  return (
    <Card padded className={cx('max-w-[560px] w-full', className)} data-testid="target-plan">
      <div className="flex items-start gap-3">
        <CompanyLogo name={p.company} orgId={target?.organizationId} size={32} decorative />
        <div className="min-w-0 flex-1">
          <div
            className="font-medium text-[14.5px] leading-snug"
            title="Who can help you get in, and what to send each. Nothing goes out until you approve it."
            data-testid="target-plan-title"
          >
            {postingLine(p) || p.company}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
            {p.url && (
              <a
                href={p.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline underline-offset-2 decoration-[#cfcdc9] hover:decoration-ink"
              >
                The posting <ExternalLink size={11} aria-hidden />
              </a>
            )}
            {!!roles && (
              <Link
                to={`/roles?q=${encodeURIComponent(p.company)}`}
                className="underline underline-offset-2 decoration-[#cfcdc9] hover:decoration-ink"
                data-testid="target-plan-roles"
              >
                {roles === 1 ? 'One open role' : `${roles} open roles`} for you at {p.company}
              </Link>
            )}
            {due && !hideTarget && <span className="text-ink-3">Due {due}</span>}
          </div>
        </div>
      </div>
      {targetRow === null && (
        // looking at a plan is not choosing the company: it joins the targets only on this click
        <div
          className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-ink-2"
          data-testid="target-plan-not-target"
        >
          <span>{p.company} is not one of your targets.</span>
          <Button
            size="sm"
            disabled={!!busy}
            loading={busy === 'target'}
            onClick={() => void makeTarget()}
            data-testid="target-plan-make-target"
          >
            Make {p.company} a target
          </Button>
        </div>
      )}
      {plan.steps.length === 0 && (
        <div className="mt-3" data-testid="target-plan-empty">
          <p className="text-[13px] text-ink-2">
            {!plan.cold && plan.inPipeline.length
              ? `Everyone Orbit would pick at ${p.company} is already in your pipeline.`
              : `Nobody you know is at ${p.company} yet.`}
          </p>
          {/* no warm path: Orbit looks on LinkedIn by itself; Search again is the only button left */}
          {(plan.cold || !plan.inPipeline.length) && !hidePeopleFound && (
            <CompanyPeopleFound
              company={p.company}
              search={searchPeople}
              againTestId="target-plan-find"
              className="mt-2.5"
            />
          )}
          {(plan.cold || !plan.inPipeline.length) && org && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={!!busy}
                onClick={() => nav(`/companies/${org.id}`)}
                data-testid="target-plan-company"
              >
                Open {p.company}
              </Button>
            </div>
          )}
        </div>
      )}
      {/* every pick is a long shot: the best people to write to directly lead, the picks stay under them */}
      {plan.steps.length > 0 && planPathsWeak(plan.steps) && !hidePeopleFound && (
        <CompanyPeopleFound
          company={p.company}
          search={searchPeople}
          weak
          againTestId="target-plan-find"
          className="mt-3"
        />
      )}
      <ul className="mt-3 divide-y divide-line-2">
        {plan.steps.map((s) => {
          const person = people.get(s.personId);
          const name = person?.displayName ?? s.found?.name ?? 'Someone';
          const path = s.route.hops?.length
            ? { hops: s.route.hops, score: s.route.score, band: s.route.band ?? 'possible' }
            : undefined;
          return (
            <li
              key={s.personId}
              className="py-2.5 flex items-start gap-3"
              data-testid="target-plan-step"
              data-person-id={s.personId}
            >
              {picking && (
                <input
                  type="checkbox"
                  className="mt-3 w-4 h-4"
                  checked={picked.has(s.personId)}
                  disabled={s.status !== 'proposed' && s.status !== 'held'}
                  onChange={(e) =>
                    setPicked((cur) => {
                      const next = new Set(cur);
                      if (e.target.checked) next.add(s.personId);
                      else next.delete(s.personId);
                      return next;
                    })
                  }
                  aria-label={`Draft for ${name}`}
                />
              )}
              <Avatar name={name} src={person?.photoUrl ?? s.found?.pictureUrl} id={s.personId} size={34} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {person ? (
                    <Link to={`/people/${person.id}`} className="font-medium text-[14px] hover:underline">
                      {name}
                    </Link>
                  ) : (
                    <span className="font-medium text-[14px]">{name}</span>
                  )}
                  <RouteBadge path={path} testId="target-plan-badge" />
                </div>
                <div className="text-[12.5px] text-ink-3 truncate">
                  {person?.currentTitle ?? s.found?.headline}
                </div>
                <div className="text-[12.5px] text-ink-2 mt-0.5" data-testid="target-plan-why">
                  {s.roleText} · {s.route.line}
                </div>
              </div>
              <div
                className="shrink-0 text-right text-[12px] text-ink-3 pt-0.5"
                data-testid="target-plan-when"
              >
                {s.status === 'drafted' && s.suggestionId ? (
                  reviewHere ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => openStep(s.suggestionId!)}
                      data-testid="target-plan-review"
                    >
                      Review
                    </Button>
                  ) : (
                    <Link
                      to={`/inbox?card=${s.suggestionId}`}
                      className="font-medium text-ink-2 underline underline-offset-2 hover:text-ink"
                      data-testid="target-plan-review"
                    >
                      Review in Drafts
                    </Link>
                  )
                ) : (
                  (STEP_STATUS[s.status] ?? whenText(s, nameOf, now, tz))
                )}
              </div>
            </li>
          );
        })}
        {plan.inPipeline.map((x) => (
          <li
            key={x.personId}
            className="py-2 flex items-center gap-3 text-[12.5px]"
            data-testid="target-plan-pipeline"
          >
            <Avatar
              name={people.get(x.personId)?.displayName ?? ''}
              src={people.get(x.personId)?.photoUrl}
              id={x.personId}
              size={24}
            />
            <span className="font-medium text-ink-2">{people.get(x.personId)?.displayName}</span>
            <span className="text-ink-3">{x.line}</span>
          </li>
        ))}
      </ul>
      {open.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {picking ? (
            <>
              <Button
                variant="primary"
                loading={busy === 'draft'}
                disabled={picked.size === 0}
                onClick={() => void draftAll([...picked])}
                data-testid="target-plan-draft-picked"
              >
                Draft {picked.size || ''}
              </Button>
              <Button variant="ghost" disabled={!!busy} onClick={() => setPicking(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                loading={busy === 'draft'}
                onClick={() => void draftAll()}
                data-testid="target-plan-draft-all"
              >
                {open.length === 3
                  ? 'Draft all three'
                  : open.length === 1
                    ? 'Draft it'
                    : `Draft all ${open.length === 2 ? 'two' : open.length}`}
              </Button>
              <Button
                disabled={!!busy}
                onClick={() => {
                  setPicked(new Set(open.map((s) => s.personId)));
                  setPicking(true);
                }}
                data-testid="target-plan-pick"
              >
                Pick who
              </Button>
            </>
          )}
        </div>
      )}
      {plan.more > 0 && org && (
        <Link
          to={`/companies/${org.id}`}
          className="mt-3 block text-[13px] text-ink-2 underline underline-offset-4 decoration-[#cfcdc9] hover:decoration-ink"
          data-testid="target-plan-more"
        >
          {plan.more} more {plan.more === 1 ? 'person' : 'people'} you can reach at {p.company}
        </Link>
      )}
    </Card>
  );
}
