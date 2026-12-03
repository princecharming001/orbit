/**
 * A `<details>` menu that closes the way a menu does: Escape closes it (and puts focus back on its button), so does a
 * press anywhere outside it, and so does tabbing out of it (audit PP-22). Everything else is a plain `<details>`.
 */
import { type DetailsHTMLAttributes, useEffect, useRef } from 'react';

export function DismissDetails(props: DetailsHTMLAttributes<HTMLDetailsElement>) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !el.open) return;
      el.open = false;
      el.querySelector('summary')?.focus();
    };
    const onPress = (e: Event) => {
      if (el.open && e.target instanceof Node && !el.contains(e.target)) el.open = false;
    };
    const onFocusOut = (e: FocusEvent) => {
      if (el.open && e.relatedTarget instanceof Node && !el.contains(e.relatedTarget)) el.open = false;
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    el.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
      el.removeEventListener('focusout', onFocusOut);
    };
  }, []);
  return <details ref={ref} {...props} />;
}
