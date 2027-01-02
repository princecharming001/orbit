/**
 * When nobody you know fits an ask, the answer says which part it could not match, and the reasons under the next
 * best people are about the ask (CH-09). It never says "No exact match" and then lists people with no word about what
 * was dropped, and a filter on how recently the student talked to someone is said, not assumed.
 */

import { TITLE_FAMILIES } from '@orbit/core/search';
import { beforeAll, describe, expect, it } from 'vitest';
import { partsOf, topicOf } from '../../engine/networkSearch/ladder';
import { clearPrefs } from '../../integrations/prefs';
import { compileSearch } from '../agent/searchCompile';
import { Session } from './sim/offline/runner';

const parts = (say: string) => partsOf(compileSearch(say)!).map((p) => p.one);

describe('an ask is split into the things it requires', () => {
  it('a company and a kind of work are two parts', () => {
    expect(parts('search for an analyst at Evercore')).toEqual(['is at Evercore', 'is an analyst']);
  });

  it('a school, a company and a place are three', () => {
    expect(parts('Berkeley alums at Stripe in SF')).toEqual(['is at Stripe', 'went to Berkeley', 'is in SF']);
  });

  it('YC founders is one part, not a company called YC', () => {
    expect(parts('YC founders in my network')).toEqual(['is a YC founder']);
  });

  it('how long since they talked is a part of its own', () => {
    expect(parts('PMs I have not talked to in a year')).toEqual([
      'is a PM',
      'has been out of touch for a year',
    ]);
  });
});

describe('a kind of work is said in plain words', () => {
  it('no internal key is ever the topic', () => {
    for (const f of TITLE_FAMILIES)
      expect(topicOf({ ask: 'anyone', positions: [{ role: { families: [f] } }] }), f).not.toContain('_');
    expect(topicOf({ ask: 'anyone', positions: [{ role: { families: ['people_recruiting'] } }] })).toBe(
      'recruiting',
    );
  });
});

describe('the answer in the chat', () => {
  let said: Awaited<ReturnType<Session['runThread']>>['steps'];
  const asks = [
    'search for an analyst at Evercore',
    'show me people in Austin',
    'YC founders in my network',
    'who went to my high school',
    'Berkeley alums at Stripe in SF',
    'PMs I have not talked to in a year',
  ];
  const at = (say: string) => said.find((s) => s.student === say)!;

  beforeAll(async () => {
    await clearPrefs();
    window.open = () => null;
    const s = new Session('demo');
    await s.open();
    // one thread each: a follow-up in the same thread would be read as a follow-up
    said = [];
    for (const say of asks) {
      const r = await s.runThread({
        id: 'miss',
        account: 'demo',
        area: 'miss',
        title: say,
        steps: [{ say }],
      });
      said.push(...r.steps);
    }
  }, 300_000);

  it('a company nobody you know is at is named, with what does fit', () => {
    const s = at('search for an analyst at Evercore').summary;
    expect(s).toMatch(/^Nobody you know is at Evercore\./);
    expect(s).toMatch(/\d+ are analysts/);
    expect(s).not.toMatch(/No exact match/);
  });

  it('a place with nobody is named', () => {
    expect(at('show me people in Austin').summary).toMatch(/^Nobody you know is in Austin\./);
  });

  it('YC founders says nobody you know is one', () => {
    expect(at('YC founders in my network').summary).toMatch(/^Nobody you know is a YC founder\./);
  });

  it('the reasons under the next best people are about the ask', () => {
    for (const say of [
      'search for an analyst at Evercore',
      'show me people in Austin',
      'YC founders in my network',
    ]) {
      const card = at(say).card;
      // the old reason was the same for every ask: consultants work with clients across industries
      expect(card, say).not.toMatch(/work with clients across industries\s*(\/|$)/);
      expect(card, say).toMatch(/may know/);
    }
  });

  it('my high school, when Orbit does not know it, says so and asks for the name', () => {
    const s = at('who went to my high school').summary;
    expect(s).toMatch(/does not know your high school yet/);
    expect(s).toMatch(/Tell me its name/);
  });

  it('every part that could not be matched is counted, and the parts that could are too', () => {
    // the search's own answer: with no AI the chat then goes on to new people, whose table comes after it
    const s = at('Berkeley alums at Stripe in SF').summaries[0]!;
    expect(s).toMatch(/^Nobody you know fits all of it\./);
    expect(s).toMatch(/\d+ are at Stripe/);
    expect(s).toMatch(/\d+ went to Berkeley/);
    expect(s).toMatch(/\d+ are in SF/);
    expect(s).toMatch(/but none is all 3/);
    // never "no exact match for Stripe" when Stripe people exist
    expect(s).not.toMatch(/No exact match for Stripe/);
  });

  it('the contact filter is said in the answer', () => {
    expect(at('PMs I have not talked to in a year').summary).toMatch(
      /Only people you have not talked to in a year\./,
    );
  });
});
