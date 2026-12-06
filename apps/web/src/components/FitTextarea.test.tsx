/**
 * The message box grows to all of its text: when it opens, on every change, and when its width changes. jsdom has no
 * layout, so the box's scrollHeight is stood in for by the number of lines in its value.
 */
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FitTextarea } from './FitTextarea';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINE = 20;
let original: PropertyDescriptor | undefined;
beforeEach(() => {
  original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      // 40 characters to a line, and never shorter than the rows it was given
      const lines = this.value.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 40)), 0);
      return Math.max(lines, this.rows) * LINE;
    },
  });
});
afterEach(() => {
  delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>).scrollHeight;
  if (original) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', original);
  document.body.innerHTML = '';
});

function Box({ start }: { start: string }) {
  const [v, setV] = useState(start);
  return <FitTextarea value={v} onChange={(e) => setV(e.target.value)} aria-label="Message" />;
}

async function show(start: string) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Box start={start} />));
  return host.querySelector('textarea')!;
}

const heightOf = (el: HTMLElement) => Number.parseInt(el.style.height, 10);

describe('the message box', () => {
  it('is as tall as a long message when it opens: no cap at ten lines, and nothing to scroll to', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n');
    const box = await show(long);
    expect(heightOf(box)).toBeGreaterThanOrEqual(30 * LINE);
    expect(box.style.overflowY).toBe('hidden');
  });

  it('counts the lines a long line wraps to, not only the line breaks', async () => {
    const wrapped = 'word '.repeat(120).trim();
    const box = await show(wrapped);
    expect(heightOf(box)).toBeGreaterThanOrEqual(Math.ceil(wrapped.length / 40) * LINE);
  });

  it('never shrinks under its few lines', async () => {
    const box = await show('Hi');
    expect(box.rows).toBe(4);
    expect(heightOf(box)).toBeGreaterThanOrEqual(4 * LINE);
  });

  it('grows as it is typed into, and shrinks when text is taken out', async () => {
    const box = await show('Hi');
    const small = heightOf(box);
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    const type = async (text: string) =>
      act(async () => {
        set.call(box, text);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type(Array.from({ length: 15 }, (_, i) => `Line ${i}`).join('\n'));
    expect(heightOf(box)).toBeGreaterThan(small);
    expect(heightOf(box)).toBeGreaterThanOrEqual(15 * LINE);
    await type('Hi');
    expect(heightOf(box)).toBe(small);
  });

  it('keeps the caret where it was typed (it is the same box, not a new one)', async () => {
    const box = await show('Hello there');
    box.focus();
    box.setSelectionRange(5, 5);
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      set.call(box, 'Hello, there');
      box.setSelectionRange(6, 6);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(6);
  });
});
