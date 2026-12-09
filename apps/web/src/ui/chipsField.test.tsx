import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChipsField, tooShortNote } from './ChipsField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROLES = ['Product Manager', 'Product Designer', 'Chief of Staff', 'Software Engineer'];

let host: HTMLDivElement;
let root: Root;
let seen: string[][];

beforeEach(async () => {
  seen = [];
  function Host() {
    const [v, setV] = useState<string[]>([]);
    seen.push(v);
    return (
      <ChipsField
        values={v}
        onChange={setV}
        suggest={(q) =>
          ROLES.filter((r) => r.toLowerCase().includes(q.toLowerCase())).map((value) => ({ value }))
        }
        testId="roles"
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

const input = () => host.querySelector<HTMLInputElement>('[data-testid="roles-input"]')!;
const chips = () => [...host.querySelectorAll('[data-testid="roles-chip"]')].map((c) => c.textContent);
const note = () => host.querySelector('[data-testid="roles-note"]')?.textContent;

async function type(text: string) {
  await act(async () => {
    input().focus();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  // the suggestions arrive a tick later
  await act(() => new Promise((r) => setTimeout(r, 5)));
}
const press = (key: string) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

describe('ChipsField: Enter adds what was typed', () => {
  it('does not take a suggestion the student never chose', async () => {
    await type('Chi');
    // the menu is open with a match for what was typed, and nothing in it is highlighted
    expect(document.querySelector('[data-testid="suggest-menu"]')).not.toBeNull();
    expect(input().getAttribute('aria-activedescendant')).toBeNull();
    await press('Enter');
    expect(chips()).toEqual(['Chi']);
    expect(chips()).not.toContain('Chief of Staff');
  });

  it('takes a suggestion once an arrow key chose it', async () => {
    await type('Prod');
    await press('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).not.toBeNull();
    await press('Enter');
    expect(chips()).toEqual(['Product Manager']);
  });

  it('takes a suggestion clicked', async () => {
    await type('Soft');
    await act(async () => document.querySelector<HTMLElement>('[data-testid="suggest-option"]')!.click());
    expect(chips()).toEqual(['Software Engineer']);
  });

  it('keeps a comma-separated list as typed, never swapping one for a suggestion', async () => {
    await type('Analyst, Trader, Chief');
    await press('Enter');
    expect(chips()).toEqual(['Analyst', 'Trader', 'Chief']);
    expect(note()).toBeUndefined();
  });

  it('adds an entry at the comma, as before', async () => {
    await type('Analyst,');
    expect(chips()).toEqual(['Analyst']);
  });
});

describe('ChipsField: one letter is not an entry', () => {
  it('leaves it out and says so, then clears the word at the next keystroke', async () => {
    await type('c');
    await press('Enter');
    expect(chips()).toEqual([]);
    expect(note()).toBe('"c" is too short and was left out. Use at least two letters.');
    await type('Co');
    expect(note()).toBeUndefined();
    await press('Enter');
    expect(chips()).toEqual(['Co']);
  });

  it('keeps the long ones of a list and names the short ones', async () => {
    await type('a, Analyst, b');
    await press('Enter');
    expect(chips()).toEqual(['Analyst']);
    expect(note()).toBe('"a", "b" are too short and were left out. Use at least two letters.');
  });

  it('words the note for one entry or several, and says nothing for none', () => {
    expect(tooShortNote([])).toBeUndefined();
    expect(tooShortNote(['x'])).toContain('"x" is too short');
    expect(tooShortNote(['x', 'y'])).toContain('"x", "y" are too short');
    expect(tooShortNote(['x', 'y'])).not.toMatch(/[—–!]/);
  });
});

describe('ChipsField: check and addOnBlur', () => {
  it('turns an entry away with its own line, keeps it in the box, and adds on blur when asked', async () => {
    act(() => root.unmount());
    function Checked() {
      const [v, setV] = useState<string[]>([]);
      return (
        <ChipsField
          values={v}
          onChange={setV}
          check={(e) => (/^[a-z]+$/i.test(e) ? undefined : 'Only letters, please.')}
          addOnBlur
          testId="roles"
        />
      );
    }
    root = createRoot(host);
    await act(async () => root.render(<Checked />));
    await type('r2d2');
    await press('Enter');
    expect(chips()).toEqual([]);
    expect(note()).toBe('Only letters, please.');
    expect(input().value).toBe('r2d2');
    await type('Robots');
    await act(async () => input().blur());
    expect(chips()).toEqual(['Robots']);
  });
});
