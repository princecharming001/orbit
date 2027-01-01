/**
 * Goals, as rings: the numbers the student set with Orbi (or the ones Orbi would suggest), each a ring that fills as
 * today comes along, then the days, what they are here for, the work, by when, the places and the companies. Every
 * tap saves at once. The numbers and the days are what Orbi asks; the rest of Orbit reads them where it already did
 * (first messages a week, the recruiting cycle, the kinds of work).
 */
import { FUNCTION_LABELS, type GoalKind, type RecruitingGoals, type TargetCompany } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../../components/CompanyChooser';
import { CompanyLogo } from '../../components/CompanyLogo';
import { GoalsResume } from '../../components/resume/GoalsResume';
import {
  DayDots,
  GoalNumberRow,
  GoalPill,
  GoalPills,
  GoalRingsPicture,
  GoalSection,
} from '../../components/settings/GoalRings';
import { activeKinds, syncGoalKinds } from '../../components/settings/goalKinds';
import { SettingsHeader } from '../../components/settings/kit';
import { suggestCompanies } from '../../data/companies';
import { companyNote, splitCompanyInput, unknownCompanies } from '../../data/companyInput';
import { LOCATION_OPTIONS } from '../../data/options';
import { companyNameProblem } from '../../data/profileInput';
import { listGoals } from '../../engine/goals';
import { countDay } from '../../engine/orbiCount';
import { cycleChoices, type DailyGoal, inStep, readGoal, saveGoal } from '../../engine/orbiGoals';
import { actsFor, keepActs, MOST_GOALS, type Picked, type Reason, whenChoices } from '../../engine/orbiPaths';
import { removeTargetCompany, restoreTargetCompany, saveGoals } from '../../engine/settings';
import { addTargetCompanies } from '../../engine/targets';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';
import { Suggest, type Suggestion } from '../../ui/Suggest';

/** What each reason is called on its pill. */
const HERE_FOR: readonly (readonly [Reason, string])[] = [
  ['work', 'Internship or job'],
  ['explore', 'Exploring'],
  ['build', 'Building something'],
  ['research', 'Research'],
  ['people', 'Keeping up'],
];
const MORE_REASONS: readonly (readonly [Reason, string])[] = [
  ['look', 'Looking around'],
  ['other', 'Something else'],
];

/** The kind of goal each reason is, for the rest of Orbit (the chat plans by these). */
const KIND_OF: Partial<Record<Reason, GoalKind>> = {
  work: 'recruiting',
  explore: 'advice',
  research: 'collaboration',
  people: 'community',
};
/** A reason for a student who never answered Orbi, from the kinds of goal setup made. */
const REASON_OF: Partial<Record<GoalKind, Reason>> = {
  recruiting: 'work',
  advice: 'explore',
  collaboration: 'research',
  community: 'people',
  fundraising: 'build',
  cofounder: 'build',
  sales: 'build',
  hiring: 'build',
};
const WEEKDAYS = [0, 1, 2, 3, 4];
/** "New York" already saved: "New York City" is not offered beside it. */
const placeKey = (p: string) =>
  p
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
export const samePlace = (saved: string[], p: string): boolean =>
  saved.some((s) => {
    const a = placeKey(s);
    const b = placeKey(p);
    return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
  });
const PLACES_SHOWN = 6;

/** The goal as the page shows it: what they told Orbi, and what Orbi would suggest for what they did not. */
export function shownGoal(g: DailyGoal, kinds: GoalKind[] | undefined): DailyGoal {
  const fromKinds = [...new Set((kinds ?? []).map((k) => REASON_OF[k]).filter((r): r is Reason => !!r))];
  const reasons: Reason[] = g.reasons?.length ? g.reasons : fromKinds.length ? fromKinds : ['work'];
  const path = { reasons, who: g.who };
  const acts: Picked[] = g.acts?.length
    ? g.acts.filter((p) => actsFor(path).some((a) => a.k === p.k))
    : actsFor(path)
        .slice(0, MOST_GOALS)
        .map((a) => ({ k: a.k, n: a.start }));
  return { ...g, reasons, acts, days: g.days.length ? g.days : WEEKDAYS };
}

export function GoalsPage({ goals, tcs }: { goals: RecruitingGoals; tcs: TargetCompany[] }) {
  const user = useSession().user!;
  const toast = useToast();
  const goalRows = useLiveQuery(() => listGoals(user.id), [user.id]);
  const kinds = goalRows ? activeKinds(goalRows) : undefined;
  const [stored, setStored] = useState(() => readGoal(user.id));
  const g = useMemo(() => shownGoal(stored, kinds), [stored, kinds]);
  const path = { reasons: g.reasons, who: g.who };
  const offered = actsFor(path);
  // how far each number has come, counted from what really happened; it follows new sends as they land
  const counted = useLiveQuery(() => countDay(user.id, g, new Date()), [user.id, g]);

  const save = async (patch: Partial<DailyGoal>) => {
    const next = { ...g, ...patch };
    const whole = { ...next, ...inStep(next) };
    // shown at once; the save fills in when each number started counting
    setStored(whole);
    try {
      setStored(await saveGoal(user, whole));
    } catch (e) {
      toast.push({ text: e instanceof Error ? e.message : 'That did not save. Try again.', ttl: 6000 });
    }
  };

  const setNumber = (k: string, n: number) =>
    void save({ acts: (g.acts ?? []).map((p) => (p.k === k ? { ...p, n } : p)) });
  const toggleDay = (d: number) => {
    const on = g.days.includes(d);
    if (on && g.days.length === 1) return;
    void save({ days: on ? g.days.filter((x) => x !== d) : [...g.days, d].sort((a, b) => a - b) });
  };
  const toggleReason = async (r: Reason) => {
    const had = g.reasons ?? [];
    const on = had.includes(r);
    if (on && had.length === 1) return;
    const reasons = on ? had.filter((x) => x !== r) : [...had, r];
    const nextPath = { reasons, who: g.who };
    let acts = keepActs(g.acts, nextPath);
    // a reason's own numbers come with it, as many as there is room for
    for (const a of actsFor(nextPath))
      if (
        acts.length < MOST_GOALS &&
        !acts.some((p) => p.k === a.k) &&
        !actsFor(path).some((x) => x.k === a.k)
      )
        acts = [...acts, { k: a.k, n: a.start }];
    if (!acts.length)
      acts = actsFor(nextPath)
        .slice(0, MOST_GOALS)
        .map((a) => ({ k: a.k, n: a.start }));
    await save({ reasons, acts });
    // the kinds of goal the chat plans by follow: one is added for a reason turned on, and goes with it
    const kind = KIND_OF[r];
    if (!kinds || !kind) return;
    const nextKinds = on ? kinds.filter((k) => k !== kind) : [...new Set([...kinds, kind])];
    if (nextKinds.length && nextKinds.join() !== kinds.join())
      await syncGoalKinds(user, nextKinds).catch(() => undefined);
  };

  // the work, by when and the places are what Orbit searches by
  const work = g.reasons?.includes('work') ?? false;
  const fields = goals.targetFunctions;
  const toggleField = (k: string) => {
    const on = fields.includes(k);
    if (on && fields.length === 1) return;
    void saveGoals(user.id, { targetFunctions: on ? fields.filter((x) => x !== k) : [...fields, k] });
  };
  const cycles = cycleChoices(new Date(), user.graduationYear);
  const byChoices = whenChoices(
    'work',
    new Date(),
    cycles.map((c) => c.label),
  );
  const by = g.when?.work ?? cycles.find((c) => goals.cycleLabel?.startsWith(c.label))?.label;
  const places = goals.targetLocations;
  const placeChoices = [...places, ...LOCATION_OPTIONS.filter((p) => !samePlace(places, p))].slice(
    0,
    Math.max(PLACES_SHOWN, places.length),
  );
  const togglePlace = (p: string) =>
    void saveGoals(user.id, {
      targetLocations: places.includes(p) ? places.filter((x) => x !== p) : [...places, p],
    });

  const rings = (g.acts ?? []).map((p) => {
    const part = counted?.parts.find((c) => c.k === p.k);
    return { p, part, frac: part ? (part.of ? part.did / part.of : 1) : 0 };
  });

  return (
    <div className="pb-12" data-testid="settings-goals-page">
      <SettingsHeader title="Goals" />
      <div
        id="goal-numbers"
        className="flex flex-wrap items-center gap-x-12 gap-y-6"
        data-testid="limits-advanced"
      >
        <GoalRingsPicture rings={rings} label={counted?.ahead ? 'This week' : 'Today'} />
        <div className="min-w-[300px] flex-1">
          {rings.map(({ p, part }, i) => {
            const a = offered.find((x) => x.k === p.k)!;
            return (
              <GoalNumberRow
                key={p.k}
                index={i}
                name={a.name}
                per={a.per}
                n={p.n}
                most={a.most}
                frac={rings[i]!.frac}
                did={part?.did}
                of={part?.of}
                onChange={(n) => setNumber(p.k, n)}
                last={i === rings.length - 1}
              />
            );
          })}
        </div>
      </div>

      <GoalSection title="Days" id="goal-days" testId="goal-days">
        <DayDots days={g.days} onToggle={toggleDay} />
      </GoalSection>

      <GoalSection title="Here for" testId="goal-reasons">
        <GoalPills label="Here for">
          {[...HERE_FOR, ...MORE_REASONS.filter(([r]) => g.reasons?.includes(r))].map(([r, label]) => (
            <GoalPill
              key={r}
              on={!!g.reasons?.includes(r)}
              onClick={() => void toggleReason(r)}
              testId={`goal-reason-${r}`}
            >
              {label}
            </GoalPill>
          ))}
        </GoalPills>
      </GoalSection>

      {(work || g.reasons?.includes('explore')) && (
        <GoalSection title="Work" id="goals-work" testId="goal-work">
          <GoalPills label="Kind of work">
            {[
              ...Object.entries(FUNCTION_LABELS),
              ...fields.filter((f) => !FUNCTION_LABELS[f]).map((f) => [f, f] as const),
            ].map(([k, label]) => (
              <GoalPill
                key={k}
                on={fields.includes(k)}
                onClick={() => toggleField(k)}
                testId={`settings-fn-${k}`}
              >
                {label}
              </GoalPill>
            ))}
          </GoalPills>
        </GoalSection>
      )}

      {work && (
        <GoalSection title="By" testId="goal-by">
          <GoalPills label="By when">
            {byChoices.map((c) => (
              <GoalPill
                key={c}
                on={by === c}
                onClick={() => void save({ when: { ...g.when, work: c } })}
                testId={`goal-by-${c.replace(/\s+/g, '-').toLowerCase()}`}
              >
                {c}
              </GoalPill>
            ))}
          </GoalPills>
        </GoalSection>
      )}

      <GoalSection title="Places" id="goals-places" testId="goal-places">
        <GoalPills label="Places">
          {placeChoices.map((p) => (
            <GoalPill key={p} on={places.includes(p)} onClick={() => togglePlace(p)}>
              {p}
            </GoalPill>
          ))}
          <AddPill
            label="Add a place"
            suggest={(q) =>
              LOCATION_OPTIONS.filter(
                (p) => p.toLowerCase().includes(q.toLowerCase()) && !samePlace(places, p),
              )
                .slice(0, 8)
                .map((p) => ({ value: p, label: p }))
            }
            onAdd={(p) => {
              const t = p.trim().replace(/\s+/g, ' ').slice(0, 60);
              if (t && !places.includes(t)) void saveGoals(user.id, { targetLocations: [...places, t] });
            }}
          />
        </GoalPills>
      </GoalSection>

      <Companies tcs={tcs} />

      <GoalsResume />
    </div>
  );
}

/** "+ Add": a pill that becomes a box with suggestions, and goes back once something is picked or it is left. */
function AddPill({
  label,
  suggest,
  onAdd,
  more,
  check,
}: {
  label: string;
  suggest: (q: string) => Suggestion[] | Promise<Suggestion[]>;
  onAdd: (value: string, picked?: Suggestion) => void;
  more?: Parameters<typeof Suggest>[0]['more'];
  check?: (value: string) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const problem = check?.(text);
  const done = (value: string, picked?: Suggestion) => {
    if (!value.trim() || (!picked && problem)) return;
    onAdd(value, picked);
    setText('');
    setOpen(false);
  };
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-[14px] font-medium text-ink-3 shadow-[0_0_0_1px_#dedad5] transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        <Plus size={14} strokeWidth={2} />
        Add
      </button>
    );
  return (
    <span className="inline-flex flex-col">
      <Suggest
        className="w-64"
        value={text}
        onChange={setText}
        suggest={suggest}
        more={more}
        onPick={(sg) => done(sg.value, sg)}
        minChars={1}
        autoFocus
        placeholder={label}
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'Enter' && !(e.target as HTMLInputElement).getAttribute('aria-activedescendant'))
            done(text);
        }}
        onBlur={() => {
          if (!text.trim()) setOpen(false);
        }}
      />
      {problem ? (
        <span className="mt-1 text-[12.5px] text-bad" role="alert" data-testid="goals-company-error">
          {problem}
        </span>
      ) : null}
    </span>
  );
}

/** The companies they want in, with their logos; one goes with the cross beside it, and comes back with Undo. */
function Companies({ tcs }: { tcs: TargetCompany[] }) {
  const user = useSession().user!;
  const toast = useToast();
  const add = async (value: string, picked?: Suggestion) => {
    const { ok, tooLong } = splitCompanyInput(value);
    const r = await addTargetCompanies(user.id, ok.join('\n'));
    // one that Orbit has never heard of is added as typed, with a word to check the spelling (a pick is a known one)
    const unknown = picked ? [] : await unknownCompanies(r.added);
    const text = companyNote({ duplicates: r.duplicates, tooLong, unknown });
    if (text) toast.push({ text, ttl: 6000 });
    if (picked) void keepLinkedInPick(user, picked);
  };
  return (
    <GoalSection title="Companies" id="target-companies" testId="goal-companies">
      <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
        {tcs.map((t) => (
          <Company key={t.id} name={t.nameRaw}>
            <button
              type="button"
              className="hidden size-6 items-center justify-center rounded-full text-ink-3 hover:bg-bad-soft hover:text-bad group-hover:inline-flex focus-visible:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
              onClick={async () => {
                const removed = await removeTargetCompany(t.id);
                toast.push({
                  text: `Removed ${t.nameRaw} from your targets.`,
                  action: { label: 'Undo', onClick: () => restoreTargetCompany(removed ?? t) },
                  ttl: 7000,
                });
              }}
              aria-label={`Remove ${t.nameRaw}`}
              title={`Remove ${t.nameRaw} from your targets`}
            >
              <X size={13} />
            </button>
          </Company>
        ))}
        <AddPill
          label="Add a company, like Stripe"
          check={companyNameProblem}
          suggest={(q) =>
            suggestCompanies(
              q,
              tcs.map((t) => t.nameRaw),
            )
          }
          more={(q, current) => linkedInCompanySuggestions(user, q, current)}
          onAdd={(value, picked) => {
            void add(value, picked);
          }}
        />
      </div>
    </GoalSection>
  );
}

function Company({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span
      className="group inline-flex items-center gap-2.5 text-[14px] text-ink"
      data-testid="settings-target-row"
    >
      <CompanyLogo name={name} size={26} decorative />
      {name}
      {children}
    </span>
  );
}
