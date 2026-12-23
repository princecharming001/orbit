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
import { Avatar, Chip, cx } from '../../../ui';
import { DraftOwnersContext, GlassCard, useFold } from './parts';
import type { CardActions } from './ResultCard';

/** A row of the card: a draft, by its id, or something else of the day with what it opens to. */
export interface QueueItem {
  /** the draft's id, or the card's */
  id: string;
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
const STATUS: Partial<Record<OutboundMessage['status'], string>> = {
  sent: 'Sent',
  failed: 'Not sent',
};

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
}) {
  const key = items.map((x) => `${x.id}:${x.other?.personId ?? (x.other ? '' : 'draft')}`).join(',');
  const records = useLiveQuery(async () => {
    const drafts = await db.outbound.bulkGet(items.map((x) => (x.other ? '' : x.id)));
    const people = await db.people.bulkGet(
      items.map((x, i) => x.other?.personId ?? drafts[i]?.personId ?? ''),
    );
    return { key, drafts, people };
  }, [key]);
  const [openId, setOpenId] = useState<string>();
  // read for an earlier set of rows: wait for this one, rather than pair a row with another's person
  const fresh = records?.key === key ? records : undefined;
  const rows = fresh
    ? items.flatMap((item, i): Row[] => {
        const person = fresh.people[i] ?? item.other?.person;
        if (item.other) {
          const { personId, group, name } = item.other;
          return [
            { item, id: item.id, personId, person, group, name: person?.displayName ?? name ?? 'Someone' },
          ];
        }
        const draft = fresh.drafts[i];
        // one the student removed leaves the list, and one brought back returns
        if (!draft || draft.status === 'cancelled') return [];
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
      })
    : undefined;
  // the list and the face row share one order: group by group
  const ordered = groups.flatMap((g) => (rows ?? []).filter((r) => r.group === g));
  const fold = useFold(ordered, SHOWN);
  // the card is there at once, sized quietly, while this browser's rows are read
  if (!rows)
    return (
      <GlassCard kind={kind}>
        {aside && <div className="flex justify-end">{aside}</div>}
        <div className="h-16" aria-busy="true" />
      </GlassCard>
    );
  if (!ordered.length)
    return (
      <GlassCard kind={kind}>
        <p className="text-[13px] text-ink-3">All the drafts are removed.</p>
      </GlassCard>
    );
  const open = ordered.find((r) => r.id === openId);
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
                    const status = r.draft && STATUS[r.draft.status];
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
                            <span className="block truncate text-[12.5px] text-ink-3">
                              {tagline(r.person)}
                            </span>
                          </span>
                          {status && (
                            <Chip tone={r.draft?.status === 'sent' ? 'good' : 'warn'}>{status}</Chip>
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
          {fold.more}
        </>
      )}
    </GlassCard>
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
              <span className={cx('rounded-full', on && 'ring-2 ring-accent ring-offset-2')}>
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
