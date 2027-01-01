/** What the walkthrough does on the page for the student: typing in a field and pressing a control, as a hand would. */
import { reduced } from '../mascot/useMotion';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Puts words in a field so the page hears them. */
function put(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const field = (sel: string) => {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel);
  return el && 'value' in el ? el : undefined;
};

/** Types letter by letter; the rest at once when there is no time to watch it (`live` is over). */
export async function typeInto(sel: string, text: string, live: () => boolean) {
  const el = field(sel);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (reduced()) return put(el, text);
  for (let i = 1; i <= text.length; i++) {
    if (!live()) return put(el, text);
    put(el, text.slice(0, i));
    await wait(24);
  }
}
/** Takes back what was typed. */
export function wipe(sel: string) {
  const el = field(sel);
  if (el?.value) put(el, '');
}

/** Presses a control for the student. Some answer as the finger goes down, a drawn circle through the box in it. */
export function tap(el: HTMLElement) {
  const on = el.querySelector<HTMLElement>('input[type="checkbox"], input[type="radio"]') ?? el;
  const at = { bubbles: true, cancelable: true, button: 0 };
  on.dispatchEvent(new PointerEvent('pointerdown', at));
  on.dispatchEvent(new MouseEvent('mousedown', at));
  on.dispatchEvent(new PointerEvent('pointerup', at));
  on.dispatchEvent(new MouseEvent('mouseup', at));
  // a pick made as the finger went down may have taken it away already
  if (on.isConnected) on.click();
}
