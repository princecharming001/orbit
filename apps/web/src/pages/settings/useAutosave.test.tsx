import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_MS, useAutosave } from './useAutosave';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const save = vi.fn(async (_v: { city: string; year: string }) => undefined);
let state = '';

function Form({ valid = true }: { valid?: boolean }) {
  const [f, setF] = useState({ city: 'Chicago', year: '2027' });
  state = useAutosave(f, save, valid);
  return (
    <form>
      <input data-testid="city" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} />
      <select data-testid="year" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })}>
        <option>2027</option>
        <option>2028</option>
      </select>
    </form>
  );
}

const type = (el: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  save.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const city = () => host.querySelector<HTMLInputElement>('[data-testid="city"]')!;
const year = () => host.querySelector<HTMLSelectElement>('[data-testid="year"]')!;

describe('settings autosave', () => {
  it('saves a short pause after typing stops, well inside half a second', async () => {
    expect(AUTOSAVE_MS).toBeLessThan(300);
    act(() => root.render(<Form />));
    act(() => type(city(), 'Boston, MA'));
    expect(state).toBe('saving');
    await wait(AUTOSAVE_MS - 20);
    expect(save).not.toHaveBeenCalled();
    await wait(40);
    expect(save).toHaveBeenCalledWith({ city: 'Boston, MA', year: '2027' });
    expect(state).toBe('saved');
  });

  it('saves a field the moment it is left, without waiting for the pause', async () => {
    act(() => root.render(<Form />));
    act(() => city().focus());
    act(() => type(city(), 'Boston, MA'));
    act(() => city().blur());
    await wait(5);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ city: 'Boston, MA', year: '2027' });
  });

  it('saves a choice at once', async () => {
    act(() => root.render(<Form />));
    act(() => {
      year().value = '2028';
      year().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await wait(5);
    expect(save).toHaveBeenCalledWith({ city: 'Chicago', year: '2028' });
  });

  it('saves when the page is hidden or closed, and only once for one edit', async () => {
    act(() => root.render(<Form />));
    act(() => type(city(), 'Austin, TX'));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(save).toHaveBeenCalledTimes(1);
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('saves nothing before anything changed, and nothing while the form is held back', async () => {
    act(() => root.render(<Form />));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(1000);
    expect(save).not.toHaveBeenCalled();
    act(() => root.render(<Form valid={false} />));
    act(() => type(city(), 'Denver'));
    expect(state).toBe('held');
    act(() => city().blur());
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(1000);
    expect(save).not.toHaveBeenCalled();
  });

  it('saves a last edit when the section closes', async () => {
    act(() => root.render(<Form />));
    act(() => type(city(), 'Seattle'));
    act(() => root.render(<p>closed</p>));
    expect(save).toHaveBeenCalledWith({ city: 'Seattle', year: '2027' });
  });
});
