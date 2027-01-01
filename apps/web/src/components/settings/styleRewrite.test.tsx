/** Writing style with Claude there: what is typed or pressed really rewrites the message, and can be stopped and undone. */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { type LlmClient, setSharedLlmClientFactoryForTests } from '../../integrations/anthropic';
import { writePrefs } from '../../integrations/prefs';
import { setSharedClaudeUrlForTests } from '../../integrations/shared-claude';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { OutreachCoach } from './OutreachCoach';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Ask {
  call: string;
  prompt: string;
  signal?: AbortSignal;
}
const asks: Ask[] = [];
/** what Claude answers: the fields of one answer, an error, or a wait that only a stop ends */
let answer: (a: Ask) => Record<string, unknown> | Error | 'never';
const reply = (body: string, extra: Record<string, unknown> = {}) => ({
  subject: 'Your onboarding post',
  body,
  avg_message_words: null,
  formality: null,
  contractions: null,
  exclamations: null,
  emoji: null,
  greeting: null,
  signoff: null,
  avoid: [],
  note: null,
  drop_notes: [],
  ...extra,
});

let api: FakeOrbitApi;
let user: User;
let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  asks.length = 0;
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  writePrefs({ anthropicApiKey: undefined, sharedClaudePause: undefined, llmUsage: undefined });
  setSharedClaudeUrlForTests('https://proxy.test/functions/v1/orbit-claude');
  setSharedLlmClientFactoryForTests(
    (call) =>
      ({
        messages: {
          parse: async (p: { messages: { content: string }[] }, o?: { signal?: AbortSignal }) => {
            const a: Ask = { call, prompt: p.messages[0]!.content, signal: o?.signal };
            asks.push(a);
            const r = answer(a);
            if (r === 'never')
              await new Promise((_, no) =>
                o!.signal!.addEventListener('abort', () => no(new Error('aborted'))),
              );
            if (r instanceof Error) throw r;
            return {
              parsed_output: r,
              stop_reason: 'end_turn',
              usage: { input_tokens: 1, output_tokens: 1 },
            };
          },
        },
      }) as unknown as LlmClient,
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <OutreachCoach user={user} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  setSharedLlmClientFactoryForTests(undefined);
  setSharedClaudeUrlForTests(undefined);
  await leaveFakeApi();
});

const settle = async () => {
  for (let i = 0; i < 30; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const q = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const press = async (id: string) => {
  expect(q(id), id).toBeTruthy();
  await act(async () => q(id)!.click());
  await settle();
};
const box = () => q('coach-feedback-input') as unknown as HTMLInputElement;
const say = async (words: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), words);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('coach-apply');
};
const body = () => q('coach-sample-body')!.textContent!;
const kind = async (name: string) => {
  await act(async () =>
    [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((t) => t.textContent === name)!.click(),
  );
  await settle();
};
const card = async () => (await db.styles.get(user.id))?.card;
/** the notes the student gave, without the line every fresh card starts with */
const own = (notes?: string) =>
  (notes ?? '')
    .split('\n')
    .filter((l) => l !== 'Warm preset.')
    .join('\n');
const shared = () =>
  api.calls.map((c) => (c.body as { styleCard?: { notes: string } })?.styleCard).filter((c) => !!c);

it('writes the message again as asked, keeps it for every draft, and goes back and forth', async () => {
  const first = body();
  answer = () => reply('Hey Sarah,\n\nOne: climbing.\n\nAnish', { note: 'Mention climbing when it fits.' });
  await say('mention that I like climbing');
  expect(asks[0]!.call).toBe('style');
  expect(asks[0]!.prompt).toContain('mention that I like climbing');
  const one = body();
  expect(one).toContain('One: climbing.');
  expect(q('coach-sample-subject')!.textContent).toBe('Your onboarding post');
  expect(own((await card())?.notes)).toBe('Mention climbing when it fits.');
  expect(own(shared().at(-1)!.notes)).toBe('Mention climbing when it fits.');
  expect(box().value).toBe('');

  // the next one starts from what is on the screen
  answer = () =>
    reply('Hey Sarah,\n\nTwo: no climbing.\n\nAnish', {
      note: 'Never mention hobbies.',
      drop_notes: ['Mention climbing when it fits.'],
    });
  await say('actually leave hobbies out');
  expect(asks[1]!.prompt).toContain('One: climbing.');
  expect(own((await card())?.notes)).toBe('Never mention hobbies.');

  expect(q('coach-redo')!.disabled).toBe(true);
  await press('coach-undo');
  expect(body()).toBe(one);
  expect(own((await card())?.notes)).toBe('Mention climbing when it fits.');
  await press('coach-undo');
  expect(body()).toBe(first);
  expect(own((await card())?.notes)).toBe('');
  expect(q('coach-undo')!.disabled).toBe(true);
  await press('coach-redo');
  expect(body()).toBe(one);
  await press('coach-redo');
  expect(body()).toContain('Two: no climbing.');
  expect(own((await card())?.notes)).toBe('Never mention hobbies.');
  expect(asks).toHaveLength(2);
}, 30_000);

it.each(['warmer', 'shorter', 'more-direct', 'different-sign-off'])(
  'pressing %s writes the message again',
  async (s) => {
    answer = () => reply(`Hey Sarah,\n\nWritten for ${s}.\n\nAnish`, { note: `Note for ${s}.` });
    await press(`coach-suggest-${s}`);
    expect(asks).toHaveLength(1);
    expect(body()).toContain(`Written for ${s}.`);
    expect((await card())!.notes).toContain(`Note for ${s}.`);
    expect(q('coach-apply')).toBeTruthy();
  },
  30_000,
);

it('asks Claude nothing until something is asked of it', async () => {
  answer = () => reply('x');
  await kind('Reply');
  await kind('Follow-up');
  expect(asks).toHaveLength(0);
}, 30_000);

it('stops: nothing is saved, the message stays and the words come back', async () => {
  const first = body();
  const was = await card();
  answer = () => 'never';
  await say('make it rhyme');
  expect(q('coach-apply')).toBeNull();
  await press('coach-stop');
  expect(asks[0]!.signal!.aborted).toBe(true);
  expect(q('coach-stop')).toBeNull();
  expect(body()).toBe(first);
  expect(await card()).toEqual(was);
  expect(box().value).toBe('make it rhyme');
  expect(q('coach-undo')!.disabled).toBe(true);
  expect(q('coach-note')!.textContent).toBe('');
}, 30_000);

it('says so when it fails, and keeps the words', async () => {
  const first = body();
  answer = () => new Error('boom');
  await say('make it rhyme');
  expect(q('coach-note')!.textContent).toBeTruthy();
  expect(body()).toBe(first);
  expect(box().value).toBe('make it rhyme');
  expect(q('coach-undo')!.disabled).toBe(true);
}, 30_000);

it('brings the other kinds in line, within their limits, and remembers each', async () => {
  answer = () => reply('Hey Sarah,\n\nClimbing.\n\nAnish', { note: 'Mention climbing.' });
  await say('mention climbing');
  answer = () =>
    reply(`Hey Sarah, I climb too. ${'I liked how you wrote it. '.repeat(12)}Anish`, { note: 'x' });
  await kind('LinkedIn note');
  expect(asks).toHaveLength(2);
  expect(asks[1]!.prompt).not.toContain('asks to change');
  expect(body()).toContain('I climb too');
  expect(body().length).toBeLessThanOrEqual(200);
  expect(own((await card())?.notes)).toBe('Mention climbing.');
  await kind('Cold email');
  expect(body()).toContain('Climbing.');
  await kind('LinkedIn note');
  expect(asks).toHaveLength(2);
  // Undo goes to the message it was about
  await press('coach-undo');
  expect(q('coach-sample-subject')).toBeTruthy();
  expect(body()).not.toContain('Climbing.');
}, 30_000);
