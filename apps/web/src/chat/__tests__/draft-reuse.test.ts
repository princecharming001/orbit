/**
 * "Write to Maya" with a referral ask already started reopens that draft: it never saves a second one of another kind
 * next to it (audit CA-13), and a plain "write to" says which kind it reopened.
 */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { makeCtx, NOW } from './helpers';

let user: User;
beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

const startedFor = async (personId: string) =>
  (await db.outbound.where('userId').equals(user.id).toArray()).filter(
    (o) => o.personId === personId && o.status === 'draft',
  );

describe('create_draft reuses what is already started', () => {
  it('a plain "write to" reopens the started draft, of whatever kind it is', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const maya = people.find((p) => p.displayName === 'Maya Chen')!;
    const before = await startedFor(maya.id);
    expect(before.length).toBeGreaterThan(0);
    const kind = before.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!.kind;
    const env = await execute('create_draft', { personId: maya.id }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    expect(env.summary).toMatch(/^Reopened the /);
    const after = await startedFor(maya.id);
    expect(after.map((o) => o.id).sort()).toEqual(before.map((o) => o.id).sort());
    expect(after.some((o) => o.kind === kind)).toBe(true);
  });

  it('the generic first message ("outreach") reopens it too, not a second draft', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const maya = people.find((p) => p.displayName === 'Maya Chen')!;
    const before = (await startedFor(maya.id)).length;
    const env = await execute('create_draft', { personId: maya.id, kind: 'outreach' }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    expect((await startedFor(maya.id)).length).toBe(before);
  });

  it('a started first message to someone already in touch is reopened, not joined by a check-in', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const maya = people.find((p) => p.displayName === 'Maya Chen')!;
    // the draft that is started for her is the generic first message
    const [open, ...rest] = await startedFor(maya.id);
    for (const o of rest) await db.outbound.delete(o.id);
    await db.outbound.update(open!.id, { kind: 'outreach' });
    for (const [input, label] of [
      [{ personId: maya.id, kind: 'outreach' }, 'asked for a first message'],
      [{ personId: maya.id }, 'asked to write to her'],
    ] as const) {
      const env = await execute('create_draft', input, makeCtx(user));
      expect(env.kind, `${label}: ${env.summary}`).toBe('draft');
      expect(
        (await startedFor(maya.id)).map((o) => o.id),
        label,
      ).toEqual([open!.id]);
    }
  });
});
