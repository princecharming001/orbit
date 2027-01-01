/**
 * The one card the drafts list and Today's list are drawn with. Two views:
 *
 * - the list: everyone, grouped by who is waiting on whom, a face and what they do;
 * - one of them open: a row of faces, with that person's draft ready to edit and send (or, on Today's list, their
 *   prep or the question about them). A face switches; the open face pressed again goes back to the list.
 */
import type { MessageKind, OutboundMessage, Person } from '@orbit/core';
import { MESSAGE_KIND_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { DraftEditor, OutboxStatus } from '../../../components/DraftEditor';
import { db } from '../../../db/schema';
import { needsALine } from '../../../engine/draftPicks';
import { isScheduled } from '../../../engine/queue';
import { Avatar, Button, Chip, cx } from '../../../ui';
import { DraftOwnersContext, GlassCard, useFold } from './parts';
import type { CardActions } from './ResultCard';
import { textOf, useDraftSender } from './SendList';

/** A row of the card: a draft, by its id, or something else of the day with what it opens to. */
export interface QueueItem {
  /** the row's own id, which stays put: the draft's, the card's, or the person's */
  id: string;
  /** the draft it opens as, when that is not its id */
  draftId?: string;
  testId?: string;
  /** a draft filed under another card's heading (a chat's draft sits with its chat's stage) */
  group?: string;
  other?: {
    personId?: string;
    name?: string;
    /** who they are as the result carried them, for a person this browser has no row for yet */
    person?: Person;
    group: string;
    /** said after what they do, where a draft says its kind */
    label?: string;
    body: ReactNode;
  };
}

interface Row {
  item: QueueItem;
  id: string;
  personId?: string;
  person?: Person;
  name: string;
  group: string;
  draft?: OutboundMessage;
}

/** The statuses a draft can still be edited and sent from. */
const OPEN = new Set(['draft', 'failed']);
/** What a row says once its message was sent (or not); nothing while it is a draft. */
function statusOf(d: OutboundMessage): string | undefined {
  if (d.status === 'failed') return 'Not sent';
  if (isScheduled(d)) return 'Scheduled';
  // Orbit could not send it itself, so it opened where the student sends it
  if (d.status === 'handed_off') return 'Ready to send';
  return ['queued', 'approved', 'sending', 'sent'].includes(d.status) ? 'Sent' : undefined;
}

const WAITING = new Set<MessageKind>(['reply', 'schedule', 'forward_intro']);
const NEW_PEOPLE = new Set<MessageKind>(['outreach', 'first_touch', 'warm_first_touch']);
const GROUPS = ['Waiting on you', 'Prep', 'Keep warm', 'New people'];
export type Group = 'Waiting on you' | 'Prep' | 'Keep warm' | 'New people';
export const groupOf = (kind: MessageKind): Group =>
  WAITING.has(kind) ? 'Waiting on you' : NEW_PEOPLE.has(kind) ? 'New people' : 'Keep warm';
/** The rows the card shows before "Show all". */
const SHOWN = 12;

/** What they do, in one line. */
const tagline = (p: Person | undefined) =>
  p?.currentTitle && p.currentOrganizationRaw
    ? `${p.currentTitle} at ${p.currentOrganizationRaw}`
    : (p?.currentTitle ?? p?.headline ?? p?.currentOrganizationRaw ?? '');

export function DraftQueue({
  items,
  origin,
  actions,
  aside,
  kind,
  groups = GROUPS,
  sendAll,
}: {
  items: QueueItem[];
  /** which card this is, for the page's test ids */
  kind: string;
  /** the run that listed these drafts: a send goes through its confirmation */
  origin: string;
  actions: CardActions;
  /** the way to the card's page (Drafts, People), beside the first group */
  aside?: ReactNode;
  /** the headings, in order, when they are not the drafts' own */
  groups?: string[];
  /** Send all at the foot of the list; 'asked' when the student asked for it in words, so its one question is open */
  sendAll?: boolean | 'asked';
}) {
  const draftOf = (x: QueueItem) => (x.other ? undefined : (x.draftId ?? x.id));
  const key = items.map((x) => `${draftOf(x) ?? ''}:${x.other?.personId ?? ''}`).join(',');
  // kept by the draft and the person, not by position: while a changed list is read, the rows already here stay
  const records = useLiveQuery(async () => {
    const drafts = await db.outbound.bulkGet(items.map((x) => draftOf(x) ?? ''));
    const people = await db.people.bulkGet(
      items.map((x, i) => x.other?.personId ?? drafts[i]?.personId ?? ''),
    );
    return {
      drafts: new Map(drafts.flatMap((d) => (d ? [[d.id, d] as const] : []))),
      people: new Map(people.flatMap((p) => (p ? [[p.id, p] as const] : []))),
      // asked for and not there: a draft taken off this browser
      asked: new Set(items.flatMap((x) => draftOf(x) ?? [])),
    };
  }, [key]);
  const [openId, setOpenId] = useState<string>();
  const sender = useDraftSender(origin, actions);
  // a draft not read yet: its place is held, so the card is its full height from the first frame
  let unread = 0;
  const rows = items.flatMap((item): Row[] => {
    if (item.other) {
      const { personId, group, name } = item.other;
      const person = (personId && records?.people.get(personId)) || item.other.person;
      return [{ item, id: item.id, personId, person, group, name: person?.displayName ?? name ?? 'Someone' }];
    }
    const draftId = draftOf(item)!;
    const draft = records?.drafts.get(draftId);
    if (!draft) {
      if (!records?.asked.has(draftId)) unread++;
      return [];
    }
    // one the student removed leaves the list, and one brought back returns
    if (draft.status === 'cancelled') return [];
    const person = records?.people.get(draft.personId);
    return [
      {
        item,
        id: item.id,
        personId: draft.personId,
        person,
        draft,
        group: item.group ?? groupOf(draft.kind),
        name: person?.displayName ?? draft.toEmail ?? 'Someone',
      },
    ];
  });
  // the list and the face row share one order: group by group
  const ordered = groups.flatMap((g) => rows.filter((r) => r.group === g));
  const fold = useFold(ordered, SHOWN);
  const holding = Math.max(0, Math.min(unread, SHOWN - fold.shown.length));
  const held = Array.from({ length: holding }, (_, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: blank places, all alike
    <div key={i} className="h-[49px]" aria-busy="true" />
  ));
  if (!ordered.length && unread)
    return (
      <GlassCard kind={kind}>
        {aside && <div className="flex justify-end">{aside}</div>}
        {held}
      </GlassCard>
    );
  if (!ordered.length)
    return (
      <GlassCard kind={kind}>
        <p className="text-[13px] text-ink-3">All the drafts are removed.</p>
      </GlassCard>
    );
  const open = ordered.find((r) => r.id === openId);
  // what Send all takes: every draft listed that can go as it is written (one still missing a line waits for it)
  const ready = ordered.flatMap((r) =>
    r.draft && OPEN.has(r.draft.status) && !needsALine(r.draft) ? r.draft : [],
  );
  return (
    <GlassCard kind={kind}>
      {open ? (
        <OneOpen rows={ordered} open={open} onPick={setOpenId} origin={origin} actions={actions} />
      ) : (
        <>
          {groups.map((group, n) => {
            const mine = fold.shown.filter((r) => r.group === group);
            if (!mine.length) return null;
            const first = groups.slice(0, n).every((g) => !fold.shown.some((r) => r.group === g));
            return (
              <section key={group} className={cx(!first && 'mt-3')}>
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-[12px] font-semibold text-ink-3">{group}</h4>
                  {first && aside}
                </div>
                <ul className="divide-y divide-line-2 -mx-1.5">
                  {mine.map((r) => {
                    const send = r.draft && sender.states[r.draft.id];
                    // pressed: the row reads as sent at once, while the send finishes behind
                    const status =
                      send?.state === 'sending'
                        ? 'Sent'
                        : send?.state === 'failed'
                          ? 'Not sent'
                          : r.draft && statusOf(r.draft);
                    return (
                      <li key={r.id} data-testid={r.item.testId}>
                        <button
                          type="button"
                          onClick={() => setOpenId(r.id)}
                          className="group/row flex w-full min-w-0 items-center gap-2.5 px-1.5 py-2 rounded-[8px] text-left hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                          data-testid="queue-row"
                        >
                          <Avatar name={r.name} src={r.person?.photoUrl} id={r.personId ?? r.id} size={32} />
                          <span className="min-w-0 flex-1 leading-tight">
                            <span className="block truncate font-medium">{r.name}</span>
                            <span
                              className={cx(
                                'block text-[12.5px]',
                                send?.error ? 'text-bad' : 'truncate text-ink-3',
                              )}
                            >
                              {send?.error ?? tagline(r.person)}
                            </span>
                          </span>
                          {status && (
                            <Chip tone={status === 'Sent' || status === 'Scheduled' ? 'good' : 'warn'}>
                              {status}
                            </Chip>
                          )}
                          <span
                            aria-hidden
                            className="shrink-0 inline-flex h-7 items-center rounded-[6px] border border-line px-2.5 text-[12.5px] font-medium group-hover/row:bg-white"
                          >
                            Open
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {held}
          {fold.more}
          {sendAll && <SendAllFoot drafts={ready} sender={sender} asked={sendAll === 'asked'} />}
        </>
      )}
    </GlassCard>
  );
}

/**
 * The foot of the list: one button that sends every draft listed. It asks once, in its own place, then each goes
 * through its own approval, one after another; a row says Sent, or why it did not go.
 */
function SendAllFoot({
  drafts,
  sender,
  asked,
}: {
  drafts: OutboundMessage[];
  sender: ReturnType<typeof useDraftSender>;
  asked: boolean;
}) {
  const [asking, setAsking] = useState(asked);
  if (drafts.length < 2 || sender.busy) return null;
  const sendAll = () => {
    setAsking(false);
    return sender.run(async () => {
      const ids = drafts.map((d) => d.id);
      sender.pressed(ids);
      // read again at the press: a message changed in its open view goes as it was last written
      for (const [i, now] of (await db.outbound.bulkGet(ids)).entries()) {
        const d = now ?? drafts[i]!;
        await sender.sendOne(d, textOf(d));
      }
    });
  };
  return (
    <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-line-2 pt-3">
      {asking ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => setAsking(false)}
            data-testid="queue-send-all-no"
          >
            Not yet
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => void sendAll()}
            data-testid="queue-send-all-yes"
          >
            Yes, send {drafts.length}
          </Button>
        </>
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="max-sm:min-h-11"
          onClick={() => setAsking(true)}
          data-testid="queue-send-all"
        >
          Send all {drafts.length}
        </Button>
      )}
    </div>
  );
}

/** The face row, and what the open face has: their draft, or the day's card about them. */
function OneOpen({
  rows,
  open,
  onPick,
  origin,
  actions,
}: {
  rows: Row[];
  open: Row;
  onPick: (id: string | undefined) => void;
  origin: string;
  actions: CardActions;
}) {
  const { draft, person, personId, name, item } = open;
  const owners = useContext(DraftOwnersContext);
  const [busy, setBusy] = useState(false);
  const said = draft ? MESSAGE_KIND_LABELS[draft.kind] : item.other?.label;
  return (
    <>
      <div className="flex gap-4 overflow-x-auto px-1 pt-1 pb-3" data-testid="queue-faces">
        {rows.map((r) => {
          const on = r.id === open.id;
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => onPick(on ? undefined : r.id)}
              aria-pressed={on}
              aria-label={on ? `${r.name}: back to the list` : `Open ${r.name}`}
              title={on ? 'Back to the list' : r.name}
              className="flex shrink-0 flex-col items-center gap-1.5 rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="queue-face"
            >
              <span className={cx('flex rounded-full', on && 'ring-2 ring-accent ring-offset-2')}>
                <Avatar name={r.name} src={r.person?.photoUrl} id={r.personId ?? r.id} size={44} />
              </span>
              <span className={cx('text-[12px]', on ? 'font-semibold' : 'text-ink-3')}>
                {r.name.split(' ')[0]}
              </span>
            </button>
          );
        })}
      </div>
      <div className="border-t border-line-2 pt-3" data-testid="queue-open">
        {personId ? (
          <Link
            to={`/people/${personId}`}
            className="text-[14px] font-medium hover:underline underline-offset-2"
            data-testid="draft-to"
          >
            {name}
          </Link>
        ) : (
          <span className="text-[14px] font-medium">{name}</span>
        )}
        <div className="mb-2 text-[12.5px] text-ink-3">
          {[tagline(person), said].filter(Boolean).join(' · ')}
        </div>
        {!draft ? (
          <div key={open.id}>{item.other?.body}</div>
        ) : !OPEN.has(draft.status) ? (
          <OutboxStatus draft={draft} compact />
        ) : owners.has(draft.id) ? (
          // a later card in the thread holds this draft's editor: never two boxes on one message
          <p className="text-[12.5px] text-ink-3">This draft is open further down.</p>
        ) : (
          <DraftEditor
            key={draft.id}
            draft={draft}
            personName={name}
            busy={busy}
            compact
            onApprove={async (body, subject) => {
              if (!actions.sendDraft) return 'Send this one from Drafts.';
              setBusy(true);
              try {
                return await actions.sendDraft(origin, draft.id, { body, subject });
              } finally {
                setBusy(false);
              }
            }}
          />
        )}
      </div>
    </>
  );
}
