import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { keepAnswer, lastAnswer, readLastAnswer, resetLastAnswersForTests } from './lastAnswer';

describe('the last answer a page got', () => {
  afterEach(async () => {
    resetLastAnswersForTests();
    await db.kv.clear();
  });

  it('is there at once later in the visit, and after a reload', async () => {
    keepAnswer('friends:u1', { pending: ['a'] });
    expect(lastAnswer('friends:u1')).toEqual({ pending: ['a'] });
    await db.kv.get('last:friends:u1');
    resetLastAnswersForTests();
    expect(lastAnswer('friends:u1')).toBeUndefined();
    expect(await readLastAnswer('friends:u1')).toEqual({ pending: ['a'] });
    expect(await readLastAnswer('friends:u2')).toBeUndefined();
  });

  it('never puts an old answer over one that came meanwhile', async () => {
    await db.kv.put({ key: 'last:x', value: 'old' });
    const reading = readLastAnswer('x');
    keepAnswer('x', 'new');
    expect(await reading).toBe('new');
  });
});
