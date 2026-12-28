import type { ExtensionConnectionsRequest } from '@orbit/core/extension';
import { READER_DEFAULTS } from '@orbit/core/extension';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PageResult, ReadError, SelfResult } from '../../shared/messages';
import type { ApiResult } from '../api';
import { clampSettings, Importer, type ImporterDeps, importState, RESUME_MS, type Run } from '../importer';

/** A LinkedIn, an Orbit and a clock of the test's own. Waiting moves the clock and takes no time. */
class World {
  now = 1_000_000;
  people = Array.from({ length: 230 }, (_, i) => i);
  stored?: Run;
  /** when each request to LinkedIn left, and what it was */
  asked: { at: number; what: string }[] = [];
  posts: ExtensionConnectionsRequest[] = [];
  had = new Set<string>();
  fullDone = new Set<string>();
  selfId = 'ACoMe';
  total?: number;
  /** answers for the next requests to LinkedIn, before the ordinary ones */
  linkedIn: (ReadError | undefined)[] = [];
  orbit: (Partial<Extract<ApiResult<never>, { ok: false }>> | undefined)[] = [];
  settings: unknown = READER_DEFAULTS;
  /** whether Orbit says it still holds an import */
  imported?: boolean;
  online = true;
  inFlight = 0;
  most = 0;
  onAsk?: () => void | Promise<void>;
  ids = 0;

  deps(): ImporterDeps {
    const ask = async <T>(what: string, answer: () => T): Promise<T | { ok: false; error: ReadError }> => {
      this.asked.push({ at: this.now, what });
      this.most = Math.max(this.most, ++this.inFlight);
      this.now += 200;
      await this.onAsk?.();
      await Promise.resolve();
      this.inFlight--;
      const error = this.linkedIn.shift();
      return error ? { ok: false, error } : answer();
    };
    return {
      now: () => this.now,
      random: () => 0.5,
      newId: () => `run-${++this.ids}`,
      wait: async (ms, signal) => {
        await Promise.resolve();
        if (!signal.aborted) this.now += ms;
      },
      load: async () => this.stored && structuredClone(this.stored),
      save: async (r) => void (this.stored = r && structuredClone(r)),
      readSelf: () =>
        ask<SelfResult>('me', () => ({
          ok: true,
          self: { memberId: this.selfId, slug: 'me' },
        })) as Promise<SelfResult>,
      readPage: (start, count) =>
        ask<PageResult>(`${start}+${count}`, () => {
          const rows = this.people.slice(start, start + count);
          const connections = rows.map((n) => ({ memberId: `ACo${n}`, firstName: 'P', lastName: String(n) }));
          return {
            ok: true,
            page: { listed: rows.length, connections, ...(this.total ? { total: this.total } : {}) },
          };
        }) as Promise<PageResult>,
      post: async (req) => {
        const bad = this.orbit.shift();
        if (bad) return { ok: false, error: 'failed', ...bad };
        this.posts.push(req);
        const known = req.connections.filter((c) => this.had.has(c.memberId)).length;
        for (const c of req.connections) this.had.add(c.memberId);
        return { ok: true, value: { queued: req.connections.length - known, known } };
      },
      settings: async () => ({
        ok: true,
        value: { reader: this.settings as typeof READER_DEFAULTS, imported: this.imported },
      }),
      online: () => this.online,
      dropFullDone: async () => this.fullDone.clear(),
      fullDone: async (u) => this.fullDone.has(u),
      setFullDone: async (u) => void this.fullDone.add(u),
      selfKnown: async () => undefined,
      changed: () => undefined,
      minGapMs: 2000,
    };
  }
  pages = () => this.asked.filter((a) => a.what !== 'me').map((a) => a.what);
}

const over = async (i: Importer) => {
  for (let n = 0; n < 3000 && i.running; n++) await new Promise((r) => setImmediate(r));
  expect(i.running).toBe(false);
};
/** lets the import run until it has asked LinkedIn for this many things, then does something */
const atAsk = (w: World, n: number, then: () => unknown) => {
  w.onAsk = () => {
    if (w.asked.length === n) {
      w.onAsk = undefined;
      void then();
    }
  };
};

let w: World;
let imp: Importer;
beforeEach(() => {
  w = new World();
  imp = new Importer(w.deps());
});
const state = () => importState(imp.current, 'u1');

describe('a full import', () => {
  it('reads everyone, one request at a time with a wait before each, and closes the run', async () => {
    await imp.start('u1');
    expect(state()).toEqual({ phase: 'running', read: 0 });
    await over(imp);
    expect(state()).toMatchObject({ phase: 'done', read: 230 });
    expect(w.had.size).toBe(230);
    expect(w.pages()).toEqual(['0+40', '40+40', '80+40', '120+40', '160+40', '200+40', '240+40']);
    expect(w.most).toBe(1);
    const gaps = w.asked.slice(1).map((a, i) => a.at - w.asked[i]!.at);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(3000);

    expect(new Set(w.posts.map((p) => p.runId))).toEqual(new Set(['run-1']));
    // any of them may be the first the server sees of the run, and it refuses that one without this
    for (const p of w.posts) expect(p.self).toEqual({ memberId: 'ACoMe', slug: 'me' });
    expect(w.posts.filter((p) => p.done)).toEqual([expect.objectContaining({ connections: [], done: true })]);
    expect(w.fullDone.has('u1')).toBe(true);
  });

  it('spares the last request when LinkedIn says how many there are', async () => {
    w.total = 230;
    await imp.start('u1');
    await over(imp);
    expect(w.pages()).toHaveLength(6);
    expect(w.posts.at(-1)).toMatchObject({ done: true });
    expect(w.posts.at(-1)!.connections).toHaveLength(30);
  });

  it('goes no further than the most it may read', async () => {
    w.settings = { ...READER_DEFAULTS, max: 100 };
    await imp.start('u1');
    await over(imp);
    expect(w.pages()).toEqual(['0+40', '40+40', '80+20']);
    expect(state()).toMatchObject({ phase: 'done', read: 100 });
  });

  it('runs once, however often it is started', async () => {
    await Promise.all([imp.start('u1'), imp.start('u1')]);
    await imp.start('u1');
    await over(imp);
    expect(w.asked.filter((a) => a.what === 'me')).toHaveLength(1);
    expect(w.most).toBe(1);
  });
});

it('an update stops at the first batch Orbit knows whole', async () => {
  await imp.start('u1');
  await over(imp);
  w.asked = [];
  w.people = [900, 901, 902, ...w.people];
  await imp.start('u1');
  await over(imp);
  expect(w.pages()).toEqual(['0+40', '40+40']);
  expect(w.posts.at(-1)).toMatchObject({ mode: 'update', done: true, runId: 'run-2' });
  expect(w.had.has('ACo900')).toBe(true);
});

describe('it stops at once', () => {
  for (const [error, why] of [
    ['linkedin_said_no', 'linkedin_said_no'],
    ['linkedin_signed_out', 'linkedin_signed_out'],
    ['changed', 'changed'],
    ['no_tab', 'no_linkedin_tab'],
  ] as const) {
    it(`when LinkedIn answers ${error}, and asks nothing more`, async () => {
      w.linkedIn = [undefined, undefined, error];
      await imp.start('u1');
      await over(imp);
      expect(state()).toEqual({ phase: 'paused', read: 40, why });
      expect(w.asked).toHaveLength(3);
      await imp.wake();
      expect(w.asked).toHaveLength(3);
    });
  }

  it('after two requests in a row that never arrived, not after one', async () => {
    w.online = false;
    w.linkedIn = [undefined, 'network', undefined, 'network', 'network'];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', read: 40, why: 'offline' });
    expect(w.asked).toHaveLength(5);

    // the network is there: it is LinkedIn that gives no answer
    w = new World();
    imp = new Importer(w.deps());
    w.linkedIn = [undefined, 'network', 'network'];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'linkedin_said_no' });
  });

  it('when the server has imports switched off, before asking LinkedIn anything', async () => {
    w.settings = { ...READER_DEFAULTS, on: false };
    await imp.start('u1');
    expect(state()).toMatchObject({ phase: 'paused', why: 'off' });
    expect(w.asked).toHaveLength(0);
  });

  it('when the server says no in the middle', async () => {
    w.orbit = [undefined, { status: 403, code: 'import_off' }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'off', read: 40 });
  });

  it("when Orbit says it is another account's LinkedIn, and starts from nothing after that", async () => {
    w.orbit = [{ status: 409, code: 'other_linkedin' }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toEqual({ phase: 'paused', read: 0, why: 'other_linkedin' });
    expect(w.asked).toHaveLength(2);
    w.selfId = 'ACoRight';
    await imp.start('u1');
    await over(imp);
    expect(w.posts[0]!.self!.memberId).toBe('ACoRight');
    expect(w.had.size).toBe(230);
  });
});

it('waits out a hiccup of Orbit’s without asking LinkedIn again', async () => {
  w.orbit = [undefined, { error: 'offline' }, { status: 502 }];
  await imp.start('u1');
  await over(imp);
  expect(state()).toMatchObject({ phase: 'done', read: 230 });
  expect(w.pages()).toHaveLength(7);

  imp = new Importer(w.deps());
  w.fullDone.clear();
  w.orbit = [{ error: 'offline' }, { error: 'offline' }, { error: 'offline' }];
  await imp.start('u1');
  await over(imp);
  expect(state()).toMatchObject({ phase: 'paused', why: 'offline' });
});

it('an empty LinkedIn still says whose it is, in the only post there is', async () => {
  w.people = [];
  await imp.start('u1');
  await over(imp);
  expect(w.posts).toEqual([
    { runId: 'run-1', mode: 'full', self: { memberId: 'ACoMe', slug: 'me' }, connections: [], done: true },
  ]);
});

describe('an update never ends on people it handed over itself', () => {
  /** 250 new people above 50 that Orbit has had for long */
  beforeEach(() => {
    w.people = Array.from({ length: 300 }, (_, i) => i);
    for (let i = 250; i < 300; i++) w.had.add(`ACo${i}`);
    w.fullDone.add('u1');
  });
  const everyone = () => {
    expect(state()).toMatchObject({ phase: 'done' });
    expect(w.posts.at(-1)).toMatchObject({ mode: 'update' });
    expect(w.had.size).toBe(w.people.length);
  };

  it('undisturbed: reads on to the first batch Orbit had before', async () => {
    await imp.start('u1');
    await over(imp);
    everyone();
    expect(w.pages().at(-1)).toBe('280+40');
  });

  it('stopped and continued', async () => {
    atAsk(w, 5, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', read: 120 });
    await imp.start('u1');
    await over(imp);
    everyone();
  });

  it('continued after more people than a batch connected in between', async () => {
    atAsk(w, 5, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    const added = Array.from({ length: 85 }, (_, i) => 1000 + i);
    w.people = [...added, ...w.people];
    await imp.start('u1');
    await over(imp);
    for (let i = 0; i < 300; i++) expect(w.had.has(`ACo${i}`), String(i)).toBe(true);
    // the ones on top of the list are the next update's
    await imp.start('u1');
    await over(imp);
    everyone();
  });

  it('an answer lost on the way back', async () => {
    const d = w.deps();
    let lost = 0;
    imp = new Importer({
      ...d,
      post: async (r) => {
        const got = await d.post(r);
        return lost++ === 1 ? { ok: false, error: 'no_answer' } : got;
      },
    });
    await imp.start('u1');
    await over(imp);
    everyone();
  });

  it('the background stopped between Orbit having a batch and the answer', async () => {
    const d = w.deps();
    let n = 0;
    const first = new Importer({
      ...d,
      post: async (r) => {
        const got = await d.post(r);
        if (++n === 2) (first as unknown as { halt: AbortController }).halt.abort();
        return got;
      },
    });
    await first.start('u1');
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    expect(w.stored).toMatchObject({ phase: 'running', offset: 40 });
    imp = new Importer(w.deps());
    await imp.wake();
    await over(imp);
    everyone();
  });
});

describe('what was read before counts only while it is whole and still there', () => {
  it('the import taken out: a stopped run starts over, as a new one', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    w.had.clear();
    w.imported = false;
    await imp.start('u1');
    await over(imp);
    expect(w.had.size).toBe(230);
    expect(w.posts.at(-1)).toMatchObject({ runId: 'run-2', mode: 'full' });
  });

  it('the import taken out after a whole read: the next is whole too, and otherwise it is an update', async () => {
    await imp.start('u1');
    await over(imp);
    w.imported = true;
    await imp.start('u1');
    await over(imp);
    expect(w.posts.at(-1)!.mode).toBe('update');
    w.imported = false;
    await imp.start('u1');
    await over(imp);
    expect(w.posts.at(-1)!.mode).toBe('full');
  });

  it('a run left unfinished and then forgotten leaves no "read whole" behind', async () => {
    await imp.start('u1');
    await over(imp);
    expect(w.fullDone.has('u1')).toBe(true);
    w.people = [...Array.from({ length: 90 }, (_, i) => 1000 + i), ...w.people];
    atAsk(w, w.asked.length + 3, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    expect(w.fullDone.size).toBe(0);
    await imp.forget();
    await imp.start('u1');
    await over(imp);
    expect(w.posts.at(-1)!.mode).toBe('full');
    expect(w.had.size).toBe(320);
    await imp.forget();
    expect(w.fullDone.size).toBe(0);
  });

  it('told that the import is gone: a stopped place is dropped, one that never handed anyone over is kept', async () => {
    w.linkedIn = ['linkedin_said_no'];
    await imp.start('u1');
    await over(imp);
    await imp.removed('u1');
    expect(state()).toMatchObject({ phase: 'paused', why: 'linkedin_said_no' });
    await imp.start('u1');
    await imp.removed('u1');
    expect(imp.running).toBe(true);
    await over(imp);
    await imp.removed('u2');
    expect(state().phase).toBe('done');
    await imp.removed('u1');
    expect(state()).toEqual({ phase: 'idle' });
    expect(w.stored).toBeUndefined();
  });

  it('goes on from its place after thirteen days', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    w.now += 13 * 86_400_000;
    await imp.start('u1');
    await over(imp);
    expect(w.pages().filter((p) => p === '0+40')).toHaveLength(1);
    expect(state()).toMatchObject({ phase: 'done', read: 230 });
  });
});

describe('when Orbit does not take a batch', () => {
  const posting = () => {
    let n = 0;
    const d = w.deps();
    imp = new Importer({
      ...d,
      post: (r) => {
        n++;
        return d.post(r);
      },
    });
    return () => n;
  };

  it('a limit for the day: stops at once, says so, and goes on from there at the next press', async () => {
    const posts = posting();
    w.orbit = [undefined, { error: 'day_limit', status: 429, limit: 'day' }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toEqual({ phase: 'paused', read: 40, why: 'orbit_limit' });
    expect(posts()).toBe(2);
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'done', read: 230 });
    expect(new Set(w.posts.map((p) => p.runId)).size).toBe(1);
  });

  it('a limit that does not say how long: the longer one', async () => {
    const posts = posting();
    w.orbit = [{ error: 'rate_limited', status: 429 }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ why: 'orbit_limit' });
    expect(posts()).toBe(1);
  });

  it('a limit for the minute: waits as long as it was told and goes on, asking LinkedIn nothing twice', async () => {
    const minute = { error: 'rate_limited', status: 429, limit: 'minute', retryAfter: 30_000 } as const;
    w.orbit = [undefined, minute, minute, minute, minute];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'done', read: 230 });
    expect(w.pages()).toHaveLength(7);
    expect(w.asked[3]!.at - w.asked[2]!.at).toBeGreaterThanOrEqual(120_000);
  });

  it('a limit for the minute that never ends is a limit', async () => {
    w.orbit = Array.from({ length: 20 }, () => ({
      error: 'rate_limited' as const,
      status: 429,
      limit: 'minute' as const,
    }));
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'orbit_limit' });
  });

  it('stumbles three times: Orbit is down; refuses outright: stopped, without asking again', async () => {
    let posts = posting();
    w.orbit = [{ status: 503 }, { status: 500 }, { status: 502 }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'orbit_down' });
    expect(posts()).toBe(3);

    w = new World();
    posts = posting();
    w.orbit = [{ status: 400, code: 'bad_request' }];
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'stopped' });
    expect(posts()).toBe(1);
  });
});

describe('stopping and going on', () => {
  it('goes on under the same run, one batch back, and counts no one twice', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    expect(state()).toEqual({ phase: 'paused', read: 80, why: 'stopped' });
    const asked = w.asked.length;
    // someone new connected meanwhile: every place in the list moved by one
    w.people = [999, ...w.people];
    w.now += 60_000;
    await imp.start('u1');
    await over(imp);
    expect(w.asked.slice(asked).map((a) => a.what)).toEqual([
      'me',
      '40+40',
      '80+40',
      '120+40',
      '160+40',
      '200+40',
      '240+40',
    ]);
    expect(new Set(w.posts.map((p) => p.runId))).toEqual(new Set(['run-1']));
    for (const n of w.people.slice(1)) expect(w.had.has(`ACo${n}`)).toBe(true);
    expect(state()).toMatchObject({ phase: 'done', read: 231 });
  });

  it('starts over after two weeks', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    w.now += RESUME_MS + 1;
    await imp.start('u1');
    await over(imp);
    expect(w.pages().filter((p) => p === '0+40')).toHaveLength(2);
    expect(w.posts.at(-1)).toMatchObject({ runId: 'run-2', mode: 'full' });
  });

  it('will not go on with the list of another LinkedIn account', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    w.selfId = 'ACoSomeoneElse';
    const posts = w.posts.length;
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'other_linkedin' });
    expect(w.posts).toHaveLength(posts);
  });

  it('asks who it is again when the session changed under it, and stops if that never settles', async () => {
    w.linkedIn = [undefined, 'check_self'];
    await imp.start('u1');
    await over(imp);
    expect(w.asked.slice(0, 4).map((a) => a.what)).toEqual(['me', '0+40', 'me', '0+40']);
    expect(state()).toMatchObject({ phase: 'done', read: 230 });

    w = new World();
    imp = new Importer(w.deps());
    w.linkedIn = Array.from({ length: 20 }, (_, i) => (i % 2 ? 'check_self' : undefined));
    await imp.start('u1');
    await over(imp);
    expect(state()).toMatchObject({ phase: 'paused', why: 'changed' });
  });

  it('pressing Stop and Import over and over never brings two requests close together', async () => {
    for (let i = 0; i < 6; i++) {
      await imp.start('u1');
      await new Promise((r) => setImmediate(r));
      await imp.stop();
    }
    await imp.start('u1');
    await over(imp);
    const gaps = w.asked.slice(1).map((a, i) => a.at - w.asked[i]!.at);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(3000);
    expect(w.most).toBe(1);
  });

  it('is picked up where it was by a background that was put to sleep', async () => {
    let asleep: Importer | undefined;
    atAsk(w, 4, () => {
      // Chrome stops the script: the old one never runs another line, the storage stays
      asleep = imp;
      (asleep as unknown as { halt: AbortController }).halt.abort();
    });
    await imp.start('u1');
    for (let n = 0; n < 50; n++) await new Promise((r) => setImmediate(r));
    expect(w.stored).toMatchObject({ phase: 'running', offset: 80 });
    const last = w.asked.at(-1)!.at;
    imp = new Importer(w.deps());
    await imp.wake();
    await over(imp);
    expect(w.had.size).toBe(230);
    expect(w.posts.every((p) => p.self)).toBe(true);
    expect(w.asked[4]!.at - last).toBeGreaterThanOrEqual(3000);
  });

  it('is forgotten on signing out, and is nobody else’s', async () => {
    atAsk(w, 4, () => imp.stop());
    await imp.start('u1');
    await over(imp);
    expect(importState(imp.current, 'u2')).toEqual({ phase: 'idle' });
    await imp.forget();
    expect(w.stored).toBeUndefined();
    expect(state()).toEqual({ phase: 'idle' });
  });
});

it('keeps the server’s settings inside its own limits', () => {
  expect(clampSettings({ on: true, gapMs: [0, 1], batch: 500, max: 1e9 }, 2000)).toEqual({
    on: true,
    gapMs: [2000, 2000],
    batch: 40,
    max: 10_000,
  });
  expect(clampSettings({ gapMs: ['x', Number.NaN], batch: -3, max: 0 }, 2000)).toEqual({
    on: true,
    gapMs: [3000, 9000],
    batch: 1,
    max: 1,
  });
  expect(clampSettings(undefined, 2000)).toEqual(READER_DEFAULTS);
  expect(clampSettings({ on: true, gapMs: [30_000, 1e9], batch: 10, max: 5 }, 2000).gapMs).toEqual([
    30_000, 60_000,
  ]);
});
