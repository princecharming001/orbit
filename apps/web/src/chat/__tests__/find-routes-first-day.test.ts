/**
 * F-3 and F-2 through the chat tool, on the round 3 audit's new student: a first-year with a summer software internship
 * goal, a LinkedIn file in which everyone is known only slightly, and no LinkedIn account connected. "Find a route"
 * names who to write to first, with one short why; a contact with no title is never the headline; a file import is
 * said to be what is shown (never a bare "Connect LinkedIn"), and the faint ties are said once.
 */
import type { User } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { importLinkedInExport } from '../../engine/linkedin';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { readCompany } from '../ui/cards/shapes';
import { cardSteps } from '../ui/cards/steps';
import { makeCtx, NOW } from './helpers';

const HDR = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n';
const row = (f: string, l: string, org: string, pos: string, on: string) =>
  `${f},${l},https://www.linkedin.com/in/${f.toLowerCase()}${l.toLowerCase()}-1,,${org},${pos},${on}\n`;
const csv =
  HDR +
  row('Priya', 'Natarajan', 'Google', 'Software Engineer', '03 Mar 2025') +
  row('Daniel', 'Okafor', 'Google', '', '09 Dec 2024') +
  row('Ines', 'Garcia', 'Google', 'Staff Software Engineer', '01 Feb 2023') +
  row('Chloe', 'Muller', 'Google', 'University Recruiter', '22 Jan 2025') +
  row('Sofia', 'Alvarez', 'Stripe', 'Account Executive', '30 Nov 2024') +
  row('Mateo', 'Ruiz', 'Stripe', 'Senior Account Executive', '12 Nov 2024') +
  row('Hannah', 'Lindqvist', 'Stripe', 'Technical Recruiter', '01 Oct 2024') +
  row('Elena', 'Petrova', 'McKinsey & Company', '', '14 Oct 2024') +
  row('Kwame', 'Mensah', 'McKinsey & Company', 'Engagement Manager', '02 Sep 2024');

let user: User;
beforeAll(async () => {
  // the import raises the first day's cards by the pace of today: the clock is the test's, not the day it runs on
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  await wipeDatabase();
  await clearPrefs();
  user = {
    id: 'u1',
    email: 'jbrooks@umich.edu',
    fullName: 'Jamie Brooks',
    firstName: 'Jamie',
    lastName: 'Brooks',
    school: 'University of Michigan - Dearborn',
    majors: [],
    timezone: 'UTC',
    onboardingStep: 5,
    onboardingCompletedAt: NOW.toISOString(),
    createdAt: NOW.toISOString(),
  };
  await db.users.put(user);
  await db.goals.put({
    userId: 'u1',
    cycleLabel: 'Summer 2027 internship recruiting',
    targetRoles: ['Software Engineer Intern'],
    targetFunctions: ['swe'],
    targetIndustries: [],
    targetLocations: [],
    ambition: 2,
    aim: 'A summer 2027 software engineering internship',
  });
  for (const [i, name] of ['Google', 'Stripe', 'McKinsey'].entries())
    await db.targetCompanies.put({
      id: `tc${i}`,
      userId: 'u1',
      nameRaw: name,
      priority: 1,
      status: 'researching',
    });
  await importLinkedInExport(user, csv);
}, 90_000);
afterAll(() => vi.useRealTimers());

const run = (input: Record<string, unknown>) =>
  execute('find_routes', input, makeCtx(user, { caller: 'llm' }));

describe('who leads a company the student has a LinkedIn file for (F-3)', () => {
  it('Google: the university recruiter leads, with one short why, not the staff engineer', async () => {
    const env = await run({ company: 'Google', intro: true });
    const c = readCompany(env.data);
    expect(c.ways[0]?.person.displayName).toBe('Chloe Muller');
    expect(env.summary).toContain('Start with Chloe Muller');
    expect(env.summary).toContain('Chloe recruits interns at Google');
    expect(env.summary).not.toContain('The warmest way in is Ines');
    // the engineer is not ahead of the recruiter, and the untitled contact is last of the ways
    const names = c.ways.map((w) => w.person.displayName);
    expect(names.indexOf('Chloe Muller')).toBeLessThan(names.indexOf('Ines Garcia'));
    expect(names.at(-1)).toBe('Daniel Okafor');
    expect(env.summary).not.toMatch(/[—–!]/);
  });

  it('Stripe: the technical recruiter leads, and no step offers one message to everyone', async () => {
    const env = await run({ company: 'Stripe', intro: true });
    const c = readCompany(env.data);
    expect(c.ways[0]?.person.displayName).toBe('Hannah Lindqvist');
    expect(env.summary).toContain('Start with Hannah Lindqvist');
    expect(env.summary).toContain('Hannah recruits at Stripe');
    const steps = cardSteps('find_routes', env);
    expect(steps[0]?.label).toMatch(/Hannah/);
    expect(steps.map((s) => s.label).join(' | ')).not.toMatch(/all \d|all three|to all/i);
  });

  it('McKinsey: someone with no title is never the headline', async () => {
    const env = await run({ company: 'McKinsey & Company', intro: true });
    const c = readCompany(env.data);
    expect(c.ways[0]?.person.displayName).toBe('Kwame Mensah');
    expect(env.summary).toContain('Start with Kwame Mensah');
    expect(env.summary).not.toContain('Elena');
    const steps = cardSteps('find_routes', env);
    expect(steps[0]?.label).toMatch(/Kwame/);
  });

  it('a student who knows everyone only slightly is told once, in words', async () => {
    const env = await run({ company: 'Google', intro: true });
    expect(env.summary).toMatch(/^You know all four only slightly\. Start with /);
    expect(env.summary.match(/only slightly/g)).toHaveLength(1);
  });
});

describe('the first day, through the tools (F-4 and F-1)', () => {
  it('who went quiet, with nobody written to yet, says why and what to ask next', async () => {
    const env = await execute('list_pipeline', { quietOnly: true }, makeCtx(user, { caller: 'llm' }));
    expect(env.summary).toBe(
      'Nobody has gone quiet, because you have not written to anyone yet. Ask what to do first.',
    );
    expect(env.summary).not.toMatch(/[—–!]/);
  });

  it('what should I do first is Today, which names the recruiter and has the draft ready', async () => {
    const env = await execute('get_today_brief', {}, makeCtx(user, { caller: 'llm' }));
    expect(env.summary).toContain('Start with Chloe Muller, University Recruiter at Google');
    expect(env.summary).not.toMatch(/[—–!]/);
  });
});
