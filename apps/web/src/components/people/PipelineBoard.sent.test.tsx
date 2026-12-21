import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { refreshSyncStatus } from '../../engine/serverSync';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ToastProvider } from '../../ui';
import { PipelineBoard } from './PipelineBoard';

/**
 * The owner's screenshot: a pipeline card "Charlize Dang / Connection request / Sending..." stuck on Sending. A card
 * whose message is approved says the done state at once ("Request sent" for a connection request, "Sent" otherwise),
 * with Undo beside it while the undo window is open, and never "Sending", however long LinkedIn takes.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-12-03T15:00:00.000Z';
const P = '5b2d1c3e-4b5f-4a6b-8c7d-9e0f1a2b3c51';
let user: User;
let unmount: (() => void) | undefined;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function LiveBoard() {
  const data = useLiveQuery(async () => {
    const chats = await db.chats.toArray();
    const people = new Map((await db.people.toArray()).map((p) => [p.id, p]));
    return { chats, people };
  }, []);
  if (!data) return null;
  return (
    <PipelineBoard
      rows={data.chats.map((chat) => ({ chat, person: data.people.get(chat.personId)! }))}
      stages={['identified', 'outreach_sent']}
      filtering={false}
      narrow={false}
      nextFor={() => undefined}
      meetingFor={() => undefined}
      move={() => undefined}
      remove={() => undefined}
      setTime={() => undefined}
    />
  );
}

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <LiveBoard />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('pipeline-board'), 'the board');
}

/** Charlize, not a connection yet (a LinkedIn message to her goes as a connection request), with a chat */
async function charlize(over: Partial<Person> = {}) {
  await db.people.put({
    id: P,
    userId: user.id,
    displayName: 'Charlize Dang',
    firstName: 'Charlize',
    lastName: 'Dang',
    nameNormalized: 'charlize dang',
    emails: [],
    linkedinSlug: 'charlize-dang',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
    ...over,
  } as Person);
  await db.chats.put({
    id: 'chat-charlize',
    userId: user.id,
    personId: P,
    stage: 'identified',
    stageEnteredAt: AT,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: AT,
    updatedAt: AT,
  } as CoffeeChat);
}

async function message(over: Partial<OutboundMessage>) {
  await db.outbound.put({
    id: 'msg-1',
    userId: user.id,
    personId: P,
    chatId: 'chat-charlize',
    channel: 'linkedin',
    kind: 'outreach',
    bodyDraft: 'Hi Charlize, could I ask you two questions about payments infra?',
    bodyFinal: 'Hi Charlize, could I ask you two questions about payments infra?',
    status: 'queued',
    createdAt: AT,
    updatedAt: AT,
    ...over,
  } as OutboundMessage);
}

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
  user = (await db.users.get(signedIn.user.id))!;
  signedIn.api.state.linkedin.status = 'active';
  await refreshSyncStatus();
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a pipeline card with a message on its way', () => {
  it('a connection request inside its undo window: "Request sent · Undo", never "Sending in 8s"', async () => {
    await charlize();
    await message({ status: 'queued', sendAt: new Date(Date.now() + 8_000).toISOString() });
    await mount();
    await until(() => !!q('chat-card-sent'), 'the sent line');
    expect(q('chat-card-sent')!.textContent).toBe('Request sent·Undo');
    expect(document.body.textContent).not.toMatch(/Sending/);
    // Undo puts the message back as a draft, and the line goes
    await act(async () => q('chat-card-undo')!.click());
    await until(() => !q('chat-card-sent'), 'the line gone');
    expect((await db.outbound.get('msg-1'))!.status).toBe('draft');
  });

  it('a request LinkedIn has not answered yet (sending, for minutes): "Request sent", no Undo', async () => {
    await charlize();
    await message({ status: 'sending', sendAt: undefined });
    await mount();
    await until(() => !!q('chat-card-sent'), 'the sent line');
    expect(q('chat-card-sent')!.textContent).toBe('Request sent');
    expect(q('chat-card-undo')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Sending/);
  });

  it('a message to a connection says "Sent"', async () => {
    await charlize({ linkedinConnectedOn: '2025-01-01' });
    await message({ status: 'sending' });
    await mount();
    await until(() => !!q('chat-card-sent'), 'the sent line');
    expect(q('chat-card-sent')!.textContent).toBe('Sent');
    expect(document.body.textContent).not.toMatch(/Sending/);
  });

  it('an email waiting out its window says "Sent · Undo"', async () => {
    await charlize();
    await message({ channel: 'gmail', status: 'queued', sendAt: new Date(Date.now() + 9_000).toISOString() });
    await mount();
    await until(() => !!q('chat-card-sent'), 'the sent line');
    expect(q('chat-card-sent')!.textContent).toBe('Sent·Undo');
    expect(document.body.textContent).not.toMatch(/Sending/);
  });
});
