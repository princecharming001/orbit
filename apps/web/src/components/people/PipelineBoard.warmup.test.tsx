import { buildWarmUpPlan, type CoffeeChat, type Person, type User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { pullNow, refreshSyncStatus } from '../../engine/serverSync';
import { goAutoWarmUp } from '../../engine/warmupAuto';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { PipelineBoard } from './PipelineBoard';

/**
 * A warm-up on its pipeline card. The face is small and calm: the name, the role, one line that says where the
 * warm-up stands, and the slim bar. No Write, Start or step button: Orbit runs it, and the card moves on its own
 * when they answer. The line opens the card in place (no dialog, no page change) on what is queued up: the steps
 * with their times, the note and the follow-up in full and editable, and the quiet actions. One card is open at a
 * time in a column; a second press or Escape closes it. By-hand warm-ups are never run silently: the column offers
 * "Run all" in one line.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-11-16T15:00:00.000Z';
const TZ = 'America/New_York';
const BANNED = /[–—!]/;
const IDS = [
  '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c41',
  '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c42',
  '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c43',
] as const;
const NAMES = ['Priya Rao', 'Bach Tran', 'Lena Ortiz'] as const;

let api: FakeOrbitApi;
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
const all = (id: string, root: ParentNode = document.body) => [
  ...root.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const q = (id: string, root: ParentNode = document.body) => all(id, root)[0] ?? null;
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle();
};
/** The card of a person, by name. */
const card = (name: string) => {
  const found = all('chat-card-warming').find((c) => c.querySelector('a')?.textContent === name);
  if (!found) throw new Error(`no card for ${name}`);
  return found;
};

const person = (i: number): Person =>
  ({
    id: IDS[i]!,
    userId: user.id,
    displayName: NAMES[i]!,
    firstName: NAMES[i]!.split(' ')[0]!,
    lastName: NAMES[i]!.split(' ')[1]!,
    nameNormalized: NAMES[i]!.toLowerCase(),
    emails: [],
    linkedinSlug: NAMES[i]!.toLowerCase().replace(' ', '-'),
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    currentTitle: 'Head of Analytics',
    currentOrganizationRaw: 'Northwind',
    createdAt: AT,
    updatedAt: AT,
  }) as Person;

/** A by-hand warm-up, started a minute ago. */
async function byHand(i: number) {
  const warmUp = buildWarmUpPlan(person(i).linkedinSlug!, new Date(Date.now() - 60_000), TZ, {
    needsRequest: true,
  });
  await db.chats.put({
    id: `c-hand-${i}`,
    userId: user.id,
    personId: IDS[i]!,
    stage: 'warming',
    stageEnteredAt: warmUp.startedAt,
    source: 'manual',
    goalTags: [],
    outreachChannel: 'linkedin',
    bumpCount: 0,
    priority: 2,
    warmUp,
    createdAt: warmUp.startedAt,
    updatedAt: warmUp.startedAt,
  } as CoffeeChat);
}

/** One press of Warm up for a person: the run on Orbit's server (the fake). */
async function run(i: number) {
  const r = await goAutoWarmUp(user, IDS[i]!);
  if (!r.ok) throw new Error(r.message);
  // the start saved the follow-up once more, naming the post: what the tests count is what the student changes
  api.state.warmups.words.length = 0;
  return r;
}

const move = vi.fn();

/** The board as the People page draws it: the chats and each one's next step, live. */
function LiveBoard() {
  const data = useLiveQuery(async () => {
    const chats = (await db.chats.toArray()).filter((c) => !c.archivedAt);
    const people = new Map((await db.people.toArray()).map((p) => [p.id, p]));
    const next = (await db.suggestions.toArray()).filter((s) => s.status === 'pending');
    return { chats, people, next };
  }, []);
  if (!data) return null;
  return (
    <PipelineBoard
      rows={data.chats.map((chat) => ({ chat, person: data.people.get(chat.personId)! }))}
      stages={['identified', 'warming', 'outreach_sent']}
      filtering={false}
      narrow={false}
      nextFor={(chatId) => data.next.find((s) => s.chatId === chatId)}
      meetingFor={() => undefined}
      move={move}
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
  await settle();
}

beforeEach(async () => {
  move.mockClear();
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: TZ });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  await refreshSyncStatus();
  for (let i = 0; i < 3; i++) await db.people.put(person(i));
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a warm-up Orbit runs, on its card', () => {
  it('the face is the name, the role, one line and the bar: no Write, Start or step button', async () => {
    await run(0);
    await mount();
    const c = card('Priya Rao');
    expect(q('card-warmup', c)?.dataset.auto).toBe('running');
    expect(q('card-warmup-line', c)?.textContent).toMatch(/request (today|tomorrow)|Starts/);
    // the one control on the face is the line itself (and the Move to menu in the corner)
    const buttons = [...c.querySelectorAll('button:not([aria-hidden])')] as HTMLElement[];
    expect(buttons.map((b) => b.dataset.testid)).toEqual(['card-warmup-open']);
    expect(q('chat-next', c)).toBeNull();
    expect(c.textContent).not.toMatch(/Write first message|Start warm-up|\bStart\b|Do this step/);
    expect(q('card-warmup-open', c)?.getAttribute('aria-expanded')).toBe('false');
    expect(q('card-warmup-details', c)).toBeNull();
    // Orbit handles the outreach: no card asks the student to write
    const cards = (await db.suggestions.toArray()).filter((s) => s.status === 'pending');
    expect(cards.filter((s) => s.kind === 'new_outreach' || s.kind === 'warm_up_engage')).toHaveLength(0);
    expect(c.textContent).not.toMatch(BANNED);
  });

  it('the line opens the card in place: the steps with their times and both texts; again, or Escape, closes it', async () => {
    const { chat } = await run(0);
    await mount();
    const c = card('Priya Rao');
    const line = q('card-warmup-open', c)!;
    await click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const details = q('card-warmup-details', c)!;
    expect(details.id).toBe(line.getAttribute('aria-controls'));
    expect(all('warmup-plan-step-text', details).map((e) => e.textContent)).toEqual([
      'View profile',
      'Like a post',
      'Connection request',
      'Follow-up',
    ]);
    expect(all('warmup-plan-when', details)).toHaveLength(4);
    const kept = (await db.chats.get(chat.id))!.warmUp!.auto!;
    expect(q('warmup-follow-up-text', details)?.textContent).toBe(kept.followUp);
    expect(q('warmup-note', details)).not.toBeNull();
    // two buttons, nothing else; the note sits under the request and the follow-up under its step
    expect(all('warmup-actions', details)[0]?.textContent).toBe('Send request nowStop warm-up');
    expect(q('warmup-note', q('warmup-plan-step-connect', details)!)).not.toBeNull();
    expect(q('warmup-follow-up', q('warmup-plan-step-follow_up', details)!)).not.toBeNull();
    // it opened in place: no dialog, and the board is still there
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(q('pipeline-board')).not.toBeNull();
    expect(details.textContent).not.toMatch(BANNED);
    // a second press closes it
    await click(line);
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(q('card-warmup-details', c)).toBeNull();
    // and so does Escape, from anywhere inside
    await click(line);
    const stop = q('warmup-plan-stop', c)!;
    await act(async () => {
      stop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(q('card-warmup-details', c)).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it('one card is open at a time in the column', async () => {
    await run(0);
    await run(1);
    await mount();
    await click(q('card-warmup-open', card('Priya Rao')));
    expect(all('card-warmup-details')).toHaveLength(1);
    await click(q('card-warmup-open', card('Bach Tran')));
    expect(all('card-warmup-details')).toHaveLength(1);
    expect(q('card-warmup-details', card('Bach Tran'))).not.toBeNull();
    expect(q('card-warmup-open', card('Priya Rao'))?.getAttribute('aria-expanded')).toBe('false');
  });

  it('an edit in the opened card saves when the field is left, and Send request now works from there', async () => {
    await run(0);
    await mount();
    const c = card('Priya Rao');
    await click(q('card-warmup-open', c));
    await click(q('warmup-follow-up-text', c));
    const box = q('warmup-follow-up-input', c) as HTMLTextAreaElement;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      set.call(box, 'Thanks for connecting, Priya. One question about your team, if you have a minute.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await until(() => api.state.warmups.words.length === 1, 'the save');
    expect(api.state.warmups.words[0]).toMatchObject({
      followUp: 'Thanks for connecting, Priya. One question about your team, if you have a minute.',
    });
    // the card stayed open through the save
    expect(q('card-warmup-details', card('Priya Rao'))).not.toBeNull();
    await click(q('warmup-send-now', card('Priya Rao')));
    await until(() => api.state.warmups.nows.length === 1, 'the request sooner');
    await until(
      () => q('warmup-plan-step-connect', card('Priya Rao'))?.dataset.status === 'now',
      'the request next',
    );
  });

  it('after the request went the card says so, still with no button, and the timeline says when it was sent', async () => {
    const { chat } = await run(0);
    advanceWarmup(api, api.state.warmups.runs[0]!.id, { steps: 3 });
    await pullNow(user.id);
    await mount();
    const c = card('Priya Rao');
    expect(q('card-warmup-line', c)?.textContent).toBe('Request sent · waiting');
    expect(
      ([...c.querySelectorAll('button:not([aria-hidden])')] as HTMLElement[]).map((b) => b.dataset.testid),
    ).toEqual(['card-warmup-open']);
    expect(q('chat-next', c)).toBeNull();
    expect((await db.chats.get(chat.id))?.connectionRequestedAt).toBeTruthy();
    // nothing asks for a first message: the run handled the outreach
    const cards = (await db.suggestions.toArray()).filter((s) => s.status === 'pending');
    expect(cards.filter((s) => s.kind === 'new_outreach')).toHaveLength(0);
    await click(q('card-warmup-open', c));
    expect(q('warmup-plan-when', q('warmup-plan-step-connect', c)!)?.textContent).toMatch(
      /^(Today|Yesterday|\w{3}), \w{3} \d{1,2} · /,
    );
    // the follow-up the server kept for after the accept is still on the timeline, with its words
    await until(() => !!q('warmup-plan-step-follow_up', c), 'the follow-up kept');
    expect(q('warmup-plan-step-follow_up', c)?.textContent).toContain('after Priya accepts');
    expect(q('warmup-follow-up-text', c)?.textContent).toContain('Priya');
    for (const id of ['warmup-send-now', 'warmup-plan-stop', 'warmup-write-instead'])
      expect(q(id, c), id).toBeNull();
  });
});

describe('by-hand warm-ups in the column', () => {
  it('are not run silently: one line offers Run all, and one press hands them to Orbit', async () => {
    await byHand(0);
    await byHand(1);
    await byHand(2);
    await mount();
    // nothing was started by looking
    expect(api.calls.filter((x) => x.route.startsWith('/warmups/'))).toHaveLength(0);
    await until(() => !!q('warmup-run-all'), 'Run all');
    expect(q('warmup-run-all-line')?.textContent).toBe('Orbit can run these for youRun all 3');
    expect(q('card-warmup-line', card('Priya Rao'))?.textContent).toBe('Your turn · day 1 of 2');
    await click(q('warmup-run-all'));
    await until(() => api.state.warmups.went.length === 3, 'three runs');
    expect(new Set(api.state.warmups.went.map((w) => w.personId)).size).toBe(3);
    await until(() => all('card-warmup').every((e) => e.dataset.auto === 'running'), 'the cards to follow');
    // the line goes once nothing is by hand any more
    await until(() => !q('warmup-run-all-line'), 'the line to go');
    await until(() => !!document.body.textContent?.includes('Orbit is running 3 warm-ups.'), 'the toast');
    for (const c of all('chat-card-warming')) expect(q('chat-next', c)).toBeNull();
  });

  it('one card can be handed over on its own, from its opened plan', async () => {
    await byHand(0);
    await byHand(1);
    await mount();
    await until(() => q('warmup-run-all')?.textContent === 'Run all 2', 'Run all 2');
    await click(q('card-warmup-open', card('Bach Tran')));
    await until(() => !!q('warmup-run-it', card('Bach Tran')), 'Run it');
    await click(q('warmup-run-it', card('Bach Tran')));
    await until(() => api.state.warmups.went.length === 1, 'one run');
    await until(() => q('card-warmup', card('Bach Tran'))?.dataset.auto === 'running', 'the card to follow');
    expect(q('card-warmup', card('Priya Rao'))?.dataset.auto).toBe('manual');
    await until(() => q('warmup-run-all')?.textContent === 'Run all 1', 'Run all 1');
  });

  it('with LinkedIn not connected there is no Run all, and the opened plan says how to get it', async () => {
    api.state.linkedin.status = 'not_connected';
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a0' };
    await refreshSyncStatus();
    await byHand(0);
    await mount();
    await settle(30);
    expect(q('warmup-run-all-line')).toBeNull();
    await click(q('card-warmup-open', card('Priya Rao')));
    await until(() => !!q('warmup-connect-line'), 'the line');
    expect(q('warmup-connect-line')?.textContent).toContain('Connect LinkedIn and Orbit runs this for you.');
    expect(api.calls.filter((x) => x.route.startsWith('/warmups/'))).toHaveLength(0);
  });
});
