/**
 * A quiet line on the person page for someone flagged as a cold pitch (core text/coldPitch.ts): what Orbit does about
 * it, and one click to say they are not, which holds for good. `ColdPitchAction` is the reverse, for anyone, under More.
 */
import type { Person } from '@orbit/core';
import { isColdPitch } from '@orbit/core';
import { markColdPitch, restoreColdPitch } from '../../engine/coldPitch';
import { Button, useToast } from '../../ui';

export function ColdPitchLine({ person }: { person: Pick<Person, 'id' | 'firstName' | 'coldPitch'> }) {
  const toast = useToast();
  if (!isColdPitch(person)) return null;
  const why = person.coldPitch?.reasons?.join('. ');
  const not = async () => {
    const before = person.coldPitch;
    await markColdPitch(person.id, false);
    toast.push({
      text: `${person.firstName} can be suggested again.`,
      action: { label: 'Undo', onClick: () => void restoreColdPitch(person.id, before) },
      ttl: 8000,
    });
  };
  return (
    <span
      className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3"
      data-testid="person-cold-pitch"
    >
      <span title={why ? `${why}.` : undefined}>Cold pitch. Orbit keeps them out of suggestions.</span>
      <span aria-hidden>·</span>
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-sm"
        onClick={() => void not()}
        title="Orbit will suggest them like anyone else, and not flag them again"
        data-testid="person-not-cold-pitch"
      >
        Not a cold pitch
      </button>
    </span>
  );
}

/** "This is a cold pitch" under More, for anyone not flagged yet. */
export function ColdPitchAction({
  person,
  onDone,
}: {
  person: Pick<Person, 'id' | 'firstName' | 'coldPitch'>;
  onDone?: () => void;
}) {
  const toast = useToast();
  if (isColdPitch(person)) return null;
  const mark = async () => {
    const before = person.coldPitch;
    onDone?.();
    await markColdPitch(person.id, true);
    toast.push({
      text: `${person.firstName} is kept out of suggestions.`,
      action: { label: 'Undo', onClick: () => void restoreColdPitch(person.id, before) },
      ttl: 8000,
    });
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      className="w-full justify-start"
      title="Keep them out of follow-ups, drafts, Discover and the brief. They stay in People"
      onClick={() => void mark()}
      data-testid="person-mark-cold-pitch"
    >
      This is a cold pitch
    </Button>
  );
}
