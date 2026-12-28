/**
 * A browser with the extension in it, the stand-ins behind it, and hands on the real sidebar. Playwright does not
 * list Chrome's sidebar among its pages, so it is spoken to over the browser's own debugging channel.
 */
import path from 'node:path';
import { type BrowserContext, test as base, chromium, type Page, type Worker } from '@playwright/test';
import type { OrbitBridge, PanelState } from '../src/shared/bridge';
import { LinkedIn, Orbit } from './standins';

const DIST = path.resolve(import.meta.dirname, '..');

/** the extension's background, to run something in */
export type Background = Pick<Worker, 'evaluate'>;

export class Sidebar {
  constructor(private page: Page) {}

  private async run(expression: string): Promise<unknown> {
    const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
    const got = (await this.send('Runtime.evaluate', params)) as
      | { result: { value?: unknown }; exceptionDetails?: unknown }
      | undefined;
    if (got?.exceptionDetails) throw new Error(JSON.stringify(got.exceptionDetails));
    return got?.result?.value;
  }

  /** a picture of it, as a PNG; at another size when given one */
  async picture(size?: { width: number; height: number; scale: number }): Promise<Buffer> {
    if (size) await this.resize(size);
    // Chrome paints a side panel at the screen's own scale, whatever the override says: the clip draws it larger
    const clip = size && { x: 0, y: 0, width: size.width, height: size.height, scale: size.scale };
    const got = (await this.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) })) as {
      data: string;
    };
    return Buffer.from(got.data, 'base64');
  }

  private resized?: Awaited<ReturnType<BrowserContext['newCDPSession']>>;
  /** holds the sidebar at a size of its own for as long as the test runs */
  async resize({ width, height }: { width: number; height: number }) {
    await this.resized?.detach().catch(() => undefined);
    this.resized = undefined;
    const params = { width, height, deviceScaleFactor: 1, mobile: false };
    await this.send('Emulation.setDeviceMetricsOverride', params, (cdp) => {
      this.resized = cdp;
    });
  }

  /** undefined when no sidebar is open */
  private async send(
    method: string,
    params: object,
    /** takes the connection over, instead of it being closed after the answer */
    keep?: (cdp: Awaited<ReturnType<BrowserContext['newCDPSession']>>) => void,
  ): Promise<unknown> {
    const cdp = await this.page.context().newCDPSession(this.page);
    try {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const target = targetInfos.find(
        (t) => t.url.startsWith('chrome-extension://') && t.url.endsWith('.html'),
      );
      if (!target) return undefined;
      const { sessionId } = await cdp.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: false,
      });
      const answer = new Promise<{ result?: unknown }>((r) =>
        cdp.on('Target.receivedMessageFromTarget', (e) => r(JSON.parse(e.message))),
      );
      await cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id: 1, method, params }),
      });
      const got = await Promise.race([answer, new Promise<undefined>((r) => setTimeout(r, 15_000))]);
      return got?.result;
    } finally {
      if (keep) keep(cdp);
      else await cdp.detach().catch(() => undefined);
    }
  }

  /** stops the background, as Chrome does when it has been idle */
  async sleep() {
    const cdp = await this.page.context().newCDPSession(this.page);
    const { targetInfos } = await cdp.send('Target.getTargets');
    const { targetId } = targetInfos.find((t) => t.type === 'service_worker')!;
    await cdp.send('Target.closeTarget', { targetId });
    await cdp.detach();
  }

  /** the words in the sidebar */
  async text(): Promise<string> {
    return ((await this.run('document.body.innerText')) ?? '') as string;
  }
  /** presses a button in it by its name */
  async press(name: string): Promise<boolean> {
    return (await this.run(
      `(() => { const b = [...document.querySelectorAll('button, a')].find((x) => x.textContent.trim() === ${JSON.stringify(name)}); b?.click(); return !!b; })()`,
    )) as boolean;
  }
  async open(): Promise<boolean> {
    return (await this.run('true')) === true;
  }
  /** what the sidebar was last told */
  async state(): Promise<PanelState | undefined> {
    return (await this.run('window.last')) as PanelState | undefined;
  }
  async seen(): Promise<PanelState[]> {
    return ((await this.run('window.seen')) ?? []) as PanelState[];
  }
  /** calls the real bridge inside the sidebar */
  call<K extends keyof OrbitBridge>(name: K, ...args: unknown[]): Promise<unknown> {
    return this.run(`bridge.${name}(...${JSON.stringify(args)})`);
  }
}

interface Fixtures {
  /** which build to load: the one with the bare sidebar, or the one with Orbit's own */
  build: string;
  /** the size of LinkedIn's page, and how many real pixels one of its own is */
  look: { width: number; height: number; scale: number };
  linkedin: LinkedIn;
  orbit: Orbit;
  /** what answers for Orbit: the stand-in, or in real.spec.ts the real one */
  server: { start(): Promise<number>; stop(): void | Promise<void> };
  context: BrowserContext;
  worker: Background;
  page: Page;
  sidebar: Sidebar;
  /** the button on the page */
  button: ReturnType<Page['locator']>;
  signedIn: () => Promise<void>;
  /** everything the pages and the background complained about */
  complaints: string[];
}

export const test = base.extend<Fixtures>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from this pattern
  linkedin: async ({}, use) => use(new LinkedIn()),
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from this pattern
  orbit: async ({}, use) => {
    await use(new Orbit());
  },
  server: async ({ orbit }, use) => use(orbit),
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from this pattern
  complaints: async ({}, use) => use([]),
  build: ['dist-e2e', { option: true }],
  look: [{ width: 1280, height: 800, scale: 1 }, { option: true }],
  context: async ({ linkedin, server, complaints, build, look }, use) => {
    const port = await server.start();
    const dist = path.join(DIST, build);
    const launch = () =>
      chromium.launchPersistentContext('', {
        channel: 'chromium',
        headless: true,
        viewport: { width: look.width, height: look.height },
        deviceScaleFactor: look.scale,
        args: [
          `--disable-extensions-except=${dist}`,
          `--load-extension=${dist}`,
          `--host-resolver-rules=MAP orbit.test:4979 127.0.0.1:${port} , MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
        ],
      });
    let context = await launch();
    // on a busy machine Playwright can miss the background starting, and is never told of it again
    for (let i = 0; i < 2 && !context.serviceWorkers().length; i++) {
      const seen = await context.waitForEvent('serviceworker', { timeout: 8000 }).catch(() => undefined);
      if (seen) break;
      await context.close();
      context = await launch();
    }
    context.on('console', (m) => void (m.type() === 'error' && complaints.push(m.text())));
    context.on('weberror', (e) => void complaints.push(String(e.error())));
    await linkedin.attach(context);
    await use(context);
    await context.close();
    await server.stop();
  },
  worker: async ({ context }, use) => {
    // Chrome stops the background when it is idle and starts another later: always the one that is there now
    const evaluate = async (f: never, arg: never) =>
      (context.serviceWorkers().at(-1) ?? (await context.waitForEvent('serviceworker'))).evaluate(f, arg);
    await use({ evaluate } as unknown as Background);
  },
  page: async ({ context, worker }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    // Chrome is up a moment before the extension reaches the pages it opens: go on once one has it
    await base
      .expect(async () => {
        await page.goto('https://www.linkedin.com/feed/');
        const there = await worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ url: 'https://www.linkedin.com/*' });
          return chrome.tabs.sendMessage(tab!.id!, { type: 'bg:ping' }).catch(() => false);
        });
        base.expect(there).toBe(true);
      })
      .toPass({ timeout: 40_000 });
    await use(page);
  },
  sidebar: async ({ page }, use) => use(new Sidebar(page)),
  button: async ({ page }, use) => use(page.locator('[data-orbit-button] button')),
  /** signs in the quick way: over the page's own message, before LinkedIn is opened */
  signedIn: async ({ page }, use) => {
    await use(async () => {
      await page.goto('http://orbit.test:4979/extension');
      await page.click('#connect');
      await base.expect(page.locator('#out')).toContainText('"signedIn":true');
    });
  },
});
export const expect = base.expect;
