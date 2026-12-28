/** Draws public/icons/*.png from the web app's favicon. Run by hand when the mark changes: node scripts/icons.mjs */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(path.join(root, '../web/public/favicon.svg'), 'utf8');
const browser = await chromium.launch();
for (const size of [16, 32, 48, 128]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  // the store asks for the 128 one to have air around it
  const pad = size === 128 ? 16 : 0;
  await page.setContent(
    `<style>*{margin:0}svg{display:block;width:${size - pad * 2}px;height:${size - pad * 2}px;margin:${pad}px}</style>${svg}`,
  );
  await page.screenshot({ path: path.join(root, `public/icons/${size}.png`), omitBackground: true });
  await page.close();
}
await browser.close();
