/**
 * A request for drafts gets drafts. "draft linkedin messages to people in my network who would be best to talk to land
 * me a 2028 ib internship" once answered with a line about searching, a table of matches, a "Closest in your network"
 * card about the student's own school, and one email follow-up. It now answers with one drafts result: a LinkedIn
 * draft for each of the bankers the student knows, the kind picked from their history, and nothing else.
 */
import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The reader, when a test scripts one; otherwise the real one. */
const reader = vi.hoisted(() => ({ judge: undefined as undefined | ((...a: unknown[]) => unknown) }));
vi.mock('../../integrations/anthropic', async (orig) => {
  const real = await orig<typeof import('../../integrations/anthropic')>();
  return {
    ...real,
    claudeReachable: (...a: Parameters<typeof real.claudeReachable>) =>
      reader.judge ? true : real.claudeReachable(...a),
    llmSearchJudge: (...a: Parameters<typeof real.llmSearchJudge>) =>
      reader.judge ? reader.judge(...a) : real.llmSearchJudge(...a),
  };
});

import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { resetSearchSetsForTests, runNetworkSearch } from '../../engine/networkSearch';
import { resetDocsForTests } from '../../engine/networkSearch/docs';
import { setLlmClientFactoryForTests } from '../../integrations/anthropic';
import { clearPrefs, writePrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { readDraftAsk } from '../agent/draftAsk';
import { CORE_TOOLS } from '../agent/loop';
import { routeUtterance } from '../agent/router';
import { routerContextFor } from '../agent/routerContext';
import { STABLE_SYSTEM_VERSION, stableSystemText } from '../agent/system';
import { execute, registry } from '../registry';
import { type FakeAnthropic, messageRequests, type ScriptTurn, scriptedFetch } from '../test/fakeAnthropic';
import { DRAFT_ASK_REDIRECT, resetDraftAskGuardForTests } from '../tools/draftAskGuard';
import { type FlatSearch, resetTurnSearchesForTests, withoutUnstatedSchool } from '../tools/search';
import type { ChatEngine, ResultEnvelope, TurnEvent } from '../types';
import { readDrafts, readSkipped } from '../ui/cards/shapes';
import { makeCtx, NOW } from './helpers';

/** The owner's message, as typed: a slipped letter and a stray quote included. */
const ASK =
  "draft linkedin messagqes to people in my network who would be best to talk to land me a 2028 ib internship'";

/** Writes nothing, at once: every draft keeps its template words. */
const noWriter = () =>
  ({
    messages: {
      parse: async () => {
        throw new Error('no writer in this test');
      },
    },
  }) as never;

describe('reading a draft ask', () => {
  it('the screenshot ask: LinkedIn, the people in investment banking, no count, nothing the student did not say', () => {
    const ask = readDraftAsk(ASK)!;
    expect(ask.confident).toBe(true);
    expect(ask.input.channel).toBe('linkedin');
    expect(ask.input.roles).toEqual(['banking']);
    expect(ask.input.count).toBeUndefined();
    // the student's school is not part of the ask: nothing about a school, alumni or a company is read into it
    expect(ask.input.schools).toBeUndefined();
    expect(ask.input.alumOfMySchool).toBeUndefined();
    expect(ask.input.companies).toBeUndefined();
    expect(ask.input.kind).toBeUndefined();
  });

  it('the other shapes: emails to alumni at a company, notes to a role, the N closest in a field', () => {
    expect(readDraftAsk('draft emails to alumni at Stripe')).toMatchObject({
      confident: true,
      input: { channel: 'email', companies: ['Stripe'], alumOfMySchool: true },
    });
    expect(readDraftAsk('draft emails to alumni at stripe')!.input.companies).toEqual(['Stripe']);
    const notes = readDraftAsk('write notes to the PMs I know')!;
    expect(notes).toMatchObject({ confident: true, input: { roles: ['product'] } });
    expect(notes.input.channel).toBeUndefined();
    expect(readDraftAsk('message the 5 closest people in consulting')).toMatchObject({
      confident: true,
      input: { count: 5, roles: ['consulting'] },
    });
    expect(readDraftAsk('can you write 3 linkedin messages to bankers in my network')).toMatchObject({
      confident: true,
      input: { count: 3, channel: 'linkedin', roles: ['banking'] },
    });
    expect(readDraftAsk('email the consultants I know')!.input).toMatchObject({
      channel: 'email',
      roles: ['consulting'],
    });
    expect(readDraftAsk('draft follow-ups to the recruiters I know on linkedin')!.input).toMatchObject({
      channel: 'linkedin',
      kind: 'bump',
      roles: ['people_recruiting'],
    });
    expect(readDraftAsk('draft messages to Berkeley alums in consulting')!.input).toMatchObject({
      schools: ['Berkeley'],
      roles: ['consulting'],
    });
  });

  it('a named job is that job, and a list keeps every job in it', () => {
    const roles = (who: string) => readDraftAsk(`draft messages to the ${who} I know`)?.input.roles;
    expect(roles('data scientists')).toEqual(['data scientist']);
    expect(roles('engineers and data scientists')).toEqual(['data scientist', 'engineering']);
    expect(roles('software engineers')).toEqual(['software engineer']);
    expect(roles('engineering managers')).toEqual(['engineering manager']);
    expect(roles('founders and engineers')).toEqual(['founders', 'engineering']);
    expect(roles('product designers')).toEqual(['product designer']);
    // the field is what was asked for, never every analyst there is
    expect(roles('banking analysts')).toEqual(['banking']);
    expect(roles('bankers')).toEqual(['banking']);
  });

  it('a judgement only a model can make is left to the model', () => {
    const who = readDraftAsk('draft messages to the women in consulting I know')!;
    expect(who.input.criteria).toEqual(['Is a woman']);
    expect(who.confident).toBe(false);
    // nothing read at all: still a draft ask, not one Orbit answers alone
    expect(readDraftAsk('draft messages to the people who could help me most')).toMatchObject({
      confident: false,
    });
  });

  it('never claims a named person, people already on the table, a research question or another command', () => {
    for (const t of [
      'draft a message to Priya',
      'draft a thank you to Lena Novak',
      'write to Jake Morrison',
      'draft a first message to each of: Priya Ahmed, Elena Garcia and Yuki Lopez',
      'draft to the top 3',
      'draft a message to each of them',
      'who should I talk to for IB?',
      'who are the bankers in my network',
      'bankers in my network',
      'send my resume to the bankers I know',
      'prep me for my chat with the bankers',
      'show my drafts',
      'draft messages to the bankers I know and show my pipeline',
    ])
      expect(readDraftAsk(t), t).toBeUndefined();
  });
});

describe('the system prompt and the tool list', () => {
  it('the prompt sends a draft ask to the one tool, keeps the channel and adds no unstated filter', () => {
    expect(STABLE_SYSTEM_VERSION).toBeGreaterThanOrEqual(41);
    const text = stableSystemText();
    expect(text).toContain('is one draft_to_matching call and nothing else');
    expect(text).toContain('never turn a LinkedIn message into an email');
    expect(text).toContain('never add their own school, company or city as a filter');
    expect(text).not.toMatch(/[—–]/);
  });

  it('the tool is loaded up front, and the single-draft tools take the channel too', () => {
    expect(CORE_TOOLS.has('draft_to_matching')).toBe(true);
    for (const name of ['draft_to_matching', 'create_draft', 'create_drafts']) {
      const shape = (registry.get(name)!.input as unknown as { shape: Record<string, unknown> }).shape;
      expect(shape.channel, name).toBeTruthy();
    }
    expect(registry.get('draft_to_matching')!.description).not.toMatch(/[—–!]/);
  });

  it('a school the student never mentioned is taken off the search; one they named stays', () => {
    const f: FlatSearch = { ask: 'bankers I know', roles: ['banking'], alumOfMySchool: true };
    expect(withoutUnstatedSchool(f, ASK)).toEqual({ ask: 'bankers I know', roles: ['banking'] });
    const named: FlatSearch = {
      ask: 'x',
      roles: ['banking'],
      schools: ['University of California, Berkeley'],
    };
    expect(withoutUnstatedSchool(named, ASK).schools).toBeUndefined();
    expect(withoutUnstatedSchool(named, 'bankers who went to Berkeley').schools).toEqual(named.schools);
    expect(withoutUnstatedSchool(f, 'alumni in banking I know').alumOfMySchool).toBe(true);
    expect(withoutUnstatedSchool(f, 'bankers from my college').alumOfMySchool).toBe(true);
    // a follow-up refines the earlier search with every filter again: left as sent
    expect(withoutUnstatedSchool({ ...f, refine: 'rs1' }, 'only the ones in SF').alumOfMySchool).toBe(true);
  });
});

interface Turn {
  tools: string[];
  envs: ResultEnvelope[];
  text: string;
}

function collect(events: TurnEvent[]): Turn {
  return {
    tools: events.flatMap((e) => (e.type === 'tool_start' ? [e.toolName] : [])),
    envs: events.flatMap((e) => (e.type === 'tool_result' ? [e.envelope] : [])),
    text: events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join(''),
  };
}

let user: User;
let engine: ChatEngine;

async function say(text: string): Promise<Turn> {
  const id = (await engine.startConversation({ temporary: false })).id;
  const events: TurnEvent[] = [];
  await engine.send(id, text, (e) => events.push(e));
  expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe('done');
  return collect(events);
}

const personNamed = async (name: string) =>
  (await db.people.where('userId').equals(user.id).toArray()).find((p) => p.displayName === name)!;

const draftsOf = async (env: ResultEnvelope): Promise<OutboundMessage[]> =>
  (await db.outbound.bulkGet(readDrafts(env.data).map((r) => r.id))).filter((d): d is OutboundMessage => !!d);

/** A chat with someone, at a stage, with the last note each way so many days ago. */
async function chatWith(
  personId: string,
  stage: CoffeeChat['stage'],
  days: { out?: number; inbound?: number },
): Promise<void> {
  const at = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  const template = (await db.chats.where('userId').equals(user.id).first())!;
  await db.chats.where('personId').equals(personId).delete();
  await db.chats.add({
    ...template,
    id: newId('c'),
    personId,
    organizationId: undefined,
    stage,
    stageEnteredAt: at(days.out ?? 1),
    threadId: undefined,
    warmUp: undefined,
    lastOutboundAt: days.out === undefined ? undefined : at(days.out),
    lastInboundAt: days.inbound === undefined ? undefined : at(days.inbound),
    outOfOfficeUntil: undefined,
    bumpNotBefore: undefined,
    completedAt: undefined,
    followedUpAt: undefined,
    outreachChannel: 'gmail',
    createdAt: at(30),
    updatedAt: at(1),
  });
}

async function freshDemo(): Promise<void> {
  await clearPrefs();
  resetSearchSetsForTests();
  resetTurnSearchesForTests();
  resetDraftAskGuardForTests();
  user = await loadDemo({ reset: true, now: NOW });
}

describe('without a key: the ask is answered with the drafts and nothing else', () => {
  beforeAll(async () => {
    await freshDemo();
    engine = createChatEngine({ registry, execute, user: () => user, now: () => NOW });
  }, 90_000);

  it('the router sends it to the one tool, with what the sentence said', async () => {
    const ctx = { registry, ...(await routerContextFor(user.id, NOW)) };
    const intent = routeUtterance(ASK, ctx);
    expect(intent).toMatchObject({
      kind: 'tool',
      tool: 'draft_to_matching',
      input: { channel: 'linkedin', roles: ['banking'] },
    });
    for (const [text, input] of [
      ['draft emails to alumni at Stripe', { channel: 'email', companies: ['Stripe'], alumOfMySchool: true }],
      ['write notes to the PMs I know', { roles: ['product'] }],
      ['message the 5 closest people in consulting', { count: 5, roles: ['consulting'] }],
    ] as const)
      expect(routeUtterance(text, ctx), text).toMatchObject({
        kind: 'tool',
        tool: 'draft_to_matching',
        input,
      });
    // a research ask is still a search for people
    expect(routeUtterance('bankers in my network', ctx)).toMatchObject({ tool: 'search_network_spec' });
    for (const t of [
      'who should I talk to for IB?',
      'who are the bankers I know',
      'draft a thank you to Lena',
    ])
      expect(routeUtterance(t, ctx), t).not.toMatchObject({ tool: 'draft_to_matching' });
  });

  it('the screenshot ask: one drafts result, three LinkedIn drafts, no search card, one short line', async () => {
    const before = await db.outbound.where('userId').equals(user.id).count();
    const t = await say(ASK);
    expect(t.tools).toEqual(['draft_to_matching']);
    expect(t.envs.map((e) => e.kind)).toEqual(['drafts']);
    expect(t.text).toBe('3 LinkedIn drafts for the bankers you know, closest first.');
    const env = t.envs[0]!;
    const rows = readDrafts(env.data);
    expect(rows.map((r) => r.personName)).toEqual(['Diego Silva', 'Lucas Khan', 'Mei Volkov']);
    const drafts = await draftsOf(env);
    expect(drafts).toHaveLength(3);
    // the channel the student named, for every draft; nothing is sent
    expect(drafts.map((d) => d.channel)).toEqual(['linkedin', 'linkedin', 'linkedin']);
    expect(drafts.every((d) => d.status === 'draft')).toBe(true);
    expect(await db.outbound.where('userId').equals(user.id).count()).toBe(before + 3);
    // the kind from history: a check-in to someone the student has talked with, a first message to the others
    const kinds = Object.fromEntries(rows.map((r) => [r.personName, r.kindLabel]));
    expect(kinds).toEqual({
      'Diego Silva': 'Check-in',
      'Lucas Khan': 'First message',
      'Mei Volkov': 'First message',
    });
    // the card comes open, each draft in full; the summary names nobody the search looked at beyond them
    expect((env.data as { ui: { open?: boolean } }).ui.open).toBe(true);
    expect(env.summary).toMatch(/^Drafted 3 LinkedIn messages to Diego Silva \(check-in\)/);
    expect(`${t.text} ${env.summary}`).not.toMatch(/Cornell|school|No exact match|Closest|[—–!]/);
    // asking again reopens the same drafts
    const again = await say(ASK);
    expect(readDrafts(again.envs[0]!.data).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(await db.outbound.where('userId').equals(user.id).count()).toBe(before + 3);
  });

  it('the count and the channel the student names are kept', async () => {
    const two = await say('message the 2 closest people in consulting');
    expect(two.envs.map((e) => e.kind)).toEqual(['drafts']);
    expect(readDrafts(two.envs[0]!.data).map((r) => r.personName)).toEqual(['Grace Lopez', 'Sebastian Mori']);
    const emails = await say('draft emails to the consultants I know');
    expect(emails.envs.map((e) => e.kind)).toEqual(['drafts']);
    const drafts = await draftsOf(emails.envs[0]!);
    expect(drafts.length).toBe(3);
    expect(new Set(drafts.map((d) => d.channel))).toEqual(new Set(['gmail']));
    expect(emails.text).toBe('3 email drafts for the consultants you know, closest first.');
  });

  it('nobody fits and nobody is near: one honest line, no drafts, no table', async () => {
    const env = await execute(
      'draft_to_matching',
      { ask: 'draft notes to the people at Zzyzx Labs', companies: ['Zzyzx Labs'] },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind, env.summary).toBe('text');
    expect(env.summary).toBe('No people at Zzyzx Labs in your network yet, so there is nobody to draft to.');
  });
});

describe('the kind of each draft comes from the history with that person', () => {
  beforeEach(freshDemo, 90_000);

  it('never written to: a first message. Unanswered: a follow-up. Answered: the next step. All on LinkedIn', async () => {
    const [diego, lucas, mei] = await Promise.all(
      ['Diego Silva', 'Lucas Khan', 'Mei Volkov'].map(personNamed),
    );
    // Lucas was written to twelve days ago and never answered; Mei answered yesterday; Diego has no chat at all
    await db.chats.where('personId').equals(diego!.id).delete();
    await chatWith(lucas!.id, 'outreach_sent', { out: 12 });
    await chatWith(mei!.id, 'replied', { out: 6, inbound: 1 });
    const env = await execute(
      'draft_to_matching',
      { ask: ASK, channel: 'linkedin', roles: ['banking'] },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind, env.summary).toBe('drafts');
    const drafts = await draftsOf(env);
    const by = new Map(drafts.map((d) => [d.personId, d]));
    expect(by.get(lucas!.id)?.kind).toBe('bump');
    expect(['schedule', 'reply']).toContain(by.get(mei!.id)?.kind);
    expect(['outreach', 'nurture']).toContain(by.get(diego!.id)?.kind);
    // a follow-up is labelled as one, and still goes where the student asked
    expect(readDrafts(env.data).find((r) => r.personName === 'Lucas Khan')?.kindLabel).toBe('Follow-up');
    expect(drafts.map((d) => d.channel)).toEqual(['linkedin', 'linkedin', 'linkedin']);
    expect(drafts.every((d) => !d.subject || d.kind === 'outreach')).toBe(true);
  });

  it('"the bankers I haven’t talked to": only first messages, never a second one to who has not answered', async () => {
    const [diego, lucas, mei] = await Promise.all(
      ['Diego Silva', 'Lucas Khan', 'Mei Volkov'].map(personNamed),
    );
    await db.people.update(diego!.id, {
      contact: { state: 'talked', lastAt: '2026-05-01T00:00:00.000Z', via: 'email' },
    });
    await db.people.update(lucas!.id, {
      contact: { state: 'reached_out', lastAt: '2026-05-01T00:00:00.000Z', via: 'email' },
    });
    await db.people.update(mei!.id, { contact: { state: 'none' } });
    await db.chats.where('personId').anyOf([diego!.id, lucas!.id, mei!.id]).delete();
    resetSearchSetsForTests();
    engine = createChatEngine({ registry, execute, user: () => user, now: () => NOW });
    const t = await say('draft linkedin messages to the bankers i havent talked to');
    expect(t.envs.map((e) => e.kind)).toEqual(['drafts']);
    expect(readDrafts(t.envs[0]!.data).map((r) => r.personName)).toEqual(['Mei Volkov']);
  });

  it('someone written to two days ago is left out, and named with the reason', async () => {
    const lucas = await personNamed('Lucas Khan');
    await chatWith(lucas.id, 'outreach_sent', { out: 2 });
    const env = await execute(
      'draft_to_matching',
      { ask: ASK, channel: 'linkedin', roles: ['banking'] },
      makeCtx(user, { caller: 'router' }),
    );
    expect(readDrafts(env.data).map((r) => r.personName)).toEqual(['Diego Silva', 'Mei Volkov']);
    const skipped = readSkipped(env.data);
    expect(skipped.map((s) => s.name)).toEqual(['Lucas Khan']);
    expect(skipped[0]!.why).toMatch(/^you wrote 2 days ago/);
    expect(env.summary).toMatch(/Skipped Lucas Khan \(you wrote 2 days ago/);
  });

  it('someone with no LinkedIn profile is not switched to email: left out, with the reason', async () => {
    const mei = await personNamed('Mei Volkov');
    await db.people.update(mei.id, { linkedinUrl: undefined, linkedinSlug: undefined });
    const env = await execute(
      'draft_to_matching',
      { ask: ASK, channel: 'linkedin', roles: ['banking'] },
      makeCtx(user, { caller: 'router' }),
    );
    expect((await draftsOf(env)).every((d) => d.channel === 'linkedin')).toBe(true);
    expect(readSkipped(env.data)).toEqual([
      { name: 'Mei Volkov', why: 'no LinkedIn profile on file', id: mei.id },
    ]);
  });

  it('an email draft already started moves to LinkedIn when LinkedIn is asked; one the student edited stays', async () => {
    const lucas = await personNamed('Lucas Khan');
    await chatWith(lucas.id, 'outreach_sent', { out: 12 });
    const first = await execute('create_draft', { personId: lucas.id }, makeCtx(user));
    expect(first.kind, first.summary).toBe('draft');
    const started = (await db.outbound.where('personId').equals(lucas.id).toArray()).find(
      (d) => d.status === 'draft',
    )!;
    expect(started).toMatchObject({ kind: 'bump', channel: 'gmail' });
    const moved = await execute('create_draft', { personId: lucas.id, channel: 'linkedin' }, makeCtx(user));
    expect(moved.summary).toMatch(/follow-up to Lucas \(LinkedIn\)/);
    expect(await db.outbound.get(started.id)).toMatchObject({ kind: 'bump', channel: 'linkedin' });
    expect((await db.outbound.where('personId').equals(lucas.id).toArray()).length).toBe(1);
    // the student's own words stay where they wrote them, and the result says so instead of switching silently
    await db.outbound.update(started.id, { bodyFinal: 'Hi Lucas, my own words.' });
    const kept = await execute('create_draft', { personId: lucas.id, channel: 'email' }, makeCtx(user));
    expect(await db.outbound.get(started.id)).toMatchObject({ channel: 'linkedin' });
    expect(kept.summary).toMatch(/It is linkedin, not Email: a draft you edited was already started there\./);
  });
});

describe('with the model: the same answer, and no way to show a search for a draft ask', () => {
  let fake: FakeAnthropic;
  beforeAll(async () => {
    await freshDemo();
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    fake = scriptedFetch();
    setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: fake.fetch, maxRetries: 0 }));
    // the drafts are written from templates: the real service is never asked (its retries took seconds a draft)
    setLlmClientFactoryForTests(noWriter);
    engine = createChatEngine({ registry, execute, user: () => user, now: () => NOW });
  }, 90_000);
  afterAll(async () => {
    setChatClientFactoryForTests(undefined);
    setLlmClientFactoryForTests(undefined);
    await clearPrefs();
  });

  let n = 0;
  const call = (name: string, input: Record<string, unknown>) => ({ id: `toolu_dm_${++n}`, name, input });
  const llm = (said: string) => makeCtx(user, { caller: 'llm', said, conversationId: `conv_${++n}` });

  it('the screenshot ask never reaches the model: the drafts, one line, nothing else', async () => {
    expect(engine.mode()).toBe('llm');
    const t = await say(ASK);
    expect(messageRequests(fake)).toHaveLength(0);
    expect(t.tools).toEqual(['draft_to_matching']);
    expect(t.envs.map((e) => e.kind)).toEqual(['drafts']);
    expect(t.text).toBe('3 LinkedIn drafts for the bankers you know, closest first.');
    expect((await draftsOf(t.envs[0]!)).map((d) => d.channel)).toEqual(['linkedin', 'linkedin', 'linkedin']);
  });

  it('an ask the model reads itself: a search it tries first is refused unseen, then the one tool answers', async () => {
    const said = 'draft linkedin messages to the people who could best help me break into consulting';
    expect(readDraftAsk(said)?.confident).toBe(true);
    // one the reader cannot settle alone goes to the model
    const open = 'draft linkedin messages to the women in consulting I know';
    expect(readDraftAsk(open)?.confident).toBe(false);
    const search = call('search_network', { ask: open, roles: ['consulting'] });
    const draft = call('draft_to_matching', { ask: open, channel: 'linkedin', roles: ['consulting'] });
    fake.push({ toolCalls: [search] } satisfies ScriptTurn, { toolCalls: [draft] } satisfies ScriptTurn, {
      text: '3 LinkedIn drafts for the consultants you know.',
    });
    const t = await say(open);
    expect(fake.remaining()).toBe(0);
    // the search showed nothing: an error the thread hides, telling the model where to go
    expect(t.envs.map((e) => e.kind)).toEqual(['error', 'drafts']);
    expect(t.envs[0]!.summary).toBe(DRAFT_ASK_REDIRECT);
    expect(t.envs.some((e) => e.kind === 'people_table')).toBe(false);
    expect((await draftsOf(t.envs[1]!)).every((d) => d.channel === 'linkedin')).toBe(true);
  });

  it('one draft to someone the model picked is refused the same way, until the one tool has answered', async () => {
    const said = 'draft linkedin messages to the bankers I know well enough to ask';
    const ctx = llm(said);
    const diego = await personNamed('Diego Silva');
    const single = await execute('create_draft', { personId: diego.id }, ctx);
    expect(single.kind).toBe('error');
    expect(single.summary).toBe(DRAFT_ASK_REDIRECT);
    const many = await execute(
      'create_drafts',
      { personIds: [diego.id] },
      { ...ctx, toolUseId: 'toolu_many' },
    );
    expect(many.summary).toBe(DRAFT_ASK_REDIRECT);
    const env = await execute(
      'draft_to_matching',
      { ask: said, channel: 'linkedin', roles: ['banking'] },
      { ...ctx, toolUseId: 'toolu_match' },
    );
    expect(env.kind, env.summary).toBe('drafts');
    // after it, a draft for one person in the same turn is the model's to add
    const after = await execute(
      'create_draft',
      { personId: diego.id, channel: 'linkedin' },
      { ...ctx, toolUseId: 'toolu_after' },
    );
    expect(after.kind, after.summary).toBe('draft');
    // a message to a named person was never a draft ask
    const named = await execute('create_draft', { personId: diego.id }, llm('draft a note to Diego Silva'));
    expect(named.kind).toBe('draft');
  });

  it('a research ask still returns the people', async () => {
    const env = await execute(
      'search_network',
      { ask: 'who should I talk to for IB?', roles: ['banking'] },
      llm('who should I talk to for IB?'),
    );
    expect(env.kind, env.summary).toBe('people_table');
    expect(env.summary).toBe('3 people match.');
  });

  it("the student's school is not added to a search they did not put it in, and no fallback card follows matches", async () => {
    const said = 'who are the bankers I know';
    const ctx = llm(said);
    // the model added "from my school": the search runs without it, and finds all three
    const first = await execute(
      'search_network',
      { ask: said, roles: ['banking'], alumOfMySchool: true },
      ctx,
    );
    expect(first.kind).toBe('people_table');
    expect(first.summary).toBe('3 people match.');
    expect(JSON.stringify(first.data)).not.toMatch(/No exact match/);
    expect((first.data as { ui: { fallback?: unknown[] } }).ui.fallback).toBeUndefined();
    // the same search again in the same turn (now it is the same ask): no second card
    const again = await execute(
      'search_network',
      { ask: said, roles: ['banking'], schools: ['Cornell University'] },
      { ...ctx, toolUseId: 'toolu_again' },
    );
    expect(again.kind).toBe('error');
    expect(again.summary).toMatch(/already shown above/);
    // a narrower search that finds nobody, after one that found people: no "Closest in your network" card under them
    const narrower = await execute(
      'search_network',
      { ask: said, roles: ['banking'], places: ['Reykjavik'] },
      { ...ctx, toolUseId: 'toolu_narrow' },
    );
    expect(narrower.kind).toBe('error');
    expect(narrower.summary).toMatch(/Nobody fits that narrower ask/);
    // when the student does say alumni, the school is theirs to ask for
    const alumni = await execute(
      'search_network',
      { ask: 'alumni in banking I know', roles: ['banking'], alumOfMySchool: true },
      llm('alumni in banking I know'),
    );
    expect(alumni.summary).toMatch(/ is the one person you know who fits/);
  });
});

describe('who is written to when nobody fits the whole ask', () => {
  const NEW_YORK = 'New York, New York, United States';
  const BOSTON = 'Boston, Massachusetts, United States';
  const NAMES = ['Ines Calder', 'Theo Marsh', 'Lena Voss'];
  /** The demo student with these people and nobody else. */
  async function only(rows: Partial<Person>[]): Promise<void> {
    const one = (await db.people.where('userId').equals(user.id).first())!;
    await db.people.where('userId').equals(user.id).delete();
    await db.people.bulkPut(
      rows.map(
        (r, i) =>
          ({
            id: `only${i}`,
            userId: user.id,
            displayName: NAMES[i] ?? `Pat Number${i}`,
            firstName: (NAMES[i] ?? 'Pat').split(' ')[0],
            lastName: NAMES[i]?.split(' ')[1] ?? `Number${i}`,
            nameNormalized: (NAMES[i] ?? `Pat Number${i}`).toLowerCase(),
            linkedinUrl: `https://www.linkedin.com/in/only-${i}`,
            linkedinSlug: `only-${i}`,
            emails: [],
            relationshipType: 'unknown',
            strength: 0.5,
            interactionCount: 0,
            sources: ['linkedin'],
            isHuman: true,
            tags: [],
            createdAt: one.createdAt,
            updatedAt: one.updatedAt,
            headline: `${r.currentTitle} at ${r.currentOrganizationRaw}`,
            ...r,
          }) as unknown as Person,
      ),
    );
    resetDocsForTests();
    resetSearchSetsForTests();
  }
  const scientist = (i: number, location: string) => ({
    currentTitle: 'Data Scientist',
    currentOrganizationRaw: `Brightpan ${i}`,
    location,
  });
  const nurse = { currentTitle: 'Nurse', currentOrganizationRaw: 'Saltmarsh Clinic', location: NEW_YORK };
  const IN_NY = {
    ask: 'draft linkedin messages to data scientists in New York',
    channel: 'linkedin',
    roles: ['data scientists'],
    places: ['New York'],
  };
  const draft = (input: Record<string, unknown>) =>
    execute('draft_to_matching', input, makeCtx(user, { caller: 'llm', said: String(input.ask) }));
  type None = { drafts: unknown[]; nobody: boolean; who: string; wider?: string; nextStep: string };
  const none = (env: ResultEnvelope) => (env.data as { forModel: None }).forModel;
  const drafts = () => db.outbound.where('userId').equals(user.id).count();

  beforeEach(freshDemo, 90_000);
  afterEach(() => {
    reader.judge = undefined;
    setLlmClientFactoryForTests(undefined);
  });

  it('one email is "an email message"', async () => {
    await only([
      {
        currentTitle: 'Data Scientist',
        currentOrganizationRaw: 'Brightpan',
        primaryEmail: 'one@brightpan.test',
        emails: ['one@brightpan.test'],
      },
    ]);
    const env = await draft({
      ask: 'email the data scientists I know',
      channel: 'email',
      roles: ['data scientists'],
    });
    expect(env.summary).toMatch(/^Drafted an email message to /);
    expect((env.data as { ui: { line: string } }).ui.line).toMatch(
      /^1 email draft for the data scientists you know\.$/,
    );
  });

  describe('a title that only mentions the job is not written to', () => {
    const ceo = { currentTitle: 'CEO', currentOrganizationRaw: 'Brightpan', strength: 0.4 };
    const aide = {
      currentTitle: 'Helping every new CEO hire well',
      currentOrganizationRaw: 'Saltmarsh',
      strength: 0.9,
    };
    const ask = { ask: 'draft messages to the CEOs I know', roles: ['CEOs'] };

    it('left out of the drafts, the count and the words', async () => {
      await only([aide, ceo]);
      const env = await draft(ask);
      const d = (env.data as { forModel: { drafts: { personId: string }[] } }).forModel;
      expect(d.drafts.map((x) => x.personId)).toEqual(['only1']);
      expect((env.data as { ui: { line: string } }).ui.line).toMatch(
        /^1 \S* ?draft for the CEOs you know\.$/,
      );
      expect(env.summary).not.toContain(NAMES[0]!);
    });

    it('the only one there is: nothing is drafted, and never as the closest either', async () => {
      await only([aide]);
      const before = await drafts();
      const env = await draft(ask);
      expect(none(env)).toMatchObject({ nobody: true, drafts: [] });
      expect(env.summary).toContain("I can't check that right now, so I have not drafted anything.");
      expect(await drafts()).toBe(before);
    });
  });

  it('a list of jobs nobody does: each one is named in the line and in what to look for', async () => {
    await only([nurse]);
    const before = await drafts();
    const env = await draft({
      ask: 'draft messages to the data scientists or lawyers I know',
      roles: ['data scientists', 'lawyers'],
    });
    expect(env.summary).toContain(
      'No data scientists or lawyers in your network yet, so there is nobody to draft to.',
    );
    expect(none(env).who).toBe('data scientists or lawyers');
    expect(await drafts()).toBe(before);
  });

  it('senior engineers, knowing one a level down and one a level up: both are drafted to, and the loosening is said', async () => {
    await only([
      {
        headline: 'Software Engineer at Plainco',
        currentTitle: 'Software Engineer',
        currentOrganizationRaw: 'Plainco',
      },
      {
        headline: 'Engineering Manager at Saltpan',
        currentTitle: 'Engineering Manager',
        currentOrganizationRaw: 'Saltpan',
      },
      nurse,
    ]);
    const env = await draft({
      ask: 'draft messages to the senior engineers I know',
      roles: ['senior engineers'],
    });
    expect(env.kind).toBe('drafts');
    expect(
      readDrafts(env.data)
        .map((r) => r.personName)
        .sort(),
    ).toEqual(NAMES.slice(0, 2).sort());
    const line = (env.data as { ui: { line: string } }).ui.line;
    expect(line).toMatch(
      /^Nobody you know is a senior engineer\. One level up or down, 2 people fit\. 2 .*drafts, closest first\.$/,
    );
    expect(env.summary).toMatch(
      /^Nobody you know is a senior engineer\. One level up or down, 2 people fit\./,
    );
  });

  it('a level that fits is said in the line, and one nobody near has is said whole', async () => {
    const eng = (title: string) => ({
      headline: `${title} at Plainco`,
      currentTitle: title,
      currentOrganizationRaw: 'Plainco',
    });
    await only([eng('Engineering Manager'), eng('Engineering Manager'), nurse]);
    const env = await draft({
      ask: 'draft messages to the engineering managers I know',
      roles: ['engineering managers'],
    });
    expect((env.data as { ui: { line: string } }).ui.line).toMatch(
      /^2 .*drafts for the engineering managers you know, closest first\.$/,
    );
    await only([eng('Software Engineer'), eng('Software Engineer'), nurse]);
    const vps = await draft({
      ask: 'draft messages to the VPs of engineering I know',
      roles: ['VPs of engineering'],
    });
    expect(vps.summary).toBe(
      'No VPs of engineering in your network yet, so there is nobody to draft to. The closest: 2 engineers you know, none at that level.',
    );
    expect(none(vps)).toMatchObject({ nobody: true, who: 'VPs of engineering' });
  });

  it('the job fits and the city does not: nothing is drafted, and the answer says who is nearest', async () => {
    await only([scientist(0, BOSTON), scientist(1, BOSTON), scientist(2, BOSTON), nurse]);
    const before = await drafts();
    const env = await draft(IN_NY);
    expect(env.kind).toBe('text');
    expect(await drafts()).toBe(before);
    expect(env.summary).toBe(
      'No data scientists in New York in your network yet, so there is nobody to draft to. The closest: 3 data scientists you know, none in New York.',
    );
    expect(none(env)).toMatchObject({
      drafts: [],
      nobody: true,
      who: 'data scientists in New York',
      wider: '3 data scientists you know, none in New York',
    });
    expect(none(env).nextStep).toMatch(/ask one short question.*Draft nothing now\./);
    expect(`${env.summary} ${none(env).nextStep}`).not.toMatch(/[—–!]/);
    // the same people through a plain search are widened to, so the case is a real one
    const wide = await runNetworkSearch(
      user,
      {
        ask: 'x',
        positions: [{ role: { titles: ['data scientist'] } }],
        places: [{ names: ['New York'] }],
      },
      { caller: 'router', goFurther: true },
    );
    expect(wide.ok && wide.set.relaxed).toBe('any city');
    // asked for the wider group, they are written to
    const again = await draft({
      ...IN_NY,
      ask: 'draft to the data scientists in any city',
      places: undefined,
    });
    expect(again.kind, again.summary).toBe('drafts');
    expect(readDrafts(again.data)).toHaveLength(3);
  }, 60_000);

  it('someone fits exactly: only they are drafted to, never the ones elsewhere', async () => {
    await only([scientist(0, NEW_YORK), scientist(1, BOSTON), scientist(2, BOSTON), nurse]);
    const env = await draft(IN_NY);
    expect(env.kind, env.summary).toBe('drafts');
    expect(readDrafts(env.data).map((r) => r.personName)).toEqual(['Ines Calder']);
  }, 60_000);

  it('nobody in the field: drafts go to the people closest to it, said as that', async () => {
    await only([
      {
        currentTitle: 'Analyst',
        currentOrganizationRaw: 'Coppermill',
        headline: 'Analyst, electric utilities',
      },
      nurse,
    ]);
    const env = await draft({ ask: 'draft notes to people in climate', industries: ['climate'] });
    expect(env.kind, env.summary).toBe('drafts');
    expect(readDrafts(env.data).map((r) => r.personName)).toEqual(['Ines Calder']);
    expect((env.data as { ui: { line: string } }).ui.line).toMatch(
      /^No people in climate in your network yet\. 1 (LinkedIn )?draft for the people closest to that\./,
    );
  }, 60_000);

  it('the closest people are drafted to wherever they live, each marked as a related field', async () => {
    const utility = (location?: string) => ({
      currentTitle: 'Analyst',
      currentOrganizationRaw: 'Coppermill',
      headline: 'Analyst, electric utilities',
      location,
    });
    await only([utility(BOSTON), utility(NEW_YORK), utility('Zzyzxville')]);
    const ask = { ask: 'draft notes to people in climate in New York', industries: ['climate'] };
    const env = await draft({ ...ask, places: ['New York'] });
    expect(env.kind, env.summary).toBe('drafts');
    expect(
      readDrafts(env.data)
        .map((r) => r.personName)
        .sort(),
    ).toEqual(['Ines Calder', 'Lena Voss', 'Theo Marsh']);
    await only([utility(BOSTON)]);
    const one = await draft({ ...ask, places: ['New York'] });
    expect(one.kind, one.summary).toBe('drafts');
    const { drafts: rows, line } = (one.data as { ui: { drafts: { tier?: string }[]; line: string } }).ui;
    expect(rows.map((r) => r.tier)).toEqual(['Related field']);
    expect(line).toMatch(/^No people in climate in New York in your network yet\. 1 .*closest to that\./);
  }, 60_000);

  it('a criterion nobody was read against: not even the closest people are written to', async () => {
    await only([
      {
        currentTitle: 'Analyst',
        currentOrganizationRaw: 'Coppermill',
        headline: 'Analyst, electric utilities',
      },
    ]);
    reader.judge = async () => undefined;
    setLlmClientFactoryForTests(noWriter);
    const was = await drafts();
    const env = await draft({
      ask: 'draft notes to people in climate who hire interns',
      industries: ['climate'],
      criteria: ['hires interns'],
    });
    expect(env.kind, env.summary).toBe('text');
    expect(await drafts()).toBe(was);
    // the reader is down: that is what is said, never that nobody fits
    expect(env.summary).toMatch(/^I can't check that right now, so I have not drafted anything\./);
    expect(none(env).nextStep).toMatch(/this cannot be checked right now, never that nobody fits/);
    expect(`${env.summary} ${none(env).nextStep}`).not.toMatch(/nobody to draft to|nobody they know fits/i);
  }, 60_000);

  it('a widening drafts always had says what was widened, in the words a search uses', async () => {
    const once = (i: number) => ({
      currentTitle: 'Nurse',
      currentOrganizationRaw: `Saltmarsh ${i}`,
      headline: `Nurse at Saltmarsh ${i} | ex-Pellworth`,
    });
    await only([once(0), once(1)]);
    const env = await draft({
      ask: 'draft linkedin messages to people at Pellworth',
      channel: 'linkedin',
      companies: ['Pellworth'],
    });
    expect(env.kind, env.summary).toBe('drafts');
    expect((env.data as { ui: { line: string } }).ui.line).toMatch(
      /^Nobody you know is at Pellworth\. Counting past jobs, 2 people fit\. 2 LinkedIn drafts, closest first\./,
    );
    expect(env.summary).toMatch(
      /^Nobody you know is at Pellworth\. Counting past jobs, 2 people fit\. Drafted 2 LinkedIn messages to /,
    );
  }, 60_000);

  it('a thin search reads 40 people in 4 calls and no further, and nobody unread is drafted to', async () => {
    await only(Array.from({ length: 120 }, (_, i) => scientist(i, BOSTON)));
    const judge = vi.fn(async (_s: unknown, build: unknown) => ({
      people: (build as (w: (t: string, s: string) => string) => string)((_t, s) => s)
        .split(/\n(?=P\d+ \(answer )/)
        .filter((b) => /^P\d+ \(answer /.test(b))
        .map((b) => ({
          person: /^P\d+/.exec(b)![0],
          answers: /\(answer ([^)]*)\)/
            .exec(b)![1]!
            .split(', ')
            .map((question) => ({ question, answer: 'no', quote: null })),
        })),
    }));
    reader.judge = judge as never;
    setLlmClientFactoryForTests(noWriter);
    const before = await drafts();
    const input = { ask: 'draft to data scientists who hire interns', roles: ['data scientists'] };
    const env = await draft({ ...input, criteria: ['hires interns'] });
    expect(judge).toHaveBeenCalledTimes(4);
    expect(env.kind, env.summary).toBe('text');
    expect(await drafts()).toBe(before);
    expect(env.summary).toBe(
      "I could not check everyone for that yet, so I have not drafted anything. The closest: 120 data scientists you know; I can't tell who hires interns.",
    );
    // the chat's own search of the same people goes on reading
    judge.mockClear();
    resetSearchSetsForTests();
    await db.searchCache.clear();
    await execute(
      'search_network',
      { ...input, ask: 'data scientists who hire interns', criteria: ['hires interns'] },
      makeCtx(user, { caller: 'llm', said: 'data scientists who hire interns' }),
    );
    expect(judge.mock.calls.length).toBe(12);
  }, 90_000);
});
