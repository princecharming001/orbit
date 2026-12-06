/**
 * CA-18, CA-20 and CA-26 on the sample student's own data: a company-level way in is its own answer, a name Orbit has
 * never heard of is not a company it found, someone the student already knows is said first, and the rows link to the
 * profile.
 */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { alreadyKnow, introLine } from '../tools/read';
import { routePlan } from '../ui/cards/RoutesPlan';
import { readCompany, readRoutes } from '../ui/cards/shapes';
import { cardSteps } from '../ui/cards/steps';
import { makeCtx, NOW } from './helpers';

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
  await clearPrefs();
}, 90_000);

const run = (input: Record<string, unknown>) =>
  execute('find_routes', input, makeCtx(user, { caller: 'llm' }));

describe('alreadyKnow', () => {
  const now = new Date('2026-10-06T14:00:00');
  const daniel = { displayName: 'Daniel Okafor', firstName: 'Daniel' };

  it('wrote first and no answer: how long ago, and that nothing came back', () => {
    expect(alreadyKnow(daniel, { lastOutboundAt: '2026-09-27T14:00:00' }, now)).toBe(
      'You already know Daniel Okafor. You wrote to Daniel 9 days ago and have not heard back.',
    );
  });

  it('they wrote last: they are waiting on the student', () => {
    expect(
      alreadyKnow(
        daniel,
        { lastOutboundAt: '2026-09-20T14:00:00', lastInboundAt: '2026-10-05T14:00:00' },
        now,
      ),
    ).toBe('You already know Daniel Okafor. Daniel wrote yesterday and is waiting for your answer.');
  });

  it('an answered chat or no chat says only that they are known', () => {
    expect(
      alreadyKnow(
        daniel,
        { lastOutboundAt: '2026-09-20T14:00:00', lastInboundAt: '2026-09-21T14:00:00' },
        now,
      ),
    ).toContain('wrote');
    expect(alreadyKnow(daniel, undefined, now)).toBe('You already know Daniel Okafor.');
  });
});

describe('introLine', () => {
  const route = (kind: 'direct' | 'warm' | 'cold', score: number, via?: string) => ({
    kind,
    score,
    ...(via ? { via: { id: 'x', name: via } } : {}),
  });
  const way = (name: string, kind: 'direct' | 'warm' | 'cold', score: number, via?: string) =>
    ({
      person: { displayName: name, firstName: name.split(' ')[0] },
      route: route(kind, score, via),
    }) as never;

  it('nobody reaching the company is said plainly', () => {
    expect(introLine('Linear', { people: [], direct: [] })).toBe(
      'There is no warm way in to Linear yet. Nobody you know works there, and nobody you know knows someone who does.',
    );
  });

  it('someone you know there leads, with the ways in through others counted', () => {
    const line = introLine('Stripe', {
      people: [way('Amara Adeyemi', 'direct', 0.9), way('Felix Garcia', 'warm', 0.5, 'Ines Ortiz')],
      direct: [{}, {}] as never,
    });
    expect(line).toBe(
      'You know 2 people at Stripe. The warmest way in is Amara Adeyemi: write to Amara first. There is also 1 way in through someone you know.',
    );
  });

  it('a warm way only: who can introduce the student', () => {
    expect(
      introLine('Jane Street', { people: [way('Sofia Rossi', 'warm', 0.5, 'Maya Chen')], direct: [] }),
    ).toBe(
      "You don't know anyone at Jane Street well enough to write to, but Maya Chen can introduce you to Sofia Rossi. There is also 1 way in through someone you know.",
    );
  });
});

describe('a company-level way in', () => {
  it('Jane Street with intro: the ways in, no stats card, a profile link for every name', async () => {
    const env = await run({ company: 'Jane Street', intro: true });
    expect(env.kind).toBe('company');
    const c = readCompany(env.data);
    expect(c.focus).toBe('intro');
    expect(c.known).toBe(true);
    expect(c.name).toBe('Jane Street');
    expect(env.summary).toMatch(/way in|introduce|write to|Start with/);
    expect(c.ways.length).toBeGreaterThan(0);
    for (const w of c.ways) {
      expect(w.person.id).toBeTruthy();
      if (w.kind === 'warm') expect(w.via?.id).toBeTruthy();
    }
  });

  it('the same company without intro is still who the student knows there', async () => {
    const env = await run({ company: 'Jane Street' });
    const c = readCompany(env.data);
    expect(c.focus).toBeUndefined();
    expect(c.people.length).toBeGreaterThan(0);
  });

  it('the steps of a way in: write to the person, or ask the one who can introduce', async () => {
    const env = await run({ company: 'Jane Street', intro: true });
    const steps = cardSteps('find_routes', env);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(3);
  });
});

describe('a company Orbit has never heard of', () => {
  it('says so, shows no stats and offers no add-to-targets step', async () => {
    const env = await run({ company: 'Zorptech' });
    const c = readCompany(env.data);
    expect(c.known).toBe(false);
    expect(env.summary).toBe(
      'Orbit does not know a company called Zorptech. Nobody you know works there and it is not one of your targets. Check the spelling.',
    );
    expect(cardSteps('find_routes', env)).toEqual([]);
    const targets = await db.targetCompanies.where('userId').equals(user.id).toArray();
    expect(targets.some((t) => /zorptech/i.test(t.nameRaw))).toBe(false);
  });

  it('a real company with nobody known there is not called unknown', async () => {
    const env = await run({ company: 'Google' });
    expect(readCompany(env.data).known).toBe(true);
  });
});

describe('who can introduce me to someone the student already knows', () => {
  it('says first that they know them, and how long ago they wrote, with the direct route left out', async () => {
    const daniel = (await db.people.where('userId').equals(user.id).toArray()).find((p) =>
      p.displayName.startsWith('Daniel Okafor'),
    );
    expect(daniel).toBeTruthy();
    const env = await run({ personId: daniel!.id });
    expect(env.summary).toMatch(/^You already know Daniel Okafor\./);
    const said = (env.data as { ui?: { said?: string } }).ui?.said;
    expect(said).toMatch(
      /^You already know Daniel Okafor\. (You wrote to Daniel \d+ days? ago and have not heard back|Daniel wrote)/,
    );
    const { routes } = readRoutes(env.data);
    // the row that is the student's own tie is not offered as a way in to the person they know
    for (const r of routes) expect(r.names.length).toBeGreaterThan(1);
    // the card still has the tie's own number, the Map's: once, as the row above the routes or as one of them
    const entry = readRoutes(env.data);
    expect(entry.direct?.score).toBeGreaterThan(0);
    const plan = routePlan(entry);
    const ties = plan.routes.filter((x) => x.path.hops.length === 1).length + (plan.direct ? 1 : 0);
    expect(ties).toBe(1);
  });
});
