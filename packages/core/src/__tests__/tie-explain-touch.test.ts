import { describe, expect, it } from 'vitest';
import { scoreTie } from '../scoring/tieScore';
import { at, empty, msg } from './fixtures/tie-anchors';

const NOW = new Date('2026-10-14T12:00:00Z');

/**
 * Audit F-7: a person connected on LinkedIn four years ago and written to once today read "You've been in touch for 4
 * years" next to "Mostly one-way: 1 sent, 0 back". The LinkedIn connect date is not being in touch.
 */
describe('"in touch" is counted from the first message or meeting, not from a LinkedIn connect date (F-7)', () => {
  const connected4y = { linkedinConnected: true, connectedAt: at(NOW, 4 * 365) };

  it('one message sent today to a four year old LinkedIn connection never says "in touch for 4 years"', () => {
    const s = scoreTie(empty({ ...connected4y, messages: [msg(NOW, 0.1, 'out', 'hi')] }), NOW);
    expect(s.explanation.join(' | ')).not.toMatch(/in touch for/);
    // the connection says how old it is, as a connection
    expect(s.explanation).toContain('Connected on LinkedIn 4 years ago');
    // and the one-way line is true next to it
    expect(s.explanation).toContain('Mostly one-way: 1 sent, 0 back');
    expect(s.facts.daysConnected).toBeGreaterThan(4 * 364);
    expect(s.facts.daysFirstContact).toBeLessThan(1);
  });

  it('a real exchange that began a year ago still says how long you have been in touch', () => {
    const s = scoreTie(
      empty({
        ...connected4y,
        messages: [
          msg(NOW, 400, 'out', 'a'),
          msg(NOW, 399, 'in', 'a', { isReplyLatencyHours: 20 }),
          msg(NOW, 5, 'out', 'b'),
          msg(NOW, 4, 'in', 'b', { isReplyLatencyHours: 20 }),
        ],
      }),
      NOW,
    );
    expect(s.explanation.join(' | ')).toMatch(/in touch for 13 months/);
    // counted from the first message, not the connect date four years ago
    expect(s.explanation.join(' | ')).not.toMatch(/4 years/);
  });

  it('a connection with no messages is still just a connection', () => {
    const s = scoreTie(empty(connected4y), NOW);
    expect(s.explanation).toEqual(['Connected on LinkedIn, never talked']);
  });

  it('a recent connection says no age', () => {
    const s = scoreTie(
      empty({
        linkedinConnected: true,
        connectedAt: at(NOW, 10),
        messages: [msg(NOW, 2, 'out', 'x'), msg(NOW, 1, 'in', 'x', { isReplyLatencyHours: 5 })],
      }),
      NOW,
    );
    expect(s.explanation.join(' | ')).not.toMatch(/Connected on LinkedIn \d/);
  });
});
