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

const next = (page: Page) => page.getByTestId('goal-next').click();

test('asks its questions the first time it is pressed, one at a time, and ends on one thing to do', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'why');
  // nothing to type into while a question is up
  await expect(page.getByTestId('mascot-input')).toBeHidden();
  await expect(page.getByTestId('goal-next')).toBeDisabled();
  await page.getByTestId('goal-work').click();
  await page.getByTestId('goal-build').click();
  await shot(page, '1-why');
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'who');
  await page.getByTestId('goal-who-customers').click();
  await expect(page.getByTestId('goal-next')).toBeInViewport({ ratio: 1 });
  await shot(page, '2-who');
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'when');
  // one is picked for each already, and it can always just go on
  await expect(talk(page).locator('[role="radio"][aria-checked="true"]')).toHaveCount(2);
  await page.getByTestId('goal-when-work-Ongoing').click();
  await shot(page, '3-when');
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'day');
  await expect(page.getByTestId('goal-next')).toBeDisabled();
  for (const k of ['connect', 'write', 'calls', 'customers']) await page.getByTestId(`goal-act-${k}`).click();
  // four is the most: the rest wait for one to be put back
  await expect(page.getByTestId('goal-act-alumni')).toHaveAttribute('aria-disabled', 'true');
  await shot(page, '4-numbers');
  await next(page);
  for (const d of [0, 1, 2, 3]) await page.getByTestId(`goal-day-${d}`).click();
  await shot(page, '5-days');
  // back keeps what was picked
  await page.getByTestId('goal-back').click();
  await expect(page.getByTestId('goal-act-write')).toHaveAttribute('aria-pressed', 'true');
  await next(page);
  await expect(talk(page).locator('.goal-day[aria-pressed="true"]')).toHaveCount(4);
  await next(page);
  await page.getByTestId('goal-nerves').click();
  await shot(page, '6-blocks');
  await next(page);
  // a card for each number, and none is cut off at its highest
  await expect(page.locator('.goal-cards > li')).toHaveCount(4);
  await page.getByTestId('goal-more-write').click();
  await expect(page.getByTestId('goal-n-write')).toHaveText('4');
  while (await page.getByTestId('goal-more-connect').isEnabled())
    await page.getByTestId('goal-more-connect').click();
  await expect(page.getByTestId('goal-n-connect')).toHaveText('10');
  expect(await page.locator('.goal-cards').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await shot(page, '7-goal');
  await next(page);
  await expect(talk(page)).toHaveCount(0);
  await expect(page.getByTestId('mascot-panel')).toContainText(
    'My ring fills up as you hit your daily goals',
  );
  await shot(page, '8-first');
  expect(await goalOf(page)).toMatchObject({
    reasons: ['work', 'build'],
    who: { build: ['customers'] },
    when: { work: 'Ongoing', build: 'Ongoing' },
    acts: [
      { k: 'connect', n: 10 },
      { k: 'write', n: 4 },
      { k: 'calls', n: 2 },
      { k: 'customers', n: 3 },
    ],
    days: [0, 1, 2, 3],
    blocks: ['nerves'],
  });
  // one thing to start with, and then they are left to it
  // (a message that is written by now, else someone to find)
  await page.getByRole('button', { name: /^(Take a look|Find someone)$/ }).click();
  await expect(page).toHaveURL(/\/(inbox\?draft=|discover)/);
  await expect(page.getByTestId('mascot-line')).toContainText(/All yours|You got it from here/);
  // the pinned day is one they picked: the ring shows what is done of it
  await expect(page.getByTestId('mascot-button')).toHaveAttribute('data-share', /^0\.\d\d$/, {
    timeout: 15_000,
  });
  // never asked twice
  await page.reload();
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-opener')).toBeVisible();
  await expect(talk(page)).toHaveCount(0);
  // how far it is, in numbers
  await page.getByTestId('mascot-input').fill('how am i doing today');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(page.getByTestId('mascot-panel')).toContainText(/Connection requests: \d+ of 10/);
  // and changed by saying so, from the first question, with nothing to put off
  await page.getByTestId('mascot-input').fill('change my goal');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(talk(page)).toHaveAttribute('data-step', 'why');
  await expect(page.getByTestId('goal-later')).toHaveCount(0);
  await expect(page.getByTestId('goal-work')).toHaveAttribute('aria-pressed', 'true');
});

test('someone just looking has fewer questions and still a number', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await page.getByTestId('goal-look').click();
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'day');
  await page.getByTestId('goal-act-save').click();
  await next(page);
  await page.getByTestId('goal-day-0').click();
  await next(page);
  await page.getByTestId('goal-nothing').click();
  await expect(page.locator('.goal-cards > li')).toHaveCount(1);
  await next(page);
  await page.getByRole('button', { name: "I'll look around" }).click();
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
});

test('closed half way, the questions come back where they were left', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await page.getByTestId('goal-other').click();
  await expect(page.getByTestId('goal-next')).toBeDisabled();
  await page.getByTestId('goal-words').pressSequentially('a mentor');
  await page.getByTestId('goal-words').press('Enter');
  await expect(talk(page)).toHaveAttribute('data-step', 'who');
  await page.getByTestId('goal-who-alumni').click();
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'when');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
  await page.getByTestId('mascot-button').click();
  await expect(talk(page)).toHaveAttribute('data-step', 'when');
  await page.getByTestId('goal-back').click();
  await expect(page.getByTestId('goal-who-alumni')).toHaveAttribute('aria-pressed', 'true');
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
      reasons: ['work'],
      when: { work: 'Summer 2027' },
      hope: 'internship',
      cycle: 'Summer 2027',
      acts: [{ k: 'write', n: 1 }],
      habits: [],
      days: [0, 1, 2, 3, 4, 5, 6],
      blocks: ['nerves'],
      putOff: 0,
      setAt: '2026-01-01T00:00:00Z',
    }),
  );
};

test('a change left half way leaves the goal as it was', async ({ page }) => {
  await open(page, SET);
  await page.getByTestId('mascot-button').click();
  await page.getByTestId('mascot-input').fill('change my goal');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(talk(page)).toHaveAttribute('data-step', 'why');
  await page.getByTestId('goal-look').click();
  await page.getByTestId('goal-work').click();
  await next(page);
  await expect(talk(page)).toHaveAttribute('data-step', 'day');
  await page.keyboard.press('Escape');
  expect(await goalOf(page)).toMatchObject({ reasons: ['work'], acts: [{ k: 'write', n: 1 }] });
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
