import { describe, expect, it } from 'vitest';
import { RAPPORT_VERSION, type RapportReading } from '../scoring/rapport';
import {
  scoreTie,
  shareCloseness,
  shareHistory,
  shareScore,
  type TieHistory,
  UNRECIPROCATED_SCORE_CAP,
} from '../scoring/tieScore';
import { ANCHORS, at, empty, msg } from './fixtures/tie-anchors';

const NOW = new Date('2026-10-14T12:00:00Z');
/** A reply that reads as warm as a reply can. */
const warm: RapportReading = { score: 1, confidence: 1, cues: [], by: 'llm', v: RAPPORT_VERSION };

/** Weekly two-way email for six months, three meetings: the A4 anchor, a close tie by every Google-derived sign. */
const a4 = () => ANCHORS.find((a) => a.id === 'A4')!.history(NOW);

/** The same weekly two-way conversation, written on `channel` instead of in mail, with no meetings. */
const weekly = (channel: 'email' | 'linkedin' | 'text' | 'instagram' | 'x'): TieHistory => ({
  ...a4(),
  meetings: [],
  messages: a4().messages.map((m) => ({ ...m, channel })),
});

describe('shareScore (plan 29 §A2.2): what a friend may see of a tie', () => {
  it('is built from LinkedIn, the shared context, the notes and the label, and from nothing else', () => {
    const full: TieHistory = {
      ...a4(),
      messages: [
        ...a4().messages,
        msg(NOW, 3, 'out', 'li', { channel: 'linkedin' }),
        msg(NOW, 2, 'in', 'li', { channel: 'linkedin' }),
        msg(NOW, 2, 'in', 'txt', { channel: 'text' }),
        msg(NOW, 2, 'in', 'ig', { channel: 'instagram', words: false }),
        msg(NOW, 2, 'in', 'x', { channel: 'x' }),
      ],
      intros: 2,
      introRole: 'they_introduced_you',
      mutualScores: [90, 80],
      mutualNames: ['Ana', 'Ben'],
      linkedinConnected: true,
      connectedAt: at(NOW, 400),
      noteWarmth: [1],
      engagement: [{ at: at(NOW, 5), kind: 'comment_in' }],
      rapport: [
        { at: at(NOW, 2), channel: 'email', reading: warm },
        { at: at(NOW, 2), channel: 'linkedin', reading: warm },
      ],
      follows: { instagram: true, x: true },
    };
    const kept = shareHistory(full);
    expect(kept.messages.map((m) => m.channel)).toEqual(['linkedin', 'linkedin']);
    expect(kept.meetings).toEqual([]);
    expect(kept.intros).toBe(0);
    expect(kept.introRole).toBeUndefined();
    expect(kept.mutualScores).toEqual([]);
    expect(kept.mutualNames).toBeUndefined();
    expect(kept.rapport).toBeUndefined();
    expect(kept.follows).toBeUndefined();
    // what stays is LinkedIn's and the student's own
    expect(kept.linkedinConnected).toBe(true);
    expect(kept.connectedAt).toBe(full.connectedAt);
    expect(kept.noteWarmth).toEqual([1]);
    expect(kept.engagement).toEqual(full.engagement);
    expect(kept.shared).toEqual(full.shared);
  });

  it('a person whose only ties are email threads and meetings shares as closeness 1, however close the score says', () => {
    const history = a4();
    expect(scoreTie(history, NOW).score).toBeGreaterThanOrEqual(80);
    const shared = shareScore(history, NOW);
    expect(shared).toBeLessThan(40);
    expect(shareCloseness(shared)).toBe(1);
    // a thread with a stranger and a long two-way history land in the same place: the history never crosses
    const stranger = empty({ messages: [msg(NOW, 2, 'out', 't1')] });
    expect(shareScore(stranger, NOW)).toBe(shared);
    // and nothing Google-derived moves it: meetings, introductions, the tone of replies, the neighbours' scores
    const more: TieHistory = {
      ...history,
      intros: 2,
      mutualScores: [95, 90, 85],
      rapport: [{ at: at(NOW, 2), channel: 'email', reading: warm }],
    };
    expect(shareScore(more, NOW)).toBe(shared);
  });

  it('a real conversation on LinkedIn, both ways, reads as close: the friend is a way in to them', () => {
    const onLinkedIn = { ...weekly('linkedin'), linkedinConnected: true, connectedAt: at(NOW, 400) };
    const s = shareScore(onLinkedIn, NOW);
    expect(s).toBeGreaterThanOrEqual(60);
    expect(shareCloseness(s)).toBe(3);
    // a connection with nothing written is someone they know, no more
    const connected = empty({ linkedinConnected: true, connectedAt: at(NOW, 400) });
    expect(shareCloseness(shareScore(connected, NOW))).toBe(1);
    expect(s).toBeGreaterThan(shareScore(connected, NOW) + 40);
  });

  it('texts, Instagram and X never count, as words, as reactions or as following each other', () => {
    const base = shareScore(empty({ linkedinConnected: true, connectedAt: at(NOW, 400) }), NOW);
    for (const channel of ['text', 'instagram', 'x'] as const) {
      const h = { ...weekly(channel), linkedinConnected: true, connectedAt: at(NOW, 400) };
      expect(shareScore(h, NOW), channel).toBe(base);
      // a day of reactions only is light engagement in the student's own score, and nothing here
      const light = { ...h, messages: h.messages.map((m) => ({ ...m, words: false })) };
      expect(shareScore(light, NOW), `${channel} reactions`).toBe(base);
    }
    const follows = empty({
      linkedinConnected: true,
      connectedAt: at(NOW, 400),
      follows: { instagram: true, x: true },
    });
    expect(shareScore(follows, NOW)).toBe(base);
    expect(scoreTie(follows, NOW).score).toBeGreaterThan(base);
  });

  it('LinkedIn messages nobody answered are capped, as in the student’s own score', () => {
    const unanswered = empty({
      linkedinConnected: true,
      connectedAt: at(NOW, 30),
      shared: { sameSchool: true, overlappingEmployer: true, sameCity: true },
      noteWarmth: [1],
      messages: Array.from({ length: 12 }, (_, i) =>
        msg(NOW, 1 + i, 'out', `cold${i}`, { channel: 'linkedin' }),
      ),
    });
    expect(shareScore(unanswered, NOW)).toBeLessThanOrEqual(UNRECIPROCATED_SCORE_CAP);
    expect(shareCloseness(shareScore(unanswered, NOW))).toBe(1);
  });

  it("a LinkedIn connection with nothing more reads as knows; the student's own label stands in for everything", () => {
    const linkedin = empty({ linkedinConnected: true, connectedAt: at(NOW, 400) });
    const s = shareScore(linkedin, NOW);
    expect(s).toBeGreaterThan(shareScore(empty(), NOW));
    expect(shareCloseness(s)).toBe(1);
    // a label is the student's own word: 3 is "knows well", 4 and 5 "close", 1 and 2 "knows"
    const labelled = (closeness: number) =>
      shareCloseness(shareScore(empty({ label: { closeness, at: at(NOW, 1) } }), NOW));
    expect([1, 2, 3, 4, 5].map(labelled)).toEqual([1, 1, 2, 3, 3]);
    // shared school and an overlapping employer lift it without any mail
    const shared = empty({
      linkedinConnected: true,
      connectedAt: at(NOW, 400),
      shared: { sameSchool: true, overlappingEmployer: true, sameCity: true },
      noteWarmth: [1],
    });
    expect(shareScore(shared, NOW)).toBeGreaterThan(s);
  });

  it('shareCloseness cuts at the warm and strong bands', () => {
    expect(shareCloseness(0)).toBe(1);
    expect(shareCloseness(39)).toBe(1);
    expect(shareCloseness(40)).toBe(2);
    expect(shareCloseness(59)).toBe(2);
    expect(shareCloseness(60)).toBe(3);
    expect(shareCloseness(100)).toBe(3);
  });
});
