/**
 * The side panel the owner asked for (plan 42 follow-up). "Find warm routes" opens its panel at once, each person
 * named while their routes are looked up and filled in as they come back; the "3 drafts" panel shows every draft in
 * full to change, with Send on each and "Send all 3 now", which sends through send_draft's own confirmation and
 * approval (never another way), one after another with no schedule. A draft not sent stays in Drafts.
 *
 * The real engine (router mode, no key) and the real registry on the demo in fake-indexeddb; nothing calls a model.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { InPanel } from '../../components/BackLink';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { ChatStore } from '../agent/store';
import { type PanelApi, PanelProvider, usePanel } from '../panel/PanelProvider';
import { pendingEnvelope } from '../panel/ResultPanel';
import { panelPendingNow, panelResultNow, resetPanelResultsForTests, resultHref } from '../panel/results';
import { partialsNow, resetPartialsForTests, subscribePartials } from '../partials';
import { execute, registry } from '../registry';
import { type ResultEnvelope, type StepRun, tapActionId } from '../types';
import { routesToEach, writeToEach } from '../ui/cards/next';
import { StepPill, StepRunnerContext } from '../ui/cards/parts';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { readDrafts } from '../ui/cards/shapes';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

let host: HTMLDivElement;
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  resetPanelResultsForTests();
  resetPartialsForTests();
});

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<MemoryRouter>{node}</MemoryRouter>);
  });
}

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
/** waits (a few seconds at most) until the check holds: a send goes through several steps */
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await settle();
  }
}
const WENT = ['queued', 'sending', 'sent', 'handed_off', 'approved'];
const went = async (id: string) => WENT.includes((await db.outbound.get(id))?.status ?? '');

async function freshPeople(n: number) {
  const people = await db.people.where('userId').equals(user.id).toArray();
  const chats = await db.chats.where('userId').equals(user.id).toArray();
  const out = await db.outbound.where('userId').equals(user.id).toArray();
  return people
    .filter(
      (p) =>
        p.isHuman &&
        !p.hiddenAt &&
        p.primaryEmail &&
        !chats.some((c) => c.personId === p.id) &&
        !out.some((o) => o.personId === p.id),
    )
    .slice(0, n);
}

describe('Find warm routes opens its panel at once', () => {
  it('the panel opens on the run before it finishes, naming each person, and the button stays a way back to it', async () => {
    const step = routesToEach(['Kaileia Corea', 'Shrey Patel'], ['p_k', 'p_s'])!;
    expect(step.run?.names).toEqual(['Kaileia Corea', 'Shrey Patel']);
    let finish!: (env: ResultEnvelope) => void;
    const runs: string[] = [];
    let api!: PanelApi;
    const Probe = () => {
      api = usePanel()!;
      return null;
    };
    const run = (s: { label: string; run: StepRun }) => {
      runs.push(s.run.tool);
      return new Promise<ResultEnvelope>((r) => {
        finish = r;
      });
    };
    await mount(
      <PanelProvider>
        <Probe />
        <StepRunnerContext.Provider value={{ origin: 'toolu_list', run }}>
          <StepPill step={step} send={() => undefined} />
        </StepRunnerContext.Provider>
      </PanelProvider>,
    );
    const id = tapActionId('toolu_list', { label: step.label, run: step.run! });
    await act(async () => $('[data-testid="selection-step"]')!.click());
    // open already, on the run, with who it is about; nothing finished yet
    expect(api.href).toBe(resultHref(id));
    expect(panelPendingNow(id)).toMatchObject({
      toolName: 'find_routes',
      names: ['Kaileia Corea', 'Shrey Patel'],
    });
    expect(panelResultNow(id)).toBeUndefined();
    const pill = $('[data-testid="selection-step"]')!;
    expect(pill.dataset.state).toBe('running');
    // still pressable: it brings the panel back, and never runs the tool twice
    expect((pill as HTMLButtonElement).disabled).toBe(false);
    await act(async () => pill.click());
    expect(runs).toEqual(['find_routes']);
    // the routes come back: the finished card takes the place of the one being filled in
    const done: ResultEnvelope = {
      kind: 'routes_many',
      data: { ui: { people: [] }, forModel: {} },
      summary: 'Routes to 2 people.',
    };
    await act(async () => finish(done));
    expect(panelResultNow(id)?.envelope).toBe(done);
    expect(panelPendingNow(id)).toBeUndefined();
    expect($('[data-testid="selection-step"]')!.dataset.state).toBe('done');
  });

  it('while it runs, each person is named and filled in as their routes come back', async () => {
    const people = await freshPeople(2);
    const ids = people.map((p) => p.id);
    const ctx = makeCtx(user, { toolUseId: 'tap_routes_live' });
    const seen: number[] = [];
    const off = subscribePartials('tap_routes_live', () => seen.push(partialsNow('tap_routes_live').length));
    const env = await execute('find_routes', { personIds: ids }, ctx);
    off();
    expect(env.kind).toBe('routes_many');
    // one part per person, published as each finished, in the order asked
    expect(seen).toEqual([1, 2]);
    expect(partialsNow('tap_routes_live').map((p) => p.index)).toEqual([0, 1]);

    // the panel's card with only the second person back: the first is named and still loading
    const second = partialsNow('tap_routes_live')[1]!;
    const early = pendingEnvelope(
      { toolName: 'find_routes', input: { personIds: ids }, names: people.map((p) => p.displayName) },
      [second],
    )!;
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 'tap_routes_live',
      toolName: 'find_routes',
      envelope: early,
      status: 'done',
    };
    const actions: CardActions = { approve: async () => undefined, cancel: async () => {}, send: () => {} };
    await mount(
      <InPanel.Provider value>
        <ResultCard block={block} actions={actions} />
      </InPanel.Provider>,
    );
    const waiting = $$('[data-testid="routes-many-waiting"]');
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.textContent).toContain(people[0]!.displayName);
    expect(waiting[0]!.textContent).toContain('Finding routes');
    const filled = $$('[data-testid="routes-many-person"]');
    expect(filled).toHaveLength(1);
    expect(filled[0]!.querySelector('[data-testid="routes-person-name"]')?.textContent).toBe(
      people[1]!.displayName,
    );
    expect(filled[0]!.querySelector('[data-testid="routes-primary"]')).not.toBeNull();
    // the panel has its own title: no second header, no "Next steps"
    expect(host.textContent).not.toMatch(/Routes to 2 people|next steps/i);
  });
});

describe('The drafts panel', () => {
  it('shows every draft in full to change, sends one, then the rest at once through send_draft, and keeps what is not sent', async () => {
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => NOW,
    });
    const c = await engine.startConversation({ temporary: false });
    const people = await freshPeople(3);
    expect(people).toHaveLength(3);
    const step = writeToEach(
      people.map((p) => p.displayName),
      undefined,
      people.map((p) => p.id),
    )!;
    expect(step.run?.tool).toBe('create_drafts');
    const env = await engine.runStep(c.id, 'toolu_people', { label: step.label, run: step.run! });
    expect(env.kind, env.summary).toBe('drafts');
    const drafts = readDrafts(env.data);
    expect(drafts).toHaveLength(3);
    const origin = tapActionId('toolu_people', { label: step.label, run: step.run! });
    // they are in Drafts already, before anything is sent
    for (const d of drafts) expect((await db.outbound.get(d.id))?.status).toBe('draft');

    const calls: { origin: string; draftId: string; body?: string }[] = [];
    const actions: CardActions = {
      approve: async () => undefined,
      cancel: async () => {},
      send: () => {},
      // the thread's own send: send_draft's confirmation and approval, on the run that wrote the drafts
      sendDraft: async (o, draftId, edited) => {
        calls.push({ origin: o, draftId, body: edited?.body });
        const r = await engine.approve(o, edited, { draftId });
        return r.kind === 'error' ? r.summary : undefined;
      },
    };
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: origin,
      toolName: 'create_drafts',
      envelope: env,
      status: 'done',
    };
    await mount(
      <InPanel.Provider value>
        <ResultCard block={block} actions={actions} />
      </InPanel.Provider>,
    );
    await settle();
    // every draft written out: the person linked, the message in a box to change; no link away to Drafts
    const items = $$('[data-testid="send-list-item"]');
    expect(items).toHaveLength(3);
    const bodies = $$('[data-testid="send-list-body"]') as HTMLTextAreaElement[];
    expect(bodies).toHaveLength(3);
    for (const b of bodies) expect(b.value.length).toBeGreaterThan(20);
    expect($$('[data-testid="send-list-to"]').map((a) => a.getAttribute('href'))).toEqual(
      drafts.map((d) => `/people/${(people.find((p) => p.displayName === d.personName) ?? people[0]!).id}`),
    );
    expect($('a[href^="/send"]')).toBeNull();
    expect(host.textContent).not.toMatch(/Review and schedule/);
    expect($('[data-testid="send-list-send-all"]')?.textContent).toBe('Send all 3 now');

    // change the first one, and send it alone
    const edited = `${bodies[0]!.value}\n\nThanks again.`;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(bodies[0]!, edited);
      bodies[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => ($$('[data-testid="send-list-send"]')[0] as HTMLButtonElement).click());
    await until(() => went(drafts[0]!.id));
    expect(calls).toEqual([{ origin, draftId: drafts[0]!.id, body: edited }]);
    const first = await db.outbound.get(drafts[0]!.id);
    expect($('[data-testid="send-list-error"]')?.textContent ?? '').toBe('');
    expect(WENT).toContain(first?.status);
    expect(first?.bodyFinal).toContain('Thanks again.');
    // the other two were not sent: they are still drafts, in Drafts
    expect((await db.outbound.get(drafts[1]!.id))?.status).toBe('draft');
    expect((await db.outbound.get(drafts[2]!.id))?.status).toBe('draft');

    // Send all now: the rest, one after another, at once
    await settle();
    expect($('[data-testid="send-list-send-all"]')?.textContent).toBe('Send all 2 now');
    await act(async () => ($('[data-testid="send-list-send-all"]') as HTMLButtonElement).click());
    // one press asks first (CA-21): nothing has gone yet, and Not yet puts the button back
    expect($('[data-testid="send-list-confirm"]')?.textContent).toContain('Send these 2 messages now?');
    expect(calls).toHaveLength(1);
    await act(async () => ($('[data-testid="send-list-send-all-no"]') as HTMLButtonElement).click());
    expect($('[data-testid="send-list-confirm"]')).toBeNull();
    expect($('[data-testid="send-list-send-all"]')?.textContent).toBe('Send all 2 now');
    await act(async () => ($('[data-testid="send-list-send-all"]') as HTMLButtonElement).click());
    await act(async () => ($('[data-testid="send-list-send-all-yes"]') as HTMLButtonElement).click());
    await until(() => !!$('[data-testid="send-list-done"]'));
    expect(calls.slice(1).map((x) => x.draftId)).toEqual([drafts[1]!.id, drafts[2]!.id]);
    for (const d of drafts.slice(1)) expect(WENT).toContain((await db.outbound.get(d.id))?.status);
    // the summary says what happened: sent by Orbit, or opened for the student to send by hand (this copy has no
    // Gmail to send from, so it opens the mail app)
    const handed = (await db.outbound.bulkGet(drafts.slice(1).map((d) => d.id))).filter(
      (o) => o?.status === 'handed_off',
    ).length;
    const doneText = $('[data-testid="send-list-done"]')?.textContent ?? '';
    if (handed === 2)
      expect(doneText).toBe('2 are ready to send where they opened; mark each sent once they are.');
    else if (handed === 0) expect(doneText).toBe('Sent 2.');
    else expect(doneText).toMatch(/^Sent 1\. One is ready to send/);
    // nothing was ever given a time to go: no pacing, no schedule
    for (const d of drafts) {
      const o = await db.outbound.get(d.id);
      if (o?.sendAt) expect(Date.parse(o.sendAt) - Date.now()).toBeLessThan(60_000);
    }
  });

  it("a send names one of the card's own drafts, and a draft from somewhere else is refused", async () => {
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => NOW,
    });
    const c = await engine.startConversation({ temporary: false });
    const people = await freshPeople(3);
    const step = writeToEach(
      people.slice(0, 2).map((p) => p.displayName),
      undefined,
      people.slice(0, 2).map((p) => p.id),
    )!;
    await engine.runStep(c.id, 'toolu_two', { label: step.label, run: step.run! });
    const origin = tapActionId('toolu_two', { label: step.label, run: step.run! });
    const other = await execute('create_draft', { personId: people[2]!.id }, makeCtx(user));
    const otherId = (other.data as { ui: { id: string } }).ui.id;
    const r = await engine.approve(origin, undefined, { draftId: otherId });
    expect(r.kind).toBe('error');
    expect((await db.outbound.get(otherId))?.status).toBe('draft');
  });

  it('while the drafts are written, the panel names each person', async () => {
    const env = pendingEnvelope(
      { toolName: 'create_drafts', input: {}, names: ['Naomi Rajput', 'Ivy Chen'] },
      [],
    )!;
    expect(env.kind).toBe('drafts');
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 't',
      toolName: 'create_drafts',
      envelope: env,
      status: 'done',
    };
    await mount(
      <ResultCard
        block={block}
        actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
      />,
    );
    expect($('[data-testid="drafts-waiting"]')?.textContent).toContain('Naomi Rajput');
    expect($('[data-testid="drafts-waiting"]')?.textContent).toContain('Ivy Chen');
  });
});

// keep the id helper honest for the pending names: they never change which tap a step is
it('names a step carries for the panel are not part of its id', () => {
  const a = routesToEach(['A B', 'C D'], ['p1', 'p2'])!;
  const b = { ...a, run: { ...a.run!, names: ['x', 'y'] } };
  expect(tapActionId('o', { label: a.label, run: a.run! })).toBe(
    tapActionId('o', { label: b.label, run: b.run }),
  );
});
