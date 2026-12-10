/**
 * A field that takes several entries: each one a quiet chip, the text being typed after them on the same line.
 * Enter or a comma adds what is typed exactly as typed, a suggestion adds itself only when the student picks it (a
 * click, or an arrow key and then Enter), × or Backspace (in an empty box) takes one away. The suggestions leave out
 * what is already chosen. An entry of one letter is not added. Used for target roles, industries and locations.
 *
 * `check` turns an entry away with a line of its own (Comments' focus refuses keyboard mash), and `addOnBlur` keeps
 * what was typed when the student leaves the box, so nothing needs a Save button.
 */
import { X } from 'lucide-react';
import { type InputHTMLAttributes, useState } from 'react';
import { cx } from './index';
import { Suggest, type Suggestion } from './Suggest';

/** The fewest letters an entry has (a lone "a" is a slip, not a role). */
export const CHIP_MIN_LENGTH = 2;

/** What to say about entries that were too short to add; nothing when there were none. */
export function tooShortNote(short: string[]): string | undefined {
  if (!short.length) return undefined;
  const one = short.length === 1;
  return `${short.map((p) => `"${p}"`).join(', ')} ${one ? 'is' : 'are'} too short and ${one ? 'was' : 'were'} left out. Use at least two letters.`;
}

export function ChipsField({
  id,
  values,
  onChange,
  options,
  suggest,
  placeholder,
  testId,
  check,
  addOnBlur,
  label,
  compact,
}: {
  id?: string;
  values: string[];
  onChange: (values: string[]) => void;
  /** a fixed list to suggest from (what is chosen is left out) */
  options?: readonly string[];
  suggest?: (q: string) => Suggestion[];
  placeholder?: string;
  testId?: string;
  /** why an entry is not added (shown under the box), or undefined to add it; `chosen` is what is kept so far */
  check?: (entry: string, chosen: string[]) => string | undefined;
  /** what is typed is added when the box loses focus too */
  addOnBlur?: boolean;
  /** the box's name for screen readers, when no label points at it */
  label?: string;
  /** small tags and a quiet "Add" with no rule under it, for a field inside a panel (Comments' focus) */
  compact?: boolean;
}) {
  const [draft, setDraft] = useState('');
  // a word on what was left out, until the next keystroke
  const [note, setNote] = useState<string>();
  const has = (v: string) => values.some((x) => x.toLowerCase() === v.toLowerCase());
  // what is typed splits at commas; a suggestion picked is one entry, commas and all ("New York, NY")
  const add = (raw: string, whole = false) => {
    const parts = (whole ? [raw] : raw.split(',')).map((p) => p.trim()).filter(Boolean);
    // one letter is a slip of the finger, not an entry (counted in characters, so an emoji is not two)
    const short = parts.filter((p) => [...p].length < CHIP_MIN_LENGTH);
    const next = [...values];
    let refused: string | undefined;
    let kept = '';
    for (const p of parts) {
      if ([...p].length < CHIP_MIN_LENGTH || next.some((x) => x.toLowerCase() === p.toLowerCase())) continue;
      const why = check?.(p, next);
      if (why) {
        refused ??= why;
        kept = kept ? `${kept}, ${p}` : p;
      } else next.push(p);
    }
    if (next.length !== values.length) onChange(next);
    setNote(refused ?? tooShortNote(short));
    // an entry turned away stays in the box, so the student can fix it instead of typing it again
    setDraft(kept);
  };
  const remove = (v: string) => onChange(values.filter((x) => x !== v));
  const find = (q: string): Suggestion[] => {
    const all = suggest
      ? suggest(q)
      : (options ?? [])
          .filter((o) => !q || o.toLowerCase().includes(q.toLowerCase()))
          .slice(0, 8)
          .map((value) => ({ value }));
    return all.filter((s) => !has(s.value));
  };
  return (
    <div>
      <div
        className={cx(
          'flex flex-wrap items-center',
          compact
            ? 'gap-1.5 py-0.5'
            : 'gap-x-1.5 gap-y-1.5 border-b border-line py-1.5 transition-colors focus-within:border-ink hover:border-[#cfccc6]',
        )}
        data-testid={testId}
      >
        {values.map((v) => (
          <span
            key={v}
            className={cx(
              'group inline-flex items-center text-ink',
              compact
                ? 'h-6 gap-0.5 rounded-[5px] border border-line bg-canvas pl-2 pr-0.5 text-[12.5px]'
                : 'h-7 gap-1 rounded-full bg-canvas-2 pl-2.5 pr-1 text-[13px]',
            )}
            data-testid={testId ? `${testId}-chip` : undefined}
          >
            {v}
            <button
              type="button"
              onClick={() => remove(v)}
              className={cx(
                'inline-flex items-center justify-center text-ink-3 hover:bg-line hover:text-ink',
                compact ? 'h-[18px] w-[18px] rounded-[4px]' : 'h-5 w-5 rounded-full',
              )}
              aria-label={`Remove ${v}`}
            >
              <X size={11} strokeWidth={2.25} aria-hidden />
            </button>
          </span>
        ))}
        <Suggest
          id={id}
          className={compact ? 'min-w-[96px] flex-1' : 'min-w-[140px] flex-1'}
          value={draft}
          onChange={(v) => {
            setNote(undefined);
            if (v.endsWith(',')) add(v);
            else setDraft(v);
          }}
          suggest={find}
          onPick={(s) => add(s.value, true)}
          // Enter adds what was typed; a suggestion is taken only once the student chose it (arrow keys, the pointer)
          highlightFirst={false}
          minChars={0}
          placeholder={values.length ? (compact ? '+' : 'Add another') : placeholder}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) {
              // a suggestion the student chose with the arrows is picked by Suggest itself
              const chosen = (e.currentTarget.getAttribute('aria-activedescendant') ?? '') !== '';
              if (!chosen) {
                e.preventDefault();
                add(draft);
              }
            } else if (e.key === 'Backspace' && !draft && values.length) {
              e.preventDefault();
              remove(values[values.length - 1]!);
            }
          }}
          onBlur={() => {
            if (addOnBlur && draft.trim()) add(draft);
          }}
          aria-label={label}
          input={compact ? ChipInputSmall : ChipInput}
          data-testid={testId ? `${testId}-input` : undefined}
        />
      </div>
      {note ? (
        <p
          className="mt-1.5 text-[12.5px] text-ink-3"
          role="status"
          data-testid={testId ? `${testId}-note` : undefined}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The bare text box after the chips. A component of its own, defined once: a new function on every render would be a
 * new kind of element to React, which would throw the box away on each keystroke and take the cursor with it.
 */
function ChipInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cx(
        'h-8 w-full bg-transparent text-[14px] outline-none placeholder:text-[#a59f97]',
        // the settings page's flat style is for whole fields; this box sits inside one
        'settings-chip-input',
      )}
    />
  );
}

/** The same box at the compact field's size. */
function ChipInputSmall(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cx(
        'settings-chip-input h-6 w-full bg-transparent text-[13px] outline-none',
        // after the chips the box shows only a plus, a little larger so it reads as the way to add one
        props.placeholder === '+'
          ? 'placeholder:text-[17px] placeholder:text-ink-3'
          : 'placeholder:text-[#a59f97]',
      )}
    />
  );
}
