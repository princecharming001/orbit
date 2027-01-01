/** Step one: who was found, and who the student keeps (docs/plan/47-outreach-commands.md §4.5). Nobody is saved yet. */
import { useMemo, useRef, useState } from 'react';
import { CompactResults } from '../../../../components/search/CompactResults';
import type { OutreachPerson } from '../../../../engine/outreachFind';
import type { ResultRow } from '../../../../engine/peopleSearch';
import { Button } from '../../../../ui';
import type { OutreachData } from '../../../tools/outreach';
import { Act, Foot, Shell, type StepName } from './parts';

const SHOWN = 8;

/** The person as the people table draws them: the search's own row when there is one, minus the buttons to save them. */
function rowOf(
  p: OutreachPerson,
  found: ReadonlyMap<string, ResultRow>,
  channel: 'email' | 'linkedin',
): ResultRow {
  const r = found.get(p.id) ?? (p.personId ? found.get(p.personId) : undefined);
  const base: ResultRow = r ?? {
    key: p.id,
    name: p.name,
    photoUrl: p.photoUrl,
    title: p.title,
    company: p.company,
    headline: p.headline,
    location: p.location,
    match: 0,
    checks: [],
    ...(p.connected ? { path: { kind: 'direct' as const, label: 'Connected', level: 2 } } : {}),
  };
  return {
    ...base,
    key: p.id,
    personId: p.personId,
    recommendationId: undefined,
    email: channel === 'email' ? p.email : undefined,
  };
}

export function PeopleStep({
  data,
  start,
  busy,
  error,
  onNext,
  onStep,
  reach,
}: {
  data: OutreachData;
  /** who is picked to begin with: the ones Orbit picked, or the ones already in the outreach */
  start: ReadonlySet<string>;
  busy: boolean;
  error?: string;
  onNext: (picked: OutreachPerson[]) => void;
  onStep: (s: StepName) => void;
  reach: ReadonlySet<StepName>;
}) {
  const { channel } = data.ask;
  const [picked, setPicked] = useState(() => new Set(start));
  const [all, setAll] = useState(false);
  const last = useRef<string>(undefined);
  const { rows, checked, asides, locked, noEmail, out } = useMemo(() => {
    const found = new Map<string, ResultRow>();
    for (const r of data.result?.rows ?? []) {
      found.set(r.key, r);
      if (r.personId) found.set(r.personId, r);
    }
    const left = data.people.filter((p) => p.state === 'left_out');
    // a match is shown only when everyone was checked: beside someone who was not, a made-up 0% would say they are a bad fit
    const checked = data.people.every((p) => found.has(p.id) || (p.personId && found.has(p.personId)));
    return {
      checked,
      rows: data.people.map((p) => ({
        ...rowOf(p, found, channel),
        ...(checked ? {} : { match: 0, checks: [] }),
      })),
      asides: Object.fromEntries(
        data.people.flatMap((p) =>
          p.reason ? [[p.id, p.reason]] : p.pasted ? [[p.id, p.pasted.email]] : [],
        ),
      ),
      locked: new Set(left.map((p) => p.id)),
      noEmail: channel === 'email' ? left.filter((p) => !p.email).length : 0,
      out: left.length,
    };
  }, [data, channel]);

  const pick = (key: string, on: boolean, range: boolean) => {
    const keys = shown.map((r) => r.key);
    const a = range && last.current ? keys.indexOf(last.current) : -1;
    const b = keys.indexOf(key);
    const these = a < 0 || b < 0 ? [key] : keys.slice(Math.min(a, b), Math.max(a, b) + 1);
    last.current = key;
    setPicked((s) => {
      const n = new Set(s);
      for (const k of these) if (!locked.has(k)) on ? n.add(k) : n.delete(k);
      return n;
    });
  };
  const shown = all ? rows : rows.slice(0, SHOWN);
  const others = out - noEmail;
  const next = () => onNext(data.people.filter((p) => picked.has(p.id)));
  const same = picked.size === start.size && [...picked].every((id) => start.has(id));
  // picks changed here are kept before moving on, as the button does; the same people go straight to the step pressed
  const go = (s: StepName) => (same && reach.has(s) ? onStep(s) : next());
  const ahead = picked.size ? new Set<StepName>([...reach, 'groups']) : undefined;
  const aside = [
    `${picked.size} picked`,
    noEmail && `${noEmail} ${noEmail === 1 ? 'has' : 'have'} no email`,
    others && `${others} left out`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Shell
      at="people"
      onStep={busy ? undefined : go}
      reach={ahead}
      aside={<span data-testid="outreach-picked">{aside}</span>}
    >
      <div className="px-3">
        <CompactResults
          rows={shown}
          criteria={(checked && data.result?.form.criteria) || []}
          unchecked={data.result?.unchecked}
          picked={picked}
          onPick={pick}
          onPickAll={(on) =>
            setPicked(on ? new Set(rows.filter((r) => !locked.has(r.key)).map((r) => r.key)) : new Set())
          }
          added={{}}
          asides={asides}
          locked={locked}
          noMatch={!checked}
        />
      </div>
      <Foot
        tone={error ? 'warn' : undefined}
        note={
          error ??
          (rows.length > SHOWN ? (
            <Act quiet onClick={() => setAll((v) => !v)} testId="outreach-show-all">
              {all ? 'Show fewer' : `Show all ${rows.length}`}
            </Act>
          ) : undefined)
        }
      >
        <Button
          variant="primary"
          disabled={!picked.size}
          loading={busy}
          onClick={next}
          data-testid="outreach-choose"
        >
          Choose who gets what
        </Button>
      </Foot>
    </Shell>
  );
}
