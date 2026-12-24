import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { Growing } from './Growing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

describe('a long list', () => {
  it('draws the first rows at once and every row a moment later, in order', async () => {
    const host = document.body.appendChild(document.createElement('ul'));
    const root = createRoot(host);
    const items = Array.from({ length: 200 }, (_, i) => i);
    act(() => root.render(<Growing items={items}>{(n) => <li key={n}>{n}</li>}</Growing>));
    expect(host.children.length).toBeLessThan(200);
    expect(host.children.length).toBeGreaterThanOrEqual(40);
    for (let i = 0; i < 20 && host.children.length < 200; i++) await wait(50);
    expect([...host.children].map((x) => x.textContent)).toEqual(items.map(String));
    // a shorter list never shows a row that is gone, and a new row shows at once
    act(() => root.render(<Growing items={[7, 8]}>{(n) => <li key={n}>{n}</li>}</Growing>));
    expect(host.textContent).toBe('78');
    act(() => root.unmount());
    host.remove();
  });
});
