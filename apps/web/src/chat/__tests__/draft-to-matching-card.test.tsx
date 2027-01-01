/**
 * The card a request for drafts answers with ("draft LinkedIn messages to the bankers I know"), as the thread draws
 * it: open at once, every draft written out with who it is for (their name opens their profile), how it goes and
 * what kind it is, its own Send, and "Send all N now". Someone left out is named with the reason, their name a link.
 * A LinkedIn message to someone who is not a connection yet says it goes as a connection note.
 */
import type { User } from '@orbit/core';
import { newId } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { execute } from '../registry';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

let host: HTMLDivElement;
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

const personNamed = async (name: string) =>
  (await db.people.where('userId').equals(user.id).toArray()).find((p) => p.displayName === name)!;

describe('the drafts card of a request for drafts', () => {
  it('comes open in the thread: a row each that opens in place, Send all, who was left out and why', async () => {
    const [lucas, mei] = await Promise.all(['Lucas Khan', 'Mei Volkov'].map(personNamed));
    // Lucas was written to two days ago; Mei is not a LinkedIn connection yet
    const template = (await db.chats.where('userId').equals(user.id).first())!;
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
    await db.chats.add({
      ...template,
      id: newId('c'),
      personId: lucas!.id,
      stage: 'outreach_sent',
      stageEnteredAt: twoDaysAgo,
      threadId: undefined,
      warmUp: undefined,
      lastOutboundAt: twoDaysAgo,
      lastInboundAt: undefined,
      outOfOfficeUntil: undefined,
      bumpNotBefore: undefined,
    });
    await db.people.update(mei!.id, { linkedinConnectedOn: undefined });
    const env = await execute(
      'draft_to_matching',
      { ask: 'draft linkedin messages to the bankers I know', channel: 'linkedin', roles: ['banking'] },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind, env.summary).toBe('drafts');
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 'run_card',
      toolName: 'draft_to_matching',
      status: 'done',
      envelope: env,
    };
    const actions: CardActions = { approve: async () => undefined, cancel: async () => {}, send: () => {} };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <ResultCard block={block} actions={actions} />
        </MemoryRouter>,
      );
    });
    for (let i = 0; i < 5; i++) await settle();
    // open at once: no "Review and send" step between the student and the drafts
    expect($('[data-testid="drafts-review-send"]')).toBeNull();
    const rows = $$('[data-testid="queue-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Diego Silva');
    expect(rows[1]!.textContent).toContain('Mei Volkov');
    expect($('[data-testid="queue-send-all"]')!.textContent).toBe('Send all 2');
    // a row opens in place: the person linked, what kind of message, and the whole message to change
    await act(async () => rows[0]!.click());
    for (let i = 0; i < 5; i++) await settle();
    expect($('[data-testid="draft-to"]')!.getAttribute('href')).toMatch(/^\/people\//);
    expect($('[data-testid="queue-open"]')!.textContent).toContain('Check-in');
    expect(($('[data-testid="queue-open"] textarea') as HTMLTextAreaElement).value.length).toBeGreaterThan(
      40,
    );
    // who was left out, and why; their name opens their profile
    const skipped = $('[data-testid="drafts-skipped"]')!;
    expect(skipped.textContent).toMatch(
      /^Skipped Lucas Khan \(you wrote 2 days ago, a message fits from .+\)\.$/,
    );
    expect(skipped.querySelector('a')!.getAttribute('href')).toBe(`/people/${lucas!.id}`);
    expect(host.textContent).not.toMatch(/[—–!]/);
  }, 20_000);
});
