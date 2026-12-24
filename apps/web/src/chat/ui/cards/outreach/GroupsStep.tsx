/**
 * Step two: who gets what (docs/plan/47-outreach-commands.md §0.3, §5). One row a group: who is in it, what the
 * student wants from them in their own words, and who writes it. Every change to who is where moves their photo to
 * its new row (FaceStage), and can be undone.
 */
import { Check, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { BatchGroup, GroupMode } from '../../../../db/schema';
import {
  type GroupBy,
  groupsNeeding,
  movePeople,
  NOTE_MAX,
  removeGroup,
  renameGroup,
  SAY_MAX,
  setGroupMode,
  setGroupSay,
  setGroupTemplate,
  setPersonNote,
} from '../../../../engine/outreachGroups';
import {
  addGroup,
  emptyGroup,
  splitBy,
  splitByWords,
  undoAddGroup,
  undoSplit,
} from '../../../../engine/outreachSplit';
import { Avatar, Button, cx, PickCircle, Spinner } from '../../../../ui';
import { RowMenu } from '../../../../ui/RowMenu';
import { FaceStage } from './FaceStage';
import { Act, Faces, Foot, firstName, Grow, Shell, type StepName } from './parts';
import { membersOf, type OutreachView } from './useOutreach';

const MODES: { mode: GroupMode; label: string }[] = [
  { mode: 'each', label: 'Personal' },
  { mode: 'same', label: 'Same for all' },
  { mode: 'mine', label: 'I write it' },
];
const SPLITS: { by: GroupBy; label: string }[] = [
  { by: 'role', label: 'Role' },
  { by: 'connection', label: 'Connection' },
  { by: 'school', label: 'School' },
  { by: 'company', label: 'Company' },
  { by: 'none', label: 'One group' },
];
/** What most students want, one press each: a start to change, never a message. */
const ASKS = ['Ask for 15 minutes', 'Ask for advice', 'Show what I built', 'Ask for an intro'];
const FIELDS = [
  { field: '{first}', label: 'First name' },
  { field: '{company}', label: 'Company' },
];
const MEMBERS = 5;
const TINT = 'bg-[#faf9f7]';

/** The last change to who is where, and how to take it back. */
interface Change {
  /** the new group it is about: its line sits under it */
  groupId?: string;
  line?: string;
  undo: () => Promise<unknown>;
}

export function GroupsStep({
  view,
  onNext,
  onStep,
}: {
  view: OutreachView;
  onNext: () => void;
  onStep: (s: StepName) => void;
}) {
  const { batch, groups } = view;
  const [focus, setFocus] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [change, setChange] = useState<Change>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = !groupsNeeding(batch).length;
  const samples = groups.filter((g) => g.mode !== 'mine' && membersOf(view, g.id).length).length;

  /** One change at a time: a second press while the words are being read would sort people twice. */
  const run = async (work: () => Promise<Change | string | undefined>) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await work();
      if (typeof r === 'string') setError(r);
      else setChange(r);
      return typeof r !== 'string';
    } catch {
      setError('That did not work. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const undo = () => {
    const c = change;
    if (!c) return;
    setChange(undefined);
    void c.undo();
  };
  const nameOf = (id: string) => groups.find((g) => g.id === id)?.name ?? 'another group';

  const add = (words: string) =>
    run(async () => {
      const r = await addGroup(batch.id, words);
      if (!r.ok) return r.error;
      const from = new Map<string, number>();
      for (const m of r.moved) from.set(m.from, (from.get(m.from) ?? 0) + 1);
      return {
        groupId: r.groupId,
        // names are read now: the group they came from may be renamed later
        line: r.moved.length
          ? [...from].map(([id, n]) => `${n} from ${nameOf(id)}`).join(', ')
          : 'No one fits yet',
        undo: () => undoAddGroup(batch.id, r),
      };
    });
  const split = (how: { by: GroupBy } | { words: string }) => {
    setOpen(undefined);
    return run(async () => {
      const r = 'by' in how ? await splitBy(batch.id, how.by) : await splitByWords(batch.id, how.words);
      return r.ok ? { undo: () => undoSplit(batch.id, r.undo) } : r.error;
    });
  };
  const move = async (ids: string[], to: string | undefined) => {
    const back = new Map<string, string[]>();
    for (const id of ids) {
      const g = view.where[id];
      if (g && g !== to) back.set(g, [...(back.get(g) ?? []), id]);
    }
    let made: string | undefined;
    if (to) await movePeople(batch.id, ids, to);
    else made = await emptyGroup(batch.id, undefined, ids);
    setChange({
      undo: async () => {
        for (const [g, who] of back) await movePeople(batch.id, who, g);
        if (made) await removeGroup(batch.id, made);
      },
    });
  };

  return (
    <Shell
      at="groups"
      onStep={onStep}
      aside={<SplitMenu by={batch.outreach.by} words={batch.outreach.byWords} busy={busy} onSplit={split} />}
    >
      <FaceStage where={view.where} faces={view.faces}>
        <ul className="divide-y divide-line-2 border-y border-line-2">
          {groups.map((g) => (
            <GroupRow
              key={g.id}
              g={g}
              view={view}
              focused={focus === g.id}
              open={open === g.id}
              others={groups.filter((x) => x.id !== g.id)}
              onFocus={(on) => setFocus((f) => (on ? g.id : f === g.id ? undefined : f))}
              onOpen={() => setOpen((o) => (o === g.id ? undefined : g.id))}
              onMove={move}
              onRemove={async () => {
                setOpen(undefined);
                setChange(undefined);
                await removeGroup(batch.id, g.id);
              }}
              under={
                change?.groupId === g.id && (
                  <p
                    className="fade-up flex flex-wrap items-center gap-x-3 px-4 pb-3.5 text-[13px] text-ink-3 @[560px]:-mt-2 @[560px]:pl-[88px]"
                    role="status"
                    data-testid="outreach-moved"
                  >
                    {change.line}
                    <Act onClick={undo} testId="outreach-undo">
                      Undo
                    </Act>
                  </p>
                )
              }
            />
          ))}
          {adding && <AddRow busy={busy} onAdd={add} onClose={() => setAdding(false)} />}
        </ul>
      </FaceStage>
      <Foot
        tone={error ? 'warn' : undefined}
        note={
          error ??
          (adding ? undefined : (
            <span className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="inline-flex items-center gap-1.5 rounded-[4px] font-medium text-ink-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25 pointer-coarse:min-h-11"
                data-testid="outreach-add-group"
              >
                <Plus size={15} aria-hidden /> Add a group
              </button>
              {change && !change.groupId && (
                <Act onClick={undo} testId="outreach-undo">
                  Undo
                </Act>
              )}
            </span>
          ))
        }
      >
        <Button variant="primary" disabled={!ready || busy} onClick={onNext} data-testid="outreach-write">
          {samples === 0 ? 'Look them over' : samples === 1 ? 'Write a sample' : `Write ${samples} samples`}
        </Button>
      </Foot>
    </Shell>
  );
}

// ---------- one group ----------

function GroupRow({
  g,
  view,
  focused,
  open,
  others,
  onFocus,
  onOpen,
  onMove,
  onRemove,
  under,
}: {
  g: BatchGroup;
  view: OutreachView;
  focused: boolean;
  open: boolean;
  others: BatchGroup[];
  onFocus: (on: boolean) => void;
  onOpen: () => void;
  onMove: (ids: string[], to: string | undefined) => Promise<void>;
  onRemove: () => Promise<void>;
  under: ReactNode;
}) {
  const members = membersOf(view, g.id);
  const faces = members.flatMap((p) => view.faces.get(p.id) ?? []);
  const li = view.batch.outreach.channel === 'linkedin';
  const kinds = new Set(members.map((p) => view.kind.get(p.id)));
  const when =
    li && members.length && kinds.size === 1
      ? kinds.has('request')
        ? 'Sent once they accept'
        : 'Sent now'
      : undefined;
  const mine = g.mode === 'mine';
  const say = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(g.say);
  // the student's own typing leads; a change from elsewhere (a split, Undo) shows once they are not in the field
  useEffect(() => {
    if (document.activeElement !== say.current) setText(g.say);
  }, [g.say]);
  const write = (v: string) => {
    setText(v);
    void setGroupSay(view.batch.id, g.id, v);
  };
  return (
    <li
      className={cx(
        'transition-colors duration-200 [--who:212px] @[680px]:[--who:244px]',
        (focused || mine) && TINT,
      )}
      data-testid="outreach-group"
      data-group={g.name}
    >
      <div className="grid min-h-[68px] grid-cols-[1fr_auto] items-center gap-x-5 gap-y-1 px-4 py-3 @[560px]:grid-cols-[var(--who)_1fr_auto]">
        <div className="flex min-w-0 items-center gap-3">
          <Faces group={g.id} people={faces} ring={focused || mine ? 'ring-[#faf9f7]' : undefined} />
          <span className="fade-up min-w-0 leading-[1.35]">
            <span className="flex min-w-0 items-center gap-1.5 text-[14px]">
              <GroupName g={g} onRename={(name) => renameGroup(view.batch.id, g.id, name)} />
              <Count n={members.length} />
              <button
                type="button"
                onClick={onOpen}
                aria-expanded={open}
                aria-label={open ? `Close ${g.name}` : `Open ${g.name}`}
                className="-m-1.5 rounded-full p-1.5 text-ink-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25"
                data-testid="outreach-open-group"
              >
                <ChevronRight
                  size={14}
                  className={cx('transition-transform duration-200', open && 'rotate-90')}
                  aria-hidden
                />
              </button>
            </span>
            {when && <span className="block whitespace-nowrap text-[12px] text-ink-3">{when}</span>}
          </span>
        </div>
        <div className="fade-up order-last col-span-2 min-w-0 text-[14px] leading-[1.45] @[560px]:order-none @[560px]:col-span-1">
          {mine ? (
            <span className="text-ink-3">Your own message</span>
          ) : (
            <Grow
              inputRef={say}
              value={text}
              maxLength={SAY_MAX}
              onChange={(e) => write(e.target.value.replace(/\n/g, ' '))}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.preventDefault()}
              onFocus={() => onFocus(true)}
              onBlur={() => onFocus(false)}
              placeholder={`What do you want from ${called(g.name)}?`}
              aria-label={`What you want from ${g.name}`}
              data-testid="outreach-say"
            />
          )}
        </div>
        <RowMenu
          triggerVariant="plain"
          label={`Who writes to ${g.name}`}
          trigger={MODES.find((m) => m.mode === g.mode)!.label}
          testId="outreach-mode"
          items={MODES.map((m) => ({
            label: m.label,
            checked: m.mode === g.mode,
            onSelect: () => void setGroupMode(view.batch.id, g.id, m.mode),
          }))}
        />
      </div>
      {focused && !mine && !text.trim() && (
        <div className="fade-up flex flex-wrap gap-x-5 gap-y-2 px-4 pb-4 @[560px]:-mt-2 @[560px]:pl-[calc(var(--who)+36px)]">
          {ASKS.map((a) => (
            <Act
              key={a}
              onClick={() => {
                write(a);
                const el = say.current;
                requestAnimationFrame(() => el?.setSelectionRange(a.length, a.length));
              }}
            >
              {a}
            </Act>
          ))}
        </div>
      )}
      {mine && <OwnMessage g={g} batchId={view.batch.id} subject={!li} />}
      {under}
      {open && (
        <Members
          view={view}
          g={g}
          others={others}
          onMove={onMove}
          onRemove={others.length ? onRemove : undefined}
        />
      )}
    </li>
  );
}

/** "Partners" reads as "partners" in a sentence; "MBA alumni" and "Harbor Row" keep their capitals. */
const called = (name: string) =>
  /^(not )?connected$|^new group$/i.test(name)
    ? 'them'
    : /^[A-Z][a-z]+(?: [a-z]+)*$/.test(name)
      ? name.toLowerCase()
      : name;

/** A number that changes with a small lift, so the eye catches which groups grew and which shrank. */
function Count({ n }: { n: number }) {
  const first = useRef(n);
  if (first.current !== n) first.current = Number.NaN;
  return (
    <span
      key={n}
      className={cx('tabular-nums text-ink-3', Number.isNaN(first.current) && 'fade-up inline-block')}
      data-testid="outreach-count"
    >
      {n}
    </span>
  );
}

function GroupName({ g, onRename }: { g: BatchGroup; onRename: (name: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string>();
  const done = (keep: boolean) => {
    if (keep && draft?.trim() && draft.trim() !== g.name) void onRename(draft);
    setDraft(undefined);
  };
  if (draft === undefined)
    return (
      <button
        type="button"
        onClick={() => setDraft(g.name)}
        className="min-w-0 truncate rounded-[4px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
        title="Rename"
        data-testid="outreach-group-name"
      >
        {g.name}
      </button>
    );
  return (
    <input
      // the press that opened it was for typing here
      ref={(el) => {
        if (el && document.activeElement !== el) el.select();
      }}
      value={draft}
      maxLength={60}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(true);
        if (e.key === 'Escape') {
          e.stopPropagation();
          done(false);
        }
      }}
      aria-label={`Name of ${g.name}`}
      className="w-[104px] border-0 bg-transparent p-0 text-[14px] font-medium outline-none"
      data-testid="outreach-rename"
    />
  );
}

/** "I write it": the student's own words, with each person's name and company filled in. */
function OwnMessage({ g, batchId, subject }: { g: BatchGroup; batchId: string; subject: boolean }) {
  const [t, setT] = useState(g.template ?? { subject: '', body: '' });
  const body = useRef<HTMLTextAreaElement>(null);
  const save = (next: typeof t) => {
    setT(next);
    void setGroupTemplate(batchId, g.id, next);
  };
  const put = (field: string) => {
    const el = body.current;
    const at = el?.selectionStart ?? t.body.length;
    save({ ...t, body: t.body.slice(0, at) + field + t.body.slice(el?.selectionEnd ?? at) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + field.length, at + field.length);
    });
  };
  return (
    <div className="fade-up px-4 pb-4 text-[14px] leading-[1.6] @[560px]:pl-[calc(var(--who)+36px)]">
      {subject && (
        <Grow
          value={t.subject}
          onChange={(e) => save({ ...t, subject: e.target.value.replace(/\n/g, ' ') })}
          placeholder="Subject"
          aria-label={`Subject for ${g.name}`}
          className="mb-2 font-semibold"
          data-testid="outreach-own-subject"
        />
      )}
      <Grow
        inputRef={body}
        value={t.body}
        onChange={(e) => save({ ...t, body: e.target.value })}
        placeholder="Hi {first},"
        aria-label={`Your message to ${g.name}`}
        className="min-h-[92px]"
        data-testid="outreach-own-body"
      />
      <div className="mt-2 flex gap-5">
        {FIELDS.map((f) => (
          <Act key={f.field} onClick={() => put(f.field)}>
            {f.label}
          </Act>
        ))}
      </div>
    </div>
  );
}

// ---------- who is in a group ----------

function Members({
  view,
  g,
  others,
  onMove,
  onRemove,
}: {
  view: OutreachView;
  g: BatchGroup;
  others: BatchGroup[];
  onMove: (ids: string[], to: string | undefined) => Promise<void>;
  onRemove?: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const members = membersOf(view, g.id);
  const shown = all ? members : members.slice(0, MEMBERS);
  // someone who left the group while they were picked is not picked any more
  const chosen = members.filter((p) => picked.has(p.id)).map((p) => p.id);
  const go = async (to: string | undefined) => {
    setPicked(new Set());
    await onMove(chosen, to);
  };
  return (
    <div className={cx('border-t border-line-2 px-4 pb-3', TINT)} data-testid="outreach-members">
      <ul className="divide-y divide-line-2">
        {shown.map((p) => (
          <li key={p.id} data-member={p.id} className="flex h-[52px] items-center gap-2.5">
            <PickCircle
              checked={picked.has(p.id)}
              onChange={(on) =>
                setPicked((s) => {
                  const n = new Set(s);
                  if (on) n.add(p.id);
                  else n.delete(p.id);
                  return n;
                })
              }
              label={`Pick ${p.displayName}`}
              size={18}
              testId="outreach-pick-member"
            />
            <span data-face={p.id} data-list="" className="flex">
              <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={28} />
            </span>
            <span className="w-[120px] min-w-0 shrink-0 leading-tight @[560px]:w-[calc(var(--who)-56px)]">
              <span className="block truncate text-[13.5px] font-medium">{p.displayName}</span>
              <span className="block truncate text-[12px] text-ink-3">
                {p.currentOrganizationRaw ?? p.currentTitle}
              </span>
            </span>
            {g.mode === 'each' && (
              <Note batchId={view.batch.id} id={p.id} name={p.displayName} note={view.batch.notes?.[p.id]} />
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex min-h-7 items-center gap-4">
        {members.length > MEMBERS && (
          <Act quiet onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${members.length}`}
          </Act>
        )}
        {onRemove && !chosen.length && (
          <Act quiet onClick={() => void onRemove()} testId="outreach-remove-group">
            Remove group
          </Act>
        )}
        {chosen.length > 0 && (
          <span className="ml-auto">
            <RowMenu
              triggerVariant="link"
              label={`Move ${chosen.length} to another group`}
              trigger={`Move ${chosen.length} to`}
              testId="outreach-move"
              items={[
                ...others.map((o) => ({
                  label: o.name,
                  detail: `${membersOf(view, o.id).length}`,
                  onSelect: () => void go(o.id),
                })),
                { label: 'New group', onSelect: () => void go(undefined) },
              ]}
            />
          </span>
        )}
      </div>
    </div>
  );
}

/** One line about one person, for their message only. */
function Note({
  batchId,
  id,
  name,
  note = '',
}: {
  batchId: string;
  id: string;
  name: string;
  note?: string;
}) {
  const [text, setText] = useState(note);
  return (
    <input
      value={text}
      maxLength={NOTE_MAX}
      onChange={(e) => {
        setText(e.target.value);
        void setPersonNote(batchId, id, e.target.value);
      }}
      placeholder="Add a note"
      aria-label={`A note about ${firstName(name)}, for their message`}
      className="h-full min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-[13px] text-ink outline-none placeholder:text-ink-3"
      data-testid="outreach-note-about"
    />
  );
}

// ---------- new groups ----------

/** "Used to be founders": who belongs, in the student's words. Orbit finds them in the other groups. */
function AddRow({
  busy,
  onAdd,
  onClose,
}: {
  busy: boolean;
  onAdd: (words: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [words, setWords] = useState('');
  const add = async () => {
    if (!words.trim() || busy) return;
    if (await onAdd(words.trim())) onClose();
  };
  return (
    <li
      className={cx(
        'fade-up grid min-h-[68px] grid-cols-[1fr_auto] items-center gap-x-5 px-4 text-[14px]',
        TINT,
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-6 w-[60px] shrink-0 items-center justify-center text-ink-3">
          {busy ? <Spinner /> : <Plus size={16} aria-hidden />}
        </span>
        <input
          // the press on "Add a group" was for typing here
          ref={(el) => {
            if (el && !el.dataset.ready) {
              el.dataset.ready = 'true';
              el.focus();
            }
          }}
          value={words}
          maxLength={120}
          readOnly={busy}
          onChange={(e) => setWords(e.target.value)}
          onBlur={() => !words.trim() && onClose()}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void add();
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder="Who belongs in it?"
          aria-label="Who belongs in the new group"
          className="h-10 min-w-0 flex-1 border-0 bg-transparent p-0 font-medium outline-none placeholder:font-normal placeholder:text-ink-3"
          data-testid="outreach-add-words"
        />
      </span>
      <Act onClick={() => void add()} disabled={!words.trim() || busy} testId="outreach-add">
        Add
      </Act>
    </li>
  );
}

function SplitMenu({
  by,
  words,
  busy,
  onSplit,
}: {
  by?: string;
  words?: string;
  busy: boolean;
  onSplit: (how: { by: GroupBy } | { words: string }) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState('');
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const pick = async (how: { by: GroupBy } | { words: string }) => {
    if ('words' in how && !how.words) return;
    setOpen(false);
    setOwn('');
    await onSplit(how);
  };
  return (
    <span
      ref={box}
      className="relative flex items-center gap-1.5"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      {busy && <Spinner />}
      Split by
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex max-w-[180px] items-center gap-1 rounded-[4px] text-ink-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-2 disabled:opacity-60 pointer-coarse:min-h-11"
        data-testid="outreach-split"
      >
        <span className="truncate">
          {SPLITS.find((s) => s.by === by)?.label ?? (words || (by === 'own' ? 'Your message' : 'Role'))}
        </span>
        <ChevronDown
          size={14}
          className={cx('shrink-0 text-ink-3 transition-transform duration-150', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open && (
        <span
          className="pop-in absolute right-0 top-[calc(100%+8px)] z-40 block w-[248px] rounded-[10px] border border-line bg-canvas p-1.5 text-ink shadow-[0_8px_24px_rgba(0,0,0,0.10)]"
          role="menu"
          data-testid="outreach-split-menu"
        >
          {SPLITS.map((s) => (
            <button
              key={s.by}
              type="button"
              role="menuitemradio"
              aria-checked={s.by === by}
              onClick={() => void pick({ by: s.by })}
              className="flex h-9 w-full items-center rounded-[7px] px-2.5 text-left text-[13.5px] outline-none hover:bg-canvas-2 focus-visible:bg-canvas-2"
            >
              {s.label}
              {s.by === by && <Check size={14} className="ml-auto text-ink-3" aria-hidden />}
            </button>
          ))}
          <span className="mt-1.5 flex h-11 items-center gap-2 border-t border-line-2 px-2.5 pt-1.5">
            <input
              value={own}
              maxLength={160}
              onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void pick({ words: own.trim() });
              }}
              placeholder="Or say how"
              aria-label="Split in your own words"
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[13.5px] outline-none placeholder:text-ink-3"
              data-testid="outreach-split-words"
            />
            <Act
              onClick={() => void pick({ words: own.trim() })}
              disabled={!own.trim()}
              testId="outreach-split-own"
            >
              Split
            </Act>
          </span>
        </span>
      )}
    </span>
  );
}
