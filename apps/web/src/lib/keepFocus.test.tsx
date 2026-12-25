import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useKeepFocus } from './keepFocus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A plain box that is replaced by another under the same id, as the draft editor's is once the facts are read. */
function Swap({ useFocus }: { useFocus: typeof useKeepFocus }) {
  const [note, setNote] = useState(false);
  const [text, setText] = useState('Hi Daniel, glad to.');
  useFocus('box', note);
  return (
    <div>
      <button type="button" onClick={() => setNote(true)}>
        facts read
      </button>
      {note ? (
        <section>
          <textarea id="box" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />
        </section>
      ) : (
        <textarea id="box" aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
      )}
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const box = () => host.querySelector('textarea') as HTMLTextAreaElement;
const swap = () => act(() => (host.querySelector('button') as HTMLButtonElement).click());

describe('a text box swapped for another keeps the cursor', () => {
  it('without the hook the cursor is lost to the page', () => {
    act(() => root.render(<Swap useFocus={() => undefined} />));
    box().focus();
    swap();
    expect(box().getAttribute('aria-label')).toBe('Note');
    expect(document.activeElement).toBe(document.body);
  });

  it('the new box has the cursor, where it was', () => {
    act(() => root.render(<Swap useFocus={useKeepFocus} />));
    const first = box();
    first.focus();
    first.setSelectionRange(3, 9);
    swap();
    const second = box();
    expect(second).not.toBe(first);
    expect(second.getAttribute('aria-label')).toBe('Note');
    expect(document.activeElement).toBe(second);
    expect([second.selectionStart, second.selectionEnd]).toEqual([3, 9]);
  });

  it('a box nobody was in does not take the cursor', () => {
    act(() => root.render(<Swap useFocus={useKeepFocus} />));
    const button = host.querySelector('button') as HTMLButtonElement;
    button.focus();
    swap();
    expect(document.activeElement).toBe(button);
  });
});
