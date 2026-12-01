import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_REASONS,
  type ConnectorEvidence,
  connectorEvidence,
  contactStints,
  coworkerOverlap,
  flaggedAsPitcher,
  qualifyConnector,
  storedConnector,
  studentStints,
} from '../graph/connectors';
import { type RoutePerson, rankCompanyTargets, rankWarmPaths, type WarmPathInput } from '../graph/route';
import { combineTies, type Tie } from '../graph/ties';
import type { TieHistory, TieMessage } from '../scoring/tieScore';
import { tieStrength } from '../scoring/tieScore';
import type { Affiliation, Person, Touchpoint, TouchpointKind } from '../types';

const NOW = new Date('2026-12-01T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const msg = (
  direction: 'in' | 'out',
  d: number,
  channel: TieMessage['channel'] = 'linkedin',
  extra: Partial<TieMessage> = {},
): TieMessage => ({
  at: daysAgo(d),
  direction,
  channel,
  threadParticipants: 2,
  threadId: `${channel}:1`,
  automated: false,
  ...extra,
});

const history = (h: Partial<TieHistory> = {}): TieHistory => ({
  messages: [],
  meetings: [],
  intros: 0,
  shared: { sameSchool: false, overlappingEmployer: false, sameCity: false },
  linkedinConnected: true,
  noteWarmth: [],
  mutualScores: [],
  ...h,
});

const rule = (h: Partial<TieHistory>, extra: Parameters<typeof connectorEvidence>[1] = {}) =>
  qualifyConnector(connectorEvidence(history(h), { now: NOW, ...extra }), NOW);

describe('the warm-connector rule: who qualifies', () => {
  it('a LinkedIn DM conversation, both ways, is the strongest reason', () => {
    const c = rule({ messages: [msg('out', 40), msg('in', 39), msg('out', 39), msg('in', 12)] });
    expect(c?.reason).toBe('dm');
    expect(c!.strength).toBeGreaterThanOrEqual(0.8);
    expect(c!.evidenceAt).toBe(daysAgo(12));
  });

  it('a few days of texting each way, and an email exchange with a recruiter who answered', () => {
    expect(
      rule({ messages: [msg('in', 5, 'text'), msg('out', 5, 'text'), msg('in', 3, 'text')] })?.reason,
    ).toBe('text');
    const email = rule({
      messages: [
        msg('out', 60, 'email', { threadId: 't1' }),
        msg('in', 58, 'email', { threadId: 't1' }),
        msg('out', 58, 'email', { threadId: 't1' }),
      ],
    });
    expect(email?.reason).toBe('email');
    expect(email!.strength).toBeLessThan(
      rule({ messages: [msg('out', 9), msg('in', 8), msg('out', 8)] })!.strength,
    );
  });

  it('a coffee chat held one to one, and someone who introduced the student before', () => {
    expect(rule({ meetings: [{ at: daysAgo(30), attendees: 2 }] })?.reason).toBe('met');
    expect(rule({ intros: 1, introRole: 'they_introduced_you' })?.reason).toBe('introduced');
  });

  it('the student said they are close (4 or 5 of 5)', () => {
    expect(rule({ label: { closeness: 4, at: daysAgo(2) } })?.reason).toBe('marked_close');
    expect(rule({ label: { closeness: 5, at: daysAgo(2) } })!.strength).toBeGreaterThan(
      rule({ label: { closeness: 4, at: daysAgo(2) } })!.strength,
    );
  });

  it('frequent interaction on posts: two comments and a reaction on the student’s posts, or three of the student’s comments on theirs', () => {
    const theirs = rule({
      engagement: [
        { at: daysAgo(20), kind: 'comment_in' },
        { at: daysAgo(50), kind: 'comment_in' },
        { at: daysAgo(80), kind: 'reaction_in' },
      ],
    });
    expect(theirs?.reason).toBe('engagement');
    const mine = rule({
      engagement: [
        { at: daysAgo(20), kind: 'comment_out' },
        { at: daysAgo(50), kind: 'comment_out' },
        { at: daysAgo(80), kind: 'comment_out' },
      ],
    });
    expect(mine?.reason).toBe('engagement');
  });

  it('coworkers, with overlapping, adjacent or missing dates', () => {
    const overlap = coworkerOverlap(
      [{ org: 'Stripe', start: '2023-06-01', end: '2023-08-31' }],
      [{ org: 'Stripe, Inc.', start: '2021-02-01', end: '2024-01-31' }],
      NOW,
    );
    expect(overlap).toMatchObject({ when: 'overlap', org: 'Stripe, Inc.' });
    expect(rule({}, { coworker: overlap })?.reason).toBe('coworker');
    // the student's internship ended in June; they started in October
    expect(
      coworkerOverlap(
        [{ org: 'Ramp', start: '2025-01-01', end: '2025-06-30' }],
        [{ org: 'Ramp', start: '2025-10-15', current: true }],
        NOW,
      )?.when,
    ).toBe('adjacent');
    // both there now
    expect(
      coworkerOverlap(
        [{ org: 'Figma', start: '2026-06-01', current: true }],
        [{ org: 'Figma', current: true }],
        NOW,
      )?.when,
    ).toBe('now');
    // their profile only names the company: it cannot be ruled out, so it counts, the weakest way
    const undated = coworkerOverlap(
      [{ org: 'Databricks', start: '2024-06-01', end: '2024-08-31' }],
      contactStints([], { org: 'Databricks' }),
      NOW,
    );
    expect(undated?.when).toBe('undated');
    expect(rule({}, { coworker: undated })!.strength).toBeLessThan(rule({}, { coworker: overlap })!.strength);
  });

  it('time together that goes on has no end date: the stored entry is the same run after run', () => {
    const later = new Date(NOW.getTime() + 3 * 86_400_000);
    const both = (now: Date) =>
      coworkerOverlap(
        [{ org: 'Figma', start: '2026-06-01', current: true }],
        [{ org: 'Figma', start: '2025-01-01', current: true }],
        now,
      );
    expect(both(NOW)).toEqual({ org: 'Figma', when: 'now' });
    expect(both(later)).toEqual(both(NOW));
    const theirsGoesOn = (now: Date) =>
      coworkerOverlap(
        [{ org: 'Ramp', start: '2026-06-01', end: '2026-08-31' }],
        [{ org: 'Ramp', start: '2024-01-01', current: true }],
        now,
      );
    expect(theirsGoesOn(later)).toEqual(theirsGoesOn(NOW));
    expect(qualifyConnector({ coworker: both(later) }, later)).toEqual(
      qualifyConnector({ coworker: both(NOW) }, NOW),
    );
  });

  it('every reason that holds adds up; the reason stored is the strongest', () => {
    const coworker = { org: 'Stripe', when: 'overlap' as const, at: daysAgo(200) };
    const both = rule({ messages: [msg('out', 9), msg('in', 8), msg('out', 8)] }, { coworker });
    const dmOnly = rule({ messages: [msg('out', 9), msg('in', 8), msg('out', 8)] });
    expect(both?.reason).toBe('dm');
    expect(both!.strength).toBeGreaterThan(dmOnly!.strength);
    expect(CONNECTOR_REASONS[0]).toBe('dm');
  });
});

describe('the warm-connector rule: who does not', () => {
  it('a LinkedIn connection with no history, a fellow alum, someone with mutual connections', () => {
    expect(rule({})).toBeUndefined();
    expect(
      rule({
        shared: { sameSchool: true, overlappingEmployer: false, sameCity: true, school: 'Michigan' },
        mutualScores: [80, 72, 65],
        mutualNames: ['Ana', 'Ben', 'Cy'],
      }),
    ).toBeUndefined();
  });

  it('a connection note and a "thanks for connecting" is not a conversation, nor a pitch and a "no thanks"', () => {
    expect(rule({ messages: [msg('out', 30), msg('in', 29)] })).toBeUndefined();
    expect(rule({ messages: [msg('in', 30, 'email'), msg('out', 29, 'email')] })).toBeUndefined();
  });

  it('a one-way pitch, however long, and the student’s own unanswered notes', () => {
    expect(rule({ messages: [msg('in', 30), msg('in', 20), msg('in', 10), msg('in', 1)] })).toBeUndefined();
    expect(
      rule({ messages: [msg('out', 30, 'email'), msg('out', 20, 'email'), msg('out', 10, 'email')] }),
    ).toBeUndefined();
  });

  it('machine mail, a big group thread and a chat day with nothing written do not count', () => {
    expect(
      rule({
        messages: [
          msg('in', 30, 'email', { automated: true }),
          msg('out', 29, 'email'),
          msg('in', 28, 'email', { automated: true }),
        ],
      }),
    ).toBeUndefined();
    expect(
      rule({
        messages: [
          msg('in', 30, 'email', { threadParticipants: 9 }),
          msg('out', 29, 'email', { threadParticipants: 9 }),
          msg('in', 28, 'email', { threadParticipants: 9 }),
        ],
      }),
    ).toBeUndefined();
    expect(
      rule({
        messages: [
          msg('in', 3, 'instagram', { words: false }),
          msg('out', 3, 'instagram'),
          msg('in', 2, 'instagram', { words: false }),
        ],
      }),
    ).toBeUndefined();
  });

  it('a big info session, a meeting not held yet, a rating of three', () => {
    expect(rule({ meetings: [{ at: daysAgo(30), attendees: 14 }] })).toBeUndefined();
    expect(rule({ meetings: [{ at: daysAgo(-3), attendees: 2 }] })).toBeUndefined();
    expect(rule({ label: { closeness: 3, at: daysAgo(1) } })).toBeUndefined();
  });

  it('likes alone, or two comments in all, are an audience, not frequent interaction', () => {
    expect(
      rule({
        engagement: Array.from({ length: 6 }, (_, i) => ({
          at: daysAgo(10 + i),
          kind: 'reaction_in' as const,
        })),
      }),
    ).toBeUndefined();
    expect(
      rule({
        engagement: [
          { at: daysAgo(10), kind: 'comment_in' },
          { at: daysAgo(40), kind: 'comment_in' },
        ],
      }),
    ).toBeUndefined();
  });

  it('the same employer years apart, or no real employer at all', () => {
    expect(
      coworkerOverlap(
        [{ org: 'Google', start: '2019-06-01', end: '2019-08-31' }],
        [{ org: 'Google', start: '2023-01-01', current: true }],
        NOW,
      ),
    ).toBeUndefined();
    expect(
      coworkerOverlap(
        [{ org: 'Self-employed', start: '2024-01-01', current: true }],
        [{ org: 'Self Employed', current: true }],
        NOW,
      ),
    ).toBeUndefined();
    expect(
      coworkerOverlap([{ org: 'Stealth Startup', current: true }], [{ org: 'Stealth', current: true }], NOW),
    ).toBeUndefined();
  });

  it('someone flagged as a cold pitcher never qualifies, unless the student said they are close', () => {
    const talked = { messages: [msg('in', 30, 'email'), msg('out', 29, 'email'), msg('in', 28, 'email')] };
    expect(rule(talked, { pitcher: true })).toBeUndefined();
    expect(rule({ ...talked, label: { closeness: 5, at: daysAgo(1) } }, { pitcher: true })?.reason).toBe(
      'email',
    );
    expect(flaggedAsPitcher({ hiddenReason: 'marketer' })).toBe(true);
    expect(flaggedAsPitcher({ coldPitch: true })).toBe(true);
    expect(flaggedAsPitcher({ hiddenReason: 'kept' })).toBe(false);
    // the cold-pitch mark: a pitch flags them, the student's "Not a cold pitch" clears even the marketer sweep
    expect(flaggedAsPitcher({ coldPitch: { verdict: 'pitch', by: 'orbit' } })).toBe(true);
    expect(flaggedAsPitcher({ coldPitch: { verdict: 'not', by: 'student' } })).toBe(false);
    expect(flaggedAsPitcher({ hiddenReason: 'marketer', coldPitch: { verdict: 'not', by: 'student' } })).toBe(
      false,
    );
  });
});

describe('stints', () => {
  it('a resume line with a start and no end is one the student is still in', () => {
    expect(studentStints([{ name: 'Ramp', startDate: '2026-06-01' }])).toEqual([
      { org: 'Ramp', start: '2026-06-01', current: true },
    ]);
    expect(
      studentStints([{ name: 'Ramp', startDate: '2025-06-01', endDate: '2025-08-31' }])[0]!.current,
    ).toBe(undefined);
  });

  it('a contact’s current employer counts once, by name or by organization', () => {
    const aff = (x: Partial<Affiliation>): Affiliation => ({
      id: 'a',
      userId: 'u',
      personId: 'p',
      kind: 'employment',
      nameRaw: 'Stripe',
      isCurrent: true,
      source: 'linkedin_csv',
      ...x,
    });
    expect(contactStints([aff({})], { org: 'Stripe, Inc.' })).toHaveLength(1);
    expect(contactStints([aff({ isCurrent: false, endDate: '2022-01-01' })], { org: 'Ramp' })).toHaveLength(
      2,
    );
    expect(contactStints([aff({ kind: 'education', nameRaw: 'Michigan' })])).toHaveLength(0);
  });

  it('a stored entry reads back from the person row, and an unknown reason is not one', () => {
    expect(storedConnector({ connectorReason: 'dm', connectorStrength: 0.8 })).toEqual({
      reason: 'dm',
      strength: 0.8,
    });
    expect(storedConnector({ connectorReason: null })).toBeUndefined();
    expect(storedConnector({ connectorReason: 'school' as never })).toBeUndefined();
  });
});

// ---- the browser's path: touchpoints into the tie score, which carries the pool entry ---------------------------

const person = (extra: Partial<Person> = {}): Person => ({
  id: 'p1',
  userId: 'u',
  displayName: 'Mia Chen',
  firstName: 'Mia',
  lastName: 'Chen',
  nameNormalized: 'mia chen',
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['linkedin_csv'],
  isHuman: true,
  tags: [],
  createdAt: daysAgo(400),
  updatedAt: daysAgo(1),
  linkedinConnectedOn: daysAgo(300).slice(0, 10),
  ...extra,
});

const tp = (kind: TouchpointKind, d: number, i = 0): Touchpoint => ({
  id: `tp${kind}${d}${i}`,
  userId: 'u',
  personId: 'p1',
  kind,
  occurredAt: daysAgo(d),
  refTable: 'manual',
  refId: `${kind}:${d}:${i}`,
  weight: 0.5,
});

describe('tieStrength carries the pool entry (local mode stores it with the score)', () => {
  it('LinkedIn DM days both ways qualify; the LinkedIn connection alone does not', () => {
    const dm = tieStrength(
      {
        person: person(),
        touchpoints: [tp('linkedin_out', 20), tp('linkedin_in', 19), tp('linkedin_out', 18)],
      },
      NOW,
    );
    expect(dm.connector?.reason).toBe('dm');
    const only = tieStrength({ person: person(), touchpoints: [tp('linkedin_connected', 300)] }, NOW);
    expect(only.connector).toBeUndefined();
    // the connection still makes a tie (routing's "All connections" keeps it), it is just not a connector
    expect(only.strength).toBeGreaterThan(0);
  });

  it('a coworker by the student’s resume, and a marketer never', () => {
    const c = tieStrength(
      {
        person: person({ currentOrganizationRaw: 'Stripe' }),
        touchpoints: [],
        userEmployers: [{ name: 'Stripe', startDate: '2026-06-01', endDate: '2026-08-31' }],
      },
      NOW,
    );
    expect(c.connector?.reason).toBe('coworker');
    const pitched = tieStrength(
      {
        person: person({ hiddenReason: 'marketer', hiddenAt: daysAgo(3) }),
        touchpoints: [tp('email_in', 20), tp('email_out', 19), tp('email_in', 18)],
      },
      NOW,
    );
    expect(pitched.connector).toBeUndefined();
  });
});

// ---- routing reads the pool ----------------------------------------------------------------------------------------

const rp = (id: string, score: number, extra: Partial<RoutePerson> = {}): RoutePerson => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  score,
  ...extra,
});
const tie = (a: string, b: string, kind: Tie['kind'], weight: number, confidence: number): Tie => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return { id: `${x}|${y}|${kind}`, userId: 'u', aId: x, bId: y, kind, weight, confidence, evidence: {} };
};
const input = (people: RoutePerson[], ties: Tie[], extra: Partial<WarmPathInput> = {}): WarmPathInput => ({
  targetId: 't',
  people: new Map(people.map((p) => [p.id, p])),
  pairs: combineTies(ties, NOW),
  now: NOW,
  ...extra,
});

describe('rankWarmPaths with the connector pool', () => {
  // Ana is a LinkedIn connection with a strong tie score from a shared employer; Ben messages the student
  const people = [rp('ana', 70), rp('ben', 45), rp('t', 0)];
  const ties = [tie('ana', 't', 'email_exchange', 0.9, 0.9), tie('ben', 't', 'email_exchange', 0.7, 0.9)];

  it('only a qualified connector is the first hop; without a pool anyone with a tie is', () => {
    const all = rankWarmPaths(input(people, ties));
    expect(all.paths.map((p) => p.firstHopId)).toEqual(['ana', 'ben']);
    const close = rankWarmPaths(input(people, ties, { connectors: new Set(['ben']) }));
    expect(close.paths.map((p) => p.firstHopId)).toEqual(['ben']);
    const none = rankWarmPaths(input(people, ties, { connectors: new Set() }));
    expect(none).toEqual({ paths: [], fallback: 'cold' });
  });

  it('a LinkedIn mutual outside the pool is not lifted in as a way in', () => {
    const r = rankWarmPaths(
      input([rp('mia', 0), rp('t', 0)], [], {
        candidates: [{ introducerId: 'mia', kind: 'linkedin_mutual' }],
        connectors: new Set(),
      }),
    );
    expect(r.paths).toEqual([]);
    const lifted = rankWarmPaths(
      input([rp('mia', 0), rp('t', 0)], [], {
        candidates: [{ introducerId: 'mia', kind: 'linkedin_mutual' }],
      }),
    );
    expect(lifted.paths.map((p) => p.firstHopId)).toEqual(['mia']);
  });

  it('a later hop need not be in the pool: only the person asked must be', () => {
    const r = rankWarmPaths(
      input(
        [rp('ben', 45), rp('cy', 60), rp('t', 0)],
        [tie('ben', 'cy', 'co_tenure', 0.8, 0.9), tie('cy', 't', 'email_exchange', 0.9, 0.9)],
        { connectors: new Set(['ben']) },
      ),
    );
    expect(r.paths[0]?.nodes).toEqual(['user', 'ben', 'cy', 't']);
  });

  it('a friend on Orbit (a fixed chance to ask) is always a way in', () => {
    const r = rankWarmPaths(
      input(
        [rp('friend:f1', 100, { pAsk: 0.9 }), rp('t', 0)],
        [tie('friend:f1', 't', 'student_says_close', 0.6, 1)],
        {
          connectors: new Set(),
        },
      ),
    );
    expect(r.paths.map((p) => p.firstHopId)).toEqual(['friend:f1']);
  });

  it('company targets are routed through the pool too', () => {
    const targets = [{ id: 't', name: 'T' }];
    const all = rankCompanyTargets({
      people: input(people, ties).people,
      pairs: combineTies(ties, NOW),
      targets,
      now: NOW,
    });
    expect(new Set(all.map((x) => x.path.firstHopId))).toEqual(new Set(['ana', 'ben']));
    const close = rankCompanyTargets({
      people: input(people, ties).people,
      pairs: combineTies(ties, NOW),
      targets,
      now: NOW,
      connectors: new Set(['ben']),
    });
    expect(close.map((x) => x.path.firstHopId)).toEqual(['ben']);
  });
});

describe('evidence is counted the same from a history on either side', () => {
  it('counts each channel each way, the newest date kept', () => {
    const e: ConnectorEvidence = connectorEvidence(
      history({
        messages: [msg('out', 9), msg('in', 8, 'x'), msg('in', 4, 'text'), msg('out', 3, 'email')],
        meetings: [{ at: daysAgo(100), attendees: 3 }],
        engagement: [{ at: daysAgo(5), kind: 'chat_light' }],
      }),
      { now: NOW },
    );
    expect(e.dm).toEqual({ in: 1, out: 1, lastAt: daysAgo(8) });
    expect(e.text).toEqual({ in: 1, out: 0, lastAt: daysAgo(4) });
    expect(e.email).toEqual({ in: 0, out: 1, lastAt: daysAgo(3) });
    expect(e.meetings).toEqual({ count: 1, lastAt: daysAgo(100) });
    expect(e.engagement).toBeUndefined();
  });
});
