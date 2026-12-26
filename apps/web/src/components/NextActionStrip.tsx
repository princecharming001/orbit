/**
 * The exact next actions on Drafts (engine/nextActions.ts) as tiles in the suggestion strip: each says what it is,
 * on which channel and about what ("Email Isa about product roles at Stealth Startup"). The check opens exactly that
 * message to review (or drafts the intro ask), the X puts that one action away, with Undo. Nothing is sent from here.
 */
import type { NextAction, NextActionKind, Person, User } from '@orbit/core';
import { type Mail, MessageSquare, Reply, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { StripBullet } from '../engine/careerFeed';
import { actionTarget, dismissAction, undoDismissAction } from '../engine/nextActions';
import { loadStepBullets } from '../engine/stepBullets';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import { useToast } from '../ui';
import { ConnectDoIt } from './ConnectDoIt';
import { type StripItem, SuggestionStrip } from './SuggestionStrip';
import { useCareerFeed } from './useCareerFeed';

/** The three kinds of next step on the strip. An intro ask is a kind of first message. */
const ICON: Record<NextActionKind, typeof Mail> = {
  email: MessageSquare,
  linkedin_connect: UserPlus,
  linkedin_message: MessageSquare,
  follow_up: Reply,
  intro_ask: MessageSquare,
  thank_you: MessageSquare,
};

/** The kinds the strip shows: a thank-you is a card in Drafts, not a next step. */
const ON_STRIP: ReadonlySet<NextActionKind> = new Set([
  'email',
  'linkedin_connect',
  'linkedin_message',
  'follow_up',
  'intro_ask',
]);

/**
 * What the tile says: only "Connection request", "First message" or "Follow-up". The person is on the line above and
 * the rest (the channel, who an intro goes through, what it is about) is in the bullets. The whole sentence stays the
 * button's name for a screen reader and the tile's tooltip.
 */
export function shortAction(a: NextAction, _p?: unknown): string {
  switch (a.kind) {
    case 'linkedin_connect':
      return 'Connection request';
    case 'follow_up':
      return 'Follow-up';
    default:
      return 'First message';
  }
}

/**
 * Why each person, read from what Orbit holds about them (engine/stepBullets.ts). Read again when the list of actions
 * changes or one of the people does (their jobs or school come in after they are added), not on every write.
 */
function useStepBullets(
  user: User | undefined,
  actions: readonly NextAction[],
  byId: ReadonlyMap<string, Person>,
): Map<string, StripBullet[]> | undefined {
  // kept while the page is away, so a tile comes back with its reasons and as tall as it was
  const [bullets, setBullets] = useViewState<Map<string, StripBullet[]> | undefined>(
    `next-steps:why:${user?.id ?? ''}`,
    undefined,
  );
  const now = useRef(actions);
  now.current = actions;
  const key = actions.map((a) => `${a.key}@${byId.get(a.personId)?.updatedAt ?? ''}`).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the actions and their people
  useEffect(() => {
    if (!user) return;
    let live = true;
    void loadStepBullets(user, now.current)
      .then((m) => live && setBullets(m))
      .catch(() => live && setBullets((cur) => cur ?? new Map()));
    return () => {
      live = false;
    };
  }, [user?.id, key]);
  return bullets;
}

export function NextActionStrip({
  actions,
  byId,
}: {
  actions: NextAction[];
  byId: ReadonlyMap<string, Person>;
}) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  // a connection request done on its tile stays up a few seconds after the list drops it, to say what happened
  const [held, setHeld] = useState<Map<string, { action: NextAction; at: number }>>(new Map());
  const why = useStepBullets(user ?? undefined, actions, byId);
  // after the exact actions, people worth meeting for the student's career, as far as the strip is scrolled
  const career = useCareerFeed(user ?? undefined);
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
    const Icon = ICON[a.kind];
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
      line: [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' · ') || undefined,
      action: shortAction(a),
      actionFull: a.label,
      icon: <Icon size={13} aria-hidden />,
      bullets: why?.get(a.key),
      busy: busy === a.key,
      onDo: async () => {
        setBusy(a.key);
        try {
          nav(await actionTarget(user, a));
        } finally {
          setBusy(undefined);
        }
      },
      dismissLabel,
      onDismiss,
    };
    // a LinkedIn connection request is done right on the tile: no page opens (components/ConnectDoIt.tsx)
    if (a.kind === 'linkedin_connect')
      item.custom = <ConnectDoIt user={user} item={item} hold={hold(a, at)} />;
    return [item];
  });
  return (
    <SuggestionStrip
      label="Next steps"
      items={[...items, ...career.items]}
      more={career.more}
      testId="drafts-to-write"
    />
  );
}
