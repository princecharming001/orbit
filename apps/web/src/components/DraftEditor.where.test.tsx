/**
 * Where a message goes is said once above it, before Send (audit PL-12): "Email to lena@ramp.com" or "LinkedIn message
 * to Lena Novak". A reply to a thread shows the thread's subject, which it keeps.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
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
import { DraftEditor, whereLine } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

vi.mock('../engine/send', async (orig) => ({
  ...(await orig<typeof import('../engine/send')>()),
  emailSendsFromOrbit: async () => true,
}));

const PERSON_ID = 'p_5d1f7c20-3b8e-4a96-8c15-7e2a9b4d6f08';
let user: User;
let emailId: string;
let linkedinId: string;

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

function Harness({ id, compact, thread }: { id: string; compact?: boolean; thread?: boolean }) {
  const { user: me } = useSession();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      compact={compact}
      thread={thread}
      approveLabel="Send to Lena"
      onApprove={async () => undefined}
      onCancel={() => {}}
    />
  );
}

async function mount(id: string, props: { compact?: boolean; thread?: boolean } = {}) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={id} {...props} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!host.querySelector('textarea'), 'the editor');
  await settle();
  return {
    host,
    q: (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`),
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
    displayName: 'Lena Novak',
    firstName: 'Lena',
    lastName: 'Novak',
    nameNormalized: 'lena novak',
    primaryEmail: 'lena@ramp.com',
    emails: ['lena@ramp.com'],
    linkedinUrl: 'https://www.linkedin.com/in/lena-novak',
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  emailId = (await draftTypedMessage(user, PERSON_ID, 'gmail', 'Hi Lena, a question about your team.'))!.id;
  linkedinId = (await draftTypedMessage(user, PERSON_ID, 'linkedin', 'Hi Lena, a question about Ramp.'))!.id;
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('the words that say where a message goes', () => {
  const lena = { displayName: 'Lena Novak', firstName: 'Lena', primaryEmail: 'lena@ramp.com' };
  it('an email names the address, a LinkedIn message the person', () => {
    expect(whereLine({ channel: 'gmail' }, lena)).toBe('Email to lena@ramp.com');
    expect(whereLine({ channel: 'gmail', toEmail: 'lena.n@gmail.com' }, lena)).toBe(
      'Email to lena.n@gmail.com',
    );
    expect(whereLine({ channel: 'linkedin' }, lena)).toBe('LinkedIn message to Lena Novak');
    expect(whereLine({ channel: 'linkedin' }, lena, { connectionNote: true })).toBe(
      'LinkedIn connection note to Lena Novak',
    );
    expect(whereLine({ channel: 'imessage' }, lena)).toBe('Text to Lena Novak');
    expect(whereLine({ channel: 'instagram' }, lena)).toBe('Instagram message to Lena Novak');
    expect(whereLine({ channel: 'x' }, lena)).toBe('X message to Lena Novak');
  });

  it('an email with no address yet says so, and nothing has a dash or an exclamation mark', () => {
    const none = { displayName: 'Lena Novak', firstName: 'Lena' };
    expect(whereLine({ channel: 'gmail' }, none)).toBe('Email to Lena Novak, no address yet');
    for (const c of ['gmail', 'linkedin', 'imessage', 'instagram', 'x'] as const)
      expect(whereLine({ channel: c }, none, { connectionNote: true })).not.toMatch(/[—–!]/);
  });
});

describe('the editor says where the message goes before Send (PL-12)', () => {
  it('a card in Drafts (the full editor, no To line) starts with the Gmail mark and "To lena@ramp.com", above the subject and the message', async () => {
    const ui = await mount(emailId);
    // the mark says it is an email; the word stays for a screen reader only
    expect(ui.q('draft-where')!.textContent).toBe('Email To lena@ramp.com');
    expect(ui.q('draft-where')!.querySelector('.sr-only')?.textContent).toBe('Email ');
    const where = ui.q('draft-where')!;
    const subject = ui.host.querySelector('input[placeholder="Subject"]')!;
    const box = ui.host.querySelector('textarea')!;
    expect(subject).toBeTruthy();
    expect(where.compareDocumentPosition(subject) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(subject.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    ui.unmount();
  });

  it('a LinkedIn draft in a card says it is a LinkedIn message to the person', async () => {
    const ui = await mount(linkedinId);
    expect(ui.q('draft-where')!.textContent).toMatch(/^LinkedIn (message|connection note) to Lena Novak$/);
    ui.unmount();
  });

  it('where the editor shows its own To line (a person page, a thread) it is not said twice', async () => {
    const ui = await mount(emailId, { thread: true });
    expect(ui.q('draft-where')).toBeNull();
    expect(ui.q('draft-to')!.textContent).toContain('Lena Novak');
    ui.unmount();
  });

  it('the compact editor has To and Subject for an email, and a line of its own for LinkedIn', async () => {
    const mail = await mount(emailId, { compact: true });
    expect(mail.q('draft-where')).toBeNull();
    expect(mail.q('draft-mail-to')!.textContent).toContain('Lena Novak');
    expect(mail.host.textContent).toContain('Subject');
    mail.unmount();
    const li = await mount(linkedinId, { compact: true });
    expect(li.q('draft-where')!.textContent).toMatch(/^LinkedIn (message|connection note) to Lena Novak$/);
    li.unmount();
  });

  it('a reply in a thread shows the thread subject it keeps, not a box to type one in', async () => {
    await db.outbound.update(emailId, { externalThreadId: 't-1' } as Partial<OutboundMessage>);
    await db.messages.put({
      id: 'm1',
      userId: user.id,
      personId: PERSON_ID,
      externalThreadId: 't-1',
      subject: 'Quick question about Ramp',
      direction: 'inbound',
      sentAt: '2026-11-19T12:00:00.000Z',
    } as never);
    for (const props of [{}, { compact: true }]) {
      const ui = await mount(emailId, props);
      await until(() => !!ui.q('draft-subject-kept'), 'the subject');
      // a reply goes with the thread's own subject ("Re: ..."), which cannot be edited here
      expect(ui.q('draft-subject-kept')!.textContent).toMatch(/^Re: /);
      expect(ui.host.querySelector('input[placeholder="Subject"]')).toBeNull();
      ui.unmount();
    }
  });
});
