import { afterEach, describe, expect, it } from 'vitest';
import { instant, isRunning, limiter, liveValue, saveLatest, whyFailed } from './instant';
import { type LateNotice, onLateNotice } from './lateNotice';

/** A call the test answers by hand. */
function held<T>() {
  let ok!: (v: T) => void;
  let no!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    ok = a;
    no = b;
  });
  return { promise, ok, no };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
let stop: (() => void) | undefined;
afterEach(() => stop?.());
function notices(): LateNotice[] {
  const got: LateNotice[] = [];
  stop = onLateNotice((n) => got.push(n));
  return got;
}

describe('instant', () => {
  it('changes the screen in the same tick as the press, before the real call answers', async () => {
    const shown = liveValue('open');
    const call = held<void>();
    const done = instant({
      key: 'a',
      apply: () => {
        shown.set('done');
        return () => shown.set('open');
      },
      run: () => call.promise,
      failed: 'It was not saved.',
    });
    expect(shown.get()).toBe('done');
    expect(isRunning('a')).toBe(true);
    call.ok();
    expect(await done).toBe('done');
    expect(shown.get()).toBe('done');
    expect(isRunning('a')).toBe(false);
  });

  it('puts the change back and says why when the call fails', async () => {
    const got = notices();
    const shown = liveValue('open');
    const r = await instant({
      key: 'b',
      apply: () => {
        shown.set('done');
        return () => shown.set('open');
      },
      run: () => Promise.reject(new Error('You are offline.')),
      failed: 'It was not saved.',
    });
    expect(r).toBe('failed');
    expect(shown.get()).toBe('open');
    expect(got).toEqual([{ text: 'It was not saved. You are offline.', tone: 'bad' }]);
  });

  it('treats a refusing answer as a failure', async () => {
    const got = notices();
    const r = await instant({
      key: 'c',
      run: async () => ({ ok: false, error: 'Already ended.' }),
      refused: (x) => (x.ok ? undefined : x.error),
      failed: 'It did not end.',
    });
    expect(r).toBe('failed');
    expect(got[0]?.text).toBe('It did not end. Already ended.');
  });

  it('ignores a second press of the same key and runs another key beside it', async () => {
    const call = held<void>();
    let runs = 0;
    const press = (key: string) =>
      instant({
        key,
        run: () => {
          runs++;
          return call.promise;
        },
        failed: '',
      });
    const first = press('same');
    expect(await press('same')).toBe('ignored');
    const other = press('other');
    expect(runs).toBe(2);
    call.ok();
    expect(await Promise.all([first, other])).toEqual(['done', 'done']);
  });

  it('says the failure although nobody is on the page any more, and Retry runs it again', async () => {
    const got = notices();
    let tries = 0;
    let shown = 0;
    const r = await instant({
      key: 'd',
      apply: () => {
        shown++;
        return () => {
          shown--;
        };
      },
      run: async () => {
        if (++tries === 1) throw new Error('The server is busy.');
      },
      failed: 'It was not saved.',
      retry: true,
    });
    expect(r).toBe('failed');
    expect(shown).toBe(0);
    got[0]?.action?.run();
    await new Promise((f) => setTimeout(f, 0));
    expect(tries).toBe(2);
    expect(shown).toBe(1);
  });

  it('a settle that breaks does not turn a done action into a failed one', async () => {
    const got = notices();
    const r = await instant({
      key: 'e',
      run: async () => 1,
      settle: () => {
        throw new Error('no list');
      },
      failed: 'x',
    });
    expect(r).toBe('done');
    expect(got).toEqual([]);
  });

  it('puts nothing back that was never changed: a failed apply is the failure', async () => {
    const got = notices();
    let ran = false;
    const r = await instant({
      key: 'f',
      apply: () => Promise.reject(new Error('The draft is gone.')),
      run: async () => {
        ran = true;
      },
      failed: 'It was not saved.',
    });
    expect(r).toBe('failed');
    expect(ran).toBe(false);
    expect(got[0]?.text).toBe('It was not saved. The draft is gone.');
  });
});

describe('whyFailed', () => {
  it('uses a short message and hides a long one', () => {
    expect(whyFailed(new Error('Too many today.'))).toBe('Too many today.');
    expect(whyFailed(new Error('x'.repeat(200)))).toBe('That did not work. Try again.');
    expect(whyFailed('odd')).toBe('That did not work. Try again.');
  });
});

describe('limiter', () => {
  it('runs at most n at once and all of them, in order', async () => {
    const limit = limiter(4);
    let now = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 11 }, (_, i) =>
        limit(async () => {
          order.push(i);
          now++;
          most = Math.max(most, now);
          await new Promise((f) => setTimeout(f, 1));
          now--;
          if (i === 3) throw new Error('one fails');
        }).catch(() => undefined),
      ),
    );
    expect(most).toBe(4);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('saveLatest', () => {
  it('shows every press, sends only the newest after the one on its way, and never two side by side', async () => {
    const shown: number[] = [];
    const sent: number[] = [];
    let open: (() => void) | undefined;
    const press = (value: number, was: number) =>
      saveLatest({
        key: 'tone',
        value,
        was,
        show: (v) => void shown.push(v),
        save: async (v) => {
          sent.push(v);
          await new Promise<void>((r) => {
            open = r;
          });
          return undefined;
        },
        failed: 'Not saved.',
      });
    const first = press(1, 0);
    await tick();
    void press(2, 1);
    void press(3, 2);
    await tick();
    expect(shown).toEqual([1, 2, 3]);
    expect(sent).toEqual([1]);
    open!();
    await tick();
    expect(sent).toEqual([1, 3]);
    open!();
    expect(await first).toBe(true);
    expect(shown).toEqual([1, 2, 3]);
  });

  it('a failed save goes back to what was last saved, and says so', async () => {
    const shown: number[] = [];
    let n = 0;
    const save = async () => (n++ === 0 ? undefined : 'The server said no.');
    const a = { key: 'tone', show: (v: number) => void shown.push(v), save, failed: 'Not saved.' };
    expect(await saveLatest({ ...a, value: 1, was: 0 })).toBe(true);
    expect(await saveLatest({ ...a, value: 2, was: 1 })).toBe(false);
    expect(shown).toEqual([1, 2, 1]);
  });
});
