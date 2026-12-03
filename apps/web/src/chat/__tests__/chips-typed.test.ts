/**
 * CA-11: every suggestion chip's label, and the words the chip puts in the thread, typed by hand, give the same answer
 * as the click. The chips that find (who to message today, a route to a company) must match exactly; the others are
 * listed with the tool they reach so a chip and its words cannot drift apart unseen.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs } from '../../integrations/prefs';
import { CHIPS, resolveChip } from '../agent/chips';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, routeUtterance } from '../agent/router';
import { registry } from '../registry';

const NOW = new Date('2026-10-06T14:00:00');
let userId: string;

const people: MatchablePerson[] = [
  {
    id: 'p1',
    displayName: 'Priya Patel',
    firstName: 'Priya',
    lastName: 'Patel',
    currentOrganizationRaw: 'Stripe',
    currentTitle: 'Product Manager',
    strength: 0.8,
    isHuman: true,
  },
];

const routerCtx = (targets: { id: string; name: string; priority?: number }[]): RouterContext => ({
  registry,
  people,
  companies: targets.map((t) => t.name),
  targets,
  nextChat: { personId: 'p1' },
  modeNote: 'Add your own key in Settings, Integrations to chat freely.',
  settingsHref: '/settings/integrations',
});

async function addTargets(names: string[]) {
  let i = 0;
  for (const nameRaw of names)
    await db.targetCompanies.add({
      id: `t${i++}`,
      userId,
      nameRaw,
      priority: (i <= 3 ? i : 3) as 1 | 2 | 3,
      status: 'researching',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    } as never);
}

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  const user = await createLocalUser({
    fullName: 'Sam Lee',
    firstName: 'Sam',
    school: 'Cornell',
    timezone: 'America/New_York',
  });
  userId = user.id;
});

const chip = (id: string) => CHIPS.find((c) => c.id === id)!;

/** What the chip runs, and what its label and its thread words reach when typed. */
async function both(id: string, targets: { id: string; name: string; priority?: number }[]) {
  const c = chip(id);
  const run = await resolveChip(c, registry, userId, NOW);
  const ctx = routerCtx(targets);
  return { run, byLabel: routeUtterance(c.label, ctx), byWords: routeUtterance(c.asUser, ctx) };
}

describe('the chips that find', () => {
  it('Who should I message today: the label and the words give the brief with the same line', async () => {
    const { run, byLabel, byWords } = await both('who-today', []);
    expect(run.tool).toBe('get_today_brief');
    expect(run.lead).toBeTruthy();
    for (const typed of [byLabel, byWords]) {
      expect(typed).toMatchObject({ kind: 'tool', tool: run.tool, input: run.input, lead: run.lead });
    }
  });

  it('Find a route to a company with several targets: the same choices', async () => {
    const names = ['Stripe', 'Ramp', 'Figma', 'Notion'];
    await addTargets(names);
    const targets = names.map((name, i) => ({ id: `t${i}`, name, priority: Math.min(i + 1, 3) }));
    const { run, byLabel, byWords } = await both('route', targets);
    expect(run.tool).toBe('offer_choices');
    expect((run.input as { options: unknown[] }).options).toHaveLength(3);
    for (const typed of [byLabel, byWords]) {
      expect(typed).toMatchObject({ kind: 'tool', tool: run.tool, input: run.input, lead: run.lead });
    }
  });

  it('Find a route to a company with one target runs that company', async () => {
    await addTargets(['Stripe']);
    const { run, byLabel, byWords } = await both('route', [{ id: 't0', name: 'Stripe', priority: 1 }]);
    expect(run).toMatchObject({ tool: 'find_routes', input: { company: 'Stripe' } });
    for (const typed of [byLabel, byWords]) {
      expect(typed).toMatchObject({ kind: 'tool', tool: 'find_routes', input: { company: 'Stripe' } });
    }
  });

  it('Find a route to a company with no targets says how to name one, typed or clicked', async () => {
    const { run, byLabel } = await both('route', []);
    expect(run.tool).toBe('open_page');
    expect(byLabel).toMatchObject({ kind: 'tool', tool: 'open_page', lead: run.lead });
  });
});

describe('every chip is typed to something the router answers', () => {
  it.each(CHIPS.map((c) => [c.id, c.label, c.asUser]))(
    '%s: "%s" and "%s" are not left unanswered',
    (_id, label, words) => {
      const ctx = routerCtx([{ id: 't0', name: 'Stripe', priority: 1 }]);
      for (const typed of [label, words]) {
        const r = routeUtterance(typed!, ctx);
        // a tool, or a plain reply: never the refusal that says the router did not understand
        expect(r.kind, `${typed}: ${JSON.stringify(r)}`).not.toBe('refuse');
      }
    },
  );
});
