import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { callDraftStream, type DraftSoFar, STREAM_CUT } from './draftStream';
import { setOrbitApiFetchForTests } from './orbitApi';

/** A draft written on the server, its words shown as they come, against the events the server sends. */
let api: FakeOrbitApi;
beforeEach(async () => {
  api = (await signInToFakeApi()).api;
});
afterEach(() => leaveFakeApi());

/** Answers /drafts/compose with these pieces of a stream, cut wherever the test cuts them. */
function serve(chunks: string[], fails = false) {
  const asked: unknown[] = [];
  const real = api.fetch;
  setOrbitApiFetchForTests((async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!String(input).endsWith('/drafts/compose')) return real(input, init);
    asked.push(JSON.parse(String(init?.body)));
    const bytes = chunks.map((c) => new TextEncoder().encode(c));
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          const next = bytes.shift();
          if (next) c.enqueue(next);
          else if (fails) c.error(new TypeError('network error'));
          else c.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );
  }) as typeof fetch);
  return asked;
}
const ev = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;
const body = { personId: 'p1', kind: 'outreach', channel: 'gmail' } as never;
const run = async () => {
  const seen: DraftSoFar[] = [];
  const r = await callDraftStream('/drafts/compose', body, (d) => seen.push(d));
  return { r, seen };
};

describe('callDraftStream', () => {
  it('shows the words as they come, starts over on a reset, and answers with the saved draft alone', async () => {
    const whole = [
      ': keep-alive\n\n',
      ev({ type: 'delta', field: 'body', text: 'Hi Zoë, ' }),
      ev({ type: 'reset' }),
      ev({ type: 'delta', field: 'subject', text: 'A question' }),
      ev({ type: 'delta', field: 'body', text: 'Hi Zoë' }),
      ev({ type: 'delta', field: 'body', text: ',\n\nyour talk' }),
      ev({ type: 'done', draft: { id: 'd1', body: 'Hi Zoë,\n\nYour talk helped.' } }),
    ].join('');
    // cut in the middle of lines
    const asked = serve(whole.match(/[\s\S]{1,17}/g)!);
    const { r, seen } = await run();
    expect(asked).toEqual([{ personId: 'p1', kind: 'outreach', channel: 'gmail', stream: true }]);
    expect(seen.map((d) => d.body)).toEqual(['Hi Zoë, ', '', '', 'Hi Zoë', 'Hi Zoë,\n\nyour talk']);
    expect(seen.at(-1)!.subject).toBe('A question');
    expect(r).toEqual({ ok: true, value: { draft: { id: 'd1', body: 'Hi Zoë,\n\nYour talk helped.' } } });
  });

  it('a failure after the first words is the plain failure', async () => {
    serve([
      ev({ type: 'delta', field: 'body', text: 'Hi' }),
      ev({ type: 'error', status: 502, error: { code: 'llm_failed', message: 'Orbit could not write it' } }),
    ]);
    expect((await run()).r).toMatchObject({
      ok: false,
      status: 502,
      code: 'llm_failed',
      message: 'Orbit could not write it.',
    });
  });

  it('a connection that ends early says so, so nobody asks for a second draft', async () => {
    serve([ev({ type: 'delta', field: 'body', text: 'Hi' })]);
    expect((await run()).r).toMatchObject({ ok: false, code: STREAM_CUT });
    serve([ev({ type: 'delta', field: 'body', text: 'Hi' })], true);
    expect((await run()).r).toMatchObject({ ok: false, code: STREAM_CUT });
  });

  it('a server that answers the whole draft at once is read the old way', async () => {
    const real = api.fetch;
    setOrbitApiFetchForTests((async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).endsWith('/drafts/compose')
        ? new Response(JSON.stringify({ draft: { id: 'd2' } }), {
            headers: { 'content-type': 'application/json' },
          })
        : real(input, init)) as typeof fetch);
    expect((await run()).r).toEqual({ ok: true, value: { draft: { id: 'd2' } } });
  });
});
