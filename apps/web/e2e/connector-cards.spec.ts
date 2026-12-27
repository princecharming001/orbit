/**
 * The cards Orbit shows inside Claude and ChatGPT (apps/mcp/src/cards), run by the protocol library's own host side, in
 * the kind of locked-down frame those apps use. No Orbit page is involved.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { MESSAGES_HTML, PEOPLE_HTML } from '../../mcp/src/cards/html.gen';

const mcp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../mcp');
const HOST = `
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
window.run = async (html, first, theme) => {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts');
  f.style.cssText = 'width:100%;border:0';
  document.body.append(f);
  window.said = [];
  const b = new AppBridge(null, { name: 'host', version: '1' }, { openLinks: {}, serverTools: {}, message: {}, updateModelContext: {} },
    { hostContext: { theme, platform: 'web' } });
  b.oncalltool = (p) => window.onTool(p.name, p.arguments);
  b.onmessage = async (p) => (window.said.push(['say', p.content[0].text]), {});
  b.onopenlink = async (p) => (window.said.push(['open', p.url]), {});
  b.onupdatemodelcontext = async (p) => (window.said.push(['model', p.content[0].text]), {});
  b.onsizechange = (p) => { f.style.height = p.height + 'px'; };
  const ready = new Promise((r) => { b.oninitialized = r; });
  await b.connect(new PostMessageTransport(f.contentWindow, f.contentWindow));
  f.srcdoc = html;
  await ready;
  await b.sendToolResult(first);
};`;

let host = '';
test.beforeAll(async () => {
  const { build } = createRequire(path.join(mcp, 'package.json'))('esbuild') as {
    build(o: object): Promise<{ outputFiles: { text: string }[] }>;
  };
  const out = await build({
    stdin: { contents: HOST, resolveDir: mcp, loader: 'js' },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
  });
  host = out.outputFiles[0]!.text;
});

type Card = Record<string, unknown>;
type Tool = (name: string, args: Record<string, unknown>) => Card | string;
const answer = (r: Card | string) =>
  typeof r === 'string'
    ? { isError: true, content: [{ type: 'text', text: r }] }
    : { content: [{ type: 'text', text: 'ok' }], _meta: { 'orbit/card': r } };

async function show(page: Page, html: string, card: Card, tool: Tool = () => 'no', theme = 'light') {
  const calls: [string, Record<string, unknown>][] = [];
  await page.setContent(
    `<!doctype html><body style="margin:16px;background:${theme === 'dark' ? '#262624' : '#fff'}"></body>`,
  );
  await page.exposeFunction('onTool', (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return answer(tool(name, args));
  });
  await page.addScriptTag({ content: host });
  await page.evaluate(
    ([h, c, t]) => (window as never as { run(...a: unknown[]): Promise<void> }).run(h, c, t),
    [html, answer(card), theme] as const,
  );
  return { calls, card: page.frameLocator('iframe') };
}
const said = (page: Page) => page.evaluate(() => (window as never as { said: string[][] }).said);

const draft = (n: number, over: Card = {}): Card => ({
  draftId: `d${n}`,
  personId: `p${n}`,
  name: `Person ${n}`,
  about: 'Product Manager, Stripe',
  channel: 'gmail',
  to: `person${n}@example.com`,
  cc: null,
  files: [],
  kind: 'first_touch',
  subject: `Your talk ${n}`,
  body: `Hi Person ${n},\n\nCould we talk for 15 minutes?`,
  status: 'draft',
  ...over,
});
const box = (drafts: Card[], over: Card = {}): Card => ({
  send: {
    id: 'box1',
    code: 'a-one-time-code-for-this-box',
    link: 'https://tryorbit.today/connect/send/box1',
    state: 'open',
    sendAt: null,
    results: [],
    drafts,
    app: 'https://tryorbit.today',
    ...over,
  },
});

test('people: shows them, writes to one, and never turns a name into markup', async ({ page }) => {
  const people = [
    {
      id: '1',
      name: '<img src=x onerror=alert(1)> Shah',
      role: 'Product Manager at Stripe',
      note: 'Emailed 3 days ago',
    },
    ...Array.from({ length: 9 }, (_, i) => ({ id: `x${i}`, name: `Sam Lee ${i}`, role: 'Analyst' })),
  ];
  const { card } = await show(page, PEOPLE_HTML, { people, total: 40 });
  await expect(card.getByText('<img src=x onerror=alert(1)> Shah')).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(8);
  await expect(card.getByText('and 32 more')).toBeVisible();
  await card.getByRole('button', { name: 'Write to Sam Lee 0' }).click();
  await expect.poll(() => said(page)).toEqual([['say', 'Write to Sam Lee 0, Analyst']]);
});

test('a draft: edited in place, then sent from the same card with one press', async ({ page }) => {
  let state = 'open';
  const { card, calls } = await show(page, MESSAGES_HTML, { drafts: [draft(1)] }, (name, a) => {
    if (name === 'edit_draft') return { drafts: [draft(1, { body: a.body, subject: a.subject })] };
    if (name === 'review_and_send') return box([draft(1, { body: 'New words' })]);
    if (name === 'approve_send' && !a.look) state = 'done';
    return box([draft(1, { body: 'New words' })], {
      code: undefined,
      state,
      results: state === 'done' ? [{ draftId: 'd1', status: 'sent' }] : [],
    });
  });
  await expect(card.getByText('person1@example.com')).toBeVisible();
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByLabel('Message').fill('New words');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('New words')).toBeVisible();
  await card.getByRole('button', { name: 'Review and send' }).click();
  await card.getByRole('button', { name: 'Send', exact: true }).dblclick();
  await expect(card.getByText('Sent', { exact: true })).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect.poll(async () => (await said(page)).at(-1)?.[1]).toContain('1 of 1 sent');
  expect(calls.filter(([n, a]) => n === 'approve_send' && !a.look)).toEqual([
    ['approve_send', { code: 'a-one-time-code-for-this-box' }],
  ]);
});

test('a group: counts, results, and the separate press past the safe amount', async ({ page }) => {
  const all = Array.from({ length: 12 }, (_, i) => draft(i, i > 7 ? { channel: 'linkedin' } : {}));
  let pressed = 0;
  const { card, calls } = await show(page, MESSAGES_HTML, box(all), (_n, a) => {
    if (!a.look) pressed++;
    if (!pressed) return box(all, { code: undefined });
    if (pressed === 1 && !a.look)
      return box(all, { code: undefined, state: 'sending', results: [{ draftId: 'd0', status: 'sent' }] });
    return box(all, {
      code: undefined,
      state: 'done',
      results: all.map((d, i) =>
        i < 10 || pressed > 1
          ? { draftId: d.draftId, status: 'sent' }
          : { draftId: d.draftId, status: 'failed', past: true, message: 'x' },
      ),
    });
  });
  await expect(card.getByText('8 by email, 4 on LinkedIn')).toBeVisible();
  await card.getByRole('button', { name: 'Send 12' }).click();
  // done from the press on; what was refused is said after, in its place
  await expect(card.getByText('12 messages sent.')).toBeVisible();
  await expect(card.getByText('10 of 12 sent.')).toBeVisible();
  await card.getByRole('button', { name: 'Send 2 more anyway' }).click();
  await expect(card.getByText('12 messages sent.')).toBeVisible();
  await expect.poll(() => calls.filter(([, a]) => a.past_safe).length).toBe(1);
});

test('without the code it opens Orbit, and a box opened again later cannot send twice', async ({ page }) => {
  const { card } = await show(page, MESSAGES_HTML, box([draft(1)], { code: undefined }));
  await expect(card.getByRole('button', { name: 'Send' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Open in Orbit' }).click();
  await expect.poll(() => said(page)).toEqual([['open', 'https://tryorbit.today/connect/send/box1']]);
});

test('a box opened again later shows what already happened', async ({ page }) => {
  const { card } = await show(page, MESSAGES_HTML, box([draft(1)]), () =>
    box([draft(1)], { code: undefined, state: 'done', results: [{ draftId: 'd1', status: 'sent' }] }),
  );
  await expect(card.getByText('Sent', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send' })).toHaveCount(0);
});

test('a press that did not reach Orbit is undone, and says so', async ({ page }) => {
  const { card } = await show(page, MESSAGES_HTML, box([draft(1)]), (_n, a) =>
    a.look ? box([draft(1)], { code: undefined }) : 'Sending from here is paused for the moment.',
  );
  await card.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(card.getByText('Sending from here is paused for the moment.')).toBeVisible();
  await expect(card.getByText('Sent', { exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
});

test('a box that cannot be checked says so, and never that nothing was sent', async ({ page }) => {
  const { card } = await show(
    page,
    MESSAGES_HTML,
    box([draft(1)]),
    () => 'Orbit could not do that just now.',
  );
  await expect(card.getByText('Orbit could not do that just now.')).toBeVisible();
  await expect(card.getByText('Nothing was sent')).toHaveCount(0);
});

test('lets the chat behind it show through, in light and dark', async ({ page }) => {
  const { card } = await show(page, MESSAGES_HTML, { drafts: [draft(1)] }, undefined, 'dark');
  await expect(card.getByText('Person 1', { exact: true })).toHaveCSS('color', 'rgb(250, 249, 245)');
  const shot = await page.screenshot({ clip: { x: 300, y: 60, width: 1, height: 1 } });
  const behind = await page.screenshot({ clip: { x: 4, y: 4, width: 1, height: 1 } });
  expect(shot.equals(behind)).toBe(true);
});
