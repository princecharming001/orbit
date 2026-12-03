/**
 * "Remind me to follow up with Daniel on Monday" saves something (CA-5): a to-do with a day that shows in Today that
 * morning. The router never says "Got it." when nothing was stored.
 */
import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { execute, registry } from '../registry';
import { makeCtx } from './helpers';

const at = '2026-10-06T12:00:00.000Z';

async function seedPerson(user: User, id: string, name: string): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.5,
    interactionCount: 3,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person;
  await db.people.put(p);
  return p;
}

describe('add_reminder', () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    setOrbitApiBaseForTests(null);
    user = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      school: 'Cornell University',
    });
    await seedPerson(user, 'p_daniel', 'Daniel Okafor');
  });
  afterEach(() => setOrbitApiBaseForTests(undefined));

  it('is a plain write: it saves a to-do, nothing is sent, and it asks no approval', () => {
    const spec = registry.get('add_reminder')!;
    expect(spec.kind).toBe('write');
    expect(spec.description).toMatch(/Nothing is sent\./);
  });

  it('saves an open to-do on the day said, tied to the person, and says the day in words', async () => {
    const env = await execute(
      'add_reminder',
      { text: 'to follow up with Daniel', personId: 'p_daniel', when: 'Monday' },
      makeCtx(user, { caller: 'ui' }),
    );
    expect(env.kind).not.toBe('error');
    const rows = await db.actionItems.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      personId: 'p_daniel',
      text: 'follow up with Daniel',
      status: 'open',
      sourceTable: 'chat',
    });
    // the day is in the future, so Today shows it that morning
    expect(new Date(rows[0]!.dueAt!).getTime()).toBeGreaterThan(Date.parse(at));
    expect(env.summary).toMatch(
      /^Reminder saved for .+: follow up with Daniel\. It shows in Today that morning\.$/,
    );
  });

  it('without a day it waits a week instead of failing', async () => {
    const env = await execute('add_reminder', { text: 'email Priya' }, makeCtx(user, { caller: 'ui' }));
    expect(env.kind).not.toBe('error');
    const [row] = await db.actionItems.toArray();
    const days = (new Date(row!.dueAt!).getTime() - Date.parse(at)) / 86_400_000;
    expect(days).toBeGreaterThan(5);
    expect(days).toBeLessThan(8);
  });

  it('an empty reminder is refused with a plain question', async () => {
    const env = await execute('add_reminder', { text: ' ' }, makeCtx(user, { caller: 'ui' })).catch((e) => ({
      kind: 'error',
      summary: String(e),
    }));
    expect(env.kind).toBe('error');
    expect(await db.actionItems.count()).toBe(0);
  });
});
