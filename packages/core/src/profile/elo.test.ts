import { describe, expect, it } from 'vitest';
import {
  ELO_BASE,
  ELO_LEVELS,
  ELO_RULES,
  ELO_WINDOW_DAYS,
  eloGain,
  eloItemLabel,
  eloLevelOf,
  personalElo,
  TIER,
} from './elo';
import { type ProfileInput, type ProfileOutbound, type ProfileTouch, profileStats } from './stats';

const NOW = new Date('2026-12-16T15:00:00');
const DAY = 86_400_000;
const at = (daysAgo: number, hours = 0) =>
  new Date(NOW.getTime() - daysAgo * DAY + hours * 3_600_000).toISOString();

function base(over: Partial<ProfileInput> = {}): ProfileInput {
  return {
    now: NOW,
    user: { createdAt: at(200) },
    people: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id, name: id, isHuman: true })),
    chats: [],
    events: [],
    outbound: [],
    touchpoints: [],
    stageEvents: [],
    introRequests: [],
    friendAsksForwarded: 0,
    targetCompanies: [],
    weeklyTarget: 4,
    linkedinConnected: true,
    gmailConnected: true,
    goalsWritten: true,
    resumeOnFile: true,
    ...over,
  };
}
const sent = (
  personId: string,
  daysAgo: number,
  kind: ProfileOutbound['kind'] = 'first_touch',
  hours = 0,
) => ({
  personId,
  kind,
  status: 'sent',
  sentAt: at(daysAgo, hours),
});
const touch = (personId: string, kind: ProfileTouch['kind'], daysAgo: number, hours = 0): ProfileTouch => ({
  personId,
  kind,
  occurredAt: at(daysAgo, hours),
});
const elo = (i: ProfileInput) => personalElo(i, profileStats(i));

const floorOf = (name: string) => ELO_LEVELS.find((l) => l.name === name)!.floor;
const pts = (d: { items: { kind: string; points: number }[] }, kind: string) =>
  d.items.find((i) => i.kind === kind)?.points;

/** `n` different people, each written to and heard back from on `perDay` a day, ending yesterday. */
function wins(n: number, perDay: number, title?: string): Partial<ProfileInput> {
  const people = Array.from({ length: n }, (_, i) => ({ id: `w${i}`, name: `w${i}`, isHuman: true, title }));
  const day = (i: number) => 1 + Math.floor((n - 1 - i) / perDay);
  return {
    people,
    outbound: people.map((p, i) => sent(p.id, day(i) + 1)),
    touchpoints: people.map((p, i) => touch(p.id, 'linkedin_in', day(i))),
  };
}

describe('personal ELO', () => {
  it('starts as a Moon with nothing done, and an empty account never moves', () => {
    const e = elo(base());
    expect(e.elo).toBe(ELO_BASE);
    expect(e.yesterday.delta).toBe(0);
    expect(e.level.name).toBe('Moon');
    expect(e.days).toHaveLength(ELO_WINDOW_DAYS);
  });

  it('a day of effort earns points for each kind, and says what earned them', () => {
    const y = elo(
      base({
        outbound: [sent('a', 1), sent('b', 1), sent('c', 5), sent('c', 1, 'bump')],
        connectRequests: [at(1), at(1, 1)],
        warmupSteps: [at(1)],
      }),
    ).yesterday;
    for (const k of ['first_message', 'follow_up', 'connect', 'warm_up'])
      expect(pts(y, k)).toBeGreaterThan(0);
    expect(pts(y, 'first_message')).toBeGreaterThan(pts(y, 'follow_up')!);
    expect(y.items.map(eloItemLabel)).toEqual(expect.arrayContaining(['2 first messages', '1 follow-up']));
  });

  it("the pieces of every day add up to the day's change, in whole points", () => {
    const e = elo(base({ ...wins(60, 2), connectRequests: Array.from({ length: 80 }, (_, i) => at(1 + i)) }));
    expect(e.elo).toBeGreaterThan(floorOf('Planet'));
    e.days.forEach((d, i) => {
      expect(d.items.reduce((a, x) => a + x.points, 0)).toBe(d.delta);
      expect(Number.isInteger(d.elo)).toBe(true);
      if (i) expect(d.elo - e.days[i - 1]!.elo).toBe(d.delta);
    });
  });

  it('what comes of it is worth more than the effort', () => {
    const y = elo(
      base({
        outbound: [sent('a', 6)],
        touchpoints: [touch('a', 'email_in', 1)],
        chats: [{ id: 'k', personId: 'a', completedAt: at(1, 2) }],
        stageEvents: [{ chatId: 'k', toStage: 'scheduled', status: 'applied', createdAt: at(1) }],
        introRequests: [{ status: 'intro_made', askedAt: at(9), outcomeAt: at(1) }],
      }),
    ).yesterday;
    expect(y.items.map((i) => i.kind)).toEqual(
      expect.arrayContaining(['reply_earned', 'chat_booked', 'chat_done', 'intro_made']),
    );
    expect(y.items[0]!.kind).toBe('chat_done');
  });

  it('the same win is worth less the higher the score, and a hard one holds its worth longer', () => {
    const { points } = ELO_RULES.reply_earned;
    for (const d of [TIER.known, TIER.connected, TIER.stranger])
      for (let r = ELO_BASE; r < 2200; r += 100)
        expect(eloGain(points, d, r + 100)).toBeLessThan(eloGain(points, d, r));
    expect(eloGain(points, TIER.known, 1850)).toBeLessThan(0.5);
    expect(eloGain(points, TIER.stranger + 200, 1850)).toBeGreaterThan(3);
  });

  it('a reply is as hard as the person was before it: known, connected, a stranger, someone senior', () => {
    // a few weeks of wins first: at the very start everything is worth nearly all of itself
    const before = wins(24, 1);
    const reply = (who: { connectedOn?: string; title?: string }, talked = false) => {
      const e = elo(
        base({
          people: [...before.people!, { id: 'x', name: 'x', isHuman: true, ...who }],
          outbound: [...before.outbound!.filter((o) => o.sentAt! < at(3)), sent('x', 2)],
          touchpoints: [
            ...before.touchpoints!.filter((t) => t.occurredAt < at(3)),
            touch('x', 'linkedin_in', 1),
            ...(talked ? [touch('x', 'linkedin_in', 60)] : []),
          ],
        }),
      );
      return pts(e.yesterday, 'reply_earned') ?? 0;
    };
    const stranger = reply({});
    const senior = reply({ title: 'Managing Director' });
    const connected = reply({ connectedOn: at(40) });
    // accepted the day it was sent: still a stranger's request
    expect(reply({ connectedOn: at(2) })).toBe(stranger);
    expect(senior).toBeGreaterThan(stranger);
    expect(stranger).toBeGreaterThan(connected);
    expect(connected).toBeGreaterThan(reply({}, true));
  });

  it('effort alone never reaches Galaxy: the daily limit of everything for a year, with no answer', () => {
    const people: ProfileInput['people'] = [];
    const outbound: ProfileOutbound[] = [];
    const extra: string[] = [];
    for (let d = 364; d >= 1; d--)
      for (let i = 0; i < 6; i++) {
        const id = `m${d}_${i}`;
        people.push({ id, name: id, isHuman: true });
        outbound.push(sent(id, d));
        if (d > 5) outbound.push(sent(id, d - 5, 'bump'));
        extra.push(at(d));
      }
    const e = elo(
      base({ user: { createdAt: at(400) }, people, outbound, connectRequests: extra, warmupSteps: extra }),
    );
    expect(e.level.name).toBe('Solar system');
    expect(e.best).toBeLessThan(floorOf('Galaxy'));
    // and past there it earns next to nothing
    expect(e.days.at(-2)!.delta).toBeLessThanOrEqual(1);
  });

  it('chatting with one friend all day is one reply a month, not one a message', () => {
    const outbound: ProfileOutbound[] = [];
    const touchpoints: ProfileTouch[] = [];
    for (let d = 100; d >= 1; d--)
      for (let i = 0; i < 5; i++) {
        outbound.push(sent('a', d, 'reply', i * 0.2));
        touchpoints.push(touch('a', 'linkedin_in', d, i * 0.2 + 0.1));
      }
    const e = elo(base({ outbound, touchpoints }));
    const all = e.days.flatMap((d) => d.items);
    expect(all.filter((i) => i.kind === 'reply_earned')).toHaveLength(4);
    expect(all.filter((i) => i.kind === 'answered').every((i) => i.count === 1)).toBe(true);
    expect(e.elo).toBeLessThan(floorOf('Solar system'));
  });

  it('volume is capped by the day and by the week', () => {
    const send = (n: number, daysAgo: number, tag: string) =>
      Array.from({ length: n }, (_, i) => sent(`${tag}${i}`, daysAgo));
    const day = (outbound: ProfileOutbound[]) =>
      elo(
        base({
          people: outbound.map((o) => ({ id: o.personId, name: o.personId, isHuman: true })),
          outbound,
        }),
      );
    const five = day(send(5, 1, 'p')).yesterday;
    const fifty = day(send(50, 1, 'p')).yesterday;
    expect(fifty.items[0]).toMatchObject({ kind: 'first_message', count: 50 });
    expect(fifty.delta).toBe(five.delta);
    // Dec 16 is a Wednesday: Monday and Tuesday use the week up, so today's five add nothing
    const full = day([...send(5, 2, 'p'), ...send(5, 1, 'q'), ...send(5, 0, 'r')]);
    expect(pts(full.yesterday, 'first_message')).toBeGreaterThan(0);
    expect(pts(full.today, 'first_message')).toBe(0);
  });

  it('three days in one week earn a bonus once, and missing a day costs nothing', () => {
    const e = elo(base({ warmupSteps: [at(9), at(7), at(6), at(5)] }));
    const weeks = e.days.flatMap((d) => d.items).filter((i) => i.kind === 'week');
    expect(weeks).toHaveLength(1);
    expect(eloItemLabel({ kind: 'week', count: 3, points: 1 })).toBe('3 days this week');
    expect(e.days.every((d) => d.delta >= 0)).toBe(true);
  });

  it('nobody loses points for not being answered', () => {
    const e = elo(
      base({ outbound: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((p, i) => sent(p, 60 - i)) }),
    );
    expect(e.days.every((d) => d.delta >= 0)).toBe(true);
  });

  it('going quiet is free for three weeks and below Solar system, then costs a little', () => {
    const quietAfter = (n: number, days: number) => {
      const w = wins(n, 2);
      const back = (iso: string) => new Date(Date.parse(iso) - days * DAY).toISOString();
      return elo(
        base({
          user: { createdAt: at(300) },
          people: w.people,
          outbound: w.outbound!.map((o) => ({ ...o, sentAt: back(o.sentAt!) })),
          touchpoints: w.touchpoints!.map((t) => ({ ...t, occurredAt: back(t.occurredAt) })),
        }),
      );
    };
    // a Star that stops for three months stays where it is
    const star = quietAfter(16, 90);
    expect(star.level.name).toBe('Star');
    expect(star.elo).toBe(star.best);
    const solar = quietAfter(60, 21);
    expect(solar.level.name).toBe('Solar system');
    expect(solar.elo).toBe(solar.best);
    const later = quietAfter(60, 31);
    // 31 days quiet by last night: ten more than are free, two points each
    expect(later.best - later.elo).toBe(20);
    expect(later.yesterday.items.map(eloItemLabel)).toEqual(['Quiet day']);
    // today is not over: it never costs anything
    expect(later.today.delta).toBe(0);
  });

  it('from Galaxy up, activity without a reply, a chat or an intro is quiet too', () => {
    const w = wins(300, 3, 'Partner');
    const back = (iso: string) => new Date(Date.parse(iso) - 40 * DAY).toISOString();
    const e = elo(
      base({
        user: { createdAt: at(300) },
        people: w.people,
        outbound: w.outbound!.map((o) => ({ ...o, sentAt: back(o.sentAt!) })),
        touchpoints: w.touchpoints!.map((t) => ({ ...t, occurredAt: back(t.occurredAt) })),
        warmupSteps: Array.from({ length: 40 }, (_, i) => at(i + 1)),
      }),
    );
    expect(['Galaxy', 'Black hole']).toContain(e.level.name);
    expect(e.yesterday.active).toBe(true);
    expect(e.yesterday.delta).toBeLessThan(0);
    expect(e.yesterday.items.map(eloItemLabel)).toContain('No replies lately');
  });

  it('the first two weeks on Orbit count double', () => {
    const day = (createdAt: string) =>
      elo(base({ user: { createdAt }, outbound: [sent('a', 1), sent('b', 1)] })).yesterday.delta;
    // to a point: the score is whole
    expect(Math.abs(day(at(3)) - 2 * day(at(200)))).toBeLessThanOrEqual(1);
  });

  it('what came before joining places someone at Star at most, a few wins from Solar system', () => {
    const e = elo(base({ ...wins(200, 3), user: { createdAt: at(1) } }));
    const before = e.days.at(-3)!.elo;
    expect(before).toBeLessThan(floorOf('Solar system'));
    expect(before).toBeGreaterThan(floorOf('Solar system') - 60);
    // from the day they join it moves freely again
    expect(e.yesterday.delta).toBeGreaterThan(10);
  });

  it("yesterday's score is the same when it is read a day later", () => {
    const i = base(wins(90, 1));
    const now = elo(i);
    const next = elo({ ...i, now: new Date(NOW.getTime() + DAY) });
    expect(next.days.slice(0, -1)).toEqual(now.days.slice(1));
  });

  it('a reply the student got is not a day they did something', () => {
    const e = elo(base({ outbound: [sent('a', 9)], touchpoints: [touch('a', 'email_in', 1)] }));
    expect(e.yesterday.active).toBe(false);
    expect(e.yesterday.items.some((i) => i.kind === 'reply_earned')).toBe(true);
  });

  it('answering someone counts as a reply sent, not a follow-up', () => {
    const e = elo(
      base({ outbound: [sent('a', 5), sent('a', 1, 'reply')], touchpoints: [touch('a', 'email_in', 2)] }),
    );
    expect(e.yesterday.items.map((i) => i.kind)).toContain('answered');
    expect(e.yesterday.items.map((i) => i.kind)).not.toContain('follow_up');
  });

  it('levels climb with the score', () => {
    expect(eloLevelOf(990)).toMatchObject({ name: 'Moon', next: { name: 'Planet', at: 1000 } });
    expect(eloLevelOf(1000).next).toEqual({ name: 'Star', at: 1200 });
    expect(eloLevelOf(1699).name).toBe('Solar system');
    expect(eloLevelOf(2000).name).toBe('Black hole');
    expect(eloLevelOf(2300).next).toBeUndefined();
  });
});
