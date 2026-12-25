import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';

/**
 * Asked for a message, the chat's card has it, to edit and send: also a card saved when Orbit still suggested a
 * warm-up instead, and the side panel a warm-up opens. The server is the in-memory fake: nothing reaches LinkedIn.
 */
const TIM = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d899';
const BROWSER_NOW = new Date('2026-10-06T10:00:00').getTime();

async function signedIn(page: Page) {
  const api = await withFakeApi(page);
  api.advance(BROWSER_NOW - Date.now());
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  const at = '2026-10-01T12:00:00.000Z';
  api.state.pages.push({
    changes: {
      people: [
        {
          id: TIM,
          displayName: 'Tim Wang',
          currentOrganizationRaw: 'Northwind',
          currentTitle: 'Analytics Lead',
          userId: api.state.user.id,
          linkedinUrl: 'https://www.linkedin.com/in/tim-wang',
          linkedinSlug: 'tim-wang',
          emails: [],
          sources: ['linkedin'],
          tieScore: 4,
          tieBand: 'faint',
          interactionCount: 0,
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
  });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto(`people/${TIM}`);
  await expect(page.getByRole('heading', { name: 'Tim Wang', level: 1 })).toBeVisible({ timeout: 30_000 });
  await page.goto('');
}

const ask = async (page: Page, text: string) => {
  await page.getByTestId('composer-input').fill(text);
  await page.keyboard.press('Enter');
};
const shot = async (page: Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
};

test('a message asked for in the chat, then the warm-up: both can be edited and sent where they show', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signedIn(page);
  await ask(page, 'draft a message to Tim Wang');
  const card = page.getByTestId('turn-assistant').last();
  await expect(card.getByRole('button', { name: /Send request to Tim/ })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('draft-warm-up-first')).toBeVisible();
  await shot(page, 'draft');

  await ask(page, 'Warm up Tim Wang first');
  const plan = page.getByTestId('warmup-plan-view').last();
  await expect(plan.getByTestId('warmup-send-now')).toBeVisible({ timeout: 30_000 });
  await expect(plan.getByTestId('warmup-plan-stop')).toBeVisible();
  await expect(plan.getByTestId('warmup-note')).toBeVisible();
  await expect(page.getByText(/The student|person's pipeline card/)).toHaveCount(0);
  await shot(page, 'warmup');
});

test('a card saved when a warm-up was suggested first: one press puts the message in it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signedIn(page);
  await ask(page, 'draft a message to Tim Wang');
  await expect(page.getByTestId('draft-warm-up-first')).toBeVisible({ timeout: 30_000 });
  // the answer as an older build kept it: a warm-up suggested, and no message written
  const changed = await page.evaluate(async (tim) => {
    let n = 0;
    for (const { name } of await indexedDB.databases()) {
      const open = await new Promise<IDBDatabase>((ok, no) => {
        const r = indexedDB.open(name!);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
      if (open.objectStoreNames.contains('chatActions')) {
        const tx = open.transaction(['chatActions', 'outbound'], 'readwrite');
        const actions = tx.objectStore('chatActions');
        const rows = await new Promise<Record<string, unknown>[]>((ok) => {
          const r = actions.getAll();
          r.onsuccess = () => ok(r.result);
        });
        for (const row of rows) {
          const env = row.envelope as { kind: string } | undefined;
          if (row.toolName !== 'create_draft' || env?.kind !== 'draft') continue;
          row.envelope = {
            kind: 'text',
            data: { choice: 'warmup', person: { id: tim, name: 'Tim Wang' } },
            summary: 'Warm up first?',
          };
          actions.put(row);
          n++;
        }
        tx.objectStore('outbound').clear();
        await new Promise((ok) => {
          tx.oncomplete = ok;
        });
      }
      open.close();
    }
    return n;
  }, TIM);
  expect(changed).toBe(1);
  await page.goto('');
  await page.getByRole('button', { name: 'Draft a message to Tim Wang', exact: true }).click();
  const write = page.getByTestId('write-here');
  await expect(write).toBeVisible({ timeout: 30_000 });
  await shot(page, 'old-card');
  await write.click();
  await expect(page.getByRole('button', { name: /Send request to Tim/ })).toBeVisible({ timeout: 30_000 });
  await expect(write).toHaveCount(0);
  await shot(page, 'old-card-written');
});
