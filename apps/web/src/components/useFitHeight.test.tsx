import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useFitHeight } from './useFitHeight';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useFitHeight with a box that shows up after the words are in', () => {
  const real = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight');
  afterEach(() => {
    if (real) Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', real);
    else Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'scrollHeight');
  });

  it('fits the box when it appears, even though the words did not change then', async () => {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 180,
    });
    let show: () => void = () => undefined;
    function Box() {
      const [shown, setShown] = useState(false);
      show = () => setShown(true);
      useFitHeight('draft-box', ['a long draft that is already here', shown]);
      return shown ? <textarea id="draft-box" defaultValue="Hi" rows={3} /> : null;
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<Box />));
    expect(host.querySelector('textarea')).toBeNull();
    await act(async () => show());
    expect((host.querySelector('textarea') as HTMLTextAreaElement).style.height).toBe('182px');
    act(() => root.unmount());
    host.remove();
  });
});
