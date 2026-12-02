/**
 * The warm routes to the people the student picked, one block each: the person once (their name opens their profile),
 * the best way in said plainly ("Through Harris Stolzenberg, your strong tie", or "Direct, you know them"), how strong
 * it is as three quiet bars, the other ways folded under "2 more routes", and one clear button: Ask Harris for an
 * intro, or Draft email. The draft is written right here, under the person, ready to change and send; nothing opens
 * in another tab.
 *
 * Shown while the routes are still coming back too: each person is named at once and filled in when their routes
 * arrive (the panel builds the same card from what has finished so far).
 */
import type { OutboundMessage, Person } from '@orbit/core';
import { MEDIUM_TIE, STRONG_TIE } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, Loader2, Map as MapIcon } from 'lucide-react';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../../db/schema';
import { Avatar, Button, cx } from '../../../ui';
import { type ResultEnvelope, tapActionId } from '../../types';
import type { ToolBlock } from '../threadStore';
import { askForIntro, writeTo } from './next';
import { type NextStep, StepRunnerContext } from './parts';
import { type CardActions, ResultCard } from './ResultCard';
import { DraftItem, type DraftText, textOf, useDraftSender } from './SendList';
import { type RouteView, readDraft, readRoutes, unpack, type WarmIntro } from './shapes';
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

/** How strong a way in is, as three bars (and its word for a screen reader). */
export function StrengthBars({ score, label }: { score: number; label: string }) {
  const lit = score >= 0.67 ? 3 : score >= 0.34 ? 2 : 1;
  return (
    <span className="inline-flex shrink-0 items-end gap-[3px]" role="img" aria-label={label} title={label}>
      {[8, 12, 16].map((h, i) => (
        <span
          key={h}
          className={cx('w-[4px] rounded-[1px]', i < lit ? 'bg-accent' : 'bg-line')}
          style={{ height: h }}
        />
      ))}
    </span>
  );
}

/** One way in to a person: through someone (with anyone after them), or the student's own tie. */
interface Way {
  key: string;
  via?: { id?: string; name: string };
  /** the people after the first one, before the person: "then Maya Chen" */
  after: string[];
  direct?: boolean;
  /** direct, but the student knows them only slightly */
  cold?: boolean;
  score: number;
  band: string;
}

const firstOf = (name: string) => name.split(' ')[0] ?? name;

function bandWord(r: RouteView): string {
  return (r.bandLabel ?? (r.band === 'strong' ? 'strong' : r.band === 'possible' ? 'possible' : 'long shot'))
    .toString()
    .toLowerCase();
}

/** The ways in to one person, the best first. */
export function waysOf(entry: Entry): Way[] {
  const { rows, rest } = rowsFrom(entry.routes, entry.warmIntros);
  const ways: Way[] = rows.map(({ r, w }, i) => {
    const direct = r.hops.length <= 1;
    const via = direct ? undefined : r.hops[0];
    return {
      key: `r${i}`,
      ...(via ? { via: { id: w?.introducerId ?? via.id, name: via.name } } : {}),
      after: r.hops.slice(1, -1).map((h) => h.name),
      ...(direct ? { direct: true } : {}),
      ...(direct && r.cold ? { cold: true } : {}),
      score: r.score,
      band: w?.warmthWord ?? bandWord(r),
    };
  });
  rest.forEach((w: WarmIntro, i) => {
    ways.push({
      key: `w${i}`,
      via: { id: w.introducerId, name: w.introducer },
      after: w.hops.slice(2, -1).filter((h) => h !== w.introducer),
      score: w.warmth,
      band: w.warmthWord,
    });
  });
  // the server's word that the student knows them: the best way in is to write to them
  if (entry.direct && !ways.some((x) => x.direct))
    ways.unshift({
      key: 'direct',
      after: [],
      direct: true,
      score: entry.direct.band === 'strong' || entry.direct.band === 'high' ? 0.9 : 0.6,
      band: entry.direct.band ?? 'direct',
    });
  return ways;
}

/** A route's strength in words, when Orbit does not have the person to say the student's tie to them. */
function bandPhrase(band: string): string {
  const b = band.toLowerCase();
  if (b === 'likely' || b === 'strong' || b === 'high') return 'a likely route';
  if (b === 'possible' || b === 'medium') return 'a possible route';
  if (b === 'long shot' || b === 'low' || b === 'long_shot') return 'a long shot';
  if (b === 'warm' || b === 'good') return `a ${b} intro`;
  return b;
}

/** The student's tie to the first person on a route, in words. */
function tieWords(p: Person | undefined, band: string): string {
  if (!p) return bandPhrase(band);
  if (p.strength >= STRONG_TIE) return 'your strong tie';
  if (p.strength >= MEDIUM_TIE) return 'your warm tie';
  return 'a light tie';
}

/** "Through Harris Stolzenberg, your strong tie", with the face and the name linked to them. */
function WayLine({ way, small }: { way: Way; small?: boolean }) {
  const viaId = way.via?.id;
  const person = useLiveQuery(async () => (viaId ? await db.people.get(viaId) : undefined), [viaId]);
  if (way.direct)
    return (
      <span className="min-w-0 truncate text-ink-2" data-testid="route-way">
        {way.cold ? 'Direct, though you know them only a little' : 'Direct, you know them'}
      </span>
    );
  if (!way.via) return null;
  const name = person?.displayName ?? way.via.name;
  const tie = tieWords(person ?? undefined, way.band);
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid="route-way">
      <Avatar name={name} src={person?.photoUrl} id={viaId ?? name} size={small ? 18 : 20} />
      <span className="min-w-0 truncate text-ink-2">
        Through{' '}
        {viaId ? (
          <Link
            to={`/people/${viaId}`}
            className="font-medium text-ink hover:underline underline-offset-2"
            data-testid="route-via"
          >
            {name}
          </Link>
        ) : (
          <span className="font-medium text-ink">{name}</span>
        )}
        , {tie}
        {way.after.length ? `, then ${way.after.join(', then ')}` : ''}
      </span>
    </span>
  );
}

/** The routes to everyone asked about: a block each, in the order asked. */
export function RoutesPlan({
  slots,
  actions,
  head,
}: {
  slots: Slot[];
  actions: CardActions;
  /** a header line over the blocks (in the chat; the side panel has its own title) */
  head?: React.ReactNode;
}) {
  return (
    <div data-testid="routes-plan">
      {head}
      <ol className="divide-y divide-line-2" data-testid="routes-many">
        {slots.map((s, i) =>
          'waiting' in s ? (
            <WaitingPerson key={`w${i}`} name={s.waiting} />
          ) : (
            <PersonRoutes key={s.entry.to!.id} entry={s.entry} actions={actions} />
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
      <div
        className="mt-2.5 ml-12 h-3 w-2/3 max-w-[260px] rounded-full bg-line-2 animate-pulse"
        aria-hidden
      />
      <div className="mt-2.5 ml-12 h-8 w-36 rounded-[6px] bg-line-2 animate-pulse" aria-hidden />
    </li>
  );
}

/** What a button under a person is doing: writing, or what it wrote. */
interface Shown {
  step: NextStep;
  env?: ResultEnvelope;
  running?: boolean;
}

/** One person: who they are, the best way in, the other ways folded, and the one thing to do. */
function PersonRoutes({ entry, actions }: { entry: Entry; actions: CardActions }) {
  const to = entry.to!;
  const person = useLiveQuery(() => db.people.get(to.id), [to.id]);
  const runner = useContext(StepRunnerContext);
  const [more, setMore] = useState(false);
  const ways = waysOf(entry);
  const best = ways[0];
  const others = ways.slice(1);
  const name = person?.displayName ?? to.displayName;
  const first = firstOf(name);
  const role = [
    person?.currentTitle ?? to.currentTitle ?? person?.headline,
    person?.currentOrganizationRaw ?? to.currentOrganizationRaw,
  ]
    .filter(Boolean)
    .join(' · ');
  const write = writeTo(name, undefined, to.id);
  const writeLabel = person?.primaryEmail ? 'Draft email' : 'Draft message';
  const askOf = (way: Way | undefined): NextStep | undefined =>
    way?.via?.id ? askForIntro(way.via.name, name, way.via.id, to.id) : undefined;
  const ask = askOf(best);
  const primary = ask ?? write;
  // the steps this block can take, so a draft written here earlier (before a reload) shows again
  const steps = [primary, ...(ask ? [write] : []), ...others.map(askOf)].filter(
    (s): s is NextStep => !!s?.run,
  );
  const idOf = (st: NextStep) => tapActionId(runner.origin!, { label: st.label, run: st.run! });
  const ids = runner.origin && runner.run ? steps.map(idOf) : [];
  const stored = useLiveQuery(async () => (ids.length ? db.chatActions.bulkGet(ids) : []), [ids.join(',')]);
  const [active, setActive] = useState<Shown>();
  const [closed, setClosed] = useState(false);
  // a draft written here before (this conversation, or before a reload) shows again, the main step's first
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
  const hasDraft = !!shown && !shown.running && shown.env?.kind !== 'error';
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
      <div className="mt-2.5 flex items-center gap-2 min-w-0 text-[13px] sm:pl-12">
        {entry.failed ? (
          <span className="min-w-0 flex-1 text-ink-3">Could not look this up just now.</span>
        ) : best ? (
          <>
            <span className="min-w-0 flex-1">
              <WayLine way={best} />
            </span>
            <StrengthBars score={best.score} label={`Route strength: ${best.band}`} />
          </>
        ) : (
          <span className="min-w-0 flex-1 text-ink-3">No warm route yet. A short, specific note works.</span>
        )}
      </div>
      {!hasDraft && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:pl-12">
          <Button
            variant="primary"
            size="sm"
            onClick={() => go(primary)}
            loading={busyOn(primary)}
            disabled={!!shown?.running && !busyOn(primary)}
            data-testid="routes-primary"
          >
            {ask ? `Ask ${firstOf(best!.via!.name)} for an intro` : writeLabel}
          </Button>
          {ask && (
            <button
              type="button"
              className="text-[12.5px] font-medium text-ink-3 hover:text-ink disabled:opacity-50"
              onClick={() => go(write)}
              disabled={!!shown?.running}
              data-testid="routes-write-direct"
            >
              {busyOn(write) ? 'Writing' : `Write to ${first} directly`}
            </button>
          )}
        </div>
      )}
      {shown?.env && runner.origin && (
        <div className="mt-3 sm:pl-12" data-testid="routes-draft">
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
      )}
      {others.length > 0 && (
        <div className="mt-2 sm:pl-12">
          <button
            type="button"
            className="inline-flex items-center gap-1 h-7 -ml-1.5 px-1.5 rounded-[6px] text-[12.5px] font-medium text-ink-3 hover:text-ink hover:bg-canvas-2"
            aria-expanded={more}
            onClick={() => setMore((v) => !v)}
            data-testid="routes-more"
          >
            {others.length} more {others.length === 1 ? 'route' : 'routes'}
            <ChevronDown size={13} aria-hidden className={cx('transition-transform', more && 'rotate-180')} />
          </button>
          {more && (
            <ul className="mt-1 space-y-1.5" data-testid="routes-more-list">
              {others.map((w) => {
                const s = askOf(w);
                return (
                  <li key={w.key} className="flex items-center gap-2 min-w-0 text-[12.5px]">
                    <span className="min-w-0 flex-1">
                      <WayLine way={w} small />
                    </span>
                    <StrengthBars score={w.score} label={`Route strength: ${w.band}`} />
                    {s && (
                      <button
                        type="button"
                        className="shrink-0 h-7 px-2 rounded-[6px] border border-line bg-canvas text-[12px] font-medium text-ink hover:bg-canvas-2 disabled:opacity-50"
                        onClick={() => go(s)}
                        disabled={!!shown?.running}
                        data-testid="routes-more-ask"
                      >
                        {busyOn(s) ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden />
                        ) : (
                          `Ask ${firstOf(w.via!.name)}`
                        )}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </li>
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
