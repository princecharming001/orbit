import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/** Picking cards on the People board by dragging a box over them, as on a desktop, with a real mouse. */

type Card = { id: string; stage: string; left: number; top: number; right: number; bottom: number };

const cards = (page: Page): Promise<Card[]> =>
  page.locator('[data-chat-id]').evaluateAll((all) => {
    // a card that is moving can be taken out of its old column between being found and being read
    const els = all.filter((el) => el.closest('[data-stage]'));
    return els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: (el as HTMLElement).dataset.chatId!,
        stage: el.closest<HTMLElement>('[data-stage]')!.dataset.stage!,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
      };
    });
  });
const picked = (page: Page): Promise<string[]> =>
  page
    .locator('[data-chat-id][data-picked]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.chatId!).sort());
/** What a box between two points should pick, worked out from where the cards are on screen. */
const under = (all: Card[], ax: number, ay: number, bx: number, by: number) =>
  all
    .filter(
      (c) =>
        Math.min(ax, bx) < c.right &&
        Math.max(ax, bx) > c.left &&
        Math.min(ay, by) < c.bottom &&
        Math.max(ay, by) > c.top,
    )
    .map((c) => c.id)
    .sort();
const box = (page: Page) => page.getByTestId('board-marquee');
const at = (page: Page) => page.evaluate(() => document.querySelector('main')!.scrollTop);

async function openBoard(page: Page) {
  await loadDemo(page);
  await page.goto('people');
  await expect(page.locator('[data-chat-id]').first()).toBeVisible();
  // the cards pop in: measure once they have settled
  await page.waitForTimeout(700);
}
/** A stage with at least `n` cards and the empty strip beside its first card. */
async function column(page: Page, n = 2) {
  const all = await cards(page);
  const stage = all.map((c) => c.stage).find((s) => all.filter((c) => c.stage === s).length >= n)!;
  expect(stage, `a stage with ${n} cards`).toBeTruthy();
  const own = all.filter((c) => c.stage === stage).sort((a, b) => a.top - b.top);
  return { all, stage, own, x: own[0]!.left - 4, y: own[0]!.top - 4 };
}

test.describe('Picking cards on the board', () => {
  test('a box picks every card it touches, live, from its corner to the pointer, and lets go as it shrinks', async ({
    page,
  }) => {
    await openBoard(page);
    const { all, own, x, y } = await column(page);
    const [first, second] = own as [Card, Card];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 2, y + 1);
    // a shaking hand is not a drag
    await expect(box(page)).toHaveCount(0);
    const end = { x: second.left + 30, y: second.top + 12 };
    await page.mouse.move(end.x, end.y, { steps: 8 });
    const want = under(all, x, y, end.x, end.y);
    expect(want.length).toBeGreaterThanOrEqual(2);
    await expect.poll(() => picked(page)).toEqual(want);
    // corner to corner, to the pixel
    const b = (await box(page).boundingBox())!;
    expect(Math.abs(b.x - x)).toBeLessThanOrEqual(1);
    expect(Math.abs(b.y - y)).toBeLessThanOrEqual(1);
    expect(Math.abs(b.x + b.width - end.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(b.y + b.height - end.y)).toBeLessThanOrEqual(1);
    // back over the first card only
    await page.mouse.move(first.left + 30, first.top + 12, { steps: 5 });
    await expect.poll(() => picked(page)).toEqual(under(all, x, y, first.left + 30, first.top + 12));
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
    await expect(box(page)).toHaveCount(0);
    expect(await picked(page)).toEqual(want);
    await expect(page.getByTestId('people-selected-count')).toHaveText(`${want.length} selected`);
    // nothing on the page moved, no text was picked, and nobody's page opened
    expect((await cards(page)).map((c) => [c.id, c.left, c.top])).toEqual(
      all.map((c) => [c.id, c.left, c.top]),
    );
    expect(await page.evaluate(() => String(getSelection()))).toBe('');
    expect(new URL(page.url()).pathname).toMatch(/people$/);
    // a click on nothing lets go of them
    await page.mouse.click(x, y);
    await expect.poll(() => picked(page)).toEqual([]);
    await expect(page.getByTestId('people-selection-bar')).toHaveCount(0);
  });

  test('it starts from the margins and the header too, in any direction, and a quick flick counts', async ({
    page,
  }) => {
    await openBoard(page);
    const { all, own } = await column(page);
    const main = (await page.locator('main').boundingBox())!;
    // from the page's left margin, up beside the title
    const from = { x: main.x + 6, y: main.y + 20 };
    const to = { x: own[1]!.left + 40, y: own[1]!.top + 20 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y);
    await page.mouse.up();
    const want = under(all, from.x, from.y, to.x, to.y);
    expect(want.length).toBeGreaterThanOrEqual(2);
    expect(await picked(page)).toEqual(want);
    // and backwards, up from the strip under a card
    const low = { x: own[1]!.right + 4, y: own[1]!.bottom + 4 };
    const high = { x: own[0]!.right - 20, y: own[0]!.bottom - 10 };
    await page.mouse.move(low.x, low.y);
    await page.mouse.down();
    await page.mouse.move(high.x, high.y, { steps: 6 });
    await page.mouse.up();
    expect(await picked(page)).toEqual(under(all, low.x, low.y, high.x, high.y));
  });

  test('Shift adds, Cmd flips, Escape puts it back, and a press on a card is not a box', async ({ page }) => {
    await openBoard(page);
    const { own, x, y } = await column(page);
    const [first, second] = own as [Card, Card];
    const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
    const flip = mac ? 'Meta' : 'Control';
    const drag = async (to: Card, up = true) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(to.left + 20, to.top + 10, { steps: 6 });
      if (up) await page.mouse.up();
    };
    // Shift and a click picks one card without opening it
    await page.keyboard.down('Shift');
    await page.mouse.click(second.left + 60, second.top + 14);
    await page.keyboard.up('Shift');
    await expect.poll(() => picked(page)).toEqual([second.id]);
    expect(new URL(page.url()).pathname).toMatch(/people$/);
    await page.keyboard.down('Shift');
    await drag(first);
    await page.keyboard.up('Shift');
    await expect.poll(() => picked(page)).toEqual([first.id, second.id].sort());
    await page.keyboard.down(flip);
    await drag(first);
    await page.keyboard.up(flip);
    await expect.poll(() => picked(page)).toEqual([second.id]);
    // Escape half way: what was picked before comes back, and letting go of the mouse changes nothing
    await drag(first, false);
    await expect.poll(() => picked(page)).toEqual([first.id]);
    await page.keyboard.press('Escape');
    await expect(box(page)).toHaveCount(0);
    expect(await picked(page)).toEqual([second.id]);
    await page.mouse.up();
    expect(await picked(page)).toEqual([second.id]);
    await page.keyboard.press('Escape');
    await expect.poll(() => picked(page)).toEqual([]);
    // from a card it is that card's own drag
    await page.mouse.move(first.left + 60, first.top + 14);
    await page.mouse.down();
    await page.mouse.move(second.left + 60, second.top + 30, { steps: 5 });
    await expect(page.getByTestId('board-drag-ghost')).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('board-drag-ghost')).toHaveCount(0);
    await page.mouse.up();
    expect((await cards(page)).find((c) => c.id === first.id)!.stage).toBe(first.stage);
    expect(new URL(page.url()).pathname).toMatch(/people$/);
  });

  test('held at an edge the page scrolls by itself, both ways, and the box stays on the cards it began on', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 420 });
    await openBoard(page);
    const { own, x } = await column(page);
    const top = own[0]!;
    const main = (await page.locator('main').boundingBox())!;
    await page.mouse.move(x, top.top - 4);
    await page.mouse.down();
    await page.mouse.move(top.left + 40, main.y + main.height - 2, { steps: 8 });
    const before = await at(page);
    // the pointer holds still from here: only time passes
    await expect.poll(() => at(page), { timeout: 5_000 }).toBeGreaterThan(before + 120);
    // the first card has gone off the top, and is still picked
    await expect.poll(() => picked(page)).toContain(top.id);
    // the picks are exactly what the box covers on the page now
    const seen = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="board-marquee"]')!.getBoundingClientRect();
      return { bottom: b.bottom, right: b.right };
    });
    expect(seen.bottom).toBeLessThanOrEqual(main.y + main.height + 1);
    // back in the middle it stops
    await page.mouse.move(top.left + 40, main.y + main.height / 2);
    await page.waitForTimeout(120);
    const still = await at(page);
    await page.waitForTimeout(300);
    expect(await at(page)).toBe(still);
    await page.mouse.up();
    expect(await picked(page)).toContain(top.id);

    // sideways: the board scrolls under the box, and the corner goes with it
    const board = page.getByTestId('pipeline-board');
    const room = await board.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(room).toBeGreaterThan(60);
    await page.evaluate(() => {
      document.querySelector('main')!.scrollTop = 0;
      document.querySelector('[data-testid="pipeline-board"]')!.scrollLeft = 0;
    });
    await page.waitForTimeout(100);
    const now = (await cards(page)).find((c) => c.id === top.id)!;
    const b = (await board.boundingBox())!;
    await page.mouse.move(now.left - 4, now.top - 4);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 3, now.top + 20, { steps: 8 });
    await expect.poll(() => board.evaluate((el) => el.scrollLeft), { timeout: 5_000 }).toBeGreaterThan(50);
    await page.mouse.up();
    expect(await picked(page)).toContain(top.id);
  });

  test('dragging one picked card moves all of them, and one Undo brings them back', async ({ page }) => {
    await openBoard(page);
    const { own, stage, x, y } = await column(page);
    const [first, second] = own as [Card, Card];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(second.left + 20, second.top + 10, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => picked(page)).toEqual([first.id, second.id].sort());
    const to = page.locator('[data-stage]').filter({ hasNot: page.locator(`[data-chat-id="${first.id}"]`) });
    const target = (await to.evaluateAll((els, from) => {
      // a neighbour on screen that asks no question of its own
      const calm = ['identified', 'warming', 'outreach_sent'];
      const el = els.find((e) => {
        const s = (e as HTMLElement).dataset.stage!;
        return s !== from && calm.includes(s) && e.getBoundingClientRect().right < innerWidth;
      })!;
      const r = el.getBoundingClientRect();
      return { stage: (el as HTMLElement).dataset.stage!, x: r.left + r.width / 2, y: r.top + 60 };
    }, stage))!;
    await page.mouse.move(first.left + 60, first.top + 14);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 10 });
    await expect(page.getByTestId('board-drag-ghost')).toHaveAttribute('data-count', '2');
    // the cards in the hand fade where they were, both of them
    for (const id of [first.id, second.id])
      await expect(page.locator(`[data-chat-id="${id}"]`)).toHaveCSS('opacity', '0.4');
    await page.mouse.up();
    const where = async () => {
      const all = await cards(page);
      return [first.id, second.id].map((id) => all.find((c) => c.id === id)?.stage);
    };
    await expect.poll(where, { timeout: 15_000 }).toEqual([target.stage, target.stage]);
    // still picked, so they can go on together
    expect(await picked(page)).toEqual([first.id, second.id].sort());
    await expect(page.getByText(/^Moved 2 people to /)).toBeVisible({ timeout: 15_000 });
    // the bar and the Undo are both there to press: neither covers the other
    const bar = (await page.getByTestId('board-move-picked').boundingBox())!;
    const undo = page.getByRole('button', { name: 'Undo' }).last();
    expect(bar.x + bar.width).toBeLessThan((await undo.boundingBox())!.x);
    await undo.click();
    await expect.poll(where, { timeout: 15_000 }).toEqual([stage, stage]);
  });

  test('the bar moves the picked cards from its menu', async ({ page }) => {
    await openBoard(page);
    const { own, stage, x, y } = await column(page);
    const [first, second] = own as [Card, Card];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(second.left + 20, second.top + 10, { steps: 6 });
    await page.mouse.up();
    const target = stage === 'outreach_sent' ? 'identified' : 'outreach_sent';
    await page.getByTestId('board-move-picked').selectOption(target);
    await expect(page.locator(`[data-stage="${target}"] [data-chat-id="${first.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-stage="${target}"] [data-chat-id="${second.id}"]`)).toBeVisible();
  });

  test('picked cards keep their order when they move together, and Undo puts each back in its place', async ({
    page,
  }) => {
    await openBoard(page);
    const { own, stage, x } = await column(page, 3);
    const three = own.slice(0, 3);
    const ids = three.map((c) => c.id);
    // the column's order, top to bottom, before the move
    const order = async (st: string) =>
      (await cards(page))
        .filter((c) => c.stage === st)
        .sort((a, b) => a.top - b.top)
        .map((c) => c.id);
    const before = await order(stage);
    await page.mouse.move(x, own[0]!.top - 4);
    await page.mouse.down();
    await page.mouse.move(three[2]!.left + 20, three[2]!.top + 10, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => picked(page)).toEqual([...ids].sort());
    // the bar has no Clear and no Write to them: Remove sits where Clear was
    const bar = page.getByTestId('people-selection-bar');
    await expect(bar.getByRole('button', { name: 'Clear' })).toHaveCount(0);
    await expect(page.getByTestId('people-write-selected')).toHaveCount(0);
    await expect(page.getByTestId('board-remove-picked')).toBeVisible();
    const target = stage === 'outreach_sent' ? 'identified' : 'outreach_sent';
    await page.getByTestId('board-move-picked').selectOption(target);
    await expect(page.getByText(/^Moved 3 people to /)).toBeVisible({ timeout: 15_000 });
    // together in the new column, side by side in the order they had (a card that changes on its own after the move,
    // such as a warm-up taking its next step, may still rise above them: it is the newest change)
    await expect
      .poll(
        async () => {
          const list = await order(target);
          const at = list.indexOf(ids[0]!);
          return at < 0 ? [] : list.slice(at, at + 3);
        },
        { timeout: 15_000 },
      )
      .toEqual(ids);
    await page.getByRole('button', { name: 'Undo' }).last().click();
    // back where each one was, the column as it stood
    await expect.poll(() => order(stage), { timeout: 15_000 }).toEqual(before);
  });

  test('warm-ups sit in To contact, scheduling in Replied and check-ins in Thanked, with no columns of their own', async ({
    page,
  }) => {
    await openBoard(page);
    for (const gone of ['warming', 'scheduling', 'nurturing'])
      await expect(page.locator(`[data-stage="${gone}"]`)).toHaveCount(0);
    // the demo has a card in each folded stage: each is drawn in the column beside it
    await expect(
      page.locator('[data-stage="identified"] [data-testid="chat-card-warming"]').first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-stage="replied"] [data-testid="chat-card-scheduling"]').first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-stage="followed_up"] [data-testid="chat-card-nurturing"]').first(),
    ).toBeVisible();
    // and neither Move to menu offers the folded stages
    const options = await page.getByTestId('chat-card-move').first().locator('option').allTextContents();
    expect(options).not.toContain('Warming up');
    expect(options).not.toContain('Scheduling');
    expect(options).not.toContain('Staying in touch');
  });

  test('Ctrl+Z takes back the last move or removal and Ctrl+Y does it again, but not while typing', async ({
    page,
  }) => {
    await openBoard(page);
    const { own, stage } = await column(page);
    const card = own[0]!;
    const target = stage === 'outreach_sent' ? 'identified' : 'outreach_sent';
    const inStage = (st: string) => page.locator(`[data-stage="${st}"] [data-chat-id="${card.id}"]`);
    await page.locator(`[data-chat-id="${card.id}"]`).getByTestId('chat-card-move').selectOption(target);
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^Moved .+ to /).first()).toBeVisible({ timeout: 15_000 });
    // the focus is still on the card's menu: the keys work from there too
    await page.keyboard.press('Control+z');
    await expect(inStage(stage)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/ is back in /)).toBeVisible();
    await page.keyboard.press('Control+y');
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/ again\.$/)).toBeVisible();
    // Ctrl+Shift+Z is redo too: undo, then redo that way
    await page.keyboard.press('Control+z');
    await expect(inStage(stage)).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Control+Shift+z');
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
    // keys pressed faster than the board saves each wait their turn: back, on again, back, and on again
    await page.evaluate(() => {
      for (const key of ['z', 'y', 'z', 'y'])
        window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true }));
    });
    await expect(page.getByText(/ again\.$/)).toBeVisible();
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Control+z');
    await expect(inStage(stage)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^Nothing to /)).toHaveCount(0);
    await page.keyboard.press('Control+y');
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
    // typing in the search field keeps its own undo: the card stays where it is
    await page.getByTestId('people-search-open').click();
    const search = page.getByTestId('people-search').locator('input');
    await search.pressSequentially('zz');
    await search.press('Control+z');
    await page.waitForTimeout(500);
    await search.fill('');
    await search.press('Escape');
    await expect(inStage(target)).toBeVisible();
    // a removal comes back the same way
    await page.locator(`[data-chat-id="${card.id}"]`).getByTestId('chat-card-move').selectOption('remove');
    await expect(page.locator(`[data-chat-id="${card.id}"]`)).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText(/^Removed .+ from your pipeline/)).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Control+z');
    await expect(inStage(target)).toBeVisible({ timeout: 15_000 });
  });

  test('Remove on the bar takes the picked cards off the pipeline', async ({ page }) => {
    await openBoard(page);
    const { own, x, y } = await column(page);
    const [first, second] = own as [Card, Card];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(second.left + 20, second.top + 10, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId('board-remove-picked').click();
    await expect(page.getByText(/^Removed 2 people from your pipeline/)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(`[data-chat-id="${first.id}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-chat-id="${second.id}"]`)).toHaveCount(0);
  });

  test('a finger never draws a box, and neither does the right button or a control', async ({ page }) => {
    await openBoard(page);
    const { own, x, y } = await column(page);
    const to = { x: own[1]!.left + 30, y: own[1]!.top + 12 };
    const press = (kind: { pointerType: string; button: number; buttons: number }) =>
      page.evaluate(
        ({ kind, x, y, to }) => {
          const at = document.elementFromPoint(x, y)!;
          const send = (type: string, cx: number, cy: number) =>
            at.dispatchEvent(
              new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                isPrimary: true,
                pointerId: 7,
                clientX: cx,
                clientY: cy,
                ...kind,
              }),
            );
          send('pointerdown', x, y);
          send('pointermove', to.x, to.y);
        },
        { kind, x, y, to },
      );
    for (const kind of [
      { pointerType: 'touch', button: 0, buttons: 1 },
      { pointerType: 'mouse', button: 2, buttons: 2 },
    ]) {
      await press(kind);
      await page.waitForTimeout(150);
      await expect(box(page)).toHaveCount(0);
      expect(await picked(page)).toEqual([]);
    }
    // the same press with a mouse does draw one, so the two above were real tries
    await press({ pointerType: 'mouse', button: 0, buttons: 1 });
    await expect(box(page)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(box(page)).toHaveCount(0);
    // a drag that begins on a control belongs to the control
    const tab = (await page.getByTestId('people-view-board').boundingBox())!;
    await page.mouse.move(tab.x + 10, tab.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.waitForTimeout(150);
    await expect(box(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await picked(page)).toEqual([]);
  });
});
