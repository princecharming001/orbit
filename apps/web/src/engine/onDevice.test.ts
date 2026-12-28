import { afterEach, expect, it, vi } from 'vitest';
import { keepHere, readHere } from './onDevice';

afterEach(() => vi.restoreAllMocks());

it('holds what the browser will not keep, for as long as the page is open', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  keepHere('k', 'one');
  expect(readHere('k')).toBe('one');
  vi.restoreAllMocks();
  keepHere('k', 'two');
  expect(readHere('k')).toBe('two');
  expect(localStorage.getItem('k')).toBe('two');
});
