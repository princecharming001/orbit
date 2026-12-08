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
import { useCareerFeed } from './useCareerFeed';

const ICON: Record<NextActionKind, typeof Mail> = {
  email: Mail,
  linkedin_connect: UserPlus,
  linkedin_message: MessageSquare,
  follow_up: Reply,
  intro_ask: Users,
  thank_you: HeartHandshake,
};

/** Escape a person's name for a pattern. */
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What the tile says: the action without the person, whose name is on the line above ("Connection request", "Email
 * about product roles at Stealth Startup", "Follow up on your Oct 12 email"). The whole sentence stays the button's
 * name for a screen reader and the tile's tooltip.
 */
export function shortAction(a: NextAction, p: Pick<Person, 'firstName' | 'displayName'>): string {
  switch (a.kind) {
    case 'linkedin_connect':
      return 'Connection request';
    case 'intro_ask': {
      const via = /^Ask (.+?) to introduce you to /.exec(a.label)?.[1];
      return via ? `Ask ${via} for an intro` : 'Ask for an intro';
    }
    case 'thank_you':
      return 'Say thanks for the chat';
    default: {
      // "Email Isa about ...", "Message Lena on LinkedIn ...", "Follow up with Marcus on your ...": the name goes
      const names = [p.firstName, p.displayName.split(/\s+/)[0]].filter(Boolean) as string[];
      for (const n of names) {
        const out = a.label
          .replace(new RegExp(`^(Follow up) with ${esc(n)}\\b`), '$1')
          .replace(new RegExp(`\\s${esc(n)}\\b`), '');
        if (out !== a.label) return out;
      }
      return a.label;
    }
  }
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
      action: shortAction(a, p),
      actionFull: a.label,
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
