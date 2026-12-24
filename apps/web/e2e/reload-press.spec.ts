import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';

/**
 * A press right before a reload. The first request for it never gets to the server (the page went away with it); the
 * next start finishes the press for the same draft, and the page never shows the message as still scheduled meanwhile.
 */

const DRAFT = '7d1f0c52-5b8e-4a55-9a43-2f1c3b7e9a10';
const PERSON = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
const AT = '2026-10-05T12:00:00.000Z';

async function oneScheduled(page: Page) {
  const api = await withFakeApi(page);
  api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
  api.state.user.onboarding = { completed_at: AT };
  api.state.user.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const draft = {
    id: DRAFT,
    personId: PERSON,
    chatId: null,
    goalId: null,
    channel: 'gmail' as const,
    kind: 'first_touch' as const,
    subject: 'Your talk on payments',
    body: 'Hi Ivy,\n\nWould you have 15 minutes next week for two questions about your team?\n\nBest,\nMaya',
    status: 'approved' as const,
    sendAt: '2026-10-09T15:00:00.000Z',
    pickedTime: true,
    sentAt: null,
    validator: null,
    generatedBy: 'template' as const,
    hooks: [],
    needsInput: [],
    createdAt: AT,
    updatedAt: AT,
  };
  api.state.drafts.set(DRAFT, { ...draft } as never);
  api.state.pages.push({
    changes: {
      people: [
        {
          id: PERSON,
          userId: api.state.user.id,
          displayName: 'Ivy Chen',
          firstName: 'Ivy',
          primaryEmail: 'ivy@example.com',
          emails: ['ivy@example.com'],
          sources: ['gmail'],
          tieScore: 20,
          tieBand: 'weak',
          interactionCount: 0,
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      drafts: [draft],
    },
  } as never);
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  await page.goto('inbox?tab=scheduled');
  await expect(page.getByTestId('scheduled-item')).toHaveCount(1, { timeout: 30_000 });
  /** the first request for this route is lost with the page: held, never handed to the server */
  const lose = async (route: string, before = Promise.resolve()) => {
    let lost = 0;
    await page.route(`**/__fake-orbit-api${route}`, async (r) => {
      if (lost++ === 0) return;
      await before;
      await r.fallback();
    });
    return () => lost;
  };
  const asked = (route: string) => api.calls.filter((c) => c.route === route);
  return { api, lose, asked };
}

test('Cancel on a scheduled email, then a reload at once: it is stopped on the server once and stays out of the list', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { api, lose, asked } = await oneScheduled(page);
  const tries = await lose('/drafts/cancel');
  await page.getByTestId('scheduled-cancel').click();
  await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  await expect.poll(tries).toBe(1);
  expect(asked('/drafts/cancel')).toHaveLength(0);
  // the server still says it is scheduled when the page comes back
  api.state.pages.push({ changes: { drafts: [api.state.drafts.get(DRAFT)] } } as never);
  await page.reload();
  await expect.poll(() => asked('/drafts/cancel').length, { timeout: 30_000 }).toBe(1);
  expect(asked('/drafts/cancel')[0]!.body.draftId).toBe(DRAFT);
  expect(api.state.drafts.get(DRAFT)!.status).toBe('cancelled');
  await expect(page.getByText('Nothing scheduled')).toBeVisible();
  await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  // one more start asks for nothing, and it is a draft to send again
  await page.goto('inbox');
  await expect(page.getByRole('main').getByText('Ivy Chen').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('main').getByText('Scheduled')).toHaveCount(0);
  expect(asked('/drafts/cancel')).toHaveLength(1);
});

test('Send now on a scheduled email, then a reload at once: it is asked for once more, for the same draft', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { lose, asked } = await oneScheduled(page);
  let letGo!: () => void;
  const tries = await lose('/drafts/approve', new Promise<void>((r) => (letGo = r)));
  await page.getByTestId('scheduled-send-now').click();
  await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  await expect.poll(tries).toBe(1);
  await page.reload();
  // on its way again: not in the list (the fake server's clock is ahead of the page's, so its answer is not looked at)
  await expect.poll(tries, { timeout: 30_000 }).toBe(2);
  await expect(page.getByText('Nothing scheduled')).toBeVisible();
  await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  letGo();
  await expect.poll(() => asked('/drafts/approve').length, { timeout: 30_000 }).toBe(1);
  expect(asked('/drafts/approve')[0]!.body).toMatchObject({ draftId: DRAFT, undoSec: 0 });
  await page.waitForTimeout(3000);
  expect(tries()).toBe(2);
});
