/**
 * A quiet line on the person page for a pipeline card Orbit opened by itself: where it came from, and one click to say
 * it is not a networking chat. The card is archived with Undo, and Orbit does not pick that thread up again.
 */
import type { CoffeeChat } from '@orbit/core';
import { detectedLabel, markNotNetworking, undoNotNetworking } from '../../engine/notNetworking';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';

const TALKED: CoffeeChat['stage'][] = ['completed', 'followed_up', 'nurturing'];

export function DetectedMark({ chat, firstName }: { chat: CoffeeChat; firstName: string }) {
  const { user } = useSession();
  const toast = useToast();
  const label = detectedLabel(chat);
  // once the student has talked to them it is a chat they had, whoever opened the card
  if (!user || !label || chat.stage === 'archived' || TALKED.includes(chat.stage)) return null;
  const not = async () => {
    const undo = await markNotNetworking(user, chat);
    toast.push({
      text: `Archived. Orbit will not add ${firstName} to your pipeline from this again.`,
      action: { label: 'Undo', onClick: () => void undoNotNetworking(user, undo) },
      ttl: 8000,
    });
  };
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" data-testid="person-detected">
      <span title="Orbit put this on your pipeline from what it read. You did not add it">{label}</span>
      <span aria-hidden>·</span>
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-sm"
        onClick={() => void not()}
        title="Archive this card and stop Orbit from adding it again"
        data-testid="person-not-networking"
      >
        Not a networking chat
      </button>
    </span>
  );
}
