/**
 * Step three: one message a group, written before any other (docs/plan/47-outreach-commands.md §0.1, §6). The student
 * says what to change, and each thing they said stays as a tag they can take back.
 */
import { ArrowUp, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { BatchGroup } from '../../../../db/schema';
import { approveSample, type SampleResult, sampleSays, writeSample } from '../../../../engine/outreachBatch';
import { addChange, MAX_CHANGES, removeChange } from '../../../../engine/outreachChanges';
import { sampleStale } from '../../../../engine/outreachGroups';
import { needsLine } from '../../../../engine/outreachSend';
import { Avatar, Button, SendVia, SkeletonText, Spinner } from '../../../../ui';
import { Letter } from './Letter';
import { Act, Foot, firstName, Shell, type StepName, Tabs } from './parts';
import { membersOf, type OutreachView } from './useOutreach';
import { writeRest } from './work';

/** The groups that have a sample to read: not the ones the student writes, and not an empty one. */
export const sampledGroups = (view: OutreachView): BatchGroup[] =>
  view.groups.filter((g) => g.mode !== 'mine' && membersOf(view, g.id).length);

/** Whether the group's sample is there and still what the group is told. */
const hasSample = (view: OutreachView, g: BatchGroup): boolean => {
  const d = g.sample && view.drafts.get(g.sample.personId);
  return !!d && !sampleStale(view.batch, g, d);
};
/** Whether the rest of the group follows the sample as it reads now: an edit after "Use for all" is not in them yet. */
const isDone = (view: OutreachView, g: BatchGroup): boolean => {
  const d = g.sample && view.drafts.get(g.sample.personId);
  return !!d && !!g.sample?.approvedAt && g.sample.said === sampleSays(d);
};

// the samples being written now, so two renders never ask for the same one twice
const writing = new Map<string, Promise<SampleResult>>();
function sampleOnce(batchId: string, groupId: string): Promise<SampleResult> {
  const key = `${batchId}:${groupId}`;
  const had = writing.get(key);
  if (had) return had;
  const p = writeSample(batchId, groupId)
    .catch((): SampleResult => ({ ok: false, error: 'Orbit could not write this one. Try again.' }))
    .finally(() => writing.delete(key));
  writing.set(key, p);
  return p;
}

export function SamplesStep({
  view,
  onNext,
  onStep,
  reach,
}: {
  view: OutreachView;
  onNext: () => void;
  onStep: (s: StepName) => void;
  reach: ReadonlySet<StepName>;
}) {
  const groups = sampledGroups(view);
  const [picked, setPicked] = useState<string>();
  const first = groups.find((g) => !isDone(view, g)) ?? groups[0];
  const g = groups.find((x) => x.id === picked) ?? first;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [approving, setApproving] = useState(false);
  const batchId = view.batch.id;

  const write = async (groupId: string) => {
    setErrors(({ [groupId]: _gone, ...rest }) => rest);
    const r = await sampleOnce(batchId, groupId);
    if (!r.ok) setErrors((e) => ({ ...e, [groupId]: r.error }));
  };
  // every group's sample is written at once: the second is ready by the time the first is read
  const waiting = groups
    .filter((x) => !hasSample(view, x) && !errors[x.id])
    .map((x) => x.id)
    .join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: who waits is the whole of it
  useEffect(() => {
    for (const id of waiting.split(' ')) if (id) void write(id);
  }, [waiting]);

  if (!g) return null;
  // one press approves the words on screen, once: a second press while that is being kept does nothing
  const approve = async () => {
    setApproving(true);
    try {
      if (!(await approveSample(batchId, g.id))) return;
      void writeRest(batchId, g.id);
      const next = groups.find((x) => x.id !== g.id && !isDone(view, x));
      if (next) setPicked(next.id);
      else onNext();
    } finally {
      setApproving(false);
    }
  };
  return (
    <Shell at="samples" onStep={approving ? undefined : onStep} reach={reach}>
      <Tabs
        items={groups.map((x) => ({ id: x.id, label: x.name, done: isDone(view, x) }))}
        at={g.id}
        onPick={setPicked}
      />
      <Sample
        key={g.id}
        g={g}
        view={view}
        error={errors[g.id]}
        onRetry={() => void write(g.id)}
        onApprove={approve}
        approving={approving}
      />
    </Shell>
  );
}

function Sample({
  g,
  view,
  error,
  onRetry,
  onApprove,
  approving,
}: {
  g: BatchGroup;
  view: OutreachView;
  error?: string;
  onRetry: () => void;
  onApprove: () => Promise<void>;
  approving: boolean;
}) {
  const members = membersOf(view, g.id);
  const who = g.sample && view.people.get(g.sample.personId);
  const draft = g.sample && view.drafts.get(g.sample.personId);
  /** what the student asked for while it is being written, so its tag is there at once */
  const [asking, setAsking] = useState<{ add?: string; drop?: string; other?: true }>();
  const [trouble, setTrouble] = useState<string>();
  // one written for what they were told before is never offered as the answer to what they are told now
  const there = hasSample(view, g);
  const again = async (what: NonNullable<typeof asking>, work: () => Promise<SampleResult>) => {
    setAsking(what);
    setTrouble(undefined);
    const r = await work().catch(
      (): SampleResult => ({ ok: false, error: 'Orbit could not write this one. Try again.' }),
    );
    if (!r.ok) setTrouble(r.error);
    setAsking(undefined);
    return r.ok;
  };
  if (error && !there)
    return (
      <Foot note={error} tone="warn">
        <Button onClick={onRetry}>Try again</Button>
      </Foot>
    );
  if (!who || !draft || !there)
    return (
      <div className="px-4 py-5" aria-busy="true" data-testid="outreach-writing">
        <span className="shimmer text-[14px]">Writing to someone in {g.name}</span>
        <SkeletonText lines={4} className="mt-4 max-w-[620px]" />
      </div>
    );
  const at = members.findIndex((p) => p.id === who.id);
  const next = members[(at + 1) % members.length];
  const changes = (g.changes ?? []).filter((c) => c !== asking?.drop);
  // there at once, before it is kept; once it is, only the one
  const add = asking?.add?.toLowerCase();
  if (add && !changes.some((c) => c.toLowerCase() === add)) changes.push(asking!.add!);
  return (
    <>
      <div className="flex h-[64px] items-center gap-2.5 px-4">
        <Avatar name={who.displayName} src={who.photoUrl} id={who.id} size={32} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="flex items-center gap-1.5 text-[14px] font-medium">
            <span className="truncate" data-testid="outreach-sample-for">
              {who.displayName}
            </span>
            <SendVia channel={draft.channel} />
          </span>
          <span className="block truncate text-[12.5px] text-ink-3">
            {[who.currentTitle, who.currentOrganizationRaw].filter(Boolean).join(', ')}
          </span>
        </span>
        {next && next.id !== who.id && (
          <Act
            disabled={!!asking}
            onClick={() => void again({ other: true }, () => writeSample(view.batch.id, g.id, next.id))}
            testId="outreach-other"
          >
            Try someone else
          </Act>
        )}
      </div>
      <div className="border-y border-line-2 px-4 py-4">
        <Letter
          key={draft.id}
          batchId={view.batch.id}
          draft={draft}
          name={firstName(who.displayName)}
          busy={!!asking}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3 px-4 py-3">
        <Changes
          items={changes}
          busy={!!asking}
          onAdd={(text) => again({ add: text }, () => addChange(view.batch.id, g.id, text))}
          onDrop={(text) => void again({ drop: text }, () => removeChange(view.batch.id, g.id, text))}
        />
        <Button
          variant="primary"
          className="ml-auto h-11 shrink-0"
          disabled={!!asking || approving || needsLine(draft)}
          title={needsLine(draft) ? 'Fill in the words in brackets first' : undefined}
          onClick={() => void onApprove()}
          data-testid="outreach-approve"
        >
          {members.length === 1 ? 'Use this' : `Use for all ${members.length}`}
        </Button>
      </div>
      {trouble && (
        <p className="px-4 pb-3 text-[13px] text-warn" role="status">
          {trouble}
        </p>
      )}
    </>
  );
}

/** What the student asked to change, a tag each, over a chat box to say one more. */
function Changes({
  items,
  busy,
  onAdd,
  onDrop,
}: {
  items: string[];
  busy: boolean;
  onAdd: (text: string) => Promise<boolean>;
  onDrop: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const add = async () => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t || busy) return;
    if (items.some((i) => i.toLowerCase() === t.toLowerCase())) return setText('');
    setText('');
    // not written: the words come back, to try again or change
    if (!(await onAdd(t))) setText((now) => now || t);
    field.current?.focus();
  };
  return (
    <div className="min-w-[240px] flex-1">
      {items.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {items.map((c) => (
            <span
              key={c}
              className="pop-in inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-[#f2f0ec] pl-3 pr-1 text-[13px] text-ink"
              data-testid="outreach-change"
            >
              <span className="truncate">{c}</span>
              <button
                type="button"
                onClick={() => onDrop(c)}
                disabled={busy}
                aria-label={`Take back "${c}"`}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25 disabled:opacity-40"
              >
                <X size={13} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      {items.length < MAX_CHANGES && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
          // the box Settings, Writing style has for the same words
          className="flex h-11 items-center rounded-full bg-white pr-1.5 pl-[18px] shadow-[0_0_0_1px_#dcd8d2] focus-within:shadow-[0_0_0_1.5px_var(--color-accent)]"
        >
          <input
            ref={field}
            value={text}
            maxLength={160}
            readOnly={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && !text && items.length && !busy) onDrop(items.at(-1)!);
            }}
            placeholder={items.length ? 'Change something else' : 'Tell Orbit what to change'}
            aria-label="Tell Orbit what to change"
            className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[16px] outline-none placeholder:text-ink-3 sm:text-[15px]"
            data-testid="outreach-change-field"
          />
          <button
            type="submit"
            disabled={!text.trim() || busy}
            aria-label="Send"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink text-white transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 disabled:opacity-25"
            data-testid="outreach-change-send"
          >
            {busy ? <Spinner className="h-4 w-4" /> : <ArrowUp size={17} strokeWidth={2} aria-hidden />}
          </button>
        </form>
      )}
    </div>
  );
}
