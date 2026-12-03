/**
 * CH-15 on the sample student's own data: what the company card draws for a warm intro to Stripe. Every demo intro to
 * Stripe reaches someone the student knows there (Amara directly; Priya Ahmed through Maya; Felix Garcia through Ines),
 * and the card lists that person as a row with their tie, so none of the intros adds a person. The card draws each
 * person once and leaves "Warm intros" for the intros that do add one; e2e/chat-connect.spec.ts follows the same
 * promise in the browser, and the Map still lists the intros themselves.
 */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { companyView } from '../ui/cards/companyView';
import { readCompany, readWarmIntros } from '../ui/cards/shapes';
import { makeCtx, NOW } from './helpers';

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
  await clearPrefs();
}, 90_000);

const card = async (company: string) => {
  const env = await execute('find_routes', { company }, makeCtx(user, { caller: 'llm' }));
  expect(env.kind).toBe('company');
  const said = readCompany(env.data);
  const intros = readWarmIntros(env.data);
  return { said, intros, view: companyView(said.people, said.via, intros, said.name) };
};

describe('the company card for a demo company (CH-15)', () => {
  it('Stripe: the intros are people the card lists already, so none repeats under Warm intros', async () => {
    const { said, intros, view } = await card('Stripe');
    // the demo has warm intros to Stripe (the Map lists them); each ends on the company
    expect(intros.length).toBeGreaterThan(0);
    for (const w of intros) expect(w.hops.at(-1)).toBe('Stripe');
    // each one reaches a person the card lists as someone you know there (a contact who works there, or a contact
    // a friend also knows): the route ends on the company, and the person it reaches is the hop before it
    const listed = new Set(view.known.map((p) => p.displayName));
    expect(view.known.length).toBeGreaterThan(0);
    for (const w of intros) {
      const reaches = w.hops.filter((h) => h !== 'You').at(-2);
      expect(listed, `${reaches} (reached by ${w.introducer}) is a row`).toContain(reaches);
    }
    // so none adds a person, and the ways in the card counts are the people reached through others
    expect(view.warm).toEqual([]);
    expect(view.waysIn).toBe(view.reached.length);
    // nobody twice
    expect(new Set(view.known.map((p) => p.id)).size).toBe(view.known.length);
    expect(view.known).toHaveLength(said.people.length);
  });

  it('whatever the company, an intro left under Warm intros adds a person the card does not list', async () => {
    for (const company of ['Stripe', 'McKinsey', 'Figma', 'Ramp']) {
      const { view } = await card(company);
      const drawn = new Set([
        ...view.known.map((p) => p.displayName),
        ...view.reached.map((r) => r.target.displayName),
      ]);
      for (const w of view.warm) {
        // the route ends on the company; the person it reaches is the hop before
        const person = w.hops.filter((h) => h !== 'You').at(-2);
        expect(drawn, `${company}: ${person} is a row and an intro`).not.toContain(person);
      }
    }
  });
});
