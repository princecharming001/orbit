import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LimitRow, settleLimit } from './LimitRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('settleLimit: what a typed number becomes', () => {
  const range = [1, 15] as const;
  it('keeps a number inside the range, rounded', () => {
    expect(settleLimit('7', range, 3)).toEqual({ value: 7 });
    expect(settleLimit(' 12 ', range, 3)).toEqual({ value: 12 });
    expect(settleLimit('6.6', range, 3)).toEqual({ value: 7 });
  });
  it('sets one past the end to the end and says so', () => {
    expect(settleLimit('9999', range, 3)).toEqual({
      value: 15,
      note: 'The most is 15, so it is set to 15.',
    });
    expect(settleLimit('0', range, 3)).toEqual({ value: 1, note: 'The least is 1, so it is set to 1.' });
    expect(settleLimit('-4', range, 3).value).toBe(1);
  });
  it('keeps what was there when nothing usable was typed, and says what to type', () => {
    expect(settleLimit('', range, 9)).toEqual({ value: 9, note: 'Type a number from 1 to 15.' });
    expect(settleLimit('abc', range, 9).value).toBe(9);
  });
  it('words no note with a dash or an exclamation mark', () => {
    for (const raw of ['', '0', '99'])
      expect(settleLimit(raw, [0, 2], 1).note ?? '', raw).not.toMatch(/[—–!]/);
  });
});

let host: HTMLDivElement;
let root: Root;
let stored: number;
let saves: number[];

beforeEach(async () => {
  stored = 10;
  saves = [];
  function Host() {
    const [v, setV] = useState(stored);
    return (
      <LimitRow
        id="lim-li"
        label="LinkedIn messages per day"
        range={[1, 10]}
        unit="a day"
        value={v}
        onChange={(n) => {
          saves.push(n);
          setV(n);
        }}
      />
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Host />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const box = () => host.querySelector<HTMLInputElement>('#lim-li')!;
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;

async function type(value: string) {
  await act(async () => {
    box().focus();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const leave = () =>
  act(async () => {
    box().blur();
  });

describe('LimitRow', () => {
  it('writes the range under the name', () => {
    expect(text('lim-li-range')).toBe('1 to 10 a day');
    expect(text('lim-li-note')).toBeUndefined();
  });

  it('keeps a number that works as it is typed, with nothing said', async () => {
    await type('6');
    expect(saves).toEqual([6]);
    expect(text('lim-li-note')).toBeUndefined();
  });

  it('says it is too big while typing, then sets it to the largest and says so after', async () => {
    await type('500');
    // nothing was saved for a number outside the range
    expect(saves).toEqual([]);
    expect(text('lim-li-note')).toBe('The most is 10, so it is set to 10.');
    await leave();
    expect(box().value).toBe('10');
    // the stored value was 10 already, so there is nothing to save, and the word stays until the next edit
    expect(saves).toEqual([]);
    expect(text('lim-li-note')).toBe('The most is 10, so it is set to 10.');
    await type('4');
    expect(text('lim-li-note')).toBeUndefined();
    expect(saves).toEqual([4]);
  });

  it('puts a too-small number at the least and saves it once the box is left', async () => {
    await type('0');
    expect(text('lim-li-note')).toBe('The least is 1, so it is set to 1.');
    await leave();
    expect(saves).toEqual([1]);
    expect(box().value).toBe('1');
  });

  it('goes back to the saved number when the box is left empty, and says what to type', async () => {
    await type('');
    expect(text('lim-li-note')).toBeUndefined();
    await leave();
    expect(box().value).toBe('10');
    expect(saves).toEqual([]);
    expect(text('lim-li-note')).toBe('Type a number from 1 to 10.');
  });
});
