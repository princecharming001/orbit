/**
 * CH-20 and CH-21: a write says what it did in one plain sentence the student can read (no setting name, no raw date,
 * no list of field names), and a change they might not have meant (how they know someone, a chat moved) carries an
 * Undo that puts it back.
 */
import type { CoffeeChat, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { execute } from '../registry';
import type { ResultEnvelope } from '../types';
import { ResultCard } from '../ui/cards/ResultCard';
import { readSaid, readSettings, readUndo } from '../ui/cards/shapes';
import { cardSteps } from '../ui/cards/steps';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, nextToolUseId } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-10-06T12:00:00.000Z';

async function addPerson(
  user: User,
  id: string,
  name: string,
  stage?: CoffeeChat['stage'],
  extra: Partial<Person> = {},
): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [`${first!.toLowerCase()}@example.com`],
    primaryEmail: `${first!.toLowerCase()}@example.com`,
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    ...extra,
  } as Person;
  await db.people.put(p);
  if (stage)
    await db.chats.put({
      id: `c_${id}`,
      userId: user.id,
      personId: id,
      stage,
      stageEnteredAt: at,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: at,
      updatedAt: at,
    } as CoffeeChat);
  return p;
}

let user: User;
beforeEach(async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
});
afterEach(() => setOrbitApiBaseForTests(undefined));

const run = (name: string, input: Record<string, unknown>) =>
  execute(name, input, makeCtx(user, { toolUseId: nextToolUseId() }));

/** the plain-words rules for anything the student reads */
const plain = (s: string | undefined) => {
  expect(s).toBeTruthy();
  expect(s).not.toMatch(/[—–!]/);
  expect(s).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(s).not.toMatch(/\b[a-z]+[A-Z][a-zA-Z]*\b/);
};

describe('one plain sentence for what a write did (CH-20)', () => {
  it('profile, goals, style and schedule name the things changed in words, and the card shows no field dump', async () => {
    const profile = await run('update_settings', {
      section: 'profile',
      school: 'Cornell',
      graduationYear: 2027,
    });
    expect(profile.kind).toBe('settings');
    expect(profile.summary).toBe('Updated your school and graduation year.');
    plain(profile.summary);
    expect(readSettings(profile.data)).toEqual([]);

    const goals = await run('update_settings', {
      section: 'goals',
      cycleLabel: 'Summer 2027 internship',
      targetRoles: ['Analyst'],
    });
    expect(goals.summary).toMatch(/^Updated your recruiting cycle and roles\./);
    plain(goals.summary);
    expect(readSettings(goals.data)).toEqual([]);

    const style = await run('update_settings', { section: 'style', tonePreset: 'direct' });
    expect(style.summary).toBe('Your messages will sound direct.');
    expect(readSettings(style.data)).toEqual([]);

    const schedule = await run('update_settings', {
      section: 'schedule',
      schedulingLink: 'https://cal.com/alex/20min',
    });
    expect(schedule.summary).toBe('Your scheduling link is saved.');
    expect(readSettings(schedule.data)).toEqual([]);
  });

  it('a limit asks and answers in the student own words, and says when it kept the number inside what is allowed', async () => {
    const ask = await run('update_limits', { maxBumps: 0, weeklyOutreachTarget: 6 });
    expect(ask.kind).toBe('needs_confirmation');
    expect(ask.summary).toMatch(/Set your goal to 6 first messages a week\./);
    expect(ask.summary).toMatch(/Send no follow-ups when someone does not reply\./);
    plain(ask.summary);
    const done = await execute(
      'update_limits',
      { maxBumps: 0, weeklyOutreachTarget: 6 },
      makeCtx(user, { confirmation: ask.confirmationId, toolUseId: ask.confirmationId }),
    );
    expect(done.kind).toBe('settings');
    expect(done.summary).toMatch(/Your goal is 6 first messages a week\./);
    expect(done.summary).toMatch(/Orbit sends no follow-ups\./);
    plain(done.summary);
    expect(readSettings(done.data)).toEqual([]);

    const big = await run('update_limits', { dailySendCapGmail: 100 });
    const clamped = await execute(
      'update_limits',
      { dailySendCapGmail: 100 },
      makeCtx(user, { confirmation: big.confirmationId, toolUseId: big.confirmationId }),
    );
    expect(clamped.summary).toBe(
      'Orbit sends at most 15 emails a day. Orbit kept that inside what is allowed.',
    );
  });

  it('a target company says where it stands, and its deadline as a day, never 2026-10-18', async () => {
    await run('manage_target_company', { action: 'add', names: 'Stripe' });
    const target = (await db.targetCompanies.toArray())[0]!;
    const status = await run('manage_target_company', {
      action: 'set_status',
      targetId: target.id,
      status: 'applied',
    });
    expect(status.summary).toMatch(/^Marked Stripe as applied\./);
    plain(status.summary);
    expect(readSettings(status.data)).toEqual([]);
    const due = await run('manage_target_company', {
      action: 'set_deadline',
      targetId: target.id,
      deadline: '2026-10-18',
    });
    expect(due.summary).toBe("Stripe's deadline is Oct 18.");
  });

  it('a phone number is read back the way a student writes it', async () => {
    const env = await run('save_phone', { phone: '+1 (415) 555-0123' });
    expect(env.summary).toBe(
      'Saved your number, (415) 555-0123. Orbit will text you when your network is ready.',
    );
    plain(env.summary);
  });

  it('a new goal says it was added with its date as a day, and the card carries the same sentence once', async () => {
    const env = await run('set_goal', {
      kind: 'recruiting',
      title: 'Land a summer analyst offer',
      organizations: ['Evercore'],
      dueAt: '2026-12-01',
    });
    expect(env.kind).toBe('list');
    expect(env.summary).toBe(
      'Added to your goals: Land a summer analyst offer (Evercore), by Dec 1. You have 1 active goal.',
    );
    plain(env.summary);
    expect(readSaid(env.data)).toBe(env.summary);
  });

  it('adding someone by hand says who and where they work, as one sentence', async () => {
    const asked = await execute(
      'add_person',
      { name: 'Priya Shah', title: 'Analyst', company: 'Evercore', email: 'priya@evercore.com' },
      makeCtx(user, { caller: 'llm' }),
    );
    expect(asked.kind).toBe('needs_confirmation');
    const done = await execute(
      'add_person',
      { name: 'Priya Shah', title: 'Analyst', company: 'Evercore', email: 'priya@evercore.com' },
      makeCtx(user, { confirmation: asked.confirmationId, toolUseId: nextToolUseId() }),
    );
    expect(readSaid(done.data)).toBe('Added Priya Shah, Analyst at Evercore, to To contact.');
    expect(done.summary).toMatch(/^Added Priya Shah, Analyst at Evercore, to To contact\./);
  });

  it('"mark Omar as a mentor" answers "Marked Omar as a mentor." and "Alum" reads "an alum"', async () => {
    const omar = await addPerson(user, 'p_omar', 'Omar Haddad');
    const env = await run('update_person', { personId: omar.id, relationshipType: 'mentor' });
    expect(readSaid(env.data)).toBe('Marked Omar as a mentor.');
    expect(env.summary).toBe('Marked Omar as a mentor.');
    const alum = await run('update_person', { personId: omar.id, relationshipType: 'alumni' });
    expect(alum.summary).toBe('Marked Omar as an alum.');
  });

  it('the said line shows once above the card in the thread', async () => {
    const omar = await addPerson(user, 'p_omar', 'Omar Haddad', undefined, {
      currentTitle: 'Associate',
      currentOrganizationRaw: 'Lazard',
    });
    const env = await run('update_person', { personId: omar.id, relationshipType: 'mentor' });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 'toolu_said',
      toolName: 'update_person',
      envelope: env,
      status: 'done',
    };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ResultCard
            block={block}
            actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
          />
        </MemoryRouter>,
      );
    });
    const said = host.querySelectorAll('[data-testid="result-said"]');
    expect(said).toHaveLength(1);
    expect(said[0]!.textContent).toBe('Marked Omar as a mentor.');
    // their role reads "title, organization", not the title alone
    expect(host.textContent).toContain('Associate · Lazard');
    act(() => root.unmount());
    host.remove();
  });

  it('a result with nothing to say adds no line', () => {
    expect(readSaid({ ui: { title: 'x' } })).toBeUndefined();
    expect(readSaid(undefined)).toBeUndefined();
  });
});

describe('Undo for a change made by mistake (CH-21)', () => {
  it('how they know someone: Undo is the first step and puts the old answer back', async () => {
    const omar = await addPerson(user, 'p_omar', 'Omar Haddad', 'outreach_sent', {
      relationshipType: 'peer',
    });
    const env = await run('update_person', { personId: omar.id, relationshipType: 'mentor' });
    expect(readUndo(env.data)).toEqual({
      tool: 'update_person',
      input: { personId: 'p_omar', relationshipType: 'peer' },
    });
    const steps = cardSteps('update_person', env);
    expect(steps[0]).toMatchObject({
      label: 'Undo',
      run: { tool: 'update_person', input: { personId: 'p_omar', relationshipType: 'peer' } },
    });
    expect(steps[0]!.run!.done).not.toMatch(/[—–!]/);
    await run(steps[0]!.run!.tool, steps[0]!.run!.input as Record<string, unknown>);
    expect((await db.people.get('p_omar'))?.relationshipType).toBe('peer');
  });

  it('marking someone as what they already are offers no Undo', async () => {
    const omar = await addPerson(user, 'p_omar', 'Omar Haddad', undefined, { relationshipType: 'mentor' });
    const env = await run('update_person', { personId: omar.id, relationshipType: 'mentor' });
    expect(readUndo(env.data)).toBeUndefined();
    expect(cardSteps('update_person', env).map((s) => s.label)).not.toContain('Undo');
  });

  it('a chat moved to Scheduled with no time: Undo moves it back, and no prep is offered yet', async () => {
    await addPerson(user, 'p_dan', 'Daniel Park', 'replied');
    const env = await run('move_pipeline_stage', { personId: 'p_dan', stage: 'scheduled' });
    expect(env.kind).toBe('pipeline');
    expect(readSaid(env.data)).toMatch(/^Moved Daniel to Scheduled\. When is the chat\?/);
    const steps = cardSteps('move_pipeline_stage', env);
    expect(steps[0]).toMatchObject({ label: 'Undo', run: { tool: 'undo_stage_move' } });
    expect(steps.map((s) => s.label.toLowerCase()).join(' ')).not.toMatch(/prep/);
    const back = await run(steps[0]!.run!.tool, steps[0]!.run!.input as Record<string, unknown>);
    expect(back.kind).not.toBe('error');
    expect((await db.chats.get('c_p_dan'))?.stage).toBe('replied');
  });

  it('every Undo names a real tool with an input it accepts', async () => {
    const { registry } = await import('../registry');
    await addPerson(user, 'p_omar', 'Omar Haddad', 'replied', { relationshipType: 'peer' });
    const changed = await run('update_person', { personId: 'p_omar', relationshipType: 'mentor' });
    const moved = await run('move_pipeline_stage', { personId: 'p_omar', stage: 'scheduled' });
    for (const env of [changed, moved] as ResultEnvelope[]) {
      const undo = cardSteps('x', env).find((s) => s.label === 'Undo')!;
      expect(undo, env.summary).toBeDefined();
      const spec = registry.get(undo.run!.tool);
      expect(spec).toBeDefined();
      expect(spec!.input.safeParse(undo.run!.input).success).toBe(true);
    }
  });
});
