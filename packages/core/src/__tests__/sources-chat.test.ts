import { describe, expect, it } from 'vitest';
import { hopEvidence, type RoutePerson, rankWarmPaths, type WarmPathInput } from '../graph/route';
import {
  combineTies,
  isRetiredTieKind,
  MUTUAL_TIE_KINDS,
  ROUTABLE_TIE_KINDS,
  SOCIAL_TIE_KINDS,
  SUPPORT_ONLY_TIE_KINDS,
  TIE_KINDS,
  type Tie,
} from '../graph/ties';
import { TOUCHPOINT_WEIGHTS } from '../scoring/strength';
import { TIE_FEATURES, tieStrength } from '../scoring/tieScore';
import {
  excludedBy,
  KNOWN_SOURCES,
  keepProvider,
  keepTie,
  keepTouch,
  OPTIONAL_SOURCES,
  parseExtraSources,
  sourceOfIdentity,
  sourceOfProvider,
  sourceOfTie,
  sourceOfTouch,
  sourcesInUse,
} from '../sources';
import type { Person, Touchpoint } from '../types';

/**
 * Orbit reads LinkedIn, Gmail and Google Calendar only. Instagram, X and texts (plan 43) are not offered, and rows an
 * earlier build may have stored from them never count toward closeness or paths.
 */

const NOW = new Date('2026-11-12T12:00:00Z');
const daysAgo = (d: number, h = 12) =>
  new Date(NOW.getTime() - d * 86_400_000 + (h - 12) * 3_600_000).toISOString();

describe('no optional source is offered', () => {
  it('offers nothing, whatever the owner lists', () => {
    expect(OPTIONAL_SOURCES).toEqual([]);
    expect(parseExtraSources(undefined)).toEqual([]);
    expect(parseExtraSources('')).toEqual([]);
    expect(parseExtraSources('instagram, texts,bogus,instagram')).toEqual([]);
    expect(parseExtraSources('X IMESSAGE')).toEqual([]);
  });

  it('counts a source only when it is offered and on, so nothing counts with nothing offered', () => {
    expect(sourcesInUse(OPTIONAL_SOURCES, { instagram: 'on', x: 'on', imessage: 'on' }).size).toBe(0);
    expect(sourcesInUse([], { instagram: 'on' }).size).toBe(0);
  });

  it('still recognises rows an earlier build stored, so they are left out', () => {
    expect(KNOWN_SOURCES).toEqual(['instagram', 'x', 'imessage']);
    expect(sourceOfTouch('instagram_in')).toBe('instagram');
    expect(sourceOfTouch('x_out')).toBe('x');
    expect(sourceOfTouch('text_in')).toBe('imessage');
    expect(sourceOfTouch('email_in')).toBeUndefined();
    expect(sourceOfTie('instagram_follow')).toBe('instagram');
    expect(sourceOfTie('linkedin_mutual')).toBeUndefined();
    expect(sourceOfProvider('x')).toBe('x');
    expect(sourceOfProvider('gmail')).toBeUndefined();
    expect(sourceOfIdentity('instagram_id')).toBe('instagram');
    expect(sourceOfIdentity('email')).toBeUndefined();
  });

  it('keeps email, calendar and LinkedIn rows, and drops every Instagram, X and texts row', () => {
    const none = sourcesInUse(OPTIONAL_SOURCES, {});
    expect(keepTouch('email_in', none)).toBe(true);
    expect(keepTouch('meeting', none)).toBe(true);
    expect(keepTouch('linkedin_in', none)).toBe(true);
    for (const k of ['text_in', 'text_out', 'instagram_in', 'instagram_out', 'x_in', 'x_out'] as const)
      expect(keepTouch(k, none), k).toBe(false);
    expect(keepTie('x_mutual', none)).toBe(false);
    expect(keepTie('student_says_close', none)).toBe(true);
    expect(keepProvider('linkedin', none)).toBe(true);
    expect(keepProvider('instagram', none)).toBe(false);
  });

  it('tells SQL readers to leave out every optional kind and the retired tie kinds', () => {
    const out = excludedBy(new Set());
    expect(out.providers.sort()).toEqual(['instagram', 'x']);
    expect(out.touchKinds.sort()).toEqual([
      'instagram_in',
      'instagram_out',
      'text_in',
      'text_out',
      'x_in',
      'x_out',
    ]);
    expect(out.identityKinds.sort()).toEqual(['instagram_id', 'x_id']);
    expect(new Set(out.tieKinds)).toEqual(new Set(['same_city', ...SOCIAL_TIE_KINDS]));
  });
});

describe('closeness is made from email, calendar and LinkedIn only', () => {
  const person = { id: 'p', firstName: 'Maya', emails: [] } as unknown as Person;
  const tp = (kind: Touchpoint['kind'], at: string, extra: Partial<Touchpoint> = {}): Touchpoint => ({
    id: `${kind}${at}`,
    userId: 'u',
    personId: 'p',
    kind,
    occurredAt: at,
    refTable: 'chat',
    refId: `${kind}${at}`,
    weight: 0.6,
    ...extra,
  });

  it('has no feature or weight for following each other', () => {
    expect(TIE_FEATURES as readonly string[]).not.toContain('instagram_follow');
    expect(TIE_FEATURES as readonly string[]).not.toContain('x_follow');
    for (const k of ['text_in', 'text_out', 'instagram_in', 'instagram_out', 'x_in', 'x_out'] as const)
      expect(TOUCHPOINT_WEIGHTS[k], k).toBe(0);
  });

  it('gives no tie for days of texts, Instagram or X messages, however many', () => {
    const touchpoints = [
      tp('text_out', daysAgo(6)),
      tp('text_in', daysAgo(6, 14)),
      tp('instagram_out', daysAgo(5)),
      tp('instagram_in', daysAgo(5, 14)),
      tp('x_out', daysAgo(2)),
      tp('x_in', daysAgo(2, 14)),
    ];
    const s = tieStrength({ person, touchpoints }, NOW);
    expect(s.strength).toBe(0);
    expect(s.tie.facts.inCount).toBe(0);
    expect(s.tie.facts.outCount).toBe(0);
    expect(s.breakdown.counts).toEqual({});
  });

  it('scores an email conversation the same with or without chat days beside it', () => {
    const mail = [tp('email_out', daysAgo(10), { weight: 0.6 }), tp('email_in', daysAgo(9), { weight: 0.7 })];
    const plain = tieStrength({ person, touchpoints: mail }, NOW);
    const withChat = tieStrength(
      { person, touchpoints: [...mail, tp('text_in', daysAgo(3)), tp('instagram_in', daysAgo(2))] },
      NOW,
    );
    expect(withChat.strength).toBe(plain.strength);
    expect(withChat.tie.score).toBe(plain.tie.score);
  });
});

describe('following each other on Instagram or X never makes a path', () => {
  const tie = (a: string, b: string, kind: Tie['kind'], weight: number, evidence = {}): Tie => {
    const [x, y] = a < b ? [a, b] : [b, a];
    return { id: `${x}|${y}|${kind}`, userId: 'u', aId: x, bId: y, kind, weight, confidence: 0.9, evidence };
  };
  const rp = (id: string, score: number): RoutePerson => ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    score,
  });
  const input = (people: RoutePerson[], ties: Tie[], extra: Partial<WarmPathInput> = {}): WarmPathInput => ({
    targetId: 't',
    people: new Map(people.map((p) => [p.id, p])),
    pairs: combineTies(ties, NOW),
    now: NOW,
    ...extra,
  });

  it('retires the follow kinds: not listed, routable, support or a mutual', () => {
    for (const k of SOCIAL_TIE_KINDS) {
      expect(isRetiredTieKind(k), k).toBe(true);
      expect(TIE_KINDS, k).not.toContain(k);
      expect(ROUTABLE_TIE_KINDS.has(k), k).toBe(false);
      expect(SUPPORT_ONLY_TIE_KINDS.has(k), k).toBe(false);
      expect(MUTUAL_TIE_KINDS.has(k), k).toBe(false);
    }
  });

  it('drops a stored follow tie when pairs are built', () => {
    const pairs = combineTies(
      [tie('maya', 't', 'instagram_mutual', 0.3), tie('maya', 't', 'x_follow', 0.1, { followerId: 't' })],
      NOW,
    );
    expect(pairs.size).toBe(0);
  });

  it('routes no one through a follow, and a LinkedIn bridge is just as strong with one beside it', () => {
    const only = rankWarmPaths(
      input([rp('maya', 30), rp('t', 0)], [tie('maya', 't', 'instagram_mutual', 0.3)]),
    );
    expect(only.paths).toEqual([]);
    const li = rankWarmPaths(input([rp('maya', 30), rp('t', 0)], [tie('maya', 't', 'linkedin_mutual', 0.3)]));
    const both = rankWarmPaths(
      input(
        [rp('maya', 30), rp('t', 0)],
        [tie('maya', 't', 'linkedin_mutual', 0.3), tie('maya', 't', 'x_mutual', 0.3)],
      ),
    );
    expect(both.paths[0]!.p).toBe(li.paths[0]!.p);
  });

  it('never names Instagram or X in a hop', () => {
    const t = (kind: Tie['kind'], ev = {}) => tie('maya', 'priya', kind, 0.3, ev);
    for (const k of SOCIAL_TIE_KINDS) {
      const words = hopEvidence('maya', t(k, { followerId: 'maya' }), 'Priya');
      expect(words).not.toMatch(/Instagram|\bX\b/);
    }
  });
});
