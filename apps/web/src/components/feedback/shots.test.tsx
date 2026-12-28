// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('../../integrations/orbitApi', () => ({ callApi: call }));

import { TheirShots } from './Shots';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('the owner sees each screenshot of a note, and one that did not load can be tried again', async () => {
  call
    .mockResolvedValueOnce({ ok: true, value: { type: 'image/webp', data: 'UklGRg==', w: 4, h: 4 } })
    .mockResolvedValueOnce({ ok: false, code: 'network' });
  const el = document.createElement('div');
  const root = createRoot(el);
  await act(async () =>
    root.render(
      <TheirShots
        shots={[
          { id: 'a', w: 4, h: 4 },
          { id: 'b', w: 4, h: 4 },
        ]}
      />,
    ),
  );
  expect(call.mock.calls.map((c) => c[1])).toEqual([{ id: 'a' }, { id: 'b' }]);
  expect([...el.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([
    'data:image/webp;base64,UklGRg==',
  ]);
  const again = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
  call.mockResolvedValueOnce({ ok: true, value: { type: 'image/png', data: 'iVBORw0KGgo=', w: 4, h: 4 } });
  await act(async () => again.click());
  expect(el.querySelectorAll('img')).toHaveLength(2);
  await act(async () => root.unmount());
});
