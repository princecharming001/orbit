import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

async function openStripe(page: Page) {
  await page.goto('people?view=companies');
  // the company's name in its row is the link to its page
  await page
    .getByTestId('company-link')
    .filter({ hasText: /^Stripe$/ })
    .first()
    .click();
  await expect(page.getByTestId('company-page')).toBeVisible();
  await expect(page.getByTestId('company-person').first()).toBeVisible({ timeout: 20_000 });
}

/** Plan 23 §4.2: a company as a target, everyone there with the way in the Map shows. */
test.describe('the company page', () => {
  test('stats, team chips, and each badge is the one the Map shows for that person', async ({ page }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    await openStripe(page);
    await expect(page.getByTestId('company-stat')).toHaveCount(5);
    // the bulk button counts the people written to directly, never "you know" (that tile counts every tie there)
    const bulk = page.getByTestId('company-write-all');
    await expect(bulk).toHaveText(/^Write to the \d+ directly$/);
    const direct = await page
      .getByTestId('company-person-action')
      .filter({ hasText: /^Write to / })
      .count();
    expect(await bulk.innerText()).toBe(`Write to the ${direct} directly`);
    const chips = page.getByTestId('company-team-chip');
    await expect(chips.first()).toHaveText('All teams');
    expect(await chips.count()).toBeGreaterThan(1);
    // a team chip filters the list in place to that team
    const second = chips.nth(1);
    const team = (await second.innerText()).split(' · ')[0]!;
    await second.click();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    for (const g of await page.getByTestId('company-group').all())
      await expect(g.locator('h2')).toContainText(team);
    await chips.first().click();
    // every number has its why on hover
    for (const s of await page.locator('[data-testid="company-stats"] > div').all())
      expect(await s.getAttribute('title')).toBeTruthy();
    // the first row's badge is the strength the Map's meter shows for the same route
    const row = page.getByTestId('company-person').first();
    const id = await row.getAttribute('data-person-id');
    const badge = (await row.getByTestId('route-badge').innerText()).trim();
    const score = /(\d+)$/.exec(badge)?.[1];
    expect(score).toBeTruthy();
    await page.goto(`map?reach=${id}`);
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 20_000 });
    const meters = page.getByTestId('reach-path').locator('[data-score]');
    const onMap = await meters.evaluateAll((els) => els.map((e) => e.getAttribute('data-score')));
    expect(onMap).toContain(score);
    // no dash anywhere on the page
    await openStripe(page);
    expect(await page.getByTestId('company-page').innerText()).not.toMatch(/[–—]/);
  });

  test('Set as target makes the plan and drops the button; Ask on a warm row lands on the intro card', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    // a company the demo student has not made a target yet
    const orgId = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: {
            organizations: { toArray(): Promise<{ id: string; name: string }[]> };
            targetCompanies: { toArray(): Promise<{ nameRaw: string }[]> };
            people: { toArray(): Promise<{ currentOrganizationId?: string }[]> };
          };
        }
      ).__orbitDb;
      const targets = new Set((await db.targetCompanies.toArray()).map((t) => t.nameRaw.toLowerCase()));
      const people = await db.people.toArray();
      const count = (id: string) => people.filter((p) => p.currentOrganizationId === id).length;
      return (await db.organizations.toArray())
        .filter((o) => !targets.has(o.name.toLowerCase()))
        .sort((a, b) => count(b.id) - count(a.id))[0]!.id;
    });
    await page.goto(`companies/${orgId}`);
    await expect(page.getByTestId('company-set-target')).toBeVisible();
    await page.getByTestId('company-set-target').click();
    // the target is made and its plan shows; the manual status row is gone on purpose (Orbit works out where it stands)
    await expect(page.getByText('Who to write first')).toBeVisible();
    await expect(page.getByTestId('company-set-target')).toHaveCount(0);
    await expect(page.getByTestId('company-target')).toHaveCount(0);
    // a warm row somewhere in the demo: its button asks the first person on the route
    await openStripe(page);
    const ask = page.getByTestId('company-person-action').filter({ hasText: /^Ask / }).first();
    await expect(ask).toBeVisible();
    await ask.click();
    // the request opens over the company page, ready to read and send: the student stays with the list
    await expect(page.getByTestId('next-panel')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('next-panel-title')).toHaveText(/^Ask \w+ for an intro$/);
    await expect(page).toHaveURL(/\/companies\/[^?]+\?next=/);
  });

  test('a phone reads the page top to bottom with the badges intact', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await loadDemo(page);
    await openStripe(page);
    const row = page.getByTestId('company-person').first();
    await expect(row.getByTestId('route-badge')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

/**
 * Plan 23 §4.3, as plan 42 changed it: the ask is one text, and what the student reads and edits is exactly what goes
 * out. No second box beside it. The ask is sized to the tie (docs/research/intro-asks.md): here the introducer is only
 * connected to the person, so she is asked first whether she knows them well enough, and the note is offered, not sent.
 * A text that says a note is in it always carries that note (packages/core introAsk tests, src/engine/introAsk.test.ts).
 */
test.describe('the intro ask', () => {
  test('one card, one text that never points at a note it does not carry; approving sends exactly that text', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    await openStripe(page);
    const ask = page.getByTestId('company-person-action').filter({ hasText: /^Ask / }).first();
    const via = (await ask.innerText()).replace(/^Ask /, '');
    await ask.click();
    // the card opens over the company page with its draft already open
    await expect(page).toHaveURL(/\/companies\/[^?]+\?next=/);
    const card = page
      .getByTestId('next-panel')
      .getByTestId('suggestion-intro_request')
      .filter({ hasText: via });
    await expect(card).toBeVisible({ timeout: 20_000 });
    // no separate note under the ask
    await expect(card.getByTestId('draft-preview-note')).toHaveCount(0);
    await expect(card.getByTestId('forward-note')).toHaveCount(0);
    const askText = await card.getByLabel('Message body').inputValue();
    // asked first, with the note offered for after she says yes
    expect(askText).toMatch(/do you know [^?]+ well enough to introduce us\?/i);
    expect(askText).toMatch(/I can send a short note you could forward/);
    // and nothing says a note is here: no pointer, no lead-in, no quoted note
    expect(askText).not.toMatch(/note below|note you could forward:|here's a (short )?(note|blurb)/i);
    expect(askText).not.toContain('"');
    const quoted = askText.match(/do you know [^?]+\?/i)?.[0] ?? '';
    expect(quoted).not.toBe('');
    // approving sends that text as it is: nothing is added under it
    await page
      .getByRole('button', { name: /^(Open email to|Send to|Copy & open LinkedIn)/ })
      .first()
      .click();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const db = (
            window as unknown as {
              __orbitDb: {
                outbound: { toArray(): Promise<{ kind: string; bodyFinal?: string; status: string }[]> };
              };
            }
          ).__orbitDb;
          const o = (await db.outbound.toArray()).find(
            (x) => x.kind === 'intro_request' && x.status !== 'draft',
          );
          return o?.bodyFinal ?? '';
        }),
      )
      .toContain(quoted);
    const sent = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: {
            outbound: { toArray(): Promise<{ kind: string; bodyFinal?: string; status: string }[]> };
          };
        }
      ).__orbitDb;
      return (await db.outbound.toArray()).find((x) => x.kind === 'intro_request' && x.status !== 'draft')
        ?.bodyFinal;
    });
    expect(sent).not.toContain('\n\n----\n\n');
    // the note she was offered is kept ready for her yes
    await expect(page.getByTestId('note-to-send').first()).toHaveText(
      /Once .+ says yes, the note to forward is ready/,
    );
  });
});
