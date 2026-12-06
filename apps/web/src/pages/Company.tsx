import { normalizeCompany, TARGET_STATUS_LABELS, type TargetCompany, type User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInView } from 'react-intersection-observer';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { askIntroKey, useAskIntro } from '../components/askIntro';
import { CompanyBackLink } from '../components/BackLink';
import { CompanyLogo } from '../components/CompanyLogo';
import { CompanyPeopleFound } from '../components/CompanyPeopleFound';
import { StepDrawers, useIntroAsks, useOpenDraft } from '../components/DraftDrawer';
import { ThroughFriends } from '../components/friends/ThroughFriends';
import { BestWaysIn } from '../components/map/BestWaysIn';
import { RouteBadge } from '../components/map/RouteBadge';
import { PersonRow } from '../components/PersonRow';
import { useStartWarmUp } from '../components/StartWarmUp';
import { TargetPlanCard } from '../components/TargetPlanCard';
import { db } from '../db/schema';
import { createBatch } from '../engine/batch';
import { startWarmUpOrOutreach } from '../engine/brief';
import { companyCounts, groupAlso, viaGroups } from '../engine/companyAsks';
import { hasWarmPath, longShots } from '../engine/companyFinds';
import { composeDraft } from '../engine/drafts';
import {
  COMPANY_TEAM_LABELS,
  type CompanyPerson,
  type CompanyReach,
  type CompanyTeam,
  reachCompany,
} from '../engine/graph';
import { setTargetStatus } from '../engine/settings';
import { taglineOf } from '../engine/tagline';
import { planForPosting } from '../engine/targetPlan';
import { orbitRunsWarmUp } from '../engine/warmupAuto';
import { strongestWaysIn } from '../engine/waysIn';
import { usePageName } from '../RouteTitle';
import { useSession } from '../state/session';
import { useShowReasoning } from '../state/showReasoning';
import {
  Avatar,
  Button,
  Card,
  cx,
  NotFound,
  PageHeader,
  Skeleton,
  SkeletonRows,
  StateCard,
  useToast,
  useWorking,
} from '../ui';

/** Rows drawn at first and each time the list's end scrolls into view: a big company never draws everyone at once. */
const PAGE = 40;

type Filter = 'all' | 'alumni' | CompanyTeam;

/**
 * A company as a target (plan 23 §4.2): who the student can reach there and how, grouped by team, each person with
 * the way in the Map shows and one button for it. The header sets the company as a target, or shows where the
 * application stands when it is one.
 */
export function CompanyPage() {
  const { id } = useParams();
  const { user, userId } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  // one slow click at a time on the page (planning, an intro request, a warm-up), each with its spinner
  const working = useWorking();
  const oneClick = useStartWarmUp();
  const { ask: askIntro } = useAskIntro(user, working);
  /** One ask to the one person who can introduce several people here: for the first, naming the rest. */
  const askGroup = async (group: CompanyPerson[]) => {
    const [lead, ...rest] = group;
    if (!lead?.route.path) return;
    await askIntro(
      lead.route.path.hops[0]!.toId,
      lead.person.id,
      lead.route.score,
      lead.route.path.hops,
      groupAlso(rest),
    );
  };
  // a message or an intro request started from a row opens over this page, and the row says where it stands
  const openDraft = useOpenDraft();
  const asks = useIntroAsks(user?.id);
  // null means "looked it up and it is not there", undefined means "still loading".
  const org = useLiveQuery(async () => (id ? ((await db.organizations.get(id)) ?? null) : null), [id]);
  // the tab says the company ("Stripe, Orbit"), not "Company, Orbit"
  usePageName(org?.name);
  // a target matches by its organization, or by name when it was added before it had one
  const tc = useLiveQuery(
    async () =>
      userId && org
        ? db.targetCompanies
            .where('userId')
            .equals(userId)
            .filter(
              (t) =>
                t.organizationId === org.id ||
                (!!normalizeCompany(t.nameRaw) && normalizeCompany(t.nameRaw) === org.nameNormalized),
            )
            .first()
            // null: not a target; undefined: still reading (the header waits instead of offering "Set as target")
            .then((t) => t ?? null)
        : undefined,
    [userId, org?.id],
  );
  const [reach, setReach] = useState<CompanyReach>();
  const [reachFailed, setReachFailed] = useState(false);
  // the plan for this target, newest first (plan 23 §4.1); a link that names one (Roles' "Find a way in", which plans
  // for the role it was opened on) shows that one, even when it names nobody yet
  const [params] = useSearchParams();
  const askedPlan = params.get('plan') ?? undefined;
  const plan = useLiveQuery(async () => {
    if (!tc) return undefined;
    const all = await db.targetPlans.where('targetCompanyId').equals(tc.id).toArray();
    return (
      (askedPlan ? all.find((p) => p.id === askedPlan) : undefined) ??
      all.sort((a, b) => b.builtAt.localeCompare(a.builtAt))[0] ??
      null
    );
  }, [tc?.id, askedPlan]);
  const planRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (askedPlan && plan?.id === askedPlan) planRef.current?.scrollIntoView?.({ block: 'start' });
  }, [askedPlan, plan?.id]);
  const [filter, setFilter] = useState<Filter>('all');
  useEffect(() => {
    if (!userId || !org) return;
    // an answer for the company this page showed before is dropped; a failure ends the skeleton
    let live = true;
    setReachFailed(false);
    reachCompany(userId, org.id)
      .then((r) => live && setReach(r))
      .catch(() => live && setReachFailed(true));
    return () => {
      live = false;
    };
  }, [userId, org?.id]);
  if (org === undefined)
    return (
      <div
        className="loading-in"
        role="status"
        aria-busy="true"
        aria-label="Loading"
        data-testid="company-loading"
      >
        <Skeleton className="h-6 w-48 mb-2" />
        <Skeleton className="h-3 w-64 max-w-full mb-8" />
        <SkeletonRows rows={6} divided />
      </div>
    );
  if (org === null)
    return (
      <NotFound
        title="We can't find that company"
        body="It may have been merged with another record, or the link is out of date."
        to="/people?view=companies"
        linkLabel="Back to companies"
      />
    );
  const setAsTarget = async () => {
    if (!user) return;
    // the target and its plan at once (plan 23 §4.2): who to write to there, and when
    await working.run('target', `Planning your way into ${org.name}…`, async () => {
      await planForPosting(user, { company: org.name, role: '' });
      toast.push({
        text: `${org.name} is a target now. Your plan is at the bottom of the page.`,
        tone: 'good',
      });
    });
  };
  const act = async (c: CompanyPerson) => {
    if (!user) return;
    if (c.action === 'ask' && c.route.path) {
      await askIntro(c.route.path.hops[0]!.toId, c.person.id, c.route.score, c.route.path.hops);
      return;
    }
    if (c.action === 'warm_up') {
      // Orbit can run the warm-up from the student's LinkedIn: it starts in one click, the button working meanwhile
      if (await orbitRunsWarmUp(user, c.person.id)) {
        await working.run(actKey(c), `Starting the warm-up with ${c.person.firstName}…`, async () => {
          await oneClick.start(c.person.id, 'reach');
        });
        return;
      }
      await working.run(actKey(c), `Writing to ${c.person.firstName}…`, async () => {
        const r = await startWarmUpOrOutreach(user, c.person.id, 'linkedin', 'reach');
        if (r.draft) openDraft(r.draft.id);
        else
          toast.push({
            text: `Warm-up started for ${c.person.firstName}. The first step is in Drafts.`,
            tone: 'good',
          });
      });
      return;
    }
    await working.run(actKey(c), `Writing to ${c.person.firstName}…`, async () => {
      const r = await composeDraft(user, c.person.id, 'outreach');
      if (r.kind === 'draft') openDraft(r.draft.id);
      // a cold contact's choice between a warm-up and writing now is made on their page
      else nav(`/people/${c.person.id}?draft=outreach`);
    });
  };
  return (
    <div data-testid="company-page">
      <CompanyBackLink />
      <StepDrawers />
      <PageHeader
        // the five status chips are wider than a phone leaves beside the name: they take their own row there
        stack
        title={
          <span className="inline-flex items-center gap-3">
            <CompanyLogo name={org.name} orgId={org.id} size={32} decorative />
            {org.name}
          </span>
        }
        subtitle={[org.industry, org.sizeBucket ? `${org.sizeBucket} people` : undefined, org.domains[0]]
          .filter(Boolean)
          .join(' · ')}
        actions={
          tc === undefined ? (
            <Skeleton className="h-9 w-28 rounded-full" />
          ) : tc ? (
            <TargetChips target={tc} />
          ) : (
            <Button
              variant="primary"
              onClick={setAsTarget}
              loading={working.busy === 'target'}
              data-testid="company-set-target"
            >
              Set as target
            </Button>
          )
        }
      />
      {reachFailed && !reach ? (
        <StateCard
          tone="problem"
          size="page"
          title="Could not work out who you can reach here"
          body="Orbit did not finish reading your routes into this company. Reloading the page tries again."
          action={{ label: 'Reload', onClick: () => window.location.reload(), look: 'secondary' }}
          secondary={{ label: 'Back to companies', to: '/people?view=companies' }}
          testId="company-reach-error"
        />
      ) : !reach ? (
        <SkeletonRows rows={6} divided testId="company-reach-loading" />
      ) : (
        <CompanyBody
          user={user}
          name={org.name}
          reach={reach}
          filter={filter}
          setFilter={setFilter}
          onAct={(c) => void act(c)}
          onAskGroup={(g) => void askGroup(g)}
          busy={working.busy}
          asks={asks}
        />
      )}
      {tc && plan === null && user && reach && reach.people.length > 0 && (
        <div className="mt-6">
          <Button
            onClick={() =>
              void working.run('plan', `Planning your way into ${org.name}…`, () =>
                planForPosting(user, {
                  company: org.name,
                  role: tc.role ?? '',
                  team: tc.team,
                  url: tc.postingUrl,
                }),
              )
            }
            loading={working.busy === 'plan'}
            data-testid="company-make-plan"
          >
            Plan my way in
          </Button>
        </div>
      )}
      {/* the plan only earns a place here when it names people to write to; where the application stands and the
          deadline are already at the top of the page */}
      {plan && (plan.steps.length > 0 || plan.id === askedPlan) && (
        <section ref={planRef} className="mt-8 scroll-mt-6" data-testid="company-plan-card">
          <h2 className="text-[16px] font-semibold mb-3">Who to write first</h2>
          <TargetPlanCard
            plan={plan}
            hideTarget
            hidePeopleFound={!!reach && !hasWarmPath(reach)}
            reviewHere
          />
        </section>
      )}
    </div>
  );
}

/** Where the application stands, one tap to change it. */
function TargetChips({ target }: { target: TargetCompany }) {
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Application"
      data-testid="company-target"
    >
      <span className="label-mono mr-1">Target</span>
      {(Object.keys(TARGET_STATUS_LABELS) as TargetCompany['status'][]).map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => void setTargetStatus(target.id, s)}
          aria-pressed={target.status === s}
          className={cx(
            'h-7 px-2.5 rounded-full border text-[12px] transition-colors pointer-coarse:h-11',
            target.status === s ? 'bg-ink text-white border-ink' : 'border-line text-ink-2 hover:bg-canvas-2',
          )}
          data-testid="company-target-status"
        >
          {TARGET_STATUS_LABELS[s]}
        </button>
      ))}
    </div>
  );
}

function CompanyBody({
  user,
  name,
  reach,
  filter,
  setFilter,
  onAct,
  onAskGroup,
  busy,
  asks,
}: {
  /** where each intro request made here stands, by "connector:target" */
  asks?: Map<string, 'drafted' | 'asked'>;
  user: User | undefined;
  name: string;
  reach: CompanyReach;
  filter: Filter;
  setFilter: (f: Filter) => void;
  onAct: (c: CompanyPerson) => void;
  /** one ask to the one person who can introduce all of these (best first) */
  onAskGroup: (people: CompanyPerson[]) => void;
  /** the `useWorking` key being worked on: that person's button spins */
  busy?: string;
}) {
  const people = reach.people;
  const counts = useMemo(() => {
    const m = new Map<CompanyTeam, number>();
    for (const c of people) m.set(c.team, (m.get(c.team) ?? 0) + 1);
    // biggest team first, Other always last
    return [...m].sort((a, b) => Number(a[0] === 'other') - Number(b[0] === 'other') || b[1] - a[1]);
  }, [people]);
  const shown = useMemo(
    () => people.filter((c) => (filter === 'all' ? true : filter === 'alumni' ? c.alum : c.team === filter)),
    [people, filter],
  );
  const navTo = useNavigate();
  // plan 38: the people shown that the student knows (a team chip narrows it) go to Send to many in one press. Someone
  // reached through another person is asked for through them, never written to in bulk
  const writable = useMemo(() => shown.filter((c) => c.route.kind === 'direct'), [shown]);
  const writeToAll = async () => {
    if (!user) return;
    const b = await createBatch(
      user,
      writable.map((c) => c.person.id),
      {
        name: `${filter === 'all' || filter === 'alumni' ? name : `${name} ${COMPANY_TEAM_LABELS[filter as CompanyTeam]}`}, ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
      },
    );
    navTo(`/send?batch=${b.id}`);
  };
  const groups = useMemo(() => {
    const order = counts.map(([t]) => t);
    const by = new Map<CompanyTeam, CompanyPerson[]>();
    for (const c of shown) by.set(c.team, [...(by.get(c.team) ?? []), c]);
    return order.filter((t) => by.has(t)).map((t) => ({ team: t, people: by.get(t)! }));
  }, [shown, counts]);
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [filter]);
  const { ref: more, inView } = useInView({ rootMargin: '400px' });
  useEffect(() => {
    if (inView) setLimit((l) => l + PAGE);
  }, [inView]);
  // one definition for each word, the Map's: "know" is any tie of the student's own (everyone the Map lists under "People
  // you know there"), "warm" a Warm tie or closer (the Map's "2 warm"), "through someone" a route past the first hop
  const { known, warm, through, alumni } = companyCounts(reach);
  // the strongest ways in, the same list in the same order as the Map's company panel and "Plan my way in"
  const ways = useMemo(() => strongestWaysIn(people), [people]);
  const reasons = useShowReasoning();
  // the people a route goes through are not at the company: read by id, for their names and photos
  const viaIds = useMemo(
    () => [
      ...new Set(ways.ways.flatMap((w) => w.entry.route.path?.hops.slice(0, -1).map((h) => h.toId) ?? [])),
    ],
    [ways],
  );
  const vias = useLiveQuery(() => db.people.bulkGet(viaIds), [viaIds.join(',')]);
  const viaById = useMemo(
    () => new Map((vias ?? []).flatMap((p) => (p ? [[p.id, p] as const] : []))),
    [vias],
  );
  const best = people.reduce<CompanyPerson | undefined>(
    (b, c) => (c.route.path && (!b || c.route.score > b.route.score) ? c : b),
    undefined,
  );
  // no warm path: the people Orbit finds there on LinkedIn are the page, without being asked
  if (!people.length && !reach.former.length) return <CompanyPeopleFound company={name} />;
  let drawn = 0;
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 @3xl:grid-cols-5 gap-4" data-testid="company-stats">
        <Stat
          label="You know there"
          value={known}
          why="People there you have any tie with, a LinkedIn connection included. The same people the Map lists under people you know there."
        />
        <Stat
          label="Warm there"
          value={warm}
          why="People there you know well enough to write to yourself: a Warm tie (40 out of 100) or closer."
        />
        <Stat
          label="Through someone"
          value={through}
          why="People there you don't know well, with someone you know who knows them. From your own records."
        />
        <Stat label="Alumni there" value={alumni} why="People there who went to your school." />
        <Stat
          label="Best route"
          value={best ? <RouteBadge path={best.route.path} testId="company-best-route" /> : 'None yet'}
          why="The strongest way in to anyone there, out of 100: your own tie when you write to them, the chance the intro happens when it goes through someone."
        />
      </dl>
      {/* first: the three strongest paths in (the Map's "Best ways in"), then everyone there by team */}
      {people.length > 0 && (
        <BestWaysIn
          className="max-w-[560px]"
          ways={ways}
          named={(id) => viaById.get(id)}
          reasons={reasons}
          askState={(viaId, targetId) => asks?.get(`${viaId}:${targetId}`)}
          onAsk={(w) => onAct(w.entry)}
          asking={(w) => !!busy && busy === actKey(w.entry)}
          onWrite={(w) => onAct(w.entry)}
          writing={(w) => !!busy && busy === actKey(w.entry)}
          onOpen={(id) => navTo(`/map?reach=${id}`)}
          // nothing warm: the people Orbit finds there on LinkedIn, without being asked
          fallback={<CompanyPeopleFound company={name} longShots={longShots(reach)} />}
        />
      )}
      {/* every way in is a long shot: the people to write to directly, under the routes that say so */}
      {(people.length === 0 || ways.warm > 0) && !hasWarmPath(reach) && (
        <CompanyPeopleFound
          company={name}
          weak={ways.warm > 0}
          longShots={ways.warm > 0 ? undefined : longShots(reach)}
        />
      )}
      {/* plan 29 §A1: "Through friends: 3 people", with names and how well the friend knows each */}
      <ThroughFriends user={user} target={{ company: name, domain: reach.org?.domains?.[0] }} />
      {people.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Team" data-testid="company-teams">
          <TeamChip on={filter === 'all'} onClick={() => setFilter('all')} label="All teams" />
          {counts.map(([t, n]) => (
            <TeamChip
              key={t}
              on={filter === t}
              onClick={() => setFilter(t)}
              label={`${COMPANY_TEAM_LABELS[t]} · ${n}`}
            />
          ))}
          {alumni > 0 && (
            <TeamChip on={filter === 'alumni'} onClick={() => setFilter('alumni')} label="Alumni only" />
          )}
          {writable.length >= 2 && user && (
            <Button
              size="sm"
              variant="secondary"
              className="ml-auto pointer-coarse:min-h-11"
              onClick={() => void writeToAll()}
              data-testid="company-write-all"
            >
              Write to the {writable.length} directly
            </Button>
          )}
        </div>
      )}
      <div className="space-y-4" data-testid="company-list">
        {groups.map((g) => {
          if (drawn >= limit) return null;
          const rows = g.people.slice(0, limit - drawn);
          drawn += rows.length;
          return (
            <section key={g.team} data-testid="company-group" data-team={g.team}>
              <h2 className="label-mono mb-1">
                {COMPANY_TEAM_LABELS[g.team]} · {g.people.length}
              </h2>
              <ul className="divide-y divide-line-2">
                {viaGroups(rows).map((item) =>
                  'group' in item ? (
                    <AskGroupRow
                      key={`ask:${item.group[0]!.route.via!.id}`}
                      group={item.group}
                      onAsk={() => onAskGroup(item.group)}
                      busy={!!busy && busy === actKey(item.group[0]!)}
                      label={actionLabel(item.group[0]!, asks)}
                    />
                  ) : (
                    <PersonRow
                      key={item.c.person.id}
                      person={item.c.person}
                      testId="company-person"
                      // who they say they are, else their title (and school for an alum): never the company again
                      sub={
                        taglineOf({ headline: item.c.person.headline }) ??
                        ([item.c.person.currentTitle, item.c.alum && schoolLine(item.c)]
                          .filter(Boolean)
                          .join(' · ') ||
                          undefined)
                      }
                      line={item.c.route.line}
                      badge={<RouteBadge path={item.c.route.path} />}
                      action={
                        <Button
                          size="sm"
                          variant={item.c.action === 'save' ? 'secondary' : 'primary'}
                          className="pointer-coarse:min-h-11"
                          onClick={() => onAct(item.c)}
                          loading={!!busy && busy === actKey(item.c)}
                          data-testid="company-person-action"
                        >
                          {actionLabel(item.c, asks)}
                        </Button>
                      }
                    />
                  ),
                )}
              </ul>
            </section>
          );
        })}
        {shown.length > limit && <div ref={more} className="h-8" aria-hidden />}
      </div>
      {reach.former.length > 0 && (
        <section data-testid="company-former">
          <h2 className="label-mono mb-1">Former employees you know · {reach.former.length}</h2>
          <ul className="divide-y divide-line-2">
            {reach.former.slice(0, 12).map((f) => (
              <PersonRow
                key={f.person.id}
                person={f.person}
                sub={taglineOf({
                  headline: f.person.headline,
                  title: f.person.currentTitle,
                  company: f.person.currentOrganizationRaw,
                })}
                line={f.endedAt ? `left ${f.endedAt.slice(0, 4)}` : 'worked there before'}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * One row for one person who is the way in to several here: who they are, the people listed, and the one ask. The
 * ask is for the first of them, with the others named in it, never the same button on every row.
 */
function AskGroupRow({
  group,
  onAsk,
  busy,
  label,
}: {
  group: CompanyPerson[];
  onAsk: () => void;
  busy: boolean;
  label: string;
}) {
  const via = group[0]!.route.via!;
  return (
    <li className="py-2.5" data-testid="company-ask-group" data-via-id={via.id}>
      <div className="flex items-start gap-3">
        <Avatar name={via.name} id={via.id} size={36} />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-[14px]" data-testid="company-ask-group-title">
            {via.name} can introduce you to {group.length} people
          </div>
          <div className="text-[12.5px] leading-[18px] text-ink-3" data-testid="company-ask-group-people">
            {group.map((c, i) => (
              <span key={c.person.id}>
                <Link
                  to={`/people/${c.person.id}`}
                  className="hover:underline"
                  title={c.person.currentTitle}
                  data-testid="company-ask-group-name"
                >
                  {c.person.displayName}
                </Link>
                {i < group.length - 1 ? ', ' : ''}
              </span>
            ))}
          </div>
        </div>
        <div className="shrink-0 self-center">
          <Button
            size="sm"
            variant="primary"
            className="pointer-coarse:min-h-11"
            onClick={onAsk}
            loading={busy}
            data-testid="company-person-action"
          >
            {label}
          </Button>
        </div>
      </div>
    </li>
  );
}

/** The `useWorking` key of a person's button: their intro request, or their warm-up. */
function actKey(c: CompanyPerson): string {
  return c.action === 'ask' && c.route.path
    ? askIntroKey(c.route.path.hops[0]!.toId, c.person.id)
    : `warm:${c.person.id}`;
}

function schoolLine(c: CompanyPerson): string | undefined {
  return c.person.school ?? 'Alum';
}

function actionLabel(c: CompanyPerson, asks?: Map<string, 'drafted' | 'asked'>): string {
  const first = c.person.firstName || c.person.displayName;
  if (c.action === 'ask') {
    // the request this button made: waiting to be read, or sent
    const state = c.route.path ? asks?.get(`${c.route.path.hops[0]!.toId}:${c.person.id}`) : undefined;
    if (state === 'asked') return `Asked ${c.route.via?.name ?? 'for an intro'}`;
    if (state === 'drafted') return `Review your ask to ${c.route.via?.name ?? 'them'}`;
    return `Ask ${c.route.via?.name ?? 'for an intro'}`;
  }
  if (c.action === 'warm_up') return 'Warm up';
  if (c.action === 'save') return 'Save';
  return `Write to ${first}`;
}

function TeamChip({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cx(
        'h-7 px-2.5 rounded-full border text-[12px] whitespace-nowrap transition-colors pointer-coarse:h-11 pointer-coarse:px-3.5',
        on ? 'bg-ink text-white border-ink' : 'border-line text-ink-2 hover:bg-canvas-2',
      )}
      data-testid="company-team-chip"
    >
      {label}
    </button>
  );
}

function Stat({ label, value, why }: { label: string; value: React.ReactNode; why: string }) {
  return (
    <div className="min-w-0" title={why}>
      <dt className="label-mono">{label}</dt>
      <dd className="text-[22px] tracking-[-0.02em] tabular leading-tight mt-1" data-testid="company-stat">
        {value}
      </dd>
    </div>
  );
}
