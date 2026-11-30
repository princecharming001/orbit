/**
 * The small menu behind "More" and "Act on 6": a labeled or three-dot button, items that can be greyed with a reason
 * and carry a count, the arrow keys, and Escape that closes the menu only, not the row it sits in.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RowMenu } from './RowMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const key = (el: Element, k: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

describe('RowMenu', () => {
  it('a labeled button opens items with their counts; a greyed one says why and cannot be picked', () => {
    const add = vi.fn();
    const save = vi.fn();
    act(() =>
      root.render(
        <RowMenu
          trigger="Act on 6"
          label="Act on 6"
          testId="act"
          items={[
            { label: 'Add to pipeline', onSelect: add, testId: 'add' },
            { label: 'Email', detail: '4 of 6', onSelect: vi.fn(), testId: 'email' },
            {
              label: 'Save to People',
              detail: 'In People',
              disabled: true,
              title: 'Everyone picked is in People already',
              onSelect: save,
              testId: 'save',
            },
          ]}
        />,
      ),
    );
    expect($('act')!.textContent).toBe('Act on 6');
    expect($('act')!.getAttribute('aria-expanded')).toBe('false');
    act(() => $('act')!.click());
    expect($('act')!.getAttribute('aria-expanded')).toBe('true');
    expect(items().map((b) => b.textContent)).toEqual([
      'Add to pipeline',
      'Email4 of 6',
      'Save to PeopleIn People',
    ]);
    const greyed = $('save') as HTMLButtonElement;
    expect(greyed.disabled).toBe(true);
    expect(greyed.title).toBe('Everyone picked is in People already');
    act(() => greyed.click());
    expect(save).not.toHaveBeenCalled();
    // picking an item runs it and closes the menu
    act(() => $('add')!.click());
    expect(add).toHaveBeenCalledTimes(1);
    expect(items()).toHaveLength(0);
  });

  it('the arrow keys move between the items that can be picked, and Escape closes the menu only', () => {
    const rowKeys = vi.fn();
    act(() =>
      root.render(
        // a row that closes on Escape, as Drafts' rows do
        <ul>
          <li onKeyDown={(e) => rowKeys(e.key)}>
            <RowMenu
              testId="more"
              items={[
                { label: 'Open LinkedIn', onSelect: vi.fn() },
                { label: 'Copy', disabled: true, onSelect: vi.fn() },
                { label: 'Edit', onSelect: vi.fn() },
              ]}
            />
          </li>
        </ul>,
      ),
    );
    act(() => $('more')!.click());
    // the first item that can be picked has the focus; the greyed one is skipped
    expect(document.activeElement?.textContent).toBe('Open LinkedIn');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Edit');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Open LinkedIn');
    key(document.activeElement!, 'Escape');
    expect(items()).toHaveLength(0);
    // the row never heard it, and the focus is back on the button
    expect(rowKeys).not.toHaveBeenCalledWith('Escape');
    expect(document.activeElement).toBe($('more'));
  });
});
