/**
 * Next steps on Drafts: the people most worth writing to (useCareerFeed), with the exact next actions for people the
 * student already has (engine/nextActions.ts: a follow-up that is due, someone just added) after the first six. Each is
 * a photo, a name and what they do. Pressing one writes exactly that message (or the intro ask) and opens it in the list
 * under the strip, on this same page; the X puts it away, with Undo. Nothing is sent by the press.
 */
import type { NextAction, NextActionKind, Person } from '@orbit/core';
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FEED_STEP } from '../engine/careerFeed';
import {
  actionTarget,
  dismissAction,
  type StepTarget,
  undoDismissAction,
  writeTarget,
} from '../engine/nextActions';
import { useSession } from '../state/session';
import { useToast, useWorking } from '../ui';
import { ConnectDoIt } from './ConnectDoIt';
import { type StripItem, SuggestionStrip } from './SuggestionStrip';
import { tagline, useCareerFeed } from './useCareerFeed';

/** The kinds the strip shows: a thank-you is a card in Drafts, not a next step. */
const ON_STRIP: ReadonlySet<NextActionKind> = new Set([
  'email',
  'linkedin_connect',
  'linkedin_message',
  'follow_up',
  'intro_ask',
]);

export function NextActionStrip({
  actions,
  byId,
  onOpen,
}: {
  actions: NextAction[];
  byId: ReadonlyMap<string, Person>;
  /** open a row of the list under the strip: a card's id, or a started draft's */
  onOpen: (rowId: string) => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  // a slow one says it is writing, and one that fails says why
  const writing = useWorking();
  const go = useCallback((t: StepTarget) => ('row' in t ? onOpen(t.row) : nav(t.page)), [onOpen, nav]);
  // a connection request done on its tile stays up a few seconds after the list drops it, to say what happened
  const [held, setHeld] = useState<Map<string, { action: NextAction; at: number }>>(new Map());
  // people worth meeting for the student's goals, as far as the strip is scrolled
  const career = useCareerFeed(user ?? undefined, go);
  if (!user) return null;
  const hold = (a: NextAction, at: number) => (on: boolean) =>
    setHeld((cur) => {
      if (on === cur.has(a.key)) return cur;
      const next = new Map(cur);
      if (on) next.set(a.key, { action: a, at });
      else next.delete(a.key);
      return next;
    });
  // the held tiles keep the place they had
  const shown = [...actions];
  for (const { action, at } of [...held.values()].sort((x, y) => x.at - y.at))
    if (!shown.some((a) => a.key === action.key)) shown.splice(Math.min(at, shown.length), 0, action);
  const items = shown.flatMap((a, at) => {
    const p = byId.get(a.personId);
    if (!p || !ON_STRIP.has(a.kind)) return [];
    const dismissLabel = `Not now: ${a.label}`;
    const onDismiss = async () => {
      const id = await dismissAction(user.id, a);
      toast.push({
        text: `Put away for now. ${p.firstName} is still in People.`,
        action: { label: 'Undo', onClick: () => void undoDismissAction(id) },
        ttl: 7000,
      });
    };
    const item: StripItem = {
      key: a.key,
      person: p,
      line: tagline(p.currentTitle, p.currentOrganizationRaw),
      action: a.label,
      busy: writing.isBusy(a.key),
      onDo: () =>
        void writing.run(a.key, `Writing to ${p.firstName}…`, async () => go(await actionTarget(user, a))),
      dismissLabel,
      onDismiss,
    };
    // a LinkedIn connection request is done right on the tile: no page opens (components/ConnectDoIt.tsx)
    if (a.kind === 'linkedin_connect')
      item.custom = (
        <ConnectDoIt
          user={user}
          item={item}
          hold={hold(a, at)}
          onWrite={() =>
            void writing.run(a.key, `Writing to ${p.firstName}…`, async () =>
              go(await writeTarget(user, p.id, 'outreach', 'linkedin')),
            )
          }
        />
      );
    return [item];
  });
  // one view of the best people first, then what is due with people the student already has, then the rest
  const mine = new Set(shown.map((a) => a.personId));
  const people = career.items.filter((it) => !mine.has(it.person.id));
  const ready = career.items.length > 0 || !!career.more?.note;
  return (
    <SuggestionStrip
      label="Next steps"
      items={ready ? [...people.slice(0, FEED_STEP), ...items, ...people.slice(FEED_STEP)] : []}
      more={career.more}
      testId="drafts-to-write"
    />
  );
}
