/**
 * Prep reads what the two of them really said: messages older than this browser keeps are asked for as the deck opens,
 * and an email's words are read again, so Where you left off never shows a label or a subject in their place.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../db/schema';
import { resetMessageFillForTests } from '../../engine/messageFill';
import { resetPersonHistoryForTests } from '../../engine/personHistory';
import * as api from '../../integrations/orbitApi';
import { ToastProvider } from '../../ui';
import { PrepHost } from './PrepHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';
const T = '33333333-3333-4333-8333-333333333333';
const id = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;

vi.mock('../../state/session', () => ({
  useSession: () => ({
    user: { id: USER, firstName: 'Sam', school: 'Michigan', majors: [], timezone: 'UTC' },
  }),
}));
vi.mock('../../integrations/orbitApi', async (real) => ({
  ...(await real<typeof import('../../integrations/orbitApi')>()),
  isServerUser: () => true,
  callApi: vi.fn(),
}));

const thread = (provider: string) => ({
  id: T,
  userId: USER,
  provider,
  ...(provider === 'linkedin' ? { channel: 'linkedin' } : {}),
  subject: 'Coffee chat',
  isNetworking: true,
  participantPersonIds: [P],
});
const message = (n: number, out: boolean, bodyText: string, more = {}) => ({
  id: id(n),
  userId: USER,
  threadId: T,
  direction: out ? 'outbound' : 'inbound',
  ...(out ? { toPersonIds: [P] } : { fromPersonId: P }),
  sentAt: `2026-02-12T10:0${n}:00Z`,
  toEmails: [],
  ccEmails: [],
  bodyText,
  isAutomated: false,
  headers: {},
  ...more,
});

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetPersonHistoryForTests();
  resetMessageFillForTests();
  sessionStorage.clear();
  await db.people.add({
    id: P,
    userId: USER,
    displayName: 'Dana Lee',
    firstName: 'Dana',
    emails: [],
  } as never);
  // what an earlier visit left: the timeline knows of a message whose words are not in this browser any more
  await db.touchpoints.add({
    id: 'tp1',
    userId: USER,
    personId: P,
    kind: 'linkedin_in',
    occurredAt: '2026-02-12T10:01:00Z',
    refTable: 'messages',
    refId: id(1),
    summary: 'LinkedIn message from Dana',
    weight: 1,
  });
});
let root: Root;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function open() {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[`/chats?prep=${P}&step=left_off`]}>
        <ToastProvider>
          <PrepHost />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const bubbles = () => all('prep-message').map((b) => [b.dataset.mine, b.firstChild?.textContent]);
const until = async (check: () => void) => {
  for (let n = 0; ; n++) {
    await act(async () => new Promise((r) => setTimeout(r, 25)));
    try {
      return check();
    } catch (e) {
      if (n > 80) throw e;
    }
  }
};

it('old LinkedIn messages are asked for and quoted, each by who wrote it', async () => {
  vi.mocked(api.callApi).mockImplementation((async (path: string) =>
    path === '/people/history'
      ? {
          ok: true,
          value: {
            threads: [thread('linkedin')],
            messages: [
              message(1, false, 'Come by the office on Friday', { channel: 'linkedin' }),
              message(2, true, 'Friday works, see you at three', { channel: 'linkedin' }),
            ],
            events: [],
          },
        }
      : { ok: false }) as never);
  await open();
  await until(() =>
    expect(bubbles()).toEqual([
      ['false', 'Come by the office on Friday'],
      ['true', 'Friday works, see you at three'],
    ]),
  );
  expect(document.body.textContent).not.toMatch(/LinkedIn message from/);
});

it('an email kept without its words is read again, and its words shown', async () => {
  vi.mocked(api.callApi).mockImplementation((async (path: string) => {
    if (path === '/people/history')
      return {
        ok: true,
        value: { threads: [thread('gmail')], messages: [message(1, false, '')], events: [] },
      };
    if (path === '/messages/fill')
      return {
        ok: true,
        value: { filled: 1, messages: [message(1, false, 'Tuesday at noon is good for me')] },
      };
    return { ok: false };
  }) as never);
  await open();
  await until(() => expect(bubbles()).toEqual([['false', 'Tuesday at noon is good for me']]));
});

it('says plainly that they talked when the words cannot be had', async () => {
  vi.mocked(api.callApi).mockResolvedValue({ ok: false } as never);
  await open();
  await until(() => expect(all('prep-note')[0]?.textContent).toMatch(/Dana messaged you on LinkedIn/));
  expect(bubbles()).toEqual([]);
});
