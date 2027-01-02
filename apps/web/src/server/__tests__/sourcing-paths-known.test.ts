/**
 * A path starts with someone the student really knows (the Saum report: a contact the student was only warming up
 * was named as the way in to everyone at his company). Someone saved, on the pipeline, being warmed up, or with a
 * LinkedIn request still waiting is no way in, and is not "someone you've talked with"; an accepted connection or a
 * reply is. One person is the way in to a few people in a search at most, and a big employer is a weak way in.
 */
import { describe, expect, it } from 'vitest';
import type { Candidate } from '../../../../../supabase/functions/_shared/sourcing/search';
import {
  BIG_EMPLOYER_PEOPLE,
  bridgeUse,
  connectionsByOrg,
  MAX_BRIDGE_USES,
  type StudentContext,
  type WarmContact,
  warmthOf,
} from '../../../../../supabase/functions/_shared/sourcing/warmth';

const cand = (name: string, org: string): Candidate => ({
  key: name,
  entity: 'person',
  name,
  org,
  sources: ['web'],
  externalIds: {},
});
const student: StudentContext = { school: 'Cornell University', orgs: [], interests: [], gradYear: 2027 };
const saum: WarmContact = { personId: 'saum', name: 'Saum Rao', score: 55, org: 'Ramp' };
const ana: WarmContact = { personId: 'ana', name: 'Ana Ruiz', score: 30, org: 'Ramp' };

describe('who a path may start with', () => {
  it('someone asked on LinkedIn who has not accepted is never the way in, however high the score', () => {
    // Saum: looked at and asked on LinkedIn, the request not yet accepted. Not in the set of people the student really knows
    const really = new Set<string>();
    const w = warmthOf(cand('Lee Park', 'Ramp'), {
      student,
      warm: [saum],
      connections: connectionsByOrg([saum]),
      really,
      year: 2026,
    });
    expect(w.bridge).toBeUndefined();
    expect(w.tier).not.toBe(2);
    // nor "someone you've talked with" when he is the one found
    expect(
      warmthOf(cand('Saum Rao', 'Ramp'), {
        student,
        warm: [saum],
        known: { personId: 'saum', score: 55 },
        really,
        year: 2026,
      }).tier,
    ).not.toBe(1);
  });

  it('a LinkedIn request still waiting is not a connection; once accepted it is a way in', () => {
    const input = (really: Set<string>) => ({
      student,
      warm: [],
      connections: connectionsByOrg([ana]),
      really,
      year: 2026,
    });
    // waiting: Ana is in People with a request out, nothing back
    expect(warmthOf(cand('Lee Park', 'Ramp'), input(new Set())).bridge).toBeUndefined();
    // accepted (linkedin_connected_on): a connection of the student's, and a (weak) way in
    const w = warmthOf(cand('Lee Park', 'Ramp'), input(new Set(['ana'])));
    expect(w).toMatchObject({ tier: 2, weak: true, bridge: { personId: 'ana' } });
    expect(w.why).toBe('Ana, a connection of yours, works at Ramp');
  });

  it('one person is the way in to a few people in a search, not to everyone at their company', () => {
    const really = new Set(['ana']);
    const uses = new Map<string, number>();
    const ways = Array.from({ length: 8 }, (_, i) =>
      bridgeUse(
        warmthOf(cand(`Person ${i}`, 'Ramp'), {
          student,
          warm: [],
          connections: connectionsByOrg([ana]),
          really,
          uses,
          year: 2026,
        }),
        uses,
      ),
    );
    expect(ways.filter((w) => w.bridge?.personId === 'ana')).toHaveLength(MAX_BRIDGE_USES);
    // the rest say what is true of them instead: here, nothing, so no one
    expect(ways.slice(MAX_BRIDGE_USES).every((w) => !w.bridge)).toBe(true);
  });

  it('close to the student but at a big employer: a weak way in, ranked low', () => {
    const many: WarmContact[] = Array.from({ length: BIG_EMPLOYER_PEOPLE }, (_, i) => ({
      personId: `g${i}`,
      name: `Googler ${i}`,
      score: 10,
      org: 'Google',
    }));
    const close: WarmContact = { personId: 'kim', name: 'Kim Wu', score: 80, org: 'Google' };
    const w = warmthOf(cand('Lee Park', 'Google'), {
      student,
      warm: [close],
      connections: connectionsByOrg([close, ...many]),
      really: new Set(['kim', ...many.map((m) => m.personId)]),
      year: 2026,
    });
    expect(w).toMatchObject({ tier: 2, weak: true, bridge: { personId: 'kim' } });
    // at a small company the same friend is a real way in
    const small = warmthOf(cand('Lee Park', 'Quillwork'), {
      student,
      warm: [{ ...close, org: 'Quillwork' }],
      connections: connectionsByOrg([{ ...close, org: 'Quillwork' }]),
      really: new Set(['kim']),
      year: 2026,
    });
    expect(small.weak).toBeUndefined();
    expect(small.tier).toBe(2);
  });
});
