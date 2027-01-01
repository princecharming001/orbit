/**
 * CH-37 and CH-39: what the chats card and the pipeline say, in words a student knows. A call that is over has no Join
 * link and says which day it was; a stage Orbit read from an email is "Confirm Caleb's stage", not "Did this change?";
 * a count reads as a sentence; closeness is a word, never "0 closeness"; a direct route to someone the student barely
 * knows is not called a strong route.
 */
import type { CoffeeChat, Person, Suggestion, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { execute } from '../registry';
import type { ResultEnvelope } from '../types';
import { ClosenessSignal, knowsWord } from '../ui/cards/PeopleCards';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { readChatsCard } from '../ui/cards/shapes';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW, nextToolUseId } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-10-06T12:00:00.000Z';
let user: User;
let host: HTMLDivElement;
let root: Root | undefined;
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const actions: CardActions = { approve: async () => undefined, cancel: async () => {}, send: () => {} };

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<MemoryRouter>{node}</MemoryRouter>);
  });
}
const card = (env: ResultEnvelope, toolName: string): ToolBlock => ({
  type: 'tool',
  toolUseId: nextToolUseId(),
  toolName,
  envelope: env,
  status: 'done',
});

async function person(id: string, name: string, extra: Partial<Person> = {}) {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [`${first!.toLowerCase()}@example.com`],
    primaryEmail: `${first!.toLowerCase()}@example.com`,
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    ...extra,
  } as Person;
  await db.people.put(p);
  return p;
}
async function chat(personId: string, stage: CoffeeChat['stage']) {
  await db.chats.put({
    id: `c_${personId}`,
    userId: user.id,
    personId,
    stage,
    stageEnteredAt: at,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: at,
    updatedAt: at,
  } as CoffeeChat);
}

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

describe('the pipeline reads as sentences (CH-39)', () => {
  it('a stage or the quiet ones read "3 chats are in Replied", not "3 chats in your pipeline in Replied"', async () => {
    await person('p1', 'Priya Shah');
    await person('p2', 'Omar Haddad');
    await person('p3', 'Mei Silva');
    await chat('p1', 'replied');
    await chat('p2', 'replied');
    await chat('p3', 'outreach_sent');
    const run = (input: Record<string, unknown>) =>
      execute('list_pipeline', input, makeCtx(user, { toolUseId: nextToolUseId() }));
    expect((await run({ stage: 'replied' })).summary).toBe('2 chats are in Replied.');
    expect((await run({ stage: 'outreach_sent' })).summary).toBe('1 chat is in First message sent.');
    expect((await run({})).summary).toBe('3 chats in your pipeline.');
    expect((await run({ stage: 'scheduled' })).summary).toBe('No chats match that.');
    const all = await run({});
    const ui = (all.data as { ui: { whole: boolean } }).ui;
    expect(ui.whole).toBe(true);
    expect(((await run({ stage: 'replied' })).data as { ui: { whole: boolean } }).ui.whole).toBe(false);
  });

  it('a row opens to where the chat stands; the card has no counts and no stage chips', async () => {
    await person('p1', 'Priya Shah');
    await person('p2', 'Mei Silva');
    await chat('p1', 'replied');
    await chat('p2', 'outreach_sent');
    const whole = await execute('list_pipeline', {}, makeCtx(user, { toolUseId: 't2' }));
    await mount(<ResultCard block={card(whole, 'list_pipeline')} actions={actions} />);
    await act(() => new Promise((r) => setTimeout(r, 80)));
    expect(host.textContent).toContain('Waiting on you');
    expect(host.textContent).toContain('Waiting on them');
    expect($('[data-testid="pipeline-counts"]')).toBeNull();
    expect(host.textContent).not.toMatch(/First message sent|Replied/);
  });

  it('a stage Orbit read from an email says what to do, with the name, not "Did this change?"', async () => {
    await person('p1', 'Caleb Weber');
    await chat('p1', 'replied');
    await db.suggestions.put({
      id: 's1',
      userId: user.id,
      personId: 'p1',
      chatId: 'c_p1',
      kind: 'confirm_stage',
      status: 'pending',
      payload: {},
      createdAt: at,
      updatedAt: at,
    } as unknown as Suggestion);
    const env = await execute('list_pipeline', {}, makeCtx(user, { toolUseId: 't3' }));
    const rows = (env.data as { ui: { rows: { nextCard?: { title?: string } }[] } }).ui.rows;
    expect(rows[0]!.nextCard?.title).toBe("Confirm Caleb's stage");
    await mount(<ResultCard block={card(env, 'list_pipeline')} actions={actions} />);
    await act(() => new Promise((r) => setTimeout(r, 80)));
    await act(async () => $('[data-testid="queue-row"]')!.click());
    await act(() => new Promise((r) => setTimeout(r, 80)));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(host.textContent).toContain("Next: Confirm Caleb's stage");
    expect(host.textContent).not.toContain('Did this change');
  });
});

describe('closeness is a word (CH-39)', () => {
  it('reads Close, Warm, Barely or New, never a number and "closeness"', async () => {
    expect([80, 60, 59, 35, 34, 1, 0].map(knowsWord)).toEqual([
      'Close',
      'Close',
      'Warm',
      'Warm',
      'Barely',
      'Barely',
      'New',
    ]);
    await mount(<ClosenessSignal value={0} />);
    expect($('[data-testid="closeness-signal"]')?.textContent).toBe('New');
    expect($('[data-testid="closeness-signal"]')?.getAttribute('title')).toBe('How well you know them: new');
    expect(host.textContent).not.toMatch(/closeness|\d/i);
  });
});

describe('a direct route to someone barely known (CH-39)', () => {
  it('is not called a strong route', async () => {
    const env: ResultEnvelope = {
      kind: 'routes',
      data: {
        ui: {
          to: { id: 'p9', name: 'Daniel Okafor' },
          routes: [
            {
              band: 'long_shot',
              bandLabel: 'Long shot',
              score: 0.12,
              cold: true,
              hops: [{ to: 'Daniel Okafor', toId: 'p9', tie: 0.12, how: 'You emailed him once' }],
            },
            {
              band: 'possible',
              bandLabel: 'Possible route',
              score: 0.4,
              hops: [
                { to: 'Maya', toId: 'p1', how: 'Your classmate' },
                { to: 'Daniel Okafor', toId: 'p9', how: 'Her old manager' },
              ],
            },
          ],
        },
        forModel: {},
      },
      summary: '2 routes to Daniel Okafor.',
    };
    await mount(<ResultCard block={card(env, 'find_routes')} actions={actions} />);
    // the rings say it in the Map's words: the student's own faint tie, and the route through Maya
    const words = [...host.querySelectorAll<HTMLElement>('[data-testid="reach-path-score"]')].map(
      (r) => r.dataset.word,
    );
    expect(words).toEqual(['Possible route', 'Faint tie']);
    expect(words[1]).not.toMatch(/strong route/i);
  });
});

describe('the chats tool (CH-37)', () => {
  it('a chat that already happened carries its day and no Join link; one ahead keeps its link', async () => {
    await person('p1', 'Lena Novak');
    await person('p2', 'Omar Haddad');
    const hour = 3_600_000;
    const ev = (id: string, personId: string, startMs: number) => ({
      id,
      userId: user.id,
      isCoffeeChat: true,
      status: 'confirmed',
      title: 'Coffee chat',
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(startMs + 0.5 * hour).toISOString(),
      attendeePersonIds: [personId],
      inviteSentAt: at,
      conferenceUrl: `https://zoom.us/j/${id}`,
      createdAt: at,
      updatedAt: at,
    });
    await db.events.bulkPut([
      ev('e_past', 'p1', NOW.getTime() - 4 * hour),
      ev('e_next', 'p2', NOW.getTime() + 20 * hour),
    ] as never);
    const env = await execute('list_upcoming_chats', {}, makeCtx(user, { toolUseId: nextToolUseId() }));
    const rows = readChatsCard(env.data) ?? [];
    const past = rows.find((r) => r.name === 'Lena Novak')!;
    expect(past.when).toBe('Just happened');
    expect(past.join).toBeUndefined();
    expect(past.day).toBe('Today');
    expect(past.time).toMatch(/\d:\d\d [ap]m$/);
    const next = rows.find((r) => r.name === 'Omar Haddad')!;
    expect(next.join).toBe('https://zoom.us/j/e_next');
    expect(next.day).toBeUndefined();
    // what the model reads agrees: nothing to join on a call that is over
    const model = (env.data as { forModel?: { justHappened: { join?: string }[] } }).forModel;
    expect(model?.justHappened[0]?.join).toBeUndefined();
  });
});

describe('the chats card (CH-37)', () => {
  it('a call that is over has no Join link, and its time says which day it was', async () => {
    const env: ResultEnvelope = {
      kind: 'list',
      data: {
        ui: {
          title: 'Your chats',
          items: [],
          chats: [
            {
              personId: 'p1',
              name: 'Lena Novak',
              when: 'Just happened',
              time: '4:00 pm',
              day: 'Today',
              minutes: 30,
              after: ['Notes in'],
            },
            {
              personId: 'p2',
              name: 'Omar Haddad',
              when: 'Tomorrow',
              time: '10:00 am',
              minutes: 30,
              join: 'https://zoom.us/j/123',
            },
          ],
        },
        forModel: {},
      },
      summary: '1 chat coming up; 1 just happened.',
    };
    expect(readChatsCard(env.data)?.[0]).toMatchObject({ day: 'Today' });
    await mount(<ResultCard block={card(env, 'list_upcoming_chats')} actions={actions} />);
    const rows = [...host.querySelectorAll('[data-testid="chats-card"] section > ul > li')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Today');
    expect(rows[0]!.textContent).toContain('4:00 pm');
    expect(rows[0]!.querySelector('a[href^="https://zoom"]')).toBeNull();
    expect(rows[0]!.textContent).not.toContain('Join');
    // a chat still ahead keeps its Join link and sits under its day's heading
    expect(rows[1]!.querySelector('a[href="https://zoom.us/j/123"]')?.textContent).toContain('Join');
    expect(rows[1]!.querySelector('[data-testid="chat-day"]')).toBeNull();
  });
});
