/**
 * Pick people on a list and act on them: the one pattern every list of people uses (Find people's table, the people
 * Orbit found at a company). A circle on each row picks it, a circle at the top picks everyone shown, Shift picks a
 * range, Escape clears. One button then reads "Act on 3" and opens what can be done with them:
 *
 *   Add to pipeline      a card at To contact for anyone without one; nothing is sent
 *   Message on LinkedIn  Send to many, where Orbit writes each one (a connection request with a note for someone the
 *                        student is not connected to) and the student reads them before anything goes
 *   Email                the same, by email, for those with an address (or one Orbit can look up)
 *   Warm up              only when Orbit runs warm-ups; each list starts them its own way
 *   Save to People       only when someone picked is new
 *
 * The menu says how many each one takes when that is not everyone ("Email, 4 of 6"). Every item answers at once (a
 * toast, or Send to many opening) and the slow part (saving someone new, looking up an address) goes on behind it,
 * with one quiet line if it fails. The list says how its own rows are saved (`save`); the rest is the same everywhere.
 */
import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { type BatchVia, createBatch, linkedInBatchReady } from '../../engine/batch';
import { emailDraftFor } from '../../engine/emailDraft';
import { addToPipeline, removeFromPipeline } from '../../engine/pipelineAdd';
import { autoWarmUpMode } from '../../engine/warmupAuto';
import { useToast } from '../../ui';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';

/** One picked row, as the menu needs it. `src` is the list's own row, handed back to its `save` and `warmUp`. */
export interface Picked<R> {
  key: string;
  name: string;
  /** who they are in Orbit, when they are: someone the student had, or someone saved from this list */
  personId?: string;
  /** not in Orbit yet, and this list can save them */
  isNew: boolean;
  /** Orbit knows who they are on LinkedIn */
  onLinkedIn: boolean;
  email?: string;
  /** no address yet, and Orbit can look one up */
  canFindEmail?: boolean;
  src: R;
}

/** What a save made: row key -> the person they became, and the people with the card each got. */
export interface Saved {
  made: Record<string, string>;
  people: { id: string; displayName: string; chatId?: string }[];
}

/** "Saved Maya Chen to People.", "Saved Maya Chen and Leo Grant to People.", "Saved 4 people to People." */
export function savedWords(people: { displayName?: string }[]): string {
  const n = people.length;
  const names = people.map((p) => p.displayName).filter(Boolean);
  return names.length === n && n === 1
    ? `Saved ${names[0]} to People.`
    : names.length === n && n === 2
      ? `Saved ${names[0]} and ${names[1]} to People.`
      : `Saved ${n} ${n === 1 ? 'person' : 'people'} to People.`;
}

/**
 * The picks after one click on a row's circle. With `from` (Shift was held, and a row was clicked before) everyone
 * between that row and this one goes the same way. `order` is the rows as listed.
 */
export function pickRange(
  order: string[],
  picked: ReadonlySet<string>,
  key: string,
  on: boolean,
  from?: string,
): Set<string> {
  const a = from === undefined ? -1 : order.indexOf(from);
  const b = order.indexOf(key);
  const span = a >= 0 && b >= 0 ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [key];
  const next = new Set(picked);
  for (const k of span) {
    if (on) next.add(k);
    else next.delete(k);
  }
  return next;
}

/** Escape clears the picks (as unticking each row does), unless a menu, a dialog or a box has it. */
export function useEscapeClears(anyPicked: boolean, clear: () => void): void {
  useEffect(() => {
    if (!anyPicked) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target instanceof Element ? e.target : null;
      // a circle just ticked keeps the focus, and is not a box being typed in: Escape still clears from there
      if (
        t?.closest(
          'input:not([type="checkbox"]), textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]',
        )
      )
        return;
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      clear();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [anyPicked]);
}

/**
 * Open, or write, Orbit's own email to someone in People, and say so when it could not. The id of the draft to show
 * (in a panel over the list, never the computer's mail app), or nothing.
 */
export async function writeEmailTo(
  user: User,
  personId: string,
  name: string,
  toast: ReturnType<typeof useToast>,
): Promise<string | undefined> {
  const r = await emailDraftFor(user, personId);
  if (r.kind === 'draft') return r.draft.id;
  if (r.kind === 'warmup_started')
    toast.push({ text: `Warm-up started for ${name}. The first step is in Drafts.`, tone: 'good' });
  else toast.push({ text: `Orbit could not start an email to ${name}.`, tone: 'bad' });
  return undefined;
}

export function useActOnPicked<R>({
  ids,
  user,
  picked,
  server,
  save,
  unsave,
  unpick,
  isBusy,
  lookUpEmail,
  warmUp,
  extra,
}: {
  /** what the menu's test ids start with: "find", "company-people" */
  ids: string;
  user: User | null | undefined;
  /** the rows picked, in the list's order */
  picked: Picked<R>[];
  /** an Orbit account: an address the student does not have yet can be looked up before an email */
  server?: boolean;
  /**
   * Save someone new to People in the background, their rows waiting meanwhile; with a card at To contact when
   * `pipeline`. Undefined when nothing could be saved; someone missing from `made` could not be.
   */
  save: (rows: R[], pipeline: boolean) => Promise<Saved | undefined>;
  /** Undo a save. A list without one has no Undo on "Saved to People". */
  unsave?: (rows: R[], people: Saved['people'], say?: boolean) => Promise<void>;
  unpick: (rows: R[]) => void;
  /** a save of this row is under way: Save to People leaves it alone */
  isBusy?: (row: R) => boolean;
  lookUpEmail?: (row: R) => Promise<unknown> | undefined;
  /** start a warm-up for each of these, the list's own way; offered only while Orbit runs warm-ups */
  warmUp?: (rows: R[]) => void;
  /** the list's own items, after the shared ones (Export CSV) */
  extra?: RowMenuItem[];
}): {
  menu: RowMenuItem[];
  /** the picked who are on LinkedIn: who Message on LinkedIn and Warm up take */
  linkedInRows: R[];
} {
  const toast = useToast();
  const nav = useNavigate();
  const nameOf = (rows: Picked<R>[]) => (rows.length === 1 ? rows[0]!.name : `${rows.length} people`);
  // the new ones a save did not make: everyone when it failed outright
  const missedOf = (fresh: Picked<R>[], saved: Saved | undefined) =>
    saved ? fresh.filter((r) => !saved.made[r.key]) : fresh;
  // who of the picked has a card on the pipeline already (an open one, at any stage)
  const pickedPeople = picked
    .map((r) => r.personId)
    .filter((x): x is string => !!x)
    .join(',');
  const carded = useLiveQuery(
    async () => {
      const people = pickedPeople ? pickedPeople.split(',') : [];
      if (!people.length) return new Set<string>();
      const chats = await db.chats
        .where('personId')
        .anyOf(people)
        .filter((c) => c.stage !== 'archived')
        .toArray();
      return new Set(chats.map((c) => c.personId));
    },
    [pickedPeople],
    new Set<string>(),
  );
  // whether Orbit can send on the student's LinkedIn, and run warm-ups, asked once something is picked
  const anyPicked = picked.length > 0;
  const [linkedInReady, setLinkedInReady] = useState(false);
  const [warmMode, setWarmMode] = useState(false);
  useEffect(() => {
    if (!anyPicked || !user) return;
    let live = true;
    void linkedInBatchReady(user)
      .catch(() => false)
      .then((ok) => live && setLinkedInReady(ok));
    void autoWarmUpMode(user)
      .catch(() => undefined)
      .then((m) => live && setWarmMode(!!m));
    return () => {
      live = false;
    };
  }, [anyPicked, user?.id]);
  // the rows on their way to the pipeline now: the menu counts them as on it already
  const [queued, setQueued] = useState<ReadonlySet<string>>(new Set());
  const queue = (rows: Picked<R>[], on: boolean) =>
    setQueued((q) => {
      const next = new Set(q);
      for (const r of rows) {
        if (on) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });
  // the rows each action takes: a card for anyone not on the pipeline yet (someone new gets one as they are saved),
  // LinkedIn for those with a profile, email for those with an address or one Orbit can look up (an account's)
  const pipelineRows = picked.filter((r) => {
    if (queued.has(r.key)) return false;
    return r.personId ? !carded.has(r.personId) : r.isNew;
  });
  const linkedInRows = picked.filter((r) => r.onLinkedIn);
  const emailRows = picked.filter((r) => !!r.email || !!r.canFindEmail);
  const saveRows = picked.filter((r) => r.isNew);
  // how many of those have an address now, and how many Orbit would look up first
  const withAddress = emailRows.filter((r) => !!r.email).length;
  const toFind = emailRows.length - withAddress;
  const src = (rows: Picked<R>[]) => rows.map((r) => r.src);

  /**
   * Save the new ones picked to People. The toast says so at once (with Undo where the list can take a save back),
   * and each row waits on its save; a save that fails says so in one line.
   */
  const saveToPeople = () => {
    const rows = saveRows.filter((r) => !isBusy?.(r.src));
    if (!rows.length) return;
    unpick(src(rows));
    const done = save(src(rows), false);
    toast.push({
      text: savedWords(rows.map((r) => ({ displayName: r.name }))),
      tone: 'good',
      ttl: 8000,
      ...(unsave
        ? {
            action: {
              label: 'Undo',
              onClick: () =>
                void done.then((saved) =>
                  saved ? unsave(src(rows.filter((r) => saved.made[r.key])), saved.people) : undefined,
                ),
            },
          }
        : {}),
    });
    void done.then((saved) => {
      const missed = missedOf(rows, saved);
      if (missed.length)
        toast.push({ text: `Could not save ${nameOf(missed)}. Try again.`, tone: 'bad', ttl: 9000 });
    });
  };

  /**
   * Put everyone picked who is not on the pipeline at To contact. The toast says so at once, with Undo: someone the
   * student has gets a card here, and someone new is saved (with a card) behind it.
   */
  const toPipeline = () => {
    if (!user) return;
    const rows = pipelineRows;
    if (!rows.length) {
      toast.push({ text: 'Everyone picked is on your pipeline already.' });
      return;
    }
    const already = picked.length - rows.length;
    const fresh = rows.filter((r) => !r.personId);
    const work = (async () => {
      const chatIds: string[] = [];
      for (const r of rows) {
        if (!r.personId) continue;
        const got = await addToPipeline(user, r.personId);
        if (got?.added) chatIds.push(got.chat.id);
      }
      const saved = await save(src(fresh), true);
      if (!saved) return { chatIds, saved, failed: true };
      chatIds.push(...saved.people.map((p) => p.chatId).filter((x): x is string => !!x));
      // someone new the save brought no card for gets one here
      for (const r of fresh) {
        const id = saved.made[r.key];
        if (!id) continue;
        const got = await addToPipeline(user, id);
        if (got?.added) chatIds.push(got.chat.id);
      }
      return { chatIds, saved, failed: missedOf(fresh, saved).length > 0 };
    })()
      .catch(() => ({ chatIds: [] as string[], saved: undefined, failed: true }))
      .finally(() => queue(rows, false));
    queue(rows, true);
    toast.push({
      text: `Added ${nameOf(rows)} to your pipeline, under To contact.${
        already ? ` ${already} ${already === 1 ? 'was' : 'were'} on it already.` : ''
      }`,
      tone: 'good',
      ttl: 8000,
      action: {
        label: 'Undo',
        onClick: async () => {
          const { chatIds, saved } = await work;
          const back = await removeFromPipeline(chatIds);
          const undone = !!unsave && !!saved?.people.length;
          if (unsave && saved?.people.length)
            await unsave(src(fresh.filter((r) => saved.made[r.key])), saved.people, false);
          toast.push({
            text: back || undone ? 'Taken off your pipeline.' : 'Those cards moved on already, so they stay.',
          });
        },
      },
    });
    void work.then(({ failed, saved }) => {
      const missed = missedOf(fresh, saved);
      if (failed)
        toast.push({
          text: missed.length
            ? `Could not save ${nameOf(missed)}, so they are not on your pipeline. Try again.`
            : `Could not add ${nameOf(rows)} to your pipeline. Try again.`,
          tone: 'bad',
          ttl: 9000,
        });
    });
  };

  /**
   * Write to the picked who can be reached this way, in Send to many, where each message is written and read before
   * anything goes. It opens at once with the people the student has; someone new joins it once saved, and someone
   * with no address joins once Orbit found one (Send to many adds them as they arrive).
   */
  const writeTo = async (via: BatchVia) => {
    if (!user) return;
    const rows = via === 'linkedin' ? linkedInRows : emailRows;
    if (!rows.length) return;
    const people = rows.map((r) => r.personId).filter((x): x is string => !!x);
    const fresh = rows.filter((r) => !r.personId);
    const b = await createBatch(user, people);
    nav(`/send?batch=${b.id}&via=${via}`);
    const joining = save(src(fresh), true).then(async (saved) => {
      const missed = missedOf(fresh, saved);
      if (missed.length)
        toast.push({
          text: `Could not save ${nameOf(missed)}, so Orbit cannot write to them yet. Try again.`,
          tone: 'bad',
          ttl: 9000,
        });
      if (!saved) return;
      const more = fresh.map((r) => saved.made[r.key]).filter((x): x is string => !!x);
      if (!more.length) return;
      const cur = await db.batches.get(b.id);
      if (cur) await db.batches.update(b.id, { personIds: [...new Set([...cur.personIds, ...more])] });
    });
    // an address to look up does not hold the page: each is looked up at once, side by side
    const lookups =
      via === 'email' && server && lookUpEmail
        ? rows.filter((r) => !r.email).map((r) => Promise.resolve(lookUpEmail(r.src)).catch(() => undefined))
        : [];
    await Promise.all([joining, ...lookups]);
  };

  const ofN = (k: number) => (k < picked.length ? `${k} of ${picked.length}` : undefined);
  const menu: RowMenuItem[] = [
    {
      label: 'Add to pipeline',
      detail: pipelineRows.length ? ofN(pipelineRows.length) : 'On it',
      disabled: !pipelineRows.length,
      title: pipelineRows.length
        ? 'Put them at To contact. Nothing is sent'
        : 'Everyone picked is on your pipeline already',
      testId: `${ids}-act-pipeline`,
      onSelect: toPipeline,
    },
    {
      label: 'Message on LinkedIn',
      detail: !linkedInReady
        ? 'Not connected'
        : linkedInRows.length
          ? ofN(linkedInRows.length)
          : 'No profiles',
      disabled: !linkedInReady || !linkedInRows.length,
      title: !linkedInReady
        ? 'Connect LinkedIn in Settings to send from Orbit'
        : 'Orbit writes each one, and you read them before anything is sent',
      testId: `${ids}-write-picked`,
      onSelect: () => void writeTo('linkedin'),
    },
    {
      label: 'Email',
      detail: !emailRows.length
        ? 'No addresses'
        : toFind
          ? withAddress
            ? `${withAddress} of ${picked.length}, ${toFind} to look up`
            : `${toFind} to look up`
          : ofN(withAddress),
      disabled: !emailRows.length,
      title: 'Orbit writes each one, and you read them before anything is sent',
      testId: `${ids}-email-picked`,
      onSelect: () => void writeTo('email'),
    },
    // only while Orbit runs warm-ups (one press starts each run): otherwise the steps are the student's to do by
    // hand, one person at a time
    ...(warmMode && warmUp
      ? [
          {
            label: 'Warm up',
            detail: linkedInRows.length ? ofN(linkedInRows.length) : 'No profiles',
            disabled: !linkedInRows.length,
            title: 'Orbit warms up over two days at most, then sends the connection request',
            testId: `${ids}-act-warmup`,
            onSelect: () => warmUp(src(linkedInRows)),
          },
        ]
      : []),
    // only when someone picked is new: everyone else is in People already, so there is nothing to save
    ...(saveRows.length
      ? [
          {
            label: 'Save to People',
            detail: ofN(saveRows.length),
            title: 'Save them to People. Nothing is sent',
            testId: `${ids}-add-picked`,
            onSelect: saveToPeople,
          },
        ]
      : []),
    ...(extra ?? []),
  ];
  return { menu, linkedInRows: src(linkedInRows) };
}

/**
 * The button the picks bring: "Act on 3", opening the menu. Nothing shows with nothing picked; how many are picked is
 * said to a screen reader as it changes.
 */
export function ActOnPicked({ count, menu, testId }: { count: number; menu: RowMenuItem[]; testId: string }) {
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite" data-testid={`${testId}-count`}>
        {count > 0 ? `${count} picked` : ''}
      </span>
      {count > 0 && (
        <RowMenu
          trigger={<>Act on {count}</>}
          // the name a screen reader hears is the words on the button
          label={`Act on ${count}`}
          items={menu}
          testId={testId}
        />
      )}
    </>
  );
}
