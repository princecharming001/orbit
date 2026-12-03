/**
 * Account steps in plain words (audit CA-22): disconnecting Google when it is not connected says so with no Approve and
 * Cancel to press, and the wipe of everything is asked twice, the second time in plain words.
 */
import type { User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { routeUtterance } from '../agent/router';
import { execute, registry } from '../registry';
import { makeCtx } from './helpers';

describe('account steps in plain words', () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    setOrbitApiBaseForTests(null);
    user = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      school: 'Cornell University',
    });
  });
  afterEach(() => setOrbitApiBaseForTests(undefined));

  it('"disconnect gmail" with Google not connected is a sentence, never an Approve card', async () => {
    const env = await execute('disconnect_google', {}, makeCtx(user, { caller: 'router' }));
    expect(env.kind).toBe('text');
    expect(env.confirmationId).toBeUndefined();
    expect(env.summary).toBe('Google is not connected, so there is nothing to disconnect.');
  });

  it('the wipe card says "your AI key", not "the Anthropic key"', async () => {
    const env = await execute('delete_all_data', {}, makeCtx(user, { caller: 'router' }));
    expect(env.kind).toBe('needs_confirmation');
    expect(env.summary).toMatch(/your AI key/);
    expect(env.summary).not.toMatch(/Anthropic/);
    expect(env.summary).toMatch(/cannot be undone/);
  });
});

const ctx = {
  registry,
  people: [],
  companies: [],
  cards: [],
  drafts: [],
  modeNote: 'x',
  settingsHref: '/settings/integrations',
};

describe('"delete my data" asks twice before the Approve card', () => {
  it('first a plain warning with three choices, and nothing is deleted', () => {
    const r = routeUtterance('delete my data', ctx);
    expect(r).toMatchObject({ kind: 'tool', tool: 'offer_choices' });
    if (r.kind !== 'tool') return;
    expect(r.lead).toMatch(/erases everything Orbit keeps in this browser/);
    expect(r.lead).toMatch(/cannot be undone/);
    expect((r.input.options as { label: string }[]).map((o) => o.label)).toEqual([
      'Export my data first',
      'Yes, delete everything',
      'Keep my data',
    ]);
  });

  it('only the second, plainer yes reaches the tool (whose card asks once more)', () => {
    expect(routeUtterance('Yes, delete everything now', ctx)).toMatchObject({
      kind: 'tool',
      tool: 'delete_all_data',
    });
  });

  it('"Keep my data" leaves it all', () => {
    expect(routeUtterance('Keep my data', ctx)).toMatchObject({
      kind: 'text',
      text: 'Okay. Nothing was deleted.',
    });
  });

  it('"erase everything" is asked the same way', () => {
    expect(routeUtterance('erase everything', ctx)).toMatchObject({ kind: 'tool', tool: 'offer_choices' });
  });
});
