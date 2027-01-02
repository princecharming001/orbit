import { beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import type { AccountUser } from '../integrations/orbitApi';
import { createLocalUser, ONBOARDING_DONE_STEP } from './account';
import { AFTER_GOOGLE_STEP, adoptAccountUser } from './accountMode';
import { setFeatureForTests } from './features';

const account = (patch: Partial<AccountUser> = {}): AccountUser => ({
  id: '11111111-1111-4111-8111-111111111111',
  email: 'sam@cornell.edu',
  fullName: 'Sam Lee',
  firstName: 'Sam',
  lastName: 'Lee',
  avatarUrl: null,
  school: 'Cornell University',
  gradYear: 2027,
  timezone: 'America/New_York',
  autonomyLevel: 1,
  settings: {},
  onboarding: {},
  createdAt: '2026-10-01T00:00:00Z',
  ...patch,
});

describe('logging in with Google', () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it('a new account starts setup after the Google step', async () => {
    const u = await adoptAccountUser(account());
    expect(u.onboardingCompletedAt).toBeUndefined();
    expect(u.onboardingStep).toBe(AFTER_GOOGLE_STEP);
  });

  it('a new account lands on Welcome, with its Gmail and Calendar buttons, where logging in connects neither', async () => {
    setFeatureForTests('google_via_composio', true);
    try {
      expect((await adoptAccountUser(account())).onboardingStep).toBe(1);
    } finally {
      setFeatureForTests('google_via_composio', undefined);
    }
  });

  it('an account that finished setup on another device goes straight to Orbit', async () => {
    const u = await adoptAccountUser(account({ onboarding: { completed_at: '2026-10-05T12:00:00Z' } }));
    expect(u.onboardingCompletedAt).toBe('2026-10-05T12:00:00Z');
    expect(u.onboardingStep).toBe(ONBOARDING_DONE_STEP);
  });

  it('takes the student’s own limits from the server, and none of the autopilot settings an older build stored', async () => {
    const u = await adoptAccountUser(
      account({
        settings: {
          auto_kinds: ['bump', 'thank_you', 'not_a_kind'],
          autopilot_mode: 'assist',
          autopilot_paused_until: '2026-11-03T00:00:00.000Z',
          daily_send_cap_gmail: 8,
          daily_send_cap_linkedin: 4,
        },
      }),
    );
    const s = (await db.settings.get(u.id))! as unknown as Record<string, unknown>;
    expect(s.autoKinds).toBeUndefined();
    expect(s.autopilotMode).toBeUndefined();
    expect(s.autopilotPausedUntil).toBeUndefined();
    expect(s.autonomyLevel).toBeUndefined();
    expect(s.dailySendCapGmail).toBe(8);
    expect(s.dailySendCapLinkedin).toBe(4);
    // an account that never chose: the browser's defaults stand
    const plain = await adoptAccountUser(
      account({ id: '22222222-2222-4222-8222-222222222222', settings: {} }),
    );
    const p = (await db.settings.get(plain.id))!;
    expect(p.dailySendCapGmail).toBeGreaterThan(0);
  });

  it('takes the writing style the server learned on its own: where this device has none, a smaller one, or an older one', async () => {
    const card = (n: number, hi: string) => ({
      greetingPatterns: [hi],
      signoffs: ['Thanks,\nSam'],
      formality: 0.4,
      avgSentenceWords: 12,
      avgMessageWords: 60,
      contractions: true,
      exclamationsPerMessage: 0,
      emoji: false,
      characteristicPhrases: [],
      avoid: [],
      notes: '',
      builtFromCount: n,
      version: 2,
      sources: { email: Math.min(n, 60), linkedin: Math.max(0, n - 60) },
    });
    const learnedAt = new Date(Date.now() - 60_000).toISOString();
    // a device with no card takes it: nobody pressed a button on any device
    const u = await adoptAccountUser(
      account({ settings: { style_card: card(120, 'Hi {first},'), voice_relearned_at: learnedAt } }),
    );
    expect((await db.styles.get(u.id))!.card.sources).toEqual({ email: 60, linkedin: 60 });
    // the same size, learned again on the server since this device took it: the newer one comes down
    const later = new Date(Date.now() + 60_000).toISOString();
    await adoptAccountUser(
      account({ settings: { style_card: card(120, 'Hey {first},'), voice_relearned_at: later } }),
    );
    expect((await db.styles.get(u.id))!.card.greetingPatterns).toEqual(['Hey {first},']);
    // an older look on the server never replaces what this device has
    await adoptAccountUser(
      account({ settings: { style_card: card(120, 'Dear {first},'), voice_relearned_at: learnedAt } }),
    );
    expect((await db.styles.get(u.id))!.card.greetingPatterns).toEqual(['Hey {first},']);
    // and what the student set by hand here always stays
    const mine = (await db.styles.get(u.id))!;
    await db.styles.put({ ...mine, card: { ...mine.card, custom: true, greetingPatterns: ['Yo {first},'] } });
    await adoptAccountUser(
      account({
        settings: {
          style_card: card(120, 'Hi {first},'),
          voice_relearned_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
      }),
    );
    expect((await db.styles.get(u.id))!.card.greetingPatterns).toEqual(['Yo {first},']);
  });

  it('logging in from the demo carries nothing of the sample student over', async () => {
    await createLocalUser({
      id: 'demo-user',
      school: 'Demo University',
      onboardingStep: ONBOARDING_DONE_STEP,
      onboardingCompletedAt: '2026-10-01T00:00:00Z',
    });
    await setCurrentUserId('demo-user');
    const u = await adoptAccountUser(account({ school: null }));
    expect(u.onboardingCompletedAt).toBeUndefined();
    expect(u.school).toBe('');
  });

  it('keeps what the student typed before signing in, but never that setup is done: the pay step is still ahead', async () => {
    const mine = await createLocalUser({
      school: 'Cornell University',
      graduationYear: 2028,
      onboardingStep: ONBOARDING_DONE_STEP,
      onboardingCompletedAt: '2026-10-01T00:00:00Z',
    });
    await setCurrentUserId(mine.id);
    const u = await adoptAccountUser(account({ school: null, gradYear: null }));
    expect(u).toMatchObject({ school: 'Cornell University', graduationYear: 2028 });
    expect(u.onboardingCompletedAt).toBeUndefined();
    expect(u.onboardingStep).toBe(AFTER_GOOGLE_STEP);
  });

  it('a second account in the same browser takes nothing from the first', async () => {
    await adoptAccountUser(account({ onboarding: { completed_at: '2026-10-05T12:00:00Z' } }));
    const other = await adoptAccountUser(
      account({ id: '22222222-2222-4222-8222-222222222222', email: 'kim@umich.edu', school: null }),
    );
    expect(other.school).toBe('');
    expect(other.onboardingCompletedAt).toBeUndefined();
    expect(other.onboardingStep).toBe(AFTER_GOOGLE_STEP);
  });
});
