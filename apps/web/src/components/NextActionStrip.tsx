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
import { SuggestionStrip } from './SuggestionStrip';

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
  if (!user) return null;
  const items = actions.flatMap((a) => {
    const p = byId.get(a.personId);
    if (!p) return [];
    const Icon = ICON[a.kind];
    return [
      {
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
        dismissLabel: `Not now: ${a.label}`,
        onDismiss: async () => {
          const id = await dismissAction(user.id, a);
          toast.push({
            text: `Put away for now. ${p.firstName} is still in People.`,
            action: { label: 'Undo', onClick: () => void undoDismissAction(id) },
            ttl: 7000,
          });
        },
      },
    ];
  });
  return <SuggestionStrip label="Next steps" items={items} testId="drafts-to-write" />;
}
