import { describe, expect, it } from 'vitest';
import { ELO_BASE, ELO_FLOOR, ELO_RULES, eloItemLabel, eloLevelOf, personalElo } from './elo';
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

describe('personal ELO', () => {
  it('starts at 1000 with nothing done, and an empty account never loses points', () => {
    const e = elo(base());
    expect(e.elo).toBe(ELO_BASE);
    expect(e.yesterday.delta).toBe(0);
    expect(e.level.name).toBe('Planet');
  });

  it('a day of effort earns points for each kind, and says what earned them', () => {
    const e = elo(
      base({
        outbound: [sent('a', 1), sent('b', 1), sent('c', 5), sent('c', 1, 'bump')],
        connectRequests: [at(1), at(1, 1)],
        warmupSteps: [at(1)],
      }),
    );
    const y = e.yesterday;
    const pts = (k: string) => y.items.find((i) => i.kind === k)?.points;
    expect(pts('first_message')).toBe(2 * ELO_RULES.first_message.points);
    expect(pts('follow_up')).toBe(ELO_RULES.follow_up.points);
    expect(pts('connect')).toBe(2 * ELO_RULES.connect.points);
    expect(pts('warm_up')).toBe(ELO_RULES.warm_up.points);
    expect(y.delta).toBeGreaterThan(0);
    expect(y.items.map(eloItemLabel)).toContain('2 first messages');
    expect(y.items.map(eloItemLabel)).toContain('1 follow-up');
  });

  it('outcomes are worth more than effort: a reply, a chat booked and had, an intro made', () => {
    const e = elo(
      base({
        outbound: [sent('a', 6)],
        touchpoints: [touch('a', 'email_in', 1)],
        chats: [{ id: 'k', personId: 'a', completedAt: at(1, 2) }],
        stageEvents: [{ chatId: 'k', toStage: 'scheduled', status: 'applied', createdAt: at(1) }],
        introRequests: [{ status: 'intro_made', askedAt: at(9), outcomeAt: at(1) }],
      }),
    );
    const kinds = e.yesterday.items.map((i) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(['reply_earned', 'chat_booked', 'chat_done', 'intro_made']));
    expect(e.yesterday.items[0]!.kind).toBe('chat_done');
  });

  it('volume is capped: fifty first messages in a day count as five', () => {
    const many = Array.from({ length: 50 }, (_, i) => sent(`p${i}`, 1));
    const people = many.map((m) => ({ id: m.personId, name: m.personId, isHuman: true }));
    const e = elo(base({ people, outbound: many }));
    const first = e.yesterday.items.find((i) => i.kind === 'first_message')!;
    expect(first.count).toBe(50);
    expect(first.points).toBe(ELO_RULES.first_message.cap * ELO_RULES.first_message.points);
  });

  it('days in a row add a streak bonus; going quiet takes a little off, never below the floor', () => {
    const streak = elo(base({ outbound: [sent('a', 3), sent('b', 2), sent('c', 1)] }));
    expect(streak.yesterday.items.find((i) => i.kind === 'streak')?.points).toBe(2);
    expect(streak.streak).toBe(3);
    const quiet = elo(base({ outbound: [sent('a', 10)] }));
    expect(quiet.yesterday.delta).toBeLessThan(0);
    expect(quiet.yesterday.items.map(eloItemLabel)).toContain('Quiet day');
    // today is not over: it never costs anything
    expect(quiet.today.delta).toBe(0);
    const long = elo(base({ outbound: [sent('a', 119)] }));
    expect(long.elo).toBeGreaterThanOrEqual(ELO_FLOOR);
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
    expect(eloLevelOf(990).name).toBe('Moon');
    expect(eloLevelOf(1000).next).toEqual({ name: 'Star', at: 1060 });
    expect(eloLevelOf(1500).name).toBe('Black hole');
    expect(eloLevelOf(1600).next).toBeUndefined();
  });
});
