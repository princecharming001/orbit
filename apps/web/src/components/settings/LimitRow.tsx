/**
 * One number a student can set, with the range it may take written under its name, and a word when what they typed was
 * outside it: said as they type, and again once they leave the box and it is set to the nearest value that works.
 * Nothing is changed silently.
 */
import { useEffect, useRef, useState } from 'react';
import { Input } from '../../ui';
import { SettingsRow } from './kit';

/** What a typed number turns into: the value to keep, and a plain sentence when it is not what was typed. */
export function settleLimit(
  raw: string,
  [lo, hi]: readonly [number, number],
  current: number,
): { value: number; note?: string } {
  const text = raw.trim();
  const typed = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(typed)) return { value: current, note: `Type a number from ${lo} to ${hi}.` };
  const n = Math.round(typed);
  if (n > hi) return { value: hi, note: `The most is ${hi}, so it is set to ${hi}.` };
  if (n < lo) return { value: lo, note: `The least is ${lo}, so it is set to ${lo}.` };
  return { value: n };
}

export function LimitRow({
  id,
  label,
  range,
  unit,
  help,
  value,
  onChange,
  className,
}: {
  id: string;
  label: string;
  range: readonly [number, number];
  /** what the range is of, after it: "a day" */
  unit?: string;
  /** a whole line in place of the range, when the range alone does not say what the number is */
  help?: string;
  value: number;
  /** a value inside the range, to keep */
  onChange: (value: number) => void;
  className?: string;
}) {
  const [lo, hi] = range;
  const [text, setText] = useState(String(value));
  // a word once the box was left and the value set to the nearest one that works
  const [done, setDone] = useState<string>();
  const typing = useRef(false);
  // the stored value moved (the chat changed it, another tab, or the number just typed was kept): show it, unless
  // the student is still typing
  useEffect(() => {
    if (!typing.current) setText(String(value));
  }, [value]);
  // what is typed so far is already outside the range: say so now, before the box is left (once it is left, the
  // box shows a value that works, so this is only ever said while typing)
  const live = text.trim() !== '' ? settleLimit(text, range, value).note : undefined;
  const note = live ?? done;
  return (
    <SettingsRow
      htmlFor={id}
      label={label}
      description={
        <>
          <span data-testid={`${id}-range`}>{help ?? `${lo} to ${hi}${unit ? ` ${unit}` : ''}`}</span>
          {note ? (
            <span className="mt-0.5 block text-warn" role="status" data-testid={`${id}-note`}>
              {note}
            </span>
          ) : null}
        </>
      }
      control={
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={lo}
          max={hi}
          value={text}
          onFocus={() => {
            typing.current = true;
          }}
          onChange={(e) => {
            setDone(undefined);
            setText(e.target.value);
            // a number that works is kept as it is typed; one that does not waits for the box to be left
            const s = settleLimit(e.target.value, range, value);
            if (!s.note && s.value !== value) onChange(s.value);
          }}
          onBlur={() => {
            typing.current = false;
            const s = settleLimit(text, range, value);
            setText(String(s.value));
            setDone(s.note);
            if (s.value !== value) onChange(s.value);
          }}
          className={className}
        />
      }
    />
  );
}
