import { expect, it } from 'vitest';
import { tooSmall } from './CardPhoto';

it('calls a picture too small when its space stretches it', () => {
  const box = { clientWidth: 163, clientHeight: 330 };
  const of = (n: number) => tooSmall({ naturalWidth: n, naturalHeight: n, ...box });
  expect([100, 200, 400, 800].map(of)).toEqual([true, true, false, false]);
  // not laid out yet, or not loaded: nothing is said about it
  expect(tooSmall({ naturalWidth: 100, naturalHeight: 100, clientWidth: 0, clientHeight: 0 })).toBe(false);
  expect(of(0)).toBe(false);
});
