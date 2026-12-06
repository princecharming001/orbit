/**
 * Warm-ups with Orbit's own running of them switched off (AUTO_WARMUP_ENABLED in core, docs/pacing.md): on an account
 * with LinkedIn connected, nothing is handed to Orbit's server; the one click starts the steps by hand and says so; a
 * run the server still has as running shows as handed back, the steps left the student's. The server is the in-memory
 * fake; nothing reaches LinkedIn.
 *
 * The switch is ON in the live version since the owner's change of rule ("LinkedIn never sends on its own, except
 * Connect on click, the warm-up the student started (profile view, like, and its connection request), the follow-up
 * 5 to 15 minutes after an accept, and student-approved paced sends"). This file used to pin it off; it now forces it
 * off with a mock, so the off path stays working for the day the switch is turned back.
 */
import type { Person, User, WarmUpRun } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { refreshSyncStatus } from './serverSync';
import { autoWarmUpMode, goAutoWarmUp, orbitRunsWarmUp, previewAutoWarmUp } from './warmupAuto';
import { applyWarmUpRuns } from './warmupMirror';
import { refusalNotice, startWarmUpOneClick } from './warmupOneClick';

vi.mock('@orbit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core')>()),
  AUTO_WARMUP_ENABLED: false,
}));

const AT = '2026-11-16T15:00:00.000Z';
const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';

const person = (userId: string): Person =>
  ({
    id: P,
    userId,
    displayName: 'Priya Rao',
    firstName: 'Priya',
    lastName: 'Rao',
    nameNormalized: 'priya rao',
    emails: [],
    linkedinSlug: 'priya-rao',
    linkedinUrl: 'https://www.linkedin.com/in/priya-rao',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  }) as Person;

describe('warm-ups by hand, on an account with LinkedIn connected', () => {
  let api: FakeOrbitApi;
  let user: User;

  beforeEach(async () => {
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
    user = (await db.users.get(signedIn.user.id))!;
    api.state.linkedin.status = 'active';
    api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
    await refreshSyncStatus();
    await db.people.put(person(user.id));
  });
  afterEach(async () => {
    setConnectorsMockForTests(undefined);
    await leaveFakeApi();
  });

  it('the live version ships with the switch on (it was off until the owner changed the rule)', async () => {
    const real = await vi.importActual<typeof import('@orbit/core')>('@orbit/core');
    expect(real.AUTO_WARMUP_ENABLED).toBe(true);
    // pacing of messages stays off: only the warm-up the student started runs on its own
    expect(real.PACING_ENABLED).toBe(false);
  });

  it('Orbit runs nothing: no mode, no preview, no start, and the server is never asked', async () => {
    expect(await autoWarmUpMode(user)).toBeUndefined();
    expect(await previewAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'off' });
    expect(await goAutoWarmUp(user, P)).toMatchObject({ ok: false, reason: 'off' });
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toEqual([]);
    // no "Turn on" for a setting the student cannot see
    expect(refusalNotice({ ok: false, reason: 'off', message: '' }, 'Priya')).toEqual({
      text: 'The warm-up steps are yours to do.',
      tone: 'neutral',
    });
  });

  it('the one click starts the steps by hand, says so, and offers nothing to turn on', async () => {
    expect(await orbitRunsWarmUp(user, P)).toBe(true);
    const r = await startWarmUpOneClick(user, P);
    expect(r.kind).toBe('manual');
    expect(r.notice).toEqual({ text: 'Warm-up started. The steps are yours to do.', tone: 'good' });
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toBeUndefined();
    // the same two days, ending with the connection request
    expect(chat.warmUp?.actions.map((a) => a.kind)).toEqual([
      'view_profile',
      'react_post',
      'comment_post',
      'connect',
    ]);
    const days = new Set(chat.warmUp!.actions.map((a) => a.dueAt.slice(0, 10)));
    expect(days.size).toBeLessThanOrEqual(2);
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toEqual([]);
  });

  it('a run the server still has as running shows as handed back, the steps left the student own', async () => {
    await startWarmUpOneClick(user, P);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    const due = (d: number) => new Date(Date.parse(AT) + d * 86_400_000).toISOString();
    const run = {
      id: 'run_before_the_switch',
      userId: user.id,
      personId: P,
      status: 'running',
      comment: null,
      steps: [
        { id: 's0', seq: 0, kind: 'view_profile', dueAt: due(0), status: 'done', attempts: 1, ranAt: due(0) },
        { id: 's1', seq: 1, kind: 'react_post', dueAt: due(2), status: 'pending', attempts: 0 },
        { id: 's2', seq: 2, kind: 'comment_post', dueAt: due(3), status: 'pending', attempts: 0 },
      ],
      startedAt: new Date(Date.parse(chat.warmUp!.startedAt) + 1000).toISOString(),
      readyAt: due(4),
      updatedAt: due(0),
    } as WarmUpRun;
    expect(await applyWarmUpRuns(user.id, [run])).toEqual([chat.id]);
    const after = (await db.chats.get(chat.id))!;
    expect(after.stage).toBe('warming');
    expect(after.warmUp?.auto).toMatchObject({ runId: run.id, status: 'stopped', stopReason: 'by_hand' });
    // the view Orbit ran is done; the like and the comment are open for the student, with their links
    const open = after.warmUp!.actions.filter((a) => !a.doneAt && !a.skippedAt).map((a) => a.kind);
    expect(open).toEqual(['react_post', 'comment_post']);
    expect(after.warmUp!.actions.find((a) => a.kind === 'view_profile')?.doneAt).toBeTruthy();
  });
});
