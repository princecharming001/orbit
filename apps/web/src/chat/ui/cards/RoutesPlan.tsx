/**
 * The warm routes to the people the student asked about, one block each, drawn with the Map's own route cards: the
 * person once (their name opens their profile, the Map link opens them on the Map), then the ways in. Someone the
 * student knows (a Warm tie or better) leads with that: "You know them", their tie as the Map's ring, and Draft message.
 * The routes through others follow as "Other ways in", the best opened as a timeline from You to them with "Ask Jai
 * for an intro", the rest one line each that open on a click, one open at a time, at most three before "2 more".
 *
 * The rings are the tool's own numbers through the Map's StrengthRing: the same route reads the same number and word
 * as on the Map. Nothing here scores a route again.
 *
 * `place` says where a button's draft goes: `inline` writes it right under the person (the side panel, and the card for
 * several people), `panel` opens it beside the chat (one person's card in the thread), as each did before.
 *
 * Shown while the routes are still coming back too: each person is named at once and filled in when their routes
 * arrive (the panel builds the same card from what has finished so far).
 */
import type { OutboundMessage, Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, Loader2, Map as MapIcon } from 'lucide-react';
import { type ReactNode, useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { routeScore } from '../../../components/map/RouteBadge';
import { RouteCard } from '../../../components/map/RouteCard';
import { StrengthRing } from '../../../components/map/StrengthRing';
import { db } from '../../../db/schema';
import { routeBand, type WarmReachPath } from '../../../engine/graph';
import { introWay } from '../../../engine/warmIntros';
import { useShowReasoning } from '../../../state/showReasoning';
import { Avatar, Button } from '../../../ui';
import { type ResultEnvelope, tapActionId } from '../../types';
import type { ToolBlock } from '../threadStore';
import { askForIntro, writeTo } from './next';
import { type NextStep, StepRunnerContext } from './parts';
import { type CardActions, ResultCard, WarmIntros } from './ResultCard';
import { DraftItem, type DraftText, textOf, useDraftSender } from './SendList';
import { type RouteView, readDraft, readRoutes, unpack, type WarmIntro } from './shapes';
import { useStepGo } from './stepGo';
import { rowsFrom } from './steps';

type Entry = ReturnType<typeof readRoutes>;

/** A person still being looked up (the panel is open on the run), or one whose routes are back. */
export type Slot = { waiting: string } | { entry: Entry };

/** routes_many as the card draws it: each person in the order asked, the ones still coming named. */
export function readSlots(d: unknown): Slot[] {
  const o = (unpack(d) ?? {}) as { people?: unknown };
  const people = Array.isArray(o.people) ? o.people : [];
  return people.flatMap((x): Slot[] => {
    const w = (x as { waiting?: unknown } | null)?.waiting;
    if (typeof w === 'string') return [{ waiting: w }];
    const entry = readRoutes(x);
    return entry.to ? [{ entry }] : [];
  });
}

/** The routes a block shows before "2 more". */
export const ROUTES_SHOWN = 3;

/** The least tie score that is a Warm tie: the student knows them, so they write to them first. */
const WARM_TIE = 40;

/** One way in, in the Map's shape, with who to ask and what the Warm-intro service says of it. */
export interface PlanRoute {
  key: string;
  path: WarmReachPath;
  /** the first person on the route, to ask for the intro (the Warm-intro service's own id for them when it has one) */
  via?: { id?: string; name: string };
  /** the same introducer in the Warm-intro service's intros: said on the route, never listed twice */
  village?: { way: string };
}

/**
 * A route the tool sent, as the Map's route card reads it: the hops in order from the student, each with the evidence
 * and the tie the tool gave, and the route's own number. The band is the Map's banding of that number.
 */
export function reachPathOf(r: RouteView): WarmReachPath {
  return {
    hops: r.hops.map((h, i) => ({
      fromId: i === 0 ? 'user' : (r.hops[i - 1]!.id ?? ''),
      toId: h.id ?? '',
      weight: h.tie ?? 0,
      type: (h.kind ?? 'strength') as WarmReachPath['hops'][number]['type'],
      text: h.how ?? '',
      ...(h.band ? { band: h.band } : {}),
      ...(h.fading ? { fading: true } : {}),
    })),
    score: r.score,
    band: routeBand(r.score),
    ...(r.weak ? { weak: true } : {}),
  };
}

/** The student's own tie to someone, as the Map draws it: one hop, its number the tie out of 100. */
export function directPathOf(toId: string, score: number): WarmReachPath {
  const s = Math.max(0, Math.min(1, score / 100));
  return {
    hops: [{ fromId: 'user', toId, weight: s, type: 'strength', text: '' }],
    score: s,
    band: routeBand(s),
  };
}

/**
 * The ways in to one person: the student's own tie when it is Warm or better (`direct`), the routes best first, and
 * the Warm-intro service's intros no route goes through (listed apart, as the Map lists them). A fainter tie of their
 * own is one of the routes, where its number puts it, as on the Map.
 */
export function routePlan(entry: Entry): { direct?: WarmReachPath; routes: PlanRoute[]; rest: WarmIntro[] } {
  const to = entry.to;
  const { rows, rest } = rowsFrom(entry.routes, entry.warmIntros);
  // the tool's word that the student knows them; with no number it is a Warm tie, the least it can be
  const tie = to && entry.direct ? directPathOf(to.id, entry.direct.score ?? WARM_TIE) : undefined;
  const direct = tie && routeScore(tie) >= WARM_TIE ? tie : undefined;
  const ways = rows
    // the tie itself is the row above the routes, or one route, never both
    .filter(({ r }) => !(tie && r.hops.length <= 1))
    .map(({ r, w }): Omit<PlanRoute, 'key'> => {
      const via = r.hops.length > 1 ? r.hops[0] : undefined;
      return {
        path: reachPathOf(r),
        ...(via ? { via: { id: w?.introducerId ?? via.id, name: via.name } } : {}),
        ...(w ? { village: { way: introWay(w, false) } } : {}),
      };
    });
  if (tie && !direct) {
    // never a higher number after a lower one
    const at = ways.findIndex((x) => x.path.score < tie.score);
    ways.splice(at < 0 ? ways.length : at, 0, { path: tie });
  }
  const routes = ways.map(
    (x, i): PlanRoute => ({
      ...x,
      key: `r${i}:${x.path.hops.map((h) => h.toId).join('>')}`,
      // after a tie the student writes to first, the routes through others are the other ways in
      path: direct ? { ...x.path, other: i === 0 ? 'first' : 'more' } : x.path,
    }),
  );
  return { ...(direct ? { direct } : {}), routes, rest };
}

/** The routes to everyone asked about: a block each, in the order asked. */
export function RoutesPlan({
  slots,
  actions,
  head,
  place = 'inline',
}: {
  slots: Slot[];
  actions: CardActions;
  /** a header line over the blocks (in the chat; the side panel has its own title) */
  head?: ReactNode;
  /** where a button's draft goes: under the person, or beside the chat */
  place?: 'inline' | 'panel';
}) {
  return (
    <div data-testid="routes-plan">
      {head}
      <ol className="divide-y divide-line-2" data-testid="routes-many">
        {slots.map((s, i) =>
          'waiting' in s ? (
            <WaitingPerson key={`w${i}`} name={s.waiting} />
          ) : (
            <PersonRoutes key={s.entry.to!.id} entry={s.entry} actions={actions} place={place} />
          ),
        )}
      </ol>
    </div>
  );
}

/** A person whose routes are still being looked up: named at once, the rest drawn quietly. */
function WaitingPerson({ name }: { name: string }) {
  return (
    <li
      className="py-3.5 first:pt-0 last:pb-0"
      data-testid="routes-many-waiting"
      aria-busy="true"
      aria-label={`Finding routes to ${name}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <Avatar name={name} id={name} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-[14px] leading-tight">{name}</div>
          <div className="mt-1 flex items-center gap-1.5 text-[12.5px] text-ink-3">
            <Loader2 size={12} className="animate-spin" aria-hidden />
            Finding routes
          </div>
        </div>
      </div>
      <div className="mt-2.5 h-12 rounded-[12px] bg-line-2 animate-pulse" aria-hidden />
    </li>
  );
}

/** What a button under a person is doing: writing, or what it wrote. */
interface Shown {
  step: NextStep;
  env?: ResultEnvelope;
  running?: boolean;
}

const firstOf = (name: string) => name.split(' ')[0] ?? name;

/** One person: who they are, their own tie when they know them, and the ways in as the Map draws them. */
function PersonRoutes({
  entry,
  actions,
  place,
}: {
  entry: Entry;
  actions: CardActions;
  place: 'inline' | 'panel';
}) {
  const to = entry.to!;
  const person = useLiveQuery(() => db.people.get(to.id), [to.id]);
  const runner = useContext(StepRunnerContext);
  const reasons = useShowReasoning();
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState(0);
  const { direct, routes, rest } = routePlan(entry);
  const name = person?.displayName ?? to.displayName;
  const first = firstOf(name);
  const target: Person = person ?? to;
  const role = [
    person?.currentTitle ?? to.currentTitle ?? person?.headline,
    person?.currentOrganizationRaw ?? to.currentOrganizationRaw,
  ]
    .filter(Boolean)
    .join(' · ');
  // everyone on the routes as Orbit has them now (photo, name), and by the name the tool gave until they load
  const hopIds = [...new Set(routes.flatMap((x) => x.path.hops.map((h) => h.toId)).filter(Boolean))];
  const live = useLiveQuery(async () => {
    const rows = await db.people.bulkGet(hopIds);
    return new Map(rows.filter((x): x is Person => !!x).map((x) => [x.id, x]));
  }, [hopIds.join(',')]);
  const said = new Map(
    entry.routes.flatMap((r) => r.hops.flatMap((h) => (h.id ? [[h.id, h.name] as const] : []))),
  );
  const named = (id: string): Person | undefined => {
    if (id === to.id) return target;
    const p = live?.get(id);
    if (p) return p;
    const n = said.get(id);
    if (!n) return undefined;
    const parts = n.split(' ');
    return { id, displayName: n, firstName: parts[0] ?? n, lastName: parts.slice(1).join(' ') } as Person;
  };
  const write = writeTo(name, undefined, to.id);
  const writeLabel = person?.primaryEmail ? 'Draft email' : 'Draft message';
  const askOf = (x: PlanRoute): NextStep | undefined =>
    x.via?.id ? askForIntro(x.via.name, name, x.via.id, to.id) : undefined;
  // the steps this block can take, so a draft written here earlier (before a reload) shows again
  const steps = [write, ...routes.map(askOf)].filter((s): s is NextStep => !!s?.run);
  const inline = place === 'inline';
  const idOf = (st: NextStep) => tapActionId(runner.origin!, { label: st.label, run: st.run! });
  const ids = inline && runner.origin && runner.run ? steps.map(idOf) : [];
  const stored = useLiveQuery(async () => (ids.length ? db.chatActions.bulkGet(ids) : []), [ids.join(',')]);
  const [active, setActive] = useState<Shown>();
  const [closed, setClosed] = useState(false);
  // a draft written here before (this conversation, or before a reload) shows again
  const at =
    !active && !closed && stored ? stored.findIndex((row) => row?.status === 'done' && !!row.envelope) : -1;
  const restored: Shown | undefined = at >= 0 ? { step: steps[at]!, env: stored![at]!.envelope } : undefined;
  const shown: Shown | undefined = active ?? restored;
  const go = (step: NextStep) => {
    if (!step.run || !runner.run || !runner.origin) {
      void actions.send(step.message);
      return;
    }
    if (shown?.running) return;
    setClosed(false);
    // already written: open it again where it is, never a second draft
    const had = stored?.[ids.indexOf(idOf(step))];
    if (had?.status === 'done' && had.envelope) {
      setActive({ step, env: had.envelope });
      return;
    }
    setActive({ step, running: true });
    void runner
      .run({ label: step.label, run: step.run })
      .then((env) => setActive({ step, env }))
      .catch((e: unknown) =>
        setActive({
          step,
          env: {
            kind: 'error',
            data: undefined,
            summary: e instanceof Error ? e.message : 'That did not go through.',
          },
        }),
      );
  };
  const busyOn = (s: NextStep) => !!shown?.running && shown.step.label === s.label;
  /** A button under the person: its draft written right here, or opened beside the chat. */
  const button = (step: NextStep, label: string, o: { main: boolean; role: string; primary: boolean }) =>
    inline ? (
      <Button
        variant={o.primary ? 'primary' : 'secondary'}
        size="sm"
        onClick={() => go(step)}
        loading={busyOn(step)}
        disabled={!!shown?.running && !busyOn(step)}
        data-testid={o.main ? 'routes-primary' : 'routes-ask'}
        data-role={o.role}
      >
        {label}
      </Button>
    ) : (
      <PanelStep step={step} label={label} send={actions.send} primary={o.primary} role={o.role} />
    );
  const draft = shown?.env && runner.origin && (
    <div data-testid="routes-draft">
      <InlineResult
        id={idOf(shown.step)}
        env={shown.env}
        toolName={shown.step.run?.tool ?? 'create_draft'}
        actions={actions}
        onClose={() => {
          setActive(undefined);
          setClosed(true);
        }}
      />
    </div>
  );
  // a note straight to them shows under the tie it is to; an ask, under the routes
  const underTie = !!direct && shown?.step.label === write.label;
  const visible = more ? routes : routes.slice(0, ROUTES_SHOWN);
  const hidden = routes.length - visible.length;
  return (
    <li className="py-3.5 first:pt-0 last:pb-0 min-w-0" data-testid="routes-many-person">
      <div className="flex items-center gap-3 min-w-0">
        <Link to={`/people/${to.id}`} tabIndex={-1} aria-hidden className="shrink-0">
          <Avatar name={name} src={person?.photoUrl ?? to.photoUrl} id={to.id} size={36} />
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            to={`/people/${to.id}`}
            className="block truncate font-medium text-[14px] leading-tight hover:underline underline-offset-2"
            data-testid="routes-person-name"
          >
            {name}
          </Link>
          {role && <div className="mt-0.5 truncate text-[12.5px] text-ink-3">{role}</div>}
        </div>
        <Link
          to={`/map?reach=${encodeURIComponent(to.id)}`}
          className="shrink-0 -mr-1.5 inline-flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[12px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
          title={`${first} on the map`}
          data-testid="routes-map"
        >
          <MapIcon size={13} aria-hidden />
          Map
        </Link>
      </div>
      <div className="mt-2.5 space-y-2 min-w-0">
        {entry.failed ? (
          <p className="text-[13px] text-ink-3">Could not look this up just now.</p>
        ) : (
          <>
            {direct && (
              <div className="rounded-[12px] border border-line px-3 py-2.5" data-testid="routes-direct">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="min-w-0 flex-1 text-[13px] font-medium leading-[18px] text-ink">
                    You know them
                  </span>
                  <StrengthRing path={direct} testId="routes-direct-score" />
                </div>
                <div className="mt-2">
                  {button(write, writeLabel, { main: true, role: 'route-write', primary: true })}
                </div>
              </div>
            )}
            {underTie && draft}
            {visible.map((x, i) => {
              const ask = askOf(x);
              const main = !direct && i === picked;
              return (
                <RouteCard
                  key={x.key}
                  path={x.path}
                  index={i}
                  selected={i === picked}
                  // one open at a time; a click on the open one closes it
                  onSelect={() => setPicked((at) => (at === i ? -1 : i))}
                  target={target}
                  named={named}
                  village={x.village}
                  reasons={reasons}
                  reading={() => false}
                  action={
                    x.path.hops.length === 1
                      ? button(write, writeLabel, { main, role: 'route-write', primary: !direct })
                      : ask
                        ? button(ask, `Ask ${firstOf(x.via!.name)} for an intro`, {
                            main,
                            role: 'route-ask',
                            primary: !direct,
                          })
                        : null
                  }
                />
              );
            })}
            {hidden > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1 h-7 -ml-1.5 px-1.5 rounded-[6px] text-[12.5px] font-medium text-ink-3 hover:text-ink hover:bg-canvas-2"
                aria-expanded={false}
                onClick={() => setMore(true)}
                data-testid="routes-more"
              >
                {hidden} more
                <ChevronDown size={13} aria-hidden />
              </button>
            )}
            {!direct && !routes.length && (
              <div data-testid="routes-none">
                <p className="text-[13px] text-ink-3">No warm route yet. A short, specific note works.</p>
                <div className="mt-2">
                  {button(write, writeLabel, { main: true, role: 'route-write', primary: true })}
                </div>
              </div>
            )}
            {!underTie && draft}
            {rest.length > 0 && <WarmIntros intros={rest} divided={!!direct || routes.length > 0} />}
          </>
        )}
      </div>
    </li>
  );
}

/**
 * A button on one person's card in the thread: the draft opens beside the chat (plan 42), and once written the button
 * opens it again instead of writing a second one.
 */
function PanelStep({
  step,
  label,
  send,
  primary,
  role,
}: {
  step: NextStep;
  label: string;
  send: (text: string) => Promise<void> | void;
  primary: boolean;
  role: string;
}) {
  const g = useStepGo(step, send);
  const done = g.state === 'done' && g.mode !== 'send';
  return (
    <Button
      variant={primary && !done ? 'primary' : 'secondary'}
      size="sm"
      onClick={g.go}
      loading={g.state === 'running'}
      disabled={g.blocked}
      title={g.mode === 'panel' ? 'Opens beside the chat' : step.message}
      // a next step like the chips under other cards (the chat's tests and the simulator tap it the same way)
      data-testid="next-step"
      data-role={role}
      data-state={g.state}
      data-mode={g.mode}
    >
      {done ? 'Open draft' : label}
    </Button>
  );
}

/** What a button under a person wrote: the draft to change and send, or what Orbit said instead (a warm-up choice). */
function InlineResult({
  id,
  env,
  toolName,
  actions,
  onClose,
}: {
  id: string;
  env: ResultEnvelope;
  toolName: string;
  actions: CardActions;
  onClose: () => void;
}) {
  const r = env.kind === 'draft' ? readDraft(env.data) : undefined;
  if (r)
    return <InlineDraft id={id} draftId={r.draftId} given={r.draft} actions={actions} onClose={onClose} />;
  if (env.kind === 'error')
    return (
      <p className="text-[12.5px] text-bad" data-testid="routes-draft-error">
        {env.summary || 'That did not go through.'}
      </p>
    );
  const block: ToolBlock = { type: 'tool', toolUseId: id, toolName, envelope: env, status: 'done' };
  return <ResultCard block={block} actions={actions} />;
}

/** A draft written under a person: the whole message to change, and Send. */
function InlineDraft({
  id,
  draftId,
  given,
  actions,
  onClose,
}: {
  id: string;
  draftId: string;
  given?: OutboundMessage;
  actions: CardActions;
  onClose: () => void;
}) {
  const live = useLiveQuery(async () => (await db.outbound.get(draftId)) ?? null, [draftId]);
  const draft = live ?? given;
  const [text, setText] = useState<DraftText>();
  const sender = useDraftSender(id, actions);
  if (!draft) return null;
  const t = text ?? textOf(draft);
  return (
    <div className="rounded-[6px] border border-line-2 bg-canvas-2/40 p-3">
      <ul>
        <DraftItem
          draft={draft}
          text={t}
          onText={setText}
          send={sender.states[draft.id]}
          onSend={() => void sender.run(() => sender.sendOne(draft, t))}
          primary
        />
      </ul>
      {(draft.status === 'draft' || draft.status === 'failed') && !sender.busy && (
        <button
          type="button"
          className="mt-1 text-[12px] text-ink-3 hover:text-ink"
          onClick={onClose}
          data-testid="routes-draft-close"
        >
          Close, keep in Drafts
        </button>
      )}
    </div>
  );
}
