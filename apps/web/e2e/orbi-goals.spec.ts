import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/** The questions Orbi asks once, the ring that fills, and the one time a day it leans out of its corner. */
async function open(page: Page, before?: () => void, ask = true) {
  if (before) await page.addInitScript(before);
  await page.addInitScript((on) => {
    const w = window as unknown as { __ORBIT_DEMO_FEATURES__?: string[]; __ORBIT_GOALS__?: string };
    if (on) w.__ORBIT_GOALS__ = 'on';
    Object.defineProperty(w, '__ORBIT_DEMO_FEATURES__', {
      get: () => ['roles', 'comments', 'mascot'],
      set: () => undefined,
    });
  }, ask);
  await loadDemo(page);
  await expect(page.getByTestId('mascot-button')).toBeVisible();
}
const talk = (page: Page) => page.getByTestId('goal-talk');
const shot = async (page: Page, name: string) => {
  // for looking at: ORBI_SHOTS=dir keeps a picture of each step
  if (!process.env.ORBI_SHOTS) return;
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${process.env.ORBI_SHOTS}/${name}.png` });
};
const goalOf = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('orbit:goal:demo-user') ?? 'null'));

test('asks its five questions the first time it is pressed, one at a time', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'hope');
  await shot(page, '1-hope');
  await page.getByTestId('goal-internship').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'field');
  await shot(page, '2-field');
  // the likely cycle is picked already
  await expect(talk(page).locator('[data-testid^="goal-cycle"][aria-pressed="true"]')).toHaveCount(1);
  // to change the field, it is picked first and the cycle asked after; the way on is always in view
  await page.getByTestId('goal-field-change').click();
  await expect(page.getByTestId('goal-question')).toHaveText('What kind of work are you going for?');
  await expect(page.getByTestId('goal-next')).toBeInViewport({ ratio: 1 });
  await shot(page, '2b-change');
  await page.getByTestId('goal-back').click();
  await expect(page.getByTestId('goal-question')).toContainText('Still right?');
  await page.getByTestId('goal-next').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'habits');
  // nothing picked is nothing to go on with
  await expect(page.getByTestId('goal-next')).toBeDisabled();
  await page.getByTestId('goal-three').click();
  await page.getByTestId('goal-one').click();
  await expect(page.getByTestId('goal-three')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('goal-followUp').click();
  await shot(page, '3-habits');
  await page.getByTestId('goal-next').click();
  for (const d of [0, 1, 2, 3]) await page.getByTestId(`goal-day-${d}`).click();
  await shot(page, '4-days');
  // back keeps what was picked
  await page.getByTestId('goal-back').click();
  await expect(page.getByTestId('goal-one')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('goal-next').click();
  await expect(talk(page).locator('.goal-day[aria-pressed="true"]')).toHaveCount(4);
  await page.getByTestId('goal-next').click();
  await page.getByTestId('goal-nerves').click();
  await shot(page, '5-blocks');
  await page.getByTestId('goal-next').click();
  await expect(page.getByTestId('goal-question')).toContainText('Monday to Thursday');
  await shot(page, '6-back');
  await page.getByTestId('goal-next').click();
  await expect(talk(page)).toHaveCount(0);
  await expect(page.getByTestId('mascot-panel')).toContainText(/ring fills up|fills up as you go/);
  await shot(page, '7-done');
  expect(await goalOf(page)).toMatchObject({
    hope: 'internship',
    habits: ['one', 'followUp'],
    days: [0, 1, 2, 3],
    blocks: ['nerves'],
  });
  // the pinned day is one they picked: the ring shows what is done of it
  await expect(page.getByTestId('mascot-button')).toHaveAttribute('data-share', /^0\.\d\d$/);
  // never asked twice
  await page.reload();
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-opener')).toBeVisible();
  await expect(talk(page)).toHaveCount(0);
  // and changed by saying so, from the first question, with nothing to put off
  await page.getByTestId('mascot-input').fill('change my goal');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(talk(page)).toHaveAttribute('data-step', 'hope');
  await expect(page.getByTestId('goal-later')).toHaveCount(0);
  await expect(page.getByTestId('goal-internship')).toHaveAttribute('aria-pressed', 'true');
});

test('the questions wait: put off, closed half way, or asked something else', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await page.getByTestId('goal-other').click();
  await page.getByTestId('goal-words').pressSequentially('a mentor');
  await shot(page, '1b-other');
  await page.getByTestId('goal-words').press('Enter');
  await expect(talk(page)).toHaveAttribute('data-step', 'field');
  await page.getByTestId('goal-next').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
  await page.getByTestId('mascot-button').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'habits');
  // something else first: it is answered, and the questions step aside
  await page.getByTestId('mascot-input').fill('take me to the map');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(page).toHaveURL(/\/map/);
  await expect(talk(page)).toHaveCount(0);
});

test('put off twice, it does not ask again', async ({ page }) => {
  await open(page);
  for (const n of [1, 2]) {
    await page.getByTestId('mascot-button').click();
    await page.getByTestId('goal-later').click();
    await expect(page.getByTestId('mascot-panel')).toContainText(
      n === 1 ? /another time|later works/ : /drop it/,
    );
    await page.reload();
    await expect(page.getByTestId('mascot-button')).toBeVisible();
  }
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-opener')).toBeVisible();
  await expect(talk(page)).toHaveCount(0);
});

const SET = () => {
  localStorage.setItem(
    'orbit:goal:demo-user',
    JSON.stringify({
      hope: 'internship',
      cycle: 'Summer 2027',
      habits: ['one'],
      days: [0, 1, 2, 3, 4, 5, 6],
      blocks: ['nerves'],
      putOff: 0,
      setAt: '2026-01-01T00:00:00Z',
    }),
  );
};

test('a change left half way leaves the goal as it was, and typing does not lose the place', async ({
  page,
}) => {
  await open(page, SET);
  await page.getByTestId('mascot-button').click();
  const box = page.getByTestId('mascot-input');
  await box.fill('change my goal');
  await box.press('Enter');
  await page.getByTestId('goal-internship').click();
  await page.getByTestId('goal-next').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'habits');
  await box.fill('map');
  await expect(talk(page)).toHaveCount(0);
  await box.fill('');
  await expect(talk(page)).toHaveAttribute('data-step', 'habits');
  await page.getByTestId('goal-one').click();
  await expect(page.getByTestId('goal-one')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  expect(await goalOf(page)).toMatchObject({ habits: ['one'] });
});

test('left alone so often that it stopped, one press starts it again', async ({ page }) => {
  await open(
    page,
    () => localStorage.setItem('orbit:orbi-nudge:demo-user', JSON.stringify({ missed: 4 })),
    false,
  );
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-panel')).toBeVisible();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('orbit:orbi-nudge:demo-user') ?? '{}').missed),
  ).toBeLessThan(4);
});

test('leans out once with nothing said, and one press shows one thing to do', async ({ page }) => {
  await open(page, SET, false);
  const orbi = page.getByTestId('mascot-button');
  await expect(orbi).toHaveAttribute('data-does', 'lean', { timeout: 15_000 });
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
  await shot(page, '8-lean');
  await orbi.click();
  await expect(orbi).not.toHaveAttribute('data-does', 'lean');
  await expect(page.getByTestId('mascot-opener')).toBeVisible();
  await expect(page.getByTestId('mascot-do')).toHaveCount(1);
  await shot(page, '9-nudge');
  await page.getByTestId('mascot-later').click();
  await shot(page, '10-later');
  await page.getByRole('button', { name: 'No more nudges' }).click();
  await expect(page.getByTestId('mascot-panel')).toContainText('no more nudges');
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('orbit:orbi-nudge:demo-user') ?? '{}').off),
  ).toBe(true);
});

test('moods: kind words, mean ones, and sorry', async ({ page }) => {
  await open(
    page,
    () =>
      localStorage.setItem(
        'orbit:orbi-feels:demo-user',
        JSON.stringify({
          mood: 1,
          energy: 0,
          at: new Date().toISOString(),
          bond: 20,
          met: '2020-01-01T00:00:00Z',
        }),
      ),
    false,
  );
  const orbi = page.getByTestId('mascot-button');
  await orbi.click();
  const say = async (t: string) => {
    await page.getByTestId('mascot-input').fill(t);
    await page.getByTestId('mascot-input').press('Enter');
  };
  await say('you suck');
  await expect(orbi).toHaveAttribute('data-mood', 'hurt');
  await shot(page, '11-hurt');
  await expect(orbi).toHaveAttribute('data-mood', 'grumpy', { timeout: 6000 });
  await shot(page, '12-grumpy');
  await say('sorry');
  await expect(orbi).toHaveAttribute('data-mood', 'touched');
  await say("you're the best");
  await expect(orbi).not.toHaveAttribute('data-mood', 'grumpy');
  await say('be calmer');
  await expect(page.getByTestId('mascot-panel')).toContainText('calm');
});
