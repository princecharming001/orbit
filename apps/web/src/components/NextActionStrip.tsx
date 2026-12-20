/**
 * The exact next actions on Drafts (engine/nextActions.ts) as tiles in the suggestion strip: each says what it is,
 * on which channel and about what ("Email Isa about product roles at Stealth Startup"). The check opens exactly that
 * message to review (or drafts the intro ask), the X puts that one action away, with Undo. Nothing is sent from here.
 */
import type { NextAction, NextActionKind, Person } from '@orbit/core';
import { type Mail, MessageSquare, Reply, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { actionTarget, dismissAction, undoDismissAction } from '../engine/nextActions';
import { useSession } from '../state/session';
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

/** The topic as a short bullet: "Product roles at Stripe", with no "about". */
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * Why now, in two or three short bullets that say different things: the reason first, then what it is about or the
 * way it goes (who an intro goes through, the channel, when the last message went).
 */
export function actionBullets(a: NextAction): string[] {
  const out: string[] = [];
  const via = /^Ask (.+?) to introduce you to /.exec(a.label)?.[1];
  if (a.kind === 'intro_ask') out.push(via ? `Intro through ${via}` : 'Intro through a friend');
  else out.push(a.reason);
  if (a.kind === 'follow_up') {
    const sent = /on your (.+?) (LinkedIn message|email)$/.exec(a.label);
    if (sent) out.push(`Sent ${sent[1]} on ${sent[2] === 'email' ? 'email' : 'LinkedIn'}`);
  } else {
    if (a.topic) out.push(cap(a.topic));
    if (a.kind === 'email') out.push('By email');
    else if (a.kind === 'linkedin_message') out.push('On LinkedIn');
  }
  return [...new Set(out.filter(Boolean))].slice(0, 3);
}

export function NextActionStrip({ actions, byId }: { actions: NextAction[]; byId: Map<string, Person> }) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  // a connection request done on its tile stays up a few seconds after the list drops it, to say what happened
  const [held, setHeld] = useState<Map<string, { action: NextAction; at: number }>>(new Map());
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
      bullets: actionBullets(a),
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
