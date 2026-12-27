/**
 * Drop a draft, with Undo in the toast and "Say why" beside it, as a removed card has (audit PL-18): one press tells
 * Orbit what was off, and it writes to that person differently from then on.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { discardDraft, restoreDraft } from '../engine/drafts';
import { DISCARD_REASONS, sayWhyDiscarded } from '../engine/writingTo';
import { useToast } from '../ui';

export function useDiscardDraft(user: User | null | undefined) {
  const toast = useToast();
  return async (draft: Pick<OutboundMessage, 'id' | 'personId'>) => {
    const about = `discard:${draft.id}`;
    await discardDraft(draft.id);
    const because = async (reason: (typeof DISCARD_REASONS)[number]['reason']) => {
      await sayWhyDiscarded(user!, draft, reason);
      toast.push({
        text:
          reason === 'not_now' || reason === 'wrong_context'
            ? 'Noted.'
            : 'Noted. The next one will be different.',
        about,
        ttl: 4000,
      });
    };
    const [one, two, ...rest] = DISCARD_REASONS.map((r) => ({
      label: r.label,
      onClick: () => void because(r.reason),
    }));
    toast.push({
      text: 'Draft discarded.',
      about,
      action: { label: 'Undo', onClick: () => void restoreDraft(draft.id) },
      ...(user
        ? {
            also: {
              label: 'Say why',
              onClick: () =>
                toast.push({ text: 'What was off?', about, action: one, also: two, more: rest, ttl: 12_000 }),
            },
          }
        : {}),
      ttl: 7000,
    });
  };
}
