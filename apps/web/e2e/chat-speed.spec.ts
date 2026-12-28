import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * How fast "hi" is answered in Gravity (Auto), in the real app with a key, against a stand-in for Anthropic that
 * answers at once: the greeting goes the fast path (the light model, no tools, no thinking) and its words are on screen
 * well before the wait game would show (three seconds); the next real question goes the full way. Nothing here reaches
 * the real API.
 */

const sse = (model: string, text: string) =>
  [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_e2e',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 0 },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    ...text
      .split(/(?<= )/)
      .map(
        (t) =>
          [
            'content_block_delta',
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } },
          ] as const,
      ),
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 12 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ]
    .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
    .join('');

interface Seen {
  model: string;
  tools: number;
  bytes: number;
}

async function standIn(page: Page): Promise<Seen[]> {
  const seen: Seen[] = [];
  await page.route('https://api.anthropic.com/**', (r) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': r.request().headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const raw = r.request().postData() ?? '{}';
    const body = JSON.parse(raw) as { model: string; tools?: unknown[] };
    seen.push({ model: body.model, tools: body.tools?.length ?? 0, bytes: raw.length });
    const text = body.model.includes('haiku')
      ? 'hey Sam, good to see you. what are we working on?'
      : 'Nobody has gone quiet this week.';
    return r.fulfill({
      status: 200,
      headers: cors,
      contentType: 'text/event-stream',
      body: sse(body.model, text),
    });
  });
  return seen;
}

test('"hi" in Gravity takes the fast path and is on screen before the wait game would show', async ({
  page,
}) => {
  // loading the demo takes most of this on a busy machine
  test.setTimeout(240_000);
  const seen = await standIn(page);
  await loadDemo(page, { clock: false });
  await page.evaluate(() =>
    localStorage.setItem('orbit.prefs.v1', JSON.stringify({ anthropicApiKey: 'sk-ant-e2e' })),
  );
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
  const composer = page.getByTestId('composer-input');
  await composer.fill('hi');
  const t0 = Date.now();
  await page.keyboard.press('Enter');
  const answer = page.getByTestId('turn-assistant').last();
  await expect(answer).toContainText('good to see you', { timeout: 10_000 });
  const elapsed = Date.now() - t0;
  console.log(`"hi" to its first words on screen: ${elapsed} ms (stand-in model answers at once)`);
  expect(elapsed).toBeLessThan(3_000);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ model: 'claude-haiku-5-5', tools: 0 });
  expect(seen[0]!.bytes).toBeLessThan(25_000);

  // the next real question goes the full way, on the chat model with its tools
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer.fill('who went quiet');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('turn-assistant').last()).toContainText('Nobody has gone quiet', {
    timeout: 20_000,
  });
  // CHAT_MODEL (integrations/llmState.ts): the model new chats run on
  expect(seen.at(-1)).toMatchObject({ model: 'claude-sonnet-5-6' });
  expect(seen.at(-1)!.tools).toBeGreaterThan(10);
});
