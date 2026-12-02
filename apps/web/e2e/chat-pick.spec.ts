import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

const composer = (page: Page) => page.getByTestId('composer-input');
async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer(page).fill(text);
  await page.keyboard.press('Enter');
}

/** The people on a list of search results can be picked, and the picked ones get warm routes in one card. */
test.describe('Picking people on a card', () => {
  test('a LinkedIn search: pick two, Add and find routes adds them and shows the best way in to each', async ({
    page,
  }) => {
    await loadDemo(page);
    // live LinkedIn in the demo is the mock connector: connect it so the search can run
    await ask(page, 'Connect my LinkedIn.');
    const widget = page.getByTestId('setup-linkedin');
    await expect(widget).toBeVisible();
    await widget.getByTestId('linkedin-live-connect').click();
    await expect(widget.getByTestId('linkedin-live-connected')).toContainText('Synced live', {
      timeout: 20_000,
    });
    await ask(page, 'find me mentors at Stripe');
    const list = page.getByTestId('result-list').last();
    await expect(list).toBeVisible({ timeout: 20_000 });
    const boxes = list.getByTestId('pick-person');
    await expect(boxes.first()).toBeVisible();
    expect(await boxes.count()).toBeGreaterThan(1);
    // nothing picked yet: no count, the usual next steps stay
    await expect(list.getByTestId('selection-count')).toHaveCount(0);
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await expect(list.getByTestId('selection-count')).toHaveText('2 picked');
    // the checkbox labels name the people picked ("Pick Dana Lee")
    const names = (await boxes.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? '')))
      .slice(0, 2)
      .map((t) => t.replace(/^Pick /, '').trim());
    // picking someone not in Orbit yet says Add on the button: pressing it is the choice to add them
    const turns = await page.getByTestId('turn-user').count();
    await list.getByTestId('selection-step').filter({ hasText: 'Add and find routes' }).click();
    // plan 42: they are added and one card with both opens beside the chat, with no new message in the thread
    const card = page.getByTestId('panel').getByTestId('result-routes_many');
    await expect(card).toBeVisible({ timeout: 30_000 });
    expect(await page.getByTestId('turn-user').count()).toBe(turns);
    const rows = card.getByTestId('routes-many-person');
    await expect(rows).toHaveCount(2);
    for (const name of names) await expect(card).toContainText(name.split(' ')[0]!);
    // each person offers the one step to take
    await expect(rows.first().getByTestId('routes-primary')).toBeVisible();
    // save is not add: they are in People, and finding routes put nobody on the pipeline
    await page.goto('people?view=list');
    for (const name of names) await expect(page.getByRole('link', { name }).first()).toBeVisible();
    await page.goto('people?view=board');
    await expect(page.locator('[data-testid^="chat-card-"]').first()).toBeVisible();
    for (const name of names)
      await expect(page.locator('[data-testid^="chat-card-"]').filter({ hasText: name })).toHaveCount(0);
  });

  test('a people card: pick both, Find warm routes answers with one card', async ({ page }) => {
    await loadDemo(page);
    await ask(page, 'who do I know at Stripe');
    const card = page.getByTestId('result-company').last();
    await expect(card).toBeVisible({ timeout: 20_000 });
    await ask(page, 'find warm routes to each of: Priya Ahmed and Elena Garcia');
    const many = page.getByTestId('result-routes_many').last();
    await expect(many).toBeVisible({ timeout: 30_000 });
    await expect(many.getByTestId('routes-many-person')).toHaveCount(2);
    await expect(many).toContainText('Priya');
    await expect(many).toContainText('Elena');
  });
});
