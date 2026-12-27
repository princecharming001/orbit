/**
 * The commands that fit what is typed after a slash, above the message box (docs/plan/47-outreach-commands.md §4.2).
 * It only draws the list: the focus stays in the box, so the box takes the keys (Composer.tsx).
 */
import { cx } from '../../ui';
import type { SlashCommand } from '../commands';

/** how a command's name looks wherever it is shown: this list, the message box and the sent message */
export const COMMAND_LOOK = 'font-semibold text-accent';

/** what each one does, in the words of this list; a command that is not here says its own description */
const SAYS: Record<string, string> = {
  email: 'Email a list of people',
  linkedin: 'Message a list on LinkedIn',
  fb: 'Tell us what you think of Orbit',
};

/** the id of a row, for the box's aria-activedescendant */
export const commandRowId = (listId: string, name: string) => `${listId}-${name}`;

export function CommandMenu({
  id,
  commands,
  active,
  onActive,
  onPick,
}: {
  id: string;
  commands: readonly SlashCommand[];
  /** the highlighted row */
  active: number;
  onActive: (index: number) => void;
  onPick: (command: SlashCommand) => void;
}) {
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Commands"
      className="glass glass-strong absolute left-0 bottom-[calc(100%+8px)] z-20 w-[380px] max-w-full rounded-[10px] p-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.10)] fade-up"
      data-testid="command-menu"
    >
      {commands.map((c, i) => (
        <button
          key={c.name}
          id={commandRowId(id, c.name)}
          role="option"
          aria-selected={i === active}
          type="button"
          tabIndex={-1}
          className={cx(
            'w-full h-10 px-2.5 rounded-[6px] flex items-center text-left text-[14px]',
            i === active && 'bg-canvas-2',
          )}
          // the press must not take the focus out of the box: a phone would put its keyboard away
          onMouseDown={(e) => e.preventDefault()}
          onMouseMove={() => i !== active && onActive(i)}
          onClick={() => onPick(c)}
          data-testid={`command-row-${c.name}`}
        >
          <span className={cx('w-[76px] shrink-0', COMMAND_LOOK)}>/{c.name}</span>
          <span className="min-w-0 truncate text-ink-3">{SAYS[c.name] ?? c.description}</span>
        </button>
      ))}
    </div>
  );
}
