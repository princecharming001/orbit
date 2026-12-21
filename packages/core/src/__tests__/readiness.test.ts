import { describe, expect, it } from 'vitest';
import { progressLabel, readiness } from '../sync/readiness';

const keys = (r: ReturnType<typeof readiness>) => r.steps.map((s) => `${s.key}:${s.state}`);

describe('readiness: is Orbit ready yet', () => {
  it('nothing connected is nothing to wait for', () => {
    const r = readiness({ pending: 0 });
    expect(r.state).toBe('nothing');
    expect(r.steps).toEqual([]);
  });

  it('walks LinkedIn and email through every stage, in order', () => {
    const at = (stage: 'relations' | 'chats' | 'done', phase: 'recent' | 'deep' | 'complete', pending = 0) =>
      readiness({
        linkedin: { status: 'active', stage, syncedAt: stage === 'done' ? '2026-11-11T00:00:00Z' : null },
        google: { status: 'active', phase, done: 400, total: 1000 },
        pending,
        counts: { people: 812, messages: 3100, ties: 640 },
      });
    const start = at('relations', 'recent', 5);
    expect(start.state).toBe('syncing');
    expect(keys(start)).toEqual([
      'linkedin_people:working',
      'linkedin_messages:waiting',
      'email_recent:working',
      'email_older:waiting',
      'network:working',
    ]);
    expect(start.steps[0]!.detail).toBe('812 people so far');
    expect(start.headline).toBe('Reading your LinkedIn');

    // the people and the recent mail are in: usable, still finishing
    const mid = at('chats', 'deep', 2);
    expect(mid.state).toBe('usable');
    expect(mid.steps.find((s) => s.key === 'email_older')).toMatchObject({
      state: 'working',
      detail: '400 of 1,000',
      share: 0.4,
    });
    expect(mid.headline).toBe('Ready to use, still finishing');
    expect(mid.progress).toBeGreaterThan(start.progress);

    // every source done: what is still queued is upkeep (new mail, a refresh), never "still finishing" again, however
    // often the student logs in and a refresh starts
    const upkeep = at('done', 'complete', 3);
    expect(upkeep.state).toBe('ready');
    expect(upkeep.steps.at(-1)).toMatchObject({ key: 'network', state: 'done' });
    const done = at('done', 'complete', 0);
    expect(done.state).toBe('ready');
    expect(done.progress).toBe(1);
    expect(done.headline).toBe('Orbit is ready');
    expect(done.steps.at(-1)).toMatchObject({ key: 'network', state: 'done', detail: '640 ties' });
  });

  it('only what was connected has steps', () => {
    const emailOnly = readiness({ google: { status: 'active', phase: 'complete' }, pending: 0 });
    expect(keys(emailOnly)).toEqual(['email_recent:done', 'email_older:done', 'network:done']);
    expect(emailOnly.state).toBe('ready');
    const linkedinOnly = readiness({ linkedin: { status: 'active', stage: 'chats' }, pending: 1 });
    expect(keys(linkedinOnly)[0]).toBe('linkedin_people:done');
    expect(linkedinOnly.state).toBe('usable');
    // a link taken away or parked is not waited on
    expect(readiness({ linkedin: { status: 'revoked' }, pending: 0 }).state).toBe('nothing');
  });

  it('a source that needs the student says so, and the rest still counts', () => {
    const r = readiness({
      google: { status: 'needs_reauth', phase: 'recent' },
      linkedin: { status: 'active', stage: 'done', syncedAt: 'x' },
      pending: 0,
    });
    expect(r.state).toBe('problem');
    expect(r.headline).toBe('Google needs you to sign in again');
    expect(r.steps.find((s) => s.key === 'linkedin_people')!.state).toBe('done');
  });

  it('a total Gmail underestimated never reads "500 of 251", and the percentage stays between 1 and 99 until ready', () => {
    const r = readiness({ google: { status: 'active', phase: 'deep', done: 500, total: 251 }, pending: 0 });
    expect(r.steps.find((s) => s.key === 'email_older')!.detail).toBe('500 so far');
    expect(progressLabel(r)).toMatch(/^\d{1,2}%$/);
    expect(progressLabel(readiness({ google: { status: 'active', phase: 'recent' }, pending: 9 }))).not.toBe(
      '0%',
    );
  });

  it('an import that stopped says so, with a way to try again, instead of "still finishing" forever', () => {
    // the 2026-12-08 case: the recent mail in, the older mail stopped part way
    const older = readiness({
      google: { status: 'active', phase: 'deep', done: 4750, total: 251, stopped: true },
      pending: 0,
      counts: { people: 900, messages: 4800 },
    });
    expect(older.state).toBe('problem');
    expect(older.headline).toBe('Reading your older email stopped');
    expect(older.steps.find((s) => s.key === 'email_recent')!.state).toBe('done');
    expect(older.steps.find((s) => s.key === 'email_older')).toMatchObject({
      state: 'problem',
      retry: 'gmail',
      share: undefined,
    });
    // stopped in the recent pass
    const recent = readiness({ google: { status: 'active', phase: 'recent', stopped: true }, pending: 0 });
    expect(recent.steps.find((s) => s.key === 'email_recent')).toMatchObject({
      state: 'problem',
      retry: 'gmail',
    });
    expect(recent.steps.find((s) => s.key === 'email_older')!.state).toBe('waiting');
    // a finished import is never "stopped", and signing in again comes first
    expect(
      readiness({ google: { status: 'active', phase: 'complete', stopped: true }, pending: 0 }).state,
    ).toBe('ready');
    const reauth = readiness({
      google: { status: 'needs_reauth', phase: 'deep', stopped: true },
      pending: 0,
    });
    expect(reauth.headline).toBe('Google needs you to sign in again');
    expect(reauth.steps.some((s) => s.retry)).toBe(false);
  });

  it('never an em dash or an exclamation mark in what it says', () => {
    const all = [
      readiness({ pending: 0 }),
      readiness({
        linkedin: { status: 'error' },
        google: { status: 'active', phase: 'deep', done: 3, total: 9 },
        pending: 4,
      }),
      readiness({ google: { status: 'active', phase: 'complete' }, pending: 0, counts: { ties: 5 } }),
      readiness({ google: { status: 'active', phase: 'deep', stopped: true }, pending: 0 }),
    ];
    for (const r of all) expect(JSON.stringify(r)).not.toMatch(/[—–!]/);
  });
});
