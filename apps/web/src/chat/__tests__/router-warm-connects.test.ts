/**
 * "Juno Castellane warm connects" is how a student asked for the ways in to a co-founder: it must reach the same
 * routes as "warm intros to Juno Castellane", for a person and for a company. Invented names.
 */
import { describe, expect, it } from 'vitest';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { registry } from '../registry';

const person = (
  id: string,
  displayName: string,
  org: string,
  title: string,
  strength = 0.5,
): MatchablePerson => ({
  id,
  displayName,
  firstName: displayName.split(' ')[0]!,
  lastName: displayName.split(' ').slice(1).join(' '),
  currentOrganizationRaw: org,
  currentTitle: title,
  strength,
  isHuman: true,
});

const PEOPLE: MatchablePerson[] = [
  person('arlo', 'Arlo Pemberton', 'Clean', 'Co-founder & CEO', 0.82),
  person('juno', 'Juno Castellane', 'tryclean.ai (YC F26) & (JSV S26)', 'Co-Founder', 0.11),
  person('bea', 'Bea Holloway', 'Northwind', 'Analyst', 0.45),
];

function ctx(): RouterContext {
  return {
    registry,
    people: PEOPLE,
    companies: ['Clean', 'Northwind'],
    orgs: [{ name: 'Clean' }, { name: 'Northwind' }],
    targets: [],
    cards: [],
    funnel: { wrote: 0, replied: 0, booked: 0, repliedNames: [] },
    replyWaiting: [],
    modeNote: 'Add your own key in Settings, Integrations to chat freely.',
    settingsHref: '/settings/integrations',
  };
}

const ask = (text: string): RouterIntent => routeUtterance(text, ctx());
const call = (intent: RouterIntent) => {
  expect(intent.kind, JSON.stringify(intent)).toBe('tool');
  const t = intent as Extract<RouterIntent, { kind: 'tool' }>;
  return { tool: t.tool, input: t.input };
};

describe('warm connects', () => {
  const routes = { tool: 'find_routes', input: { personId: 'juno' } };

  it.each([
    'Juno Castellane warm connects',
    'juno castellane warm connects',
    'Juno Castellane warm connections',
    'warm connects to Juno Castellane',
    'warm connects for Juno Castellane',
    'Juno Castellane warm intros',
    'warm intros to Juno Castellane',
    'warm intro to Juno Castellane',
    'who can introduce me to Juno Castellane',
  ])('"%s" finds the routes to Juno', (text) => {
    expect(call(ask(text))).toEqual(routes);
  });

  it('a company asked the same way finds the routes into it', () => {
    const intros = call(ask('warm intros to Clean'));
    expect(intros).toMatchObject({ tool: 'find_routes', input: { company: 'Clean' } });
    expect(call(ask('Clean warm connects'))).toEqual(intros);
    expect(call(ask('warm connects at Clean'))).toEqual(intros);
  });

  it('a question about warm intros is not read as a name', () => {
    for (const q of ['what are warm intros', 'my warm intros', 'how do I get warm intros'])
      expect(JSON.stringify(ask(q))).not.toMatch(/"(?:company|personId)":"(?:what are|my|how do i get)"/i);
  });
});
