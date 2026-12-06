import { type Ref, type TextareaHTMLAttributes, useId } from 'react';
import { Textarea } from '../ui';
import { useFitHeight } from './useFitHeight';

/**
 * A message box as tall as its message: it fits when it opens, on every change, and when its width changes (a window
 * resized, a phone turned), with no cap and no scrollbar inside it, so the sign-off is never the line that is cut off.
 * It never shrinks under `minRows` lines. Send to many's rows and its one-message-for-all box use this, so a long
 * message reads whole where it is opened.
 */
export function FitTextarea({
  value,
  minRows = 4,
  className,
  id,
  ref,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows' | 'value'> & {
  value: string;
  minRows?: number;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const made = useId();
  const own = id ?? made;
  useFitHeight(own, [value]);
  return (
    <Textarea
      {...rest}
      ref={ref}
      id={own}
      rows={minRows}
      value={value}
      className={`resize-none overflow-hidden ${className ?? ''}`}
    />
  );
}
