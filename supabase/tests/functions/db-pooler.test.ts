/**
 * How a function reaches the database (functions/_shared/db.ts): through the dedicated pooler where Supabase has one,
 * and never two statements at once on a connection of the shared pooler, where one student's rows could answer
 * another's.
 */
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { connectDb, dbRoute, gate, pooledUrl } from '../../functions/_shared/db.ts';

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

describe('what goes over the wire through a pooler', () => {
  /** Just enough of Postgres to answer a statement that gives no rows; it notes each message and when it answered. */
  const fakePooler = async (seen: string[]) => {
    const message = (type: string, body: Buffer = Buffer.alloc(0)) => {
      const head = Buffer.alloc(5);
      head.write(type);
      head.writeInt32BE(body.length + 4, 1);
      return Buffer.concat([head, body]);
    };
    const ready = message('Z', Buffer.from('I'));
    const server = createServer((socket) => {
      let greeted = false;
      let rest = Buffer.alloc(0);
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        rest = Buffer.concat([rest, chunk]);
        if (!greeted) {
          const size = rest.length >= 4 ? rest.readInt32BE(0) : Infinity;
          if (rest.length < size) return;
          rest = rest.subarray(size);
          greeted = true;
          socket.write(Buffer.concat([message('R', Buffer.alloc(4)), ready]));
        }
        while (rest.length >= 5 && rest.length >= rest.readInt32BE(1) + 1) {
          const size = rest.readInt32BE(1) + 1;
          const type = String.fromCharCode(rest[0] ?? 0);
          // a prepared statement is one with a name
          seen.push(type === 'P' && rest[5] !== 0 ? 'P named' : type);
          rest = rest.subarray(size);
          if (type !== 'S') continue;
          seen.push('answered');
          socket.write(
            Buffer.concat([
              message('1'),
              message('t', Buffer.from([0, 1, 0, 0, 0, 25])),
              message('n'),
              message('2'),
              message('C', Buffer.from('UPDATE 0\0')),
              ready,
            ]),
          );
        }
      });
    });
    await new Promise<void>((done) => server.listen(6543, '127.0.0.1', done));
    return server;
  };

  it('a statement with values goes whole, unnamed, in one trip, every time', async () => {
    const seen: string[] = [];
    const server = await fakePooler(seen);
    try {
      const db = connectDb('postgres://u:x@127.0.0.1:6543/postgres', 1, 1);
      for (const id of ['a', 'b']) expect(await db.sql`update t set x = 1 where id = ${id}`).toEqual([]);
      // parse, describe, bind, execute, sync: nothing waits for an answer in between
      const whole = ['P', 'D', 'B', 'E', 'S', 'answered'];
      expect(seen.filter((x) => x !== 'X')).toEqual([...whole, ...whole]);
    } finally {
      server.close();
    }
  });

  it('a write timer that fires after it was cancelled does not take the instance down', async () => {
    // Supabase's runtime does this: a small statement sets a timer to send it, a long one right behind sends both at once
    // and cancels the timer, and the timer still fires with nothing left to send
    const cancel = globalThis.clearImmediate;
    const crashes: unknown[] = [];
    const crashed = (e: unknown) => crashes.push(e);
    const others = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', crashed);
    globalThis.clearImmediate = () => {};
    const server = await fakePooler([]);
    try {
      const db = connectDb('postgres://u:x@127.0.0.1:6543/postgres', 1, 1);
      await db.sql`update t set x = 1 where id = ${'first'}`;
      const long = 'x'.repeat(2000);
      const both = [
        db.sql`update t set x = 1 where id = ${'a'}`,
        db.sql`update t set x = 1 where id = ${long}`,
      ];
      await Promise.race([Promise.all(both), new Promise((r) => setTimeout(r, 500))]);
      await new Promise((r) => setTimeout(r, 20));
      expect(crashes).toEqual([]);
    } finally {
      globalThis.clearImmediate = cancel;
      process.removeListener('uncaughtException', crashed);
      for (const l of others) process.on('uncaughtException', l);
      server.close();
    }
  });
});
