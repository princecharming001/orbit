/**
 * How a function reaches the database (functions/_shared/db.ts): through the dedicated pooler where Supabase has one,
 * and never two statements at once on a connection of the shared pooler, where one student's rows could answer
 * another's.
 */
import { describe, expect, it } from 'vitest';
import { dbRoute, gate, pooledUrl } from '../../functions/_shared/db.ts';

const PROJECT = 'abcdefghijklmnopqrst';

describe('the address', () => {
  it('goes from the direct one to the pooler on the same host, user and password kept', () => {
    const at = pooledUrl(`postgresql://postgres:p%40ss%2Fw%3Ard@db.${PROJECT}.supabase.co:5432/postgres`);
    expect(at).toBe(`postgresql://postgres:p%40ss%2Fw%3Ard@db.${PROJECT}.supabase.co:6543/postgres`);
    expect(new URL(at).password).toBe('p%40ss%2Fw%3Ard');
    expect(dbRoute(at)).toBe('dedicated');
  });

  it('keeps what follows the address, and takes one without a port', () => {
    expect(pooledUrl(`postgres://postgres:x@db.${PROJECT}.supabase.co/postgres?sslmode=require`)).toBe(
      `postgres://postgres:x@db.${PROJECT}.supabase.co:6543/postgres?sslmode=require`,
    );
  });

  it('leaves every other address alone', () => {
    for (const url of [
      `postgres://postgres:x@db.${PROJECT}.supabase.co:6543/postgres`,
      `postgres://postgres.${PROJECT}:x@aws-0-us-west-2.pooler.supabase.com:6543/postgres`,
      `postgres://postgres.${PROJECT}:x@aws-0-us-west-2.pooler.supabase.com:5432/postgres`,
      'postgres://postgres:x@127.0.0.1:5432/postgres',
      `postgres://postgres:x@db.${PROJECT}.supabase.co.example.com:5432/postgres`,
    ])
      expect(pooledUrl(url)).toBe(url);
  });

  it('tells the shared pooler from the dedicated one', () => {
    expect(dbRoute('postgres://u:x@aws-0-us-west-2.pooler.supabase.com:6543/postgres')).toBe('shared');
    // session mode gives each client a connection of its own
    expect(dbRoute('postgres://u:x@aws-0-us-west-2.pooler.supabase.com:5432/postgres')).toBe('direct');
    expect(dbRoute('postgres://u:x@127.0.0.1:5432/postgres')).toBe('direct');
  });
});

describe('one statement to a connection', () => {
  it('runs at most max at once, in the order asked, and lets the next in when one fails', async () => {
    const turn = gate(2);
    let now = 0;
    let most = 0;
    const order: number[] = [];
    const out = await Promise.allSettled(
      Array.from({ length: 9 }, (_, i) =>
        turn(async () => {
          order.push(i);
          most = Math.max(most, ++now);
          await new Promise((r) => setTimeout(r, 1));
          now--;
          if (i % 3 === 0) throw new Error(`no ${i}`);
          return i;
        }),
      ),
    );
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(out.map((r) => r.status === 'fulfilled')).toEqual(order.map((i) => i % 3 !== 0));
    // and it is free again after
    await expect(turn(async () => 'later')).resolves.toBe('later');
  });
});
