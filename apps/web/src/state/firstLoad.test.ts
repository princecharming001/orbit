import { type ReadinessInput, readiness } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  beginFirstLoad,
  type FirstLoadMark,
  firstLoadDue,
  firstLoadTells,
  keepMark,
  mayGoIn,
  minutesLeft,
  nextMark,
  orbiLine,
  readMark,
  setCovering,
  waitingOn,
} from './firstLoad';

const MIN = 60_000;
const T0 = Date.parse('2026-12-31T20:00:00Z');
type Stage = 'relations' | 'chats' | 'done';
const at = (
  stage: Stage | undefined,
  phase?: string,
  more: Partial<ReadinessInput['google'] & object> = {},
) =>
  readiness({
    linkedin: stage && { status: 'active', stage, syncedAt: stage === 'done' ? 'x' : null },
    google: phase ? { status: 'active', phase, ...more } : undefined,
    pending: 1,
  });

/** Plays an import: [minute, stage, mail phase, people], asked every 15 seconds; the minutes said at each minute. */
function play(until: number, how: (min: number) => [Stage, string, number]): number[] {
  let m: FirstLoadMark = { at: T0 };
  const said: number[] = [];
  for (let s = 0; s <= until * 60; s += 15) {
    const [stage, phase, people] = how(s / 60);
    m = nextMark(m, at(stage, phase), people, T0 + s * 1000);
    if (s % 60 === 0) said.push(minutesLeft(m, T0 + s * 1000));
  }
  return said;
}

describe('the minutes left', () => {
  it('runs down over the real first import it was measured on (1,020 people, 8 minutes)', () => {
    const said = play(7.75, (t) => [
      t < 4.25 ? 'relations' : 'chats',
      t < 0.5 ? 'recent' : 'complete',
      t < 2.2 ? 0 : Math.min(1020, Math.round((t - 2.2) * 500)),
    ]);
    expect(said[0]).toBe(8);
    // never more than two minutes off the truth, and never up by more than one
    for (const [t, min] of said.entries()) expect(Math.abs(min - (7.8 - t))).toBeLessThanOrEqual(2);
    for (let i = 1; i < said.length; i++) expect(said[i]! - said[i - 1]!).toBeLessThanOrEqual(1);
  });

  it('a larger network is told it takes longer', () => {
    const said = play(6, (t) => ['relations', 'complete', Math.round(t * 600)]);
    expect(said.at(-1)).toBeGreaterThan(12);
  });

  it('an import that runs over does not sit at one minute for good', () => {
    const said = play(40, (t) => [t < 2 ? 'relations' : 'chats', 'complete', 1000]);
    expect(said.at(-1)).toBeGreaterThan(5);
  });

  it('Gmail alone goes by its own pace once it has one', () => {
    let m: FirstLoadMark = { at: T0 };
    m = nextMark(m, at(undefined, 'deep', { done: 0, total: 1000 }), 0, T0);
    m = nextMark(m, at(undefined, 'deep', { done: 200, total: 1000 }), 0, T0 + 2 * MIN);
    expect(minutesLeft(m, T0 + 2 * MIN)).toBe(8);
  });

  it('is never none', () => {
    expect(minutesLeft({ at: T0, left: { min: 1, at: T0 } }, T0 + 30 * MIN)).toBe(1);
    expect(minutesLeft({ at: T0 })).toBe(1);
  });
});

describe('a way in', () => {
  const m = { at: T0, left: { min: 6, at: T0 } };
  it('not in an ordinary wait', () => expect(mayGoIn(m, at('relations'), 400, T0 + 4 * MIN)).toBe(false));
  it('when it is said to be long, or has been', () => {
    expect(mayGoIn({ at: T0, left: { min: 24, at: T0 } }, at('relations'), 5000, T0)).toBe(true);
    expect(mayGoIn(m, at('chats'), 900, T0 + 16 * MIN)).toBe(true);
  });
  it('when nobody has come', () => expect(mayGoIn(m, at('relations'), 0, T0 + 6 * MIN)).toBe(true));
  it('when something needs them', () => {
    const r = readiness({ linkedin: { status: 'needs_reauth' }, pending: 0 });
    expect(mayGoIn(m, r, 400, T0)).toBe(true);
  });
});

describe('a LinkedIn sign-in never finished', () => {
  it('is not waited for', () => {
    expect(waitingOn(at('relations'), true).state).toBe('nothing');
    expect(waitingOn(at('relations', 'complete'), true).state).toBe('ready');
    expect(waitingOn(at('relations', 'deep'), true).state).toBe('usable');
    expect(waitingOn(at('relations', 'deep'), false).steps.some((s) => s.key === 'linkedin_people')).toBe(
      true,
    );
  });
});

describe('who it is for', () => {
  beforeEach(() => localStorage.clear());
  const user = (minAgo: number) => ({
    id: 'u',
    onboardingCompletedAt: new Date(T0 - minAgo * MIN).toISOString(),
  });
  it('a student who just finished setup, until it is over', () => {
    expect(firstLoadDue({ id: 'u', onboardingCompletedAt: null }, T0)).toBe(false);
    beginFirstLoad('u', T0);
    expect(firstLoadDue(user(0), T0)).toBe(true);
    // the cover stepped aside (no answer from the server): the note still says it is ready
    expect(firstLoadTells('u')).toBe(false);
    setCovering(true);
    expect(firstLoadTells('u')).toBe(true);
    setCovering(false);
    keepMark('u', { ...readMark('u')!, done: 'ready' });
    expect(firstLoadDue(user(0), T0)).toBe(false);
    expect(firstLoadTells('u')).toBe(true);
    keepMark('u', { ...readMark('u')!, done: 'left' });
    expect(firstLoadTells('u')).toBe(false);
  });
  it('never someone who has been here a while', () => {
    expect(firstLoadDue(user(3 * 24 * 60), T0)).toBe(false);
    expect(firstLoadTells('u')).toBe(false);
  });
  it('another device on the same day', () => expect(firstLoadDue(user(5), T0)).toBe(true));
});

describe("Orbi's line", () => {
  const n = (phone: string | null, smsAvailable = true, emailAvailable = true) => ({
    contact: { email: 'a@b.c', phone, emailOn: true, smsOn: !!phone },
    emailAvailable,
    smsAvailable,
  });
  it('says only the ways that work', () => {
    expect(orbiLine(n(null))).toBe(
      "I'm syncing all your contacts, so it'll take a bit. You'll get an email when we're done.",
    );
    expect(orbiLine(n('+14155550123'))).toBe(
      "I'm syncing all your contacts, so it'll take a bit. You'll get an email and a text when we're done.",
    );
    expect(orbiLine(n('+14155550123', false))).toBe(
      "I'm syncing all your contacts, so it'll take a bit. You'll get an email when we're done.",
    );
    expect(orbiLine(n(null, true, false))).toBe(
      "I'm syncing all your contacts, so it'll take a bit. I'll open Orbit when we're done.",
    );
    expect(orbiLine(undefined)).toBe(
      "I'm syncing all your contacts, so it'll take a bit. I'll open Orbit when we're done.",
    );
  });
});
