/**
 * "find people at Goldman Sachs" looks for people at Goldman Sachs: the people you already know there come first, new
 * people are at that company too, never at unrelated firms (CH-08). A kind of person ("find me a mentor") is never taken
 * for a name (CH-07).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { clearPrefs } from '../../integrations/prefs';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { registry } from '../registry';
import { Session } from './sim/offline/runner';

const ctx = (): RouterContext => ({
  registry,
  people: [],
  companies: ['Stripe', 'Goldman Sachs'],
  cards: [],
  drafts: [],
  modeNote: 'Add your own key in Settings, Integrations to chat freely.',
  settingsHref: '/settings/integrations',
});
const run = (say: string): RouterIntent => routeUtterance(say, ctx());

describe('the router passes the company the ask names', () => {
  it.each([
    ['find people at Goldman Sachs', 'Goldman Sachs'],
    ['search for people at Evercore', 'Evercore'],
    ['find engineers at Figma', 'Figma'],
    ['find investors at Sequoia', 'Sequoia'],
    ['find people at Stripe who work on payments', 'Stripe'],
  ])('%s', (say, organization) => {
    const i = run(say);
    expect(i).toMatchObject({ kind: 'tool', tool: 'find_people', input: { organization } });
  });

  it('no company in the ask, none passed', () => {
    const i = run('find people working on AI agents');
    expect(i).toMatchObject({ kind: 'tool', tool: 'find_people' });
    expect((i as { input: Record<string, unknown> }).input.organization).toBeUndefined();
  });

  it('a company typed in lower case counts when you know people there, and a kind of place does not', () => {
    expect(run('find people at goldman sachs')).toMatchObject({
      tool: 'find_people',
      input: { organization: 'Goldman Sachs' },
    });
    const i = run('find customers at dental clinics in Ohio');
    expect(i).toMatchObject({ kind: 'tool', tool: 'find_people' });
    expect((i as { input: Record<string, unknown> }).input.organization).toBeUndefined();
  });

  it('find me a mentor is a search for mentors, not for a person called mentor', () => {
    for (const say of ['find me a mentor', 'find a mentor', 'find me an advisor']) {
      const i = run(say);
      expect(i, say).toMatchObject({ kind: 'tool', tool: 'find_people' });
      expect(JSON.stringify(i), say).not.toMatch(/Nobody named/);
    }
  });

  it('mentor on its own is a kind of person, not a name', () => {
    const i = run('mentor');
    expect(i.kind === 'tool' && i.tool === 'search_people').toBe(false);
    expect(JSON.stringify(i)).not.toMatch(/Nobody named/);
  });
});

describe('the answer in the chat', () => {
  let steps: Awaited<ReturnType<Session['runThread']>>['steps'];
  const asks = ['find people at Goldman Sachs', 'find people at Stripe', 'search for people at Evercore'];
  const at = (say: string) => steps.find((s) => s.student === say)!;

  beforeAll(async () => {
    await clearPrefs();
    window.open = () => null;
    const s = new Session('demo');
    await s.open();
    steps = [];
    for (const say of asks) {
      const r = await s.runThread({
        id: 'co',
        account: 'demo',
        area: 'co',
        title: say,
        steps: [{ say }],
      });
      steps.push(...r.steps);
    }
  }, 300_000);

  it('the people you know at the company come first, then new people at that company', () => {
    const a = at('find people at Goldman Sachs');
    expect(a.summary).toMatch(/^\d+ you know, then \d+ new\./);
    expect(a.card).toMatch(/You know them/);
    expect(a.card).toMatch(/at Goldman Sachs/);
    // none of the made-up people at firms nobody asked about
    expect(a.card).not.toMatch(/Brightpath|Lumen Works|Northwind|Kitewing/);
    expect(a.card.indexOf('You know them')).toBeLessThan(a.card.indexOf('Works on the product'));
  });

  it('the card heading says how many you know, not that all are outside your network', () => {
    expect(at('find people at Stripe').card).not.toMatch(/outside your network/);
    expect(at('find people at Stripe').card).toMatch(/\d+ you know/);
  });

  it('a company nobody you know is at: new people at that company only', () => {
    const a = at('search for people at Evercore');
    expect(a.summary).not.toMatch(/you know, then/);
    expect(a.card).toMatch(/at Evercore/);
    expect(a.card).not.toMatch(/Brightpath|Lumen Works|Northwind|Kitewing/);
  });
});
