#!/usr/bin/env node
/**
 * Builds the cards an assistant shows (src/cards/ui) into src/cards/html.gen.ts, each one page with its code and style
 * inside. The result is committed; `--check` says whether it is current.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const cards = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/cards');
const out = path.join(cards, 'html.gen.ts');

export async function cardsSource() {
  const css = (
    await transform(readFileSync(path.join(cards, 'ui/style.css'), 'utf8'), { loader: 'css', minify: true })
  ).code;
  const page = async (name) => {
    const r = await build({
      entryPoints: [path.join(cards, `ui/${name}.ts`)],
      bundle: true,
      write: false,
      minify: true,
      charset: 'ascii',
      format: 'iife',
      target: ['es2020'],
      legalComments: 'none',
    });
    const js = r.outputFiles[0].text.trim().replaceAll('</', '<\\/');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orbit</title><style>${css.trim()}</style></head><body><main id="card"></main><script>${js}</script></body></html>`;
  };
  const [people, messages] = await Promise.all([page('people'), page('messages')]);
  return `// Made by scripts/cards.mjs from src/cards/ui. Do not edit; run \`pnpm --filter @orbit/mcp cards\`.
export const PEOPLE_HTML = ${JSON.stringify(people)};
export const MESSAGES_HTML = ${JSON.stringify(messages)};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = await cardsSource();
  if (process.argv.includes('--check')) {
    if (readFileSync(out, 'utf8') !== source) {
      console.error('The cards are not current: run pnpm --filter @orbit/mcp cards');
      process.exit(1);
    }
  } else {
    writeFileSync(out, source);
    console.log(`cards ${Math.round(source.length / 1024)} KB`);
  }
}
