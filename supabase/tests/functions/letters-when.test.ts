import { describe, expect, it } from 'vitest';
import { clockIn } from '../../functions/orbit-notify/letters/clock.ts';
import {
  DAY,
  decide,
  type Item,
  ideaHour,
  type Kind,
  type Sent,
  type Student,
} from '../../functions/orbit-notify/letters/when.ts';

/** Which email goes to a student, and when: the rules alone (orbit-notify/letters/when.ts). */

const student = (o: Partial<Student> = {}): Student => ({ joined: 0, seen: [], sent: [], items: [], ...o });
const item = (kind: Kind, t: number, o: Partial<Item> = {}): Item => ({ id: `${kind}:${t}`, kind, t, ...o });
const sent = (kind: Kind, t: number, o: Partial<Sent> = {}): Sent => ({
  t,
  kind,
  lane: ['reply', 'waiting', 'help', 'bounty', 'tomorrow', 'thanks', 'broken', 'ready'].includes(kind)
    ? 'person'
    : 'idea',
  ids: [`${kind}:${t}`],
  who: [],
  ...o,
});
/** 5pm on the nth day */
const five = (day: number) => day * DAY + 17;

describe('one student, one hour', () => {
  it('writes a first note a few hours after they leave, at the hour they usually come', () => {
    const s = student({ seen: [10], items: [item('first', 11)] });
    expect(decide(s, 12)).toMatchObject({ send: null, why: 'app_open' });
    expect(decide(s, 16)).toMatchObject({ send: null, why: 'not_their_hour' });
    expect(decide(s, 17)).toMatchObject({ kind: 'first', lane: 'idea' });
    const early = student({ seen: [8, 32, 56, 80].map((h) => h + 0.5), items: [item('first', 80)] });
    expect(decide(early, 4 * DAY + 9)).toMatchObject({ kind: 'first' });
  });

  it('never at night, never twice in a day, never when paused or off', () => {
    const s = student({ items: [item('help', 0)] });
    expect(decide(s, 8.9)).toMatchObject({ why: 'night' });
    expect(decide(s, 21)).toMatchObject({ why: 'night' });
    expect(decide(s, 9)).toMatchObject({ kind: 'help' });
    expect(decide({ ...s, sent: [sent('bounty', 3)] }, 9)).toMatchObject({ why: 'mailed_today' });
    expect(decide({ ...s, quiet: 30 }, 9)).toMatchObject({ why: 'paused' });
    expect(decide({ ...s, off: 'all' }, 9)).toMatchObject({ why: 'off' });
  });

  it('only when a person is waiting: people yes, ideas no', () => {
    const s = student({ off: 'ideas', items: [item('first', 1)] });
    expect(decide(s, 17)).toMatchObject({ why: 'people_only' });
    expect(decide({ ...s, items: [...s.items, item('help', 1)] }, 17)).toMatchObject({ kind: 'help' });
  });

  it('several people waiting are one email, and what has a clock goes first', () => {
    const items = [item('reply', 0, { who: 'a' }), item('help', 1)];
    const a = decide(student({ items }), DAY + 9);
    expect(a).toMatchObject({ kind: 'waiting' });
    expect(a.send).toHaveLength(2);
    const timed = student({ items: [...items, item('tomorrow', DAY)] });
    expect(decide(timed, DAY + 18)).toMatchObject({ kind: 'tomorrow' });
    // before six the call tomorrow is not news yet
    expect(decide(timed, DAY + 12)).toMatchObject({ kind: 'waiting' });
  });

  it('a thank-you is for the same day: too late the day after next', () => {
    const s = student({ items: [item('thanks', 14)] });
    expect(decide(s, 15)).toMatchObject({ send: null });
    expect(decide(s, 16)).toMatchObject({ kind: 'thanks' });
    expect(decide(s, DAY + 21 - 0.5)).toMatchObject({ send: null });
  });

  it('two days between ideas, and nothing twice', () => {
    const s = student({
      seen: [five(1) + 1, five(2) + 1],
      sent: [sent('first', five(1))],
      items: [item('first', five(1)), item('follow', five(3) - 1)],
    });
    expect(decide(s, five(2))).toMatchObject({ why: 'too_soon' });
    const a = decide(s, five(3));
    expect(a).toMatchObject({ kind: 'follow' });
    expect(decide({ ...s, items: s.items.slice(0, 1) }, five(3))).toMatchObject({ why: 'nothing' });
  });

  it('asks how often after four nobody came back from, then says nothing until they return', () => {
    const four = [3, 6, 9, 12].map((d) => sent('level', five(d)));
    const s = student({ seen: [10], sent: four, items: [item('first', five(14))] });
    const a = decide(s, five(15));
    expect(a).toMatchObject({ kind: 'often' });
    const after = { ...s, sent: [...four, sent('often', five(15))] };
    expect(decide(after, five(20))).toMatchObject({ why: 'asked_how_often' });
    // they came back: ideas start again, and a question about it is not asked at once
    const back = { ...after, seen: [10, five(16)], items: [item('first', five(22))] };
    expect(ideaHour(back, five(23))).toBe(true);
    expect(decide(back, five(23))).toMatchObject({ kind: 'first' });
  });

  it('a person is not named twice before the student has been back', () => {
    const s = student({
      seen: [1],
      sent: [sent('reply', 2 * DAY + 10, { who: ['a'] })],
      items: [item('reply', 2 * DAY + 12, { id: 'x', who: 'a' })],
    });
    expect(decide(s, 5 * DAY + 10)).toMatchObject({ send: null });
    expect(decide({ ...s, seen: [1, 4 * DAY] }, 5 * DAY + 10)).toMatchObject({ kind: 'reply' });
  });
});

describe('hundreds of students, eight weeks each', () => {
  const rng = (seed: number) => {
    let s = Math.imul(seed, 2654435761) | 0;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const RATE: [Kind, number][] = [
    ['reply', 1.2],
    ['help', 0.3],
    ['bounty', 0.15],
    ['tomorrow', 0.5],
    ['thanks', 0.5],
    ['broken', 0.05],
    ['first', 0.6],
    ['follow', 0.8],
    ['joined', 0.2],
    ['level', 0.15],
    ['medal', 0.35],
    ['cold', 0.4],
    ['quiet', 0.5],
    ['recap', 1],
  ];
  it.each([
    ['opens it every day', 0.92, 0.3],
    ['a few times a week', 0.36, 0.25],
    ['never comes back', 0, 0],
  ])('%s: the limits hold', (_, open, back) => {
    for (let n = 1; n <= 40; n++) {
      const r = rng(n);
      const s = student({ seen: [1] });
      for (let d = 1; d < 56; d++) if (r() < open) s.seen.push(d * DAY + 10 + Math.floor(r() * 10));
      for (const [kind, rate] of RATE)
        for (let w = 0; w < 8; w++)
          if (r() < rate) s.items.push(item(kind, Math.floor((w + r()) * 7 * DAY), { id: `${kind}${w}` }));
      for (let h = 0; h < 56 * DAY; h++) {
        const a = decide(s, h);
        if (!a.send) continue;
        expect(h % DAY).toBeGreaterThanOrEqual(9);
        expect(h % DAY).toBeLessThan(21);
        expect(s.sent.some((m) => Math.floor(m.t / DAY) === Math.floor(h / DAY))).toBe(false);
        expect(s.seen.some((t) => t <= h && h - t < 4)).toBe(false);
        for (const i of a.send) expect(s.sent.some((m) => m.ids.includes(i.id))).toBe(false);
        if (a.lane === 'idea') {
          const ideas = s.sent.filter((m) => m.lane === 'idea');
          expect(h - Math.max(-1e9, ...ideas.map((m) => m.t))).toBeGreaterThanOrEqual(46);
          expect(ideas.filter((m) => m.t > h - 14 * DAY).length).toBeLessThan(7);
        }
        s.sent.push({ t: h, lane: a.lane, kind: a.kind, ids: a.send.map((i) => i.id), who: [] });
        if (r() < back) s.seen.push(h + 1 + Math.floor(r() * 5));
      }
      const ideas = s.sent.filter((m) => m.lane === 'idea').length;
      // someone who never comes back hears four ideas and the question, then nothing
      if (!open) expect(ideas).toBeLessThanOrEqual(5);
      else expect(ideas).toBeLessThanOrEqual(28);
    }
  });
});

describe('the student’s own clock', () => {
  it('reads their wall, on both sides of a clock change', () => {
    const ny = clockIn('America/New_York');
    expect(ny.day(Date.parse('2026-12-30T03:00:00Z'))).toBe('2026-12-29');
    expect(ny.hours(Date.parse('2026-12-28T05:00:00Z')) % 168).toBe(0);
    expect(ny.hours(Date.parse('2027-03-14T06:30:00Z')) % 24).toBe(1.5);
    expect(ny.hours(Date.parse('2027-03-14T07:30:00Z')) % 24).toBe(3.5);
    expect(clockIn('nowhere').day(0)).toBe('1969-12-31');
  });
});
