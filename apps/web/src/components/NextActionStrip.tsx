/**
 * The exact next actions on Drafts (engine/nextActions.ts) as tiles in the suggestion strip: each says what it is,
 * on which channel and about what ("Email Isa about product roles at Stealth Startup"). The check opens exactly that
 * message to review (or drafts the intro ask), the X puts that one action away, with Undo. Nothing is sent from here.
 */
import type { NextAction, NextActionKind, Person } from '@orbit/core';
import { HeartHandshake, Mail, MessageSquare, Reply, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { actionTarget, dismissAction, undoDismissAction } from '../engine/nextActions';
import { useSession } from '../state/session';
import { useToast } from '../ui';
import { ConnectDoIt } from './ConnectDoIt';
import { type StripItem, SuggestionStrip } from './SuggestionStrip';

const ICON: Record<NextActionKind, typeof Mail> = {
  email: Mail,
  linkedin_connect: UserPlus,
  linkedin_message: MessageSquare,
  follow_up: Reply,
  intro_ask: Users,
  thank_you: HeartHandshake,
};

export function NextActionStrip({ actions, byId }: { actions: NextAction[]; byId: Map<string, Person> }) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  // a connection request done on its tile stays up a few seconds after the list drops it, to say what happened
  const [held, setHeld] = useState<Map<string, { action: NextAction; at: number }>>(new Map());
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
    if (!p) return [];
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
      action: a.label,
      icon: <Icon size={13} aria-hidden />,
      note: a.reason,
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
      // a LinkedIn connection request is done right on the tile: no page opens (components/ConnectDoIt.tsx)
      ...(a.kind === 'linkedin_connect'
        ? {
            footer: (
              <ConnectDoIt
                user={user}
                person={p}
                dismissLabel={dismissLabel}
                onDismiss={() => void onDismiss()}
                hold={hold(a, at)}
              />
            ),
          }
        : {}),
    };
    return [item];
  });
  return <SuggestionStrip label="Next steps" items={items} testId="drafts-to-write" />;
}
