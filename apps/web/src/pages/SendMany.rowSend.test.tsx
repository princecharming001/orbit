/**
 * Send to many, one message at a time. Each row has its own Send: that person's message goes now, through the same
 * send and the same checks as the press, and the row answers in place ("Sent" at once, or later the plain reason
 * in red with Send back). The bar's Send all then sends only the people not sent yet, and the end page counts every
 * message of the batch, whichever press sent it. A row that went is a sent row after leaving the page and coming back.
 * The account's fake server stands in for Gmail: nothing is sent anywhere.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { SEND_CAPS } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { refreshSyncStatus } from '../engine/serverSync';
import { GMAIL_SEND_SCOPE } from '../integrations/google';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { SendManyPage, wentWords } from './SendMany';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const gate = vi.hoisted(() => ({ canSend: true }));
vi.mock('../engine/batch', async (orig) => ({
  ...(await orig<typeof import('../engine/batch')>()),
  linkedInBatchReady: async () => false,
  batchCanSend: async () => gate.canSend,
}));

let api: FakeOrbitApi;
let user: User;
let batch: BatchRow;
let people: Person[];
let drafts: OutboundMessage[];
let root: Root | undefined;
let host: HTMLDivElement | undefined;

const NAMES = ['Ada', 'Ben', 'Cleo'];
const LONG =
  'Hi {name}, I have been following the work your team does on payments for small shops, and I would like to hear how you got started. '.repeat(
    6,
  );

const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = <T extends HTMLElement = HTMLElement>(id: string) =>
  host!.querySelector<T>(`[data-testid="${id}"]`);
const rows = () => [...host!.querySelectorAll<HTMLElement>('[data-testid="send-many-row"]')];
const rowOf = (name: string) => rows().find((r) => r.textContent?.includes(name))!;
const within = <T extends HTMLElement = HTMLElement>(row: HTMLElement, id: string) =>
  row.querySelector<T>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
const sendLabel = () => q('send-many-schedule')?.textContent ?? '';

async function mount(path = `/send?batch=${batch.id}`) {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <SendManyPage />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => rows().length > 0 || !!q('send-many-done'), 'the page');
  await settle();
}
function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
}

beforeEach(async () => {
  gate.canSend = true;
  await wipeDatabase();
  ({ api, user } = (await signInToFakeApi()) as unknown as { api: FakeOrbitApi; user: User });
  const at = '2026-11-20T12:00:00.000Z';
  people = NAMES.map(
    (first, i) =>
      ({
        id: `p_${crypto.randomUUID()}`,
        userId: user.id,
        displayName: `${first} Stone`,
        firstName: first,
        lastName: 'Stone',
        nameNormalized: `${first.toLowerCase()} stone`,
        primaryEmail: `${first.toLowerCase()}@example.com`,
        emails: [`${first.toLowerCase()}@example.com`],
        relationshipType: 'unknown',
        strength: 0.3,
        interactionCount: i,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: at,
        updatedAt: at,
      }) as Person,
  );
  // Orbit may send this account's email from the server (the fake one: nothing goes anywhere)
  api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
  await refreshSyncStatus();
  await db.people.bulkAdd(people);
  drafts = people.map((p, i) => ({
    id: `out_${crypto.randomUUID()}`,
    userId: user.id,
    personId: p.id,
    channel: 'gmail',
    kind: 'outreach',
    toEmail: p.primaryEmail,
    subject: `A question for ${p.firstName}`,
    bodyDraft:
      i === 0 ? LONG.replaceAll('{name}', p.firstName) : `Hi ${p.firstName}, a question about your team.`,
    status: 'draft',
    generatedBy: 'template',
    createdAt: new Date().toISOString(),
  })) as OutboundMessage[];
  await db.outbound.bulkAdd(drafts);
  batch = {
    id: `batch_${crypto.randomUUID()}`,
    userId: user.id,
    name: '3 people, Dec 6',
    createdAt: new Date().toISOString(),
    personIds: people.map((p) => p.id),
    draftIds: drafts.map((d) => d.id),
    pace: 'steady',
  };
  await db.batches.add(batch);
});
afterEach(async () => {
  unmount();
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('Send on one row', () => {
  it('sends only that message; the others stay drafts, and the row turns calm', async () => {
    await mount();
    expect(rows()).toHaveLength(3);
    expect(sendLabel()).toBe('Send all 3');
    await click(within(rowOf('Ben'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ben'), 'send-many-went'), 'Ben sent');
    // one send went, for Ben, with his words
    expect(approvals()).toHaveLength(1);
    expect((approvals()[0]!.body as { body: string }).body).toContain('Hi Ben');
    expect((await db.outbound.get(drafts[1]!.id))!.status).not.toBe('draft');
    expect((await db.outbound.get(drafts[0]!.id))!.status).toBe('draft');
    expect((await db.outbound.get(drafts[2]!.id))!.status).toBe('draft');
    // the row stays, says Sent, cannot be changed or left out; the others are as they were
    const ben = rowOf('Ben');
    expect(within(ben, 'send-many-went')!.textContent).toBe('Sent');
    expect(within(ben, 'send-many-remove')).toBeNull();
    expect(within(ben, 'send-many-row-send')).toBeNull();
    expect(ben.querySelector('button[aria-label^="Change the message"]')).toBeNull();
    for (const name of ['Ada', 'Cleo']) {
      expect(within(rowOf(name), 'send-many-row-send')).not.toBeNull();
      expect(within(rowOf(name), 'send-many-remove')).not.toBeNull();
    }
    // the bar counts only the people not sent yet
    expect(sendLabel()).toBe('Send all 2');
  });

  it('answers at once on that row only while it goes', async () => {
    let finish: (() => void) | undefined;
    const real = api.fetch;
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/drafts/approve')) return real(input, init);
      return new Promise<Response>((resolve) => {
        finish = () => resolve(real(input, init));
      });
    }) as typeof fetch);
    await mount();
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-row-sending'), 'Sent on Ada');
    // the row reads as sent the moment it is pressed, while LinkedIn's or Gmail's call is still held
    expect(within(rowOf('Ada'), 'send-many-row-sending')!.textContent).toMatch(/Sent/);
    expect(document.body.textContent).not.toMatch(/Sending/);
    // nothing else on the page waits: no other row changed, and the others can be sent too
    expect(within(rowOf('Ben'), 'send-many-row-sending')).toBeNull();
    expect(within(rowOf('Ben'), 'send-many-row-send')!.hasAttribute('disabled')).toBe(false);
    expect(q('send-many-schedule')!.hasAttribute('disabled')).toBe(false);
    await click(within(rowOf('Ben'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ben'), 'send-many-row-sending'), 'Sending on Ben');
    // each goes in turn underneath; release them
    await until(() => !!finish, 'the first approval');
    for (let i = 0; i < 2; i++) {
      await until(() => !!finish, 'an approval');
      const go = finish!;
      finish = undefined;
      await act(async () => go());
      await settle(5);
    }
    await until(
      () => !!within(rowOf('Ada'), 'send-many-went') && !!within(rowOf('Ben'), 'send-many-went'),
      'both sent',
    );
    expect(approvals()).toHaveLength(2);
    expect(sendLabel()).toBe('Send');
  });

  it('Send all shows the end page at once, while every send is still held', async () => {
    const real = api.fetch;
    const held: (() => void)[] = [];
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/drafts/approve')) return real(input, init);
      return new Promise<Response>((resolve) => held.push(() => resolve(real(input, init))));
    }) as typeof fetch);
    await mount();
    await click(q('send-many-schedule'));
    await until(() => !!q('send-many-done'), 'the end page');
    // nothing has answered yet, and the page already says they went, never "Sending"
    expect(api.calls.filter((c) => c.route === '/drafts/approve').length).toBeLessThanOrEqual(1);
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
    expect(document.body.textContent).not.toMatch(/Sending/);
    // the sends finish behind, one after another
    for (let i = 0; i < 3; i++) {
      await until(() => held.length > 0, 'a held send');
      await act(async () => held.shift()!());
      await settle(5);
    }
    await until(() => approvals().length === 3, 'the sends behind');
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
  });

  it('the bar then sends only the rest, and the end page counts all of them', async () => {
    await mount();
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-went'), 'Ada sent');
    await click(q('send-many-schedule'));
    await until(() => !!q('send-many-done'), 'the end page');
    // the end page is up at once; the sends finish behind: three approvals in all, none twice
    await until(() => approvals().length === 3, 'the sends behind');
    await settle(10);
    expect(approvals()).toHaveLength(3);
    expect(new Set(approvals().map((a) => (a.body as { draftId: string }).draftId)).size).toBe(3);
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
    // the batch record and the drafts agree
    for (const d of drafts) expect((await db.outbound.get(d.id))!.status).not.toBe('draft');
    const b = (await db.batches.get(batch.id))!;
    expect(b.sentAt).toBeTruthy();
    expect(new Set(b.draftIds)).toEqual(new Set(drafts.map((d) => d.id)));
  });

  it('the label reads Send when one is left, and the last one sent shows the end page', async () => {
    await mount();
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-went'), 'Ada sent');
    await click(within(rowOf('Ben'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ben'), 'send-many-went'), 'Ben sent');
    expect(sendLabel()).toBe('Send');
    await click(within(rowOf('Cleo'), 'send-many-row-send'));
    await until(() => !!q('send-many-done'), 'the end page');
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
    expect(approvals()).toHaveLength(3);
  });

  it('leaving the page and coming back shows the sent rows as sent, not as drafts', async () => {
    await mount();
    await click(within(rowOf('Cleo'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Cleo'), 'send-many-went'), 'Cleo sent');
    unmount();
    await mount();
    expect(rows()).toHaveLength(3);
    expect(within(rowOf('Cleo'), 'send-many-went')!.textContent).toBe('Sent');
    expect(rowOf('Cleo').getAttribute('data-sent')).toBe('true');
    expect(within(rowOf('Ada'), 'send-many-went')).toBeNull();
    expect(within(rowOf('Ada'), 'send-many-row-send')).not.toBeNull();
    expect(sendLabel()).toBe('Send all 2');
    // the rest goes on the bar, and the end page still counts Cleo
    await click(q('send-many-schedule'));
    await until(() => !!q('send-many-done'), 'the end page');
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
    await until(() => approvals().length === 3, 'the sends behind');
    await settle(10);
    expect(approvals()).toHaveLength(3);
    // and a batch that is all sent opens on the end page, not on a list of drafts
    unmount();
    await mount();
    expect(q('send-many-done')!.textContent).toContain('3 emails sent');
  });

  it('a message that needs a line cannot be sent, and says why', async () => {
    await db.outbound.update(drafts[2]!.id, {
      bodyDraft: 'Hi Cleo, [ASK USER: what did you like about her talk?]',
    });
    await mount();
    const button = within<HTMLButtonElement>(rowOf('Cleo'), 'send-many-row-send')!;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Needs a line before it can go');
    expect(within(rowOf('Cleo'), 'send-many-needs-line')).not.toBeNull();
    await click(button);
    expect(approvals()).toHaveLength(0);
    // the others are not held up
    expect(within<HTMLButtonElement>(rowOf('Ada'), 'send-many-row-send')!.disabled).toBe(false);
  });

  it('a message with a field left in braces cannot be sent', async () => {
    await db.outbound.update(drafts[1]!.id, { bodyDraft: 'Hi {first}, a question about {company}.' });
    await mount();
    expect(within<HTMLButtonElement>(rowOf('Ben'), 'send-many-row-send')!.disabled).toBe(true);
  });

  it('email waits while Gmail cannot send: the button says so', async () => {
    gate.canSend = false;
    await mount();
    const button = within<HTMLButtonElement>(rowOf('Ada'), 'send-many-row-send')!;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('The email waits until Gmail can send for you.');
  });

  it('someone who asked not to be contacted is refused on the row, in plain words, and Send is back', async () => {
    await mount();
    await db.people.update(people[1]!.id, { doNotContact: true });
    await click(within(rowOf('Ben'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ben'), 'send-many-row-error'), 'the reason');
    expect(within(rowOf('Ben'), 'send-many-row-error')!.textContent).toBe('Ben asked not to be contacted.');
    expect(within(rowOf('Ben'), 'send-many-row-send')).not.toBeNull();
    expect(approvals()).toHaveLength(0);
    expect((await db.outbound.get(drafts[1]!.id))!.status).toBe('draft');
    // nothing else changed: the others are drafts with Send, and the count did not move
    expect(within(rowOf('Ada'), 'send-many-went')).toBeNull();
    expect(sendLabel()).toBe('Send all 3');
  });

  it('the daily limit is refused on the row, not on the page', async () => {
    const today = new Date().toISOString();
    await db.outbound.bulkAdd(
      Array.from({ length: SEND_CAPS.gmailPerDay }, (_, i) => ({
        id: `out_cap_${i}`,
        userId: user.id,
        personId: `p_${crypto.randomUUID()}`,
        channel: 'gmail',
        kind: 'outreach',
        bodyDraft: 'Hi.',
        status: 'sent',
        sentAt: today,
        generatedBy: 'template',
        createdAt: today,
      })) as OutboundMessage[],
    );
    await mount();
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-row-error'), 'the reason');
    expect(within(rowOf('Ada'), 'send-many-row-error')!.textContent).toBe(
      "Over today's limit. It stays a draft.",
    );
    expect(within(rowOf('Ada'), 'send-many-row-send')).not.toBeNull();
    expect(approvals()).toHaveLength(0);
    expect(q('send-many')).not.toBeNull();
  });

  it('a send the server refuses (all sends stopped) keeps the row usable with the reason', async () => {
    const real = api.fetch;
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    let stopped = true;
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (stopped && url.endsWith('/drafts/approve'))
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'not_found', message: 'Sending is stopped.' } }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          }),
        );
      return real(input, init);
    }) as typeof fetch);
    await mount();
    await click(within(rowOf('Cleo'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Cleo'), 'send-many-row-error'), 'the reason');
    expect(within(rowOf('Cleo'), 'send-many-row-error')!.textContent?.length).toBeGreaterThan(5);
    expect(within(rowOf('Cleo'), 'send-many-row-send')).not.toBeNull();
    expect(within(rowOf('Cleo'), 'send-many-went')).toBeNull();
    // the stop is lifted: the same row sends
    stopped = false;
    await click(within(rowOf('Cleo'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Cleo'), 'send-many-went'), 'Cleo sent');
    expect(within(rowOf('Cleo'), 'send-many-row-error')).toBeNull();
  });

  it('Cmd or Ctrl and Enter in an open message sends that one, with what is typed', async () => {
    await mount();
    await click(rowOf('Ben').querySelector('button[aria-label^="Change the message"]'));
    const box = within<HTMLTextAreaElement>(rowOf('Ben'), 'send-many-editor-body')!;
    expect(box).not.toBeNull();
    // Send sits to the right of Done in the open row, and not on the header
    const editor = within(rowOf('Ben'), 'send-many-editor')!;
    expect(within(editor, 'send-many-row-send')).not.toBeNull();
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(box, 'Hi Ben, I changed this one by hand.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    await until(() => !!within(rowOf('Ben'), 'send-many-went'), 'Ben sent');
    expect(approvals()).toHaveLength(1);
    expect((approvals()[0]!.body as { body: string }).body).toBe('Hi Ben, I changed this one by hand.');
    expect(within(rowOf('Ada'), 'send-many-went')).toBeNull();
  });

  it('x still leaves someone out while their message is unsent, and the rest can still go', async () => {
    await mount();
    await click(within(rowOf('Cleo'), 'send-many-remove'));
    expect(rows()).toHaveLength(2);
    expect(sendLabel()).toBe('Send all 2');
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-went'), 'Ada sent');
    expect(sendLabel()).toBe('Send');
    expect((await db.outbound.get(drafts[2]!.id))!.status).toBe('draft');
  });

  it('keeps the batch group reply settings with every person who went, whichever press sent them', async () => {
    await mount();
    await click(within(rowOf('Ada'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ada'), 'send-many-went'), 'Ada sent');
    await click(within(rowOf('Ben'), 'send-many-row-send'));
    await until(() => !!within(rowOf('Ben'), 'send-many-went'), 'Ben sent');
    const funnel = (await db.settings.get(user.id))?.replyFunnels?.find((f) => f.id === batch.id);
    expect(new Set(funnel?.personIds)).toEqual(new Set([people[0]!.id, people[1]!.id]));
  });
});

describe('what a row that went says', () => {
  const now = new Date('2026-12-06T10:00:00');
  it('Sent for a sent message or one that goes at once', () => {
    expect(wentWords({ status: 'sent' }, now)).toBe('Sent');
    expect(
      wentWords({ status: 'approved', sendAt: new Date(now.getTime() + 8_000).toISOString() }, now),
    ).toBe('Sent');
  });
  it('a message the server holds for its own moment was sent on the tap', () => {
    expect(
      wentWords({ status: 'approved', sendAt: new Date('2026-12-08T09:00:00').toISOString() }, now),
    ).toBe('Sent');
    expect(
      wentWords(
        { status: 'approved', pickedTime: true, sendAt: new Date('2026-12-06T15:40:00').toISOString() },
        now,
      ),
    ).toBe('Scheduled for 3:40 pm');
  });
  it('Scheduled for the time, with the day when it is not today', () => {
    expect(wentWords({ status: 'queued', sendAt: new Date('2026-12-06T15:40:00').toISOString() }, now)).toBe(
      'Scheduled for 3:40 pm',
    );
    expect(wentWords({ status: 'queued', sendAt: new Date('2026-12-08T09:00:00').toISOString() }, now)).toBe(
      'Scheduled for Tue, Dec 8, 9:00 am',
    );
  });
  it('nothing for a draft', () => {
    expect(wentWords({ status: 'draft' }, now)).toBeUndefined();
    expect(wentWords(undefined, now)).toBeUndefined();
  });
});
