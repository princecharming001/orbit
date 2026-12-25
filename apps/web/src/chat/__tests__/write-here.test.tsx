/**
 * Asked for a message, the answer always has the message in it, to edit and send: never a sentence saying to wait or
 * to warm up first. The answers saved before that was so get a button that writes it inside the same card, and a
 * warm-up shows its own note, follow-up, Send request now and Stop.
 */
import type { CoffeeChat, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { execute, modelResult } from '../registry';
import type { ResultEnvelope } from '../types';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { readDraft, readSaid } from '../ui/cards/shapes';
import { makeCtx, nextToolUseId } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 86_400_000;
let user: User;
let host: HTMLDivElement | undefined;
let root: Root | undefined;

async function person(extra: Partial<Person> = {}): Promise<Person> {
  const at = new Date(Date.now() - 30 * DAY).toISOString();
  const p = {
    id: 'p1',
    userId: user.id,
    displayName: 'Tim Wang',
    firstName: 'Tim',
    lastName: 'Wang',
    nameNormalized: 'tim wang',
    emails: [],
    linkedinUrl: 'https://www.linkedin.com/in/tim-wang',
    linkedinSlug: 'tim-wang',
    relationshipType: 'unknown',
    strength: 0.05,
    tieScore: 4,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 0,
    sources: ['linkedin'],
    isHuman: true,
    tags: [],
    currentTitle: 'Analyst',
    currentOrganizationRaw: 'Evercore',
    createdAt: at,
    updatedAt: at,
    ...extra,
  } as Person;
  await db.people.put(p);
  return p;
}

beforeEach(async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
  setCurrentUserId(user.id);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const q = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const write = (input: Record<string, unknown>) =>
  execute('create_draft', input, makeCtx(user, { toolUseId: nextToolUseId(), now: new Date() }));

/** The card as the chat and the side panel draw it, its buttons running the real tool. */
async function show(envelope: ResultEnvelope) {
  const runStep = vi.fn(
    async (_origin: string, step: { run: { tool: string; input: Record<string, unknown> } }) =>
      write(step.run.input),
  );
  const actions = {
    approve: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    send: vi.fn(),
    runStep,
  } as unknown as CardActions;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ResultCard
              block={{
                type: 'tool',
                toolUseId: 'tu_old',
                toolName: 'create_draft',
                status: 'done',
                envelope,
              }}
              actions={actions}
            />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  return { runStep };
}
const shows = (id: string) =>
  vi.waitFor(async () => {
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(q(id)).not.toBeNull();
  });

describe('asked to write to someone the student wrote to days ago', () => {
  it('gives the follow-up, with the timing in one line above it', async () => {
    const p = await person({ emails: ['tim@example.com'], primaryEmail: 'tim@example.com' });
    const sent = new Date(Date.now() - 2 * DAY).toISOString();
    await db.chats.add({
      id: 'c1',
      userId: user.id,
      personId: p.id,
      stage: 'outreach_sent',
      stageEnteredAt: sent,
      firstOutreachAt: sent,
      lastOutboundAt: sent,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: sent,
      updatedAt: sent,
    } as CoffeeChat);
    const env = await write({ personId: p.id });
    expect(env.kind, env.summary).toBe('draft');
    const draft = await db.outbound.get(readDraft(env.data)!.draftId);
    expect(draft).toMatchObject({ kind: 'bump', status: 'draft' });
    expect(readSaid(env.data)).toMatch(/^You wrote to Tim .+ A follow-up fits best from .+\.$/);
  });
});

describe('answers saved before a draft was always written', () => {
  const old = (data: Record<string, unknown>, summary: string): ResultEnvelope => ({
    kind: 'text',
    data: { person: { id: 'p1', displayName: 'Tim Wang', firstName: 'Tim' }, ...data },
    summary,
  });

  it('a suggested warm-up: one press writes the message, and its editor takes the card’s place', async () => {
    await person();
    const { runStep } = await show(old({ choice: 'warmup' }, 'Warm up first?'));
    await shows('write-here');
    expect(host!.textContent).not.toMatch(/suggests a short warm-up|LinkedIn only/);
    await act(async () => q('write-here')!.click());
    await shows('draft-warm-up-first');
    expect(q('write-here')).toBeNull();
    expect(runStep).toHaveBeenCalledTimes(1);
    expect(host!.querySelector('textarea')).not.toBeNull();
    expect(await db.outbound.count()).toBe(1);
  });

  it('"wait a few days": the same, as a follow-up', async () => {
    await person();
    const { runStep } = await show(
      old(
        { wait: { since: new Date().toISOString(), reason: 'too_soon' } },
        'Tim has not replied yet. Pass a kind to write anyway.',
      ),
    );
    await shows('write-here');
    expect(host!.textContent).not.toContain('Pass a kind');
    await act(async () => q('write-here')!.click());
    await vi.waitFor(() => expect(runStep).toHaveBeenCalledTimes(1));
    expect(runStep.mock.calls[0]![1].run.input).toEqual({ personId: 'p1', kind: 'bump' });
  });
});

describe('a warm-up that started', () => {
  it('shows the warm-up with its buttons, in the student’s words and not the model’s', async () => {
    await person();
    const env = await execute(
      'create_draft',
      { personId: 'p1', warmUp: 'start' },
      makeCtx(user, { toolUseId: nextToolUseId(), now: new Date(), tapped: true }),
    );
    expect(env.kind).toBe('text');
    expect(env.summary).not.toMatch(/the student|pipeline card|needed from them/i);
    expect(JSON.stringify(modelResult('create_draft', env))).toContain('Tim');
    await show(env);
    await shows('warmup-plan-view');
    expect(q('warmup-send-now')?.textContent).toBe('Send request now');
    expect(q('warmup-plan-stop')?.textContent).toBe('Stop warm-up');
  });

  it('one saved with the old wording shows the same, and one that is over offers the message', async () => {
    await person();
    const saved: ResultEnvelope = {
      kind: 'text',
      data: { warmUpStarted: true, person: { id: 'p1', displayName: 'Tim Wang', firstName: 'Tim' } },
      summary: 'Orbit runs it. The student can edit both. Nothing more is needed from them.',
    };
    await show(saved);
    await shows('write-here');
    expect(host!.textContent).not.toMatch(/The student/);
  });
});
