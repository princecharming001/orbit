import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TurnEvent } from '../../chat/types';
import { paletteActions } from '../commandActions';
import { find, matchName, telling } from './find';
import { type Body, bodyAt, plan, spotOf, still } from './flight';
import {
  bestStand,
  far,
  freeSpot,
  nearestCorner,
  outline,
  placeNear,
  type Spot,
  shared,
  standsBy,
} from './geometry';
import { type Notice, newsLine, quietHours } from './notices';
import { elsewhere, matchesFor, readLocally, smallTalk } from './readLocally';
import { listen, sentWords, short } from './reply';
import { waysTo } from './voice';

const actions = paletteActions({ roles: false, account: true });
const person = (id: string, displayName: string) =>
  ({ id, displayName, firstName: displayName.split(' ')[0], isHuman: true, strength: 0.5 }) as never;
const people = [person('p1', 'Priya Shah'), person('p2', 'Dan Okafor')];

describe('where it goes', () => {
  it('never stands on the thing or lets its words cover it, for any box on any screen', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 2000; i++) {
      const view = { x: 0, y: 0, w: 360 + rnd() * 1700, h: 600 + rnd() * 800 };
      const w = 10 + rnd() * 240;
      const h = 10 + rnd() * 120;
      const t = { x: rnd() * (view.w - w), y: rnd() * (view.h - h), w, h };
      const me = { w: 77, h: 59 };
      const from = { x: rnd() * view.w, y: rnd() * view.h };
      const at = standsBy(t, me, view)[bestStand(t, me, view, from)]!;
      const mine = { x: at.x - me.w / 2, y: at.y - me.h / 2, ...me };
      expect(shared(mine, t)).toBe(0);
      expect(mine.x >= 0 && mine.y >= 0 && mine.x + mine.w <= view.w && mine.y + mine.h <= view.h).toBe(true);
      const line = placeNear(mine, { w: Math.min(320, view.w - 24), h: 44 }, view, [t]);
      expect(shared(line, t)).toBe(0);
      expect(line.x >= 0 && line.x + line.w <= view.w && line.y >= 0 && line.y + line.h <= view.h).toBe(true);
    }
  });
  it('draws the outline in the shape of the thing and inside the window', () => {
    const view = { x: 0, y: 0, w: 400, h: 400 };
    expect(outline({ x: 100, y: 100, w: 80, h: 30 }, 15, view).r).toBe(21);
    const edge = outline({ x: 0, y: 0, w: 80, h: 30 }, 0, view);
    expect(edge.x).toBe(2);
    expect(edge.y).toBe(2);
  });
  it('steps up its side of the screen until nothing is under it', () => {
    const view = { x: 0, y: 0, w: 400, h: 800 };
    const at = freeSpot({ x: 360, y: 770 }, { w: 60, h: 50 }, view, (b) => b.y + b.h > 740);
    expect(at.x).toBe(360);
    expect(at.y + 25).toBeLessThanOrEqual(740);
    expect(nearestCorner({ x: 10, y: 700 }, view)).toBe('bl');
  });
});

describe('finding things by their names', () => {
  it('needs every telling word, and likes the closest name', () => {
    expect(telling('where is the export button?')).toEqual(['export']);
    expect(matchName(['export'], 'Export')).toBeGreaterThan(matchName(['export'], 'Export all my contacts'));
    expect(matchName(['export', 'csv'], 'Export')).toBe(0);
  });
  it('finds a field by its label, a link by its address, and never itself', () => {
    const show = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 1, top: 1, width: 50, height: 20 } as DOMRect);
    document.body.innerHTML = `<div data-mascot><button>Graduation year</button></div>
      <label for="y">Graduation year</label><input id="y"><nav><a href="/people">People</a></nav>`;
    expect(find({ words: 'graduation year' })?.id).toBe('y');
    expect(find({ href: '/people' })?.textContent).toBe('People');
    expect(find({ words: 'nothing like this' })).toBeUndefined();
    show.mockRestore();
    document.body.innerHTML = '';
  });
});

describe('reading a request', () => {
  const read = (t: string) => readLocally(t, { actions, people });
  it.each([
    ['take me to my drafts', 'drafts'],
    ['can you open the map?', 'map'],
    ['go to conversations', 'chats'],
  ])('%s', (said, id) => {
    expect(read(said)).toMatchObject({ kind: 'action', action: { id } });
  });
  it('knows people and settings', () => {
    expect(read('open Priya')).toMatchObject({ kind: 'person', person: { id: 'p1' } });
    expect(read('open calendly')).toMatchObject({ kind: 'setting', spot: { id: 'calendly' } });
    expect(read('where is my resume')).toMatchObject({ kind: 'here' });
    expect(elsewhere('resume', actions)).toMatchObject({ kind: 'setting', spot: { id: 'resume' } });
  });
  it.each([
    'who went quiet?',
    'show me who I know at Stripe',
    'write to Priya and ask for a call',
    'move Dan to replied',
    'send it',
    'delete my account',
  ])('leaves "%s" to the assistant', (said) => {
    expect(read(said)).toBeUndefined();
  });
  it('offers people as they are typed, and is sure only of a plain match', () => {
    expect(matchesFor('pri', { actions, people })).toMatchObject({ sure: true });
    expect(matchesFor('pri', { actions, people }).rows[0]?.id).toBe('p1');
    expect(matchesFor('dra', { actions, people }).rows[0]?.id).toBe('drafts');
    expect(matchesFor('write to priya about friday', { actions, people }).sure).toBe(false);
  });
});

describe('small talk', () => {
  it('answers hello, thanks and what it is for by itself, and leaves the rest alone', () => {
    expect(smallTalk('hi')).toBe('hello');
    expect(smallTalk('Hey Orbi!')).toBe('hello');
    expect(smallTalk('thanks so much')).toBe('thanks');
    expect(smallTalk('What can you do?')).toBe('help');
    expect(smallTalk('hi, write to Maya')).toBeUndefined();
    expect(smallTalk('thank Maya for the call')).toBeUndefined();
  });
});

describe('what the assistant said', () => {
  const turn = (...events: TurnEvent[]) => {
    const l = listen(() => undefined);
    for (const e of events) l.on(e);
    return l.reply();
  };
  const ran = (toolName: string, envelope: object): TurnEvent[] => [
    { type: 'tool_start', toolUseId: 't1', toolName },
    { type: 'tool_result', toolUseId: 't1', envelope: envelope as never },
  ];
  it('stops at anything that needs a yes', () => {
    expect(
      turn(
        ...ran('delete_all_data', {
          kind: 'needs_confirmation',
          data: { toolName: 'delete_all_data', summary: 'Delete everything.', approveLabel: 'Delete' },
          summary: '',
          confirmationId: 'conf_1',
        }),
        { type: 'text', delta: 'Done!' },
      ),
    ).toMatchObject({ kind: 'check', id: 'conf_1', label: 'Delete', title: 'Delete everything.' });
  });
  it('goes where a page tool points, and gives back what a write can undo', () => {
    expect(
      turn(...ran('open_page', { kind: 'text', data: {}, summary: 'Open map in the app.', href: '/map' })),
    ).toMatchObject({ kind: 'go', href: '/map' });
    expect(
      turn(
        ...ran('move_pipeline_stage', {
          kind: 'pipeline',
          data: { person: { name: 'Dan Okafor' }, undo: { tool: 'undo_stage_move', input: { chatId: 'c' } } },
          summary: 'Moved Dan to Replied.',
        }),
      ),
    ).toMatchObject({
      kind: 'line',
      line: 'Moved Dan to Replied.',
      names: ['Dan Okafor'],
      undo: { tool: 'undo_stage_move' },
    });
  });
  it('says a failure plainly, and shortens a long answer', () => {
    expect(turn({ type: 'error', message: 'x', kind: 'network' })).toMatchObject({
      kind: 'stuck',
      retry: true,
    });
    const long = short(`**One** sentence here. ${'Another sentence that goes on. '.repeat(12)}`);
    expect(long.cut).toBe(true);
    expect(long.line.startsWith('One sentence here.')).toBe(true);
    expect(long.line.length).toBeLessThanOrEqual(151);
  });
});

describe('after a yes', () => {
  const at = (ms: number) => new Date(1_000_000 + ms).toISOString();
  it.each([
    [{ status: 'sent', channel: 'linkedin' }, 'sent', 'sent'],
    [{ status: 'queued', channel: 'gmail', sendAt: at(10_000) }, 'waiting', 'sent'],
    [{ status: 'approved', channel: 'gmail', sendAt: at(9e7) }, 'waiting', 'later'],
    [{ status: 'handed_off', channel: 'gmail', handoffVia: 'mailto' }, 'by_hand', 'inMail'],
    [{ status: 'failed', channel: 'gmail' }, 'other', 'notSent'],
  ] as const)('says where the message really is: %o', (m, state, what) => {
    const told = sentWords(m as never, 'Priya', 1_000_000);
    expect(told.state).toBe(state);
    // any of the ways it may be put, up to the time it goes
    const ways = waysTo(what, { who: 'Priya', when: '' }).map((w) => w.replace(/[ .]+$/, ''));
    expect(
      ways.some((w) => told.text.startsWith(w)),
      told.text,
    ).toBe(true);
  });
});

describe('speaking up', () => {
  afterEach(() => vi.useRealTimers());
  const n = (kind: Notice['kind'], id: string): Notice => ({
    id,
    kind,
    title: 'Priya Shah',
    sub: 'Thursday works',
    act: 'Reply',
    person: people[0],
  });
  it('names one, counts several', () => {
    expect(newsLine([n('reply', 'a')])).toMatchObject({
      text: expect.stringContaining('Priya'),
      quote: 'Thursday works',
    });
    expect(newsLine([n('reply', 'a'), n('reply', 'b')])?.text).toMatch(/2 people/);
    expect(newsLine([n('reply', 'a'), n('failed', 'b')])?.text).toMatch(/2 things/);
    expect(newsLine([])).toBeUndefined();
  });
  it('is quiet at night', () => {
    expect(quietHours(new Date(2026, 0, 1, 23))).toBe(true);
    expect(quietHours(new Date(2026, 0, 1, 12))).toBe(false);
  });
});

describe('how it moves', () => {
  const mid = { x: 640, y: 400 };
  const goes: [Spot, Spot][] = [
    [
      { x: 1200, y: 740 },
      { x: 300, y: 120 },
    ],
    [
      { x: 200, y: 700 },
      { x: 200, y: 90 },
    ],
    [
      { x: 90, y: 300 },
      { x: 1180, y: 300 },
    ],
    [
      { x: 500, y: 400 },
      { x: 560, y: 430 },
    ],
  ];
  /** the biggest change of speed from one frame to the next, in px a second */
  const jolt = (frames: Body[]) =>
    Math.max(
      ...frames.slice(1).map((b, i) => Math.hypot(b.x[1] - frames[i]!.x[1], b.y[1] - frames[i]!.y[1])),
    );

  it('gets there in a moment, however far, and never jumps', () => {
    for (const [a, b] of goes) {
      const f = plan(still(a, 0.8), b, 0.9, mid);
      const end = f.frames.at(-1)!;
      expect(far(spotOf(end), b)).toBeLessThan(2);
      expect(end.scale[0]).toBeCloseTo(0.9, 1);
      expect(f.arrives / 60).toBeGreaterThan(0.5);
      expect(f.arrives / 60).toBeLessThan(1.6);
      const d = far(a, b);
      f.frames.slice(1).forEach((x, i) => {
        expect(far(spotOf(x), spotOf(f.frames[i]!))).toBeLessThan(d * 0.06 + 3);
      });
      expect(jolt(f.frames)).toBeLessThan(d * 0.9 + 170);
    }
  });

  it('takes a curved way, leans, stretches, and its ring is a beat behind', () => {
    const f = plan(still({ x: 1200, y: 740 }, 0.8), { x: 300, y: 740 }, 0.8, mid);
    expect(Math.min(...f.frames.map((b) => b.y[0]))).toBeLessThan(690);
    expect(Math.min(...f.frames.map((b) => b.lean[0]))).toBeLessThan(-8);
    expect(Math.max(...f.frames.map((b) => b.p[0]))).toBeGreaterThan(0.06);
    const peak = (of: (b: Body) => number) =>
      f.frames.reduce((m, b, i) => (of(b) > of(f.frames[m]!) ? i : m), 0);
    expect(peak((b) => Math.abs(b.ring[0]))).toBeGreaterThan(peak((b) => Math.hypot(b.x[1], b.y[1])));
    // and it is still again at the end
    expect(Math.abs(f.frames.at(-1)!.lean[0])).toBeLessThan(0.3);
  });

  it('turns in the air when it is sent somewhere else part way, keeping its speed', () => {
    const f = plan(still({ x: 100, y: 700 }, 0.8), { x: 1100, y: 200 }, 0.8, mid);
    const now = bodyAt(f, 0.4);
    const g = plan(now, { x: 150, y: 100 }, 0.8, mid);
    expect(g.frames[0]).toEqual(now);
    expect(far({ x: g.frames[1]!.x[1], y: g.frames[1]!.y[1] }, { x: now.x[1], y: now.y[1] })).toBeLessThan(
      400,
    );
    expect(far(spotOf(g.frames.at(-1)!), { x: 150, y: 100 })).toBeLessThan(2);
  });
});
