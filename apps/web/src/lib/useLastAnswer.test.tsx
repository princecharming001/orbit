import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { keepAnswer, lastAnswer, resetLastAnswersForTests } from './lastAnswer';
import { type LastAnswer, type LastAnswerOptions, useLastAnswer } from './useLastAnswer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let now: LastAnswer<string>;
const seen: (string | undefined)[] = [];

function Part({ at, opts }: { at: string | undefined; opts?: LastAnswerOptions }) {
  now = useLastAnswer<string>(at, opts);
  useEffect(() => {
    seen.push(now[0]);
  });
  return <span>{now[0] ?? 'nothing'}</span>;
}
const show = (at: string | undefined, opts?: LastAnswerOptions) =>
  act(async () => root.render(<Part at={at} opts={opts} />));
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 20)));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  seen.length = 0;
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  resetLastAnswersForTests();
  await db.kv.clear();
});

describe('a part of a page that opens with its last answer', () => {
  it('shows nothing the first time, keeps the server’s answer, and opens with it the next time', async () => {
    await show('forum:u1:berkeley');
    expect(host.textContent).toBe('nothing');
    expect(now[2]).toBe(false);
    await act(async () => now[1]('threads'));
    expect(host.textContent).toBe('threads');
    expect(now[2]).toBe(true);
    await act(async () => root.render(null));
    seen.length = 0;
    await show('forum:u1:berkeley');
    // the very first paint has it: there is no moment with nothing
    expect(seen[0]).toBe('threads');
    expect(now[2]).toBe(false);
  });

  it('reads the visit before from this browser’s database, and never over a newer answer', async () => {
    await db.kv.put({ key: 'last:a', value: 'from before' });
    await db.kv.put({ key: 'last:b', value: 'old' });
    await show('a');
    await settle();
    expect(host.textContent).toBe('from before');
    expect(now[2]).toBe(false);
    await show('b');
    await act(async () => now[1]('new'));
    await settle();
    expect(host.textContent).toBe('new');
  });

  it('never shows one key’s answer under another', async () => {
    keepAnswer('forum:u1:berkeley', 'berkeley threads');
    await show('forum:u1:berkeley');
    expect(host.textContent).toBe('berkeley threads');
    await show('forum:u1:stanford');
    expect(host.textContent).toBe('nothing');
    await show('forum:u2:berkeley');
    expect(host.textContent).toBe('nothing');
  });

  it('inside the same list, keeps the rows on screen until the next answer lands', async () => {
    await show('list:hot', { within: 'list' });
    await act(async () => now[1]('hot rows'));
    await show('list:new', { within: 'list' });
    expect(host.textContent).toBe('hot rows');
    expect(now[2]).toBe(false);
    await act(async () => now[1]('new rows'));
    expect(lastAnswer('list:hot')).toBe('hot rows');
    expect(lastAnswer('list:new')).toBe('new rows');
    // words typed: no key, nothing kept, the rows stay until the search answers
    await show(undefined, { within: 'list' });
    expect(host.textContent).toBe('new rows');
    await act(async () => now[1]('found'));
    expect(host.textContent).toBe('found');
    expect(lastAnswer('list:new')).toBe('new rows');
    // another list starts with nothing
    await show('other:hot', { within: 'other' });
    expect(host.textContent).toBe('nothing');
  });

  it('an answer that comes back after the page moved on is kept for its own key and not shown', async () => {
    await show('thread:1');
    const late = now[1];
    await show('thread:2');
    await act(async () => late('posts of 1'));
    expect(host.textContent).toBe('nothing');
    expect(lastAnswer('thread:1')).toBe('posts of 1');
  });

  it('for the visit only: nothing is written to the database, and a refusal drops it', async () => {
    await show('closest:u1:ana', { visitOnly: true });
    await act(async () => now[1]('ana knows'));
    await settle();
    expect(await db.kv.count()).toBe(0);
    expect(lastAnswer('closest:u1:ana')).toBe('ana knows');
    await act(async () => now[3]());
    expect(host.textContent).toBe('nothing');
    expect(lastAnswer('closest:u1:ana')).toBeUndefined();
  });

  it('a change made on the page is kept too, and does not count as the server’s answer', async () => {
    keepAnswer('votes', 'score 1');
    await show('votes');
    await act(async () => now[1]((v) => `${v}, voted`));
    expect(host.textContent).toBe('score 1, voted');
    expect(now[2]).toBe(false);
    expect(lastAnswer('votes')).toBe('score 1, voted');
  });
});
