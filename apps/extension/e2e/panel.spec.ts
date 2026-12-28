import { writeFileSync } from 'node:fs';
import { expect, test } from './fixtures';

test.use({ build: 'dist-e2e-panel' });

test('Orbit’s own sidebar: opens on a press, signs in, and asks about the person beside it', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  complaints,
}) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await button.click();
  await expect.poll(() => sidebar.text()).toMatch(/sign in/i);
  expect(orbit.asked).toEqual([]);

  await signedIn();
  // LinkedIn has been read before, so the sidebar has someone to look for
  orbit.had.add('someone');
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect.poll(() => orbit.to('/extension/lookup').length).toBeGreaterThan(0);
  expect(orbit.to('/extension/lookup')[0]!.body).toEqual({
    profile: {
      slug: 'ana-li',
      name: 'Ana Li',
      headline: 'Investment Banking Analyst at Beacon Partners',
      degree: 2,
      mutuals: [{ name: 'Harris Rao' }, { name: 'Mia Chen' }],
    },
  });
  await expect.poll(() => sidebar.text()).toContain('Ana');
  if (process.env.EXT_SHOTS) writeFileSync(`${process.env.EXT_SHOTS}/sidebar.png`, await sidebar.picture());
  expect(complaints).toEqual([]);
});
