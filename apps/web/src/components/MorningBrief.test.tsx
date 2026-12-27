import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { type MorningDeck, morningDeck } from '../engine/morning';
import { morningExtras, unansweredReplies } from '../engine/morningExtras';
import { SessionProvider } from '../state/session';
import { build, specs } from '../test/morningAccounts';
import { ToastProvider } from '../ui';
import { MorningBrief, peopleToReach } from './MorningBrief';
import { MorningDock } from './MorningDock';
import { openMorningBrief } from './morningAsk';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string, tries = 200) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const where = { path: '' };
/** What the walks did, so a pass means the paths were really taken. */
const tally = { elo: 0, people: 0, composed: 0 };
function Probe() {
  const l = useLocation();
  where.path = l.pathname + l.search;
  return null;
}

async function mount(user: User) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <ToastProvider>
            <MorningBrief />
            <MorningDock />
            <Probe />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const q = (el: ParentNode, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

/** Walk one deck as a student would: read each step in order, write to one person, and finish. */
async function walk(user: User, deck: MorningDeck) {
  const { unmount } = await mount(user);
  try {
    await act(async () => openMorningBrief());
    await until(() => !!q(document, 'morning-brief'), 'the brief');
    const dialog = q(document, 'morning-brief')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(q(document, 'morning-backdrop')).not.toBeNull();
    expect(q(dialog, 'morning-headline')?.textContent).toBe(deck.headline);
    if (deck.peopleCount === 0) {
      // nobody in the account yet: one step that says what to do first, closed for the day
      expect(q(dialog, 'morning-overview')?.getAttribute('data-empty')).toBe('true');
      expect(q(dialog, 'morning-add-people')).not.toBeNull();
      await click(q(dialog, 'morning-close')!);
      expect(q(document, 'morning-brief')).toBeNull();
      return;
    }
    const extras = await morningExtras(user.id, new Date());
    const picks = peopleToReach(deck);
    // the steps, in the order the owner asked for, each only when it has something in it
    const expected = [
      'overview',
      ...(extras.elo ? ['elo'] : []),
      ...(extras.medals.length ? ['medals'] : []),
      ...(extras.replies.length ? ['replies'] : []),
      ...(picks.length ? ['people'] : []),
      'done',
    ];
    const seen: string[] = [];
    const start = where.path;
    for (let step = 0; step < 10; step++) {
      const kind = dialog.getAttribute('data-step')!;
      seen.push(kind);
      if (kind === 'done') break;
      if (kind === 'overview') expect(q(dialog, 'morning-overview')).not.toBeNull();
      if (kind === 'elo') {
        const e = q(dialog, 'morning-elo')!;
        expect(Number(e.dataset.elo)).toBe(extras.elo!.elo);
        expect(Number(e.dataset.delta)).toBe(extras.elo!.yesterday.delta);
        expect(q(e, 'morning-elo-level')?.textContent).toBe(extras.elo!.level.name);
        tally.elo++;
      }
      if (kind === 'people') {
        const rows = dialog.querySelectorAll<HTMLElement>('[data-testid="morning-move"]');
        expect(rows.length).toBe(picks.length);
        expect(rows.length).toBeLessThanOrEqual(2);
        for (const r of rows) expect(r.querySelector('[data-testid="morning-move-action"]')).not.toBeNull();
        tally.people += rows.length;
        // the first one is written to right there
        const write =
          rows[0]!.dataset.kind === 'reach_out'
            ? rows[0]!.querySelector<HTMLElement>('[data-effect="compose"]')
            : null;
        if (write && tally.composed < 4) {
          await click(write);
          await until(
            () =>
              !!q(dialog, 'morning-move-composer') ||
              !!q(dialog, 'morning-move-choice') ||
              rows[0]!.textContent!.includes('Warm-up started') ||
              !!document.body.textContent?.includes('has no email or LinkedIn'),
            'a draft or a way to reach them',
            2000,
          );
          tally.composed++;
        }
      }
      await click(q(dialog, 'morning-next')!);
    }
    expect(seen).toEqual(expected);
    expect(where.path, 'nothing in the deck changes the page').toBe(start);
    expect(q(dialog, 'morning-done')).not.toBeNull();
    // the end closes it for the day
    await click(q(dialog, 'morning-finish')!);
    expect(q(document, 'morning-brief')).toBeNull();
  } finally {
    unmount();
  }
}

describe('the morning brief on screen', () => {
  const sample = specs().filter((_, k) => k % 12 === 0 || k < 13);
  it(`walks ${sample.length} generated briefs: the steps in order, the ELO, two people, finished in place`, async () => {
    expect(sample.length).toBeGreaterThan(20);
    for (const spec of sample) {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
      vi.setSystemTime(spec.now);
      const b = await build(spec);
      const deck = await morningDeck(b.user, new Date());
      try {
        await walk(b.user, deck);
      } catch (e) {
        throw new Error(`${spec.name}: ${(e as Error).message}`);
      } finally {
        vi.useRealTimers();
      }
    }
    expect(tally.elo).toBeGreaterThan(10);
    expect(tally.people).toBeGreaterThan(3);
    expect(tally.composed).toBeGreaterThan(0);
  }, 600_000);

  it('minimizing keeps the step, and the line on Home brings it back to the same place', async () => {
    const spec = specs().find((s) => s.name === 'Discover only')!;
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(spec.now);
    const b = await build(spec);
    const { unmount } = await mount(b.user);
    try {
      await act(async () => openMorningBrief());
      await until(() => !!q(document, 'morning-brief'), 'the brief');
      await click(q(document, 'morning-next')!);
      const step = q(document, 'morning-brief')!.getAttribute('data-step');
      expect(step).toBe('elo');
      // Esc puts it away as a line on Home
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      await settle();
      expect(q(document, 'morning-brief')).toBeNull();
      expect(q(document, 'morning-pill')?.textContent).toMatch(/Morning brief.*left/);
      await click(q(document, 'morning-resume')!);
      expect(q(document, 'morning-brief')!.getAttribute('data-step')).toBe(step);
      // the arrow keys move, and the backdrop minimizes too
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
      await settle();
      expect(q(document, 'morning-brief')!.getAttribute('data-step')).toBe('overview');
      await click(q(document, 'morning-backdrop')!);
      expect(q(document, 'morning-pill')).not.toBeNull();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  }, 120_000);

  it('someone who wrote back and is waiting gets a step of their own, with an answer already written', async () => {
    const spec = specs().find((s) => s.name === 'one person, nothing due')!;
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(spec.now);
    const b = await build(spec);
    const p = b.people[0]!;
    // only the messages below: nothing sent from Orbit to them
    await db.outbound.where('personId').equals(p.id).delete();
    await db.people.update(p.id, { primaryEmail: 'sam@example.com', emails: ['sam@example.com'] });
    const now = spec.now.getTime();
    const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
    const msg = (id: string, direction: 'inbound' | 'outbound', h: number, body: string) => ({
      id,
      userId: b.user.id,
      threadId: 't-reply',
      externalMessageId: id,
      direction,
      fromEmail: direction === 'inbound' ? 'sam@example.com' : 'me@example.com',
      toEmails: direction === 'inbound' ? ['me@example.com'] : ['sam@example.com'],
      ccEmails: [],
      fromPersonId: direction === 'inbound' ? p.id : undefined,
      sentAt: at(h),
      bodyText: body,
      headers: {},
      isAutomated: false,
    });
    await db.threads.put({
      id: 't-reply',
      userId: b.user.id,
      externalThreadId: 't-reply',
      messageCount: 2,
      participantEmails: ['sam@example.com'],
      participantPersonIds: [p.id],
      category: 'networking',
      categoryConfidence: 1,
      isNetworking: true,
      classifiedAt: at(5),
      classifiedBy: 'heuristic',
    });
    await db.messages.bulkPut([
      msg('m-out', 'outbound', 30, 'Would love to hear how you got into product.'),
      msg('m-in', 'inbound', 5, 'Happy to chat! Does Thursday work?'),
    ]);
    const waiting = await unansweredReplies(b.user.id, new Date());
    expect(waiting.map((r) => r.personId)).toEqual([p.id]);
    // once the student writes back, they are no longer waiting
    await db.messages.put(msg('m-out2', 'outbound', 1, 'Thursday works.'));
    expect(await unansweredReplies(b.user.id, new Date())).toEqual([]);
    await db.messages.delete('m-out2');
    // a message from someone the student never wrote to is not a reply
    await db.messages.delete('m-out');
    expect(await unansweredReplies(b.user.id, new Date())).toEqual([]);
    await db.messages.put(msg('m-out', 'outbound', 30, 'Would love to hear how you got into product.'));

    const { unmount } = await mount(b.user);
    try {
      await act(async () => openMorningBrief());
      await until(() => !!q(document, 'morning-brief'), 'the brief');
      const dialog = q(document, 'morning-brief')!;
      while (dialog.getAttribute('data-step') !== 'replies' && dialog.getAttribute('data-step') !== 'done')
        await click(q(dialog, 'morning-next')!);
      expect(dialog.getAttribute('data-step')).toBe('replies');
      const row = q(dialog, 'morning-reply')!;
      expect(q(row, 'morning-reply-theirs')?.textContent).toContain('Does Thursday work?');
      await until(
        () => !!q(row, 'morning-reply-composer') || row.dataset.phase === 'none',
        'the answer Orbit writes',
      );
      expect(row.dataset.phase).toBe('ready');

      // the messages before it are one tap away, and fold back
      const all = () => q(dialog, 'thread-context-toggle');
      expect(q(row, 'morning-reply-theirs')?.textContent).toContain('Would love to hear');
      expect(all()?.getAttribute('aria-expanded')).toBe('false');
      await click(all()!);
      expect(all()?.getAttribute('aria-expanded')).toBe('true');
      await click(q(dialog, 'thread-context-collapse')!);
      expect(all()?.getAttribute('aria-expanded')).toBe('false');
      // the last message is the way in and the way out
      await click(all()!);
      await click(all()!);
      expect(all()?.getAttribute('aria-expanded')).toBe('false');

      // done with them: the card becomes one line, they are hidden and off the list, and Undo brings the card back
      await click(q(dialog, 'morning-reply-menu')!);
      await click(q(dialog, 'morning-reply-selling')!);
      await until(() => q(dialog, 'morning-reply')?.dataset.phase === 'dropped', 'the card to go');
      expect((await db.people.get(p.id))?.hiddenAt).toBeTruthy();
      expect(await unansweredReplies(b.user.id, new Date())).toEqual([]);
      await click(q(dialog, 'morning-reply-undo')!);
      await until(() => q(dialog, 'morning-reply')?.dataset.phase === 'ready', 'the card to come back');
      expect((await db.people.get(p.id))?.hiddenAt).toBeUndefined();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  }, 120_000);
});
