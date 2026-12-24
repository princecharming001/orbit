/**
 * "Reset" on a connection note goes back to Orbit's text, and a connection note of Orbit's is never over 200
 * characters: a suggestion saved longer than that (by an older version) comes back fitted. The counter is the same
 * text as before, and what the student types by hand is still theirs to count.
 */
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { draftTypedMessage } from '../engine/brief';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { ToastProvider } from '../ui';
import { DraftEditor } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const PERSON_ID = 'p_2a6c9e14-7d3b-4f58-9a01-5c8e2b7d4f36';
/** The owner's screenshot: "Connection note · 266/200", with Reset beside it. */
const SUGGESTED =
  "Hi Robert, I'm a Berkeley student who's been building product since high school (2 exits), and I'm applying to a role at Anthropic. Would you be open to a 15 min call in the next couple weeks on how your team decides what to build? Totally fine if not. Thanks, Anish";
let user: User;
let draftId: string;

const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};

function Harness({ id, compact }: { id: string; compact?: boolean }) {
  const { user: me } = useSession();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor draft={draft} compact={compact} onApprove={async () => undefined} onCancel={() => {}} />
  );
}

async function mount(props: { compact?: boolean } = {}) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={draftId} {...props} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!host.querySelector('textarea'), 'the editor');
  await settle();
  return {
    host,
    area: () => host.querySelector<HTMLTextAreaElement>('textarea')!,
    count: () => host.querySelector<HTMLElement>('[data-testid="draft-char-count"]')?.textContent ?? '',
    reset: () =>
      [...host.querySelectorAll<HTMLElement>('button')].find((b) =>
        /^Reset/.test(b.textContent?.trim() ?? ''),
      ),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

beforeEach(async () => {
  await wipeDatabase();
  ({ user } = (await signInToFakeApi()) as unknown as { user: User });
  const at = '2026-11-20T12:00:00.000Z';
  await db.people.put({
    id: PERSON_ID,
    userId: user.id,
    displayName: 'Robert B',
    firstName: 'Robert',
    lastName: 'B',
    nameNormalized: 'robert b',
    emails: [],
    linkedinUrl: 'https://www.linkedin.com/in/robert-b',
    linkedinSlug: 'robert-b',
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  draftId = (await draftTypedMessage(user, PERSON_ID, 'linkedin', SUGGESTED))!.id;
  // as the screenshot: Orbit's suggestion under the text the chat wrote over it
  await db.outbound.update(draftId, { kind: 'outreach', bodyFinal: `${SUGGESTED} And one more line.` });
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('Reset on a connection note', () => {
  for (const compact of [false, true])
    it(`goes back to a note of 200 at most (${compact ? 'the card' : 'the full editor'})`, async () => {
      const ui = await mount({ compact });
      expect(ui.area().value.length).toBeGreaterThan(266);
      expect(ui.count()).toMatch(/\d+\s?\/\s?200/);
      const reset = ui.reset();
      expect(reset, 'Reset is offered on an edited note').toBeTruthy();
      await act(async () => reset!.click());
      await settle();
      const note = ui.area().value;
      expect(note.length, note).toBeLessThanOrEqual(200);
      expect(note.startsWith("Hi Robert, I'm a Berkeley student")).toBe(true);
      expect(note).toContain('Would you be open to a 15 min call');
      expect(note).not.toMatch(/Thanks|fine if not|…|\.\.\./);
      // the same counter as before, now inside the limit
      expect(ui.count()).toContain(`${note.length}`);
      expect(ui.count()).toMatch(/\/\s?200/);
      ui.unmount();
    });

  it('a message to a connection resets to the suggestion as it is: only a note has the limit', async () => {
    await db.people.update(PERSON_ID, { linkedinConnectedOn: '2026-03-01' });
    const ui = await mount();
    await act(async () => ui.reset()!.click());
    await settle();
    expect(ui.area().value).toBe(SUGGESTED);
    ui.unmount();
  });
});

describe('a draft opened a moment before the page hears of its last save', () => {
  it('shows the newer words, and never writes the older ones back', async () => {
    const ui = await mount();
    const newer = `${SUGGESTED} What I typed just before closing it.`;
    await act(async () => {
      await db.outbound.update(draftId, { bodyFinal: newer });
    });
    await until(() => ui.area().value === newer, 'the newer words');
    ui.unmount();
    await settle();
    expect((await db.outbound.get(draftId))!.bodyFinal).toBe(newer);
  });

  it('leaves the words the student is typing alone', async () => {
    const ui = await mount();
    const mine = `${SUGGESTED} Mine.`;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(ui.area(), mine);
      ui.area().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await db.outbound.update(draftId, { bodyFinal: `${SUGGESTED} From somewhere else.` });
    });
    await settle();
    expect(ui.area().value).toBe(mine);
    ui.unmount();
    await settle();
  });
});
