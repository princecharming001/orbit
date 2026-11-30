import { hasHistoryWith, isKnownContact, type Person, type User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPathCacheForTests } from '../../engine/paths';
import { setConnectorsMockForTests } from '../../integrations/connectorsMock';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { type FakeOrbitApi, fakeDossier } from '../../test/fakeOrbitApi';
import { execute, modelResult } from '../registry';
import type { ResultEnvelope, ToolContext } from '../types';
import { makeCtx, nextToolUseId } from './helpers';

const DASHES = /[—–]/;
const at = '2026-10-06T12:00:00.000Z';

async function addPerson(user: User, id: string, name: string, extra: Partial<Person> = {}): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.62,
    tieScore: 62,
    tieBand: 'strong',
    tieExplanation: ['14 messages between you (6 from them)', 'You both went to Cornell'],
    interactionCount: 3,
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

/** Run a tool; a risky one is approved with its token like the Approve button does. */
async function run(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ResultEnvelope> {
  const env = await execute(name, input, ctx);
  if (env.kind !== 'needs_confirmation') return env;
  return execute(name, input, { ...ctx, confirmation: env.confirmationId, toolUseId: nextToolUseId() });
}

function plainSummary(env: ResultEnvelope) {
  expect(env.summary).not.toMatch(DASHES);
  expect(env.summary).not.toMatch(/!/);
  expect(env.summary).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
}

describe('local mode', () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    setOrbitApiBaseForTests(null);
    user = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      school: 'Cornell University',
    });
    await addPerson(user, 'p_priya', 'Priya Shah');
  });
  afterEach(() => setOrbitApiBaseForTests(undefined));

  it('set_goal, list_goals, update_goal and archive_goal keep goals in the browser', async () => {
    const ctx = () => makeCtx(user, { toolUseId: nextToolUseId() });
    const set = await execute(
      'set_goal',
      { kind: 'fundraising', title: 'Raise a pre-seed', stage: 'pre-seed' },
      ctx(),
    );
    expect(set.kind).toBe('list');
    plainSummary(set);
    expect(set.summary).toMatch(/Tracking a new goal: Fundraising: Raise a pre-seed/);
    const goals = await db.userGoals.toArray();
    expect(goals).toHaveLength(1);
    expect(goals[0]).toMatchObject({
      kind: 'fundraising',
      status: 'active',
      source: 'user',
      criteria: { stage: 'pre-seed' },
    });
    const listed = await execute('list_goals', {}, ctx());
    expect(JSON.stringify(modelResult('list_goals', listed))).toContain(goals[0]!.id);
    const upd = await execute(
      'update_goal',
      { goalId: goals[0]!.id, organizations: ['Sequoia'], status: 'paused' },
      ctx(),
    );
    expect(upd.kind).toBe('list');
    expect((await db.userGoals.get(goals[0]!.id))?.targets.organizations).toEqual(['Sequoia']);
    const arch = await execute('archive_goal', { goalId: goals[0]!.id }, ctx());
    expect(arch.summary).toMatch(/Archived "Raise a pre-seed"/);
    expect((await execute('list_goals', {}, ctx())).summary).toMatch(/No goals yet/);
  });

  it("set_goal keeps an inferred goal's words, and refuses a sixth active goal", async () => {
    const ctx = () => makeCtx(user, { toolUseId: nextToolUseId() });
    await execute('set_goal', { kind: 'fundraising', evidence: "I'm raising a pre-seed in January" }, ctx());
    expect((await db.userGoals.toArray())[0]).toMatchObject({
      source: 'inferred',
      evidence: "I'm raising a pre-seed in January",
    });
    for (const kind of ['sales', 'hiring', 'advice', 'community'])
      expect((await execute('set_goal', { kind }, ctx())).kind).toBe('list');
    const sixth = await execute('set_goal', { kind: 'cofounder' }, ctx());
    expect(sixth.kind).toBe('error');
    expect(sixth.summary).toMatch(/5 active goals/);
  });

  it("explain_score reads the browser's score; rate_closeness overrides it with the band midpoint", async () => {
    const ctx = () => makeCtx(user, { toolUseId: nextToolUseId() });
    const ex = await execute('explain_score', { personId: 'p_priya' }, ctx());
    expect(ex.kind).toBe('list');
    expect(ex.summary).toMatch(/Priya Shah is 62 · Strong\. 14 messages between you/);
    const rated = await execute('rate_closeness', { personId: 'p_priya', closeness: 5 }, ctx());
    expect(rated.summary).toMatch(/"very close", shown as 90 · Close/);
    expect(await db.tieLabels.get('p_priya')).toMatchObject({ closeness: 5, modelScore: 62 });
    const again = await execute('explain_score', { personId: 'p_priya' }, ctx());
    expect(modelResult('explain_score', again).data).toMatchObject({
      score: 90,
      ratedByStudent: 'Very close',
      modelScore: 62,
    });
  });

  it('with LinkedIn live in this browser, find_people searches it and add_sourced adds who the student picks', async () => {
    setConnectorsMockForTests(true);
    try {
      await db.integrations.put({
        id: 'int_li',
        userId: user.id,
        provider: 'linkedin_live',
        externalAccountId: 'demo-linkedin-account',
        status: 'active',
        scopes: [],
        syncState: {},
        connectedAt: at,
      });
      const found = await execute(
        'find_people',
        { purpose: 'recruiting', query: 'product managers in San Francisco' },
        makeCtx(user, { toolUseId: nextToolUseId() }),
      );
      expect(found.kind).toBe('list');
      plainSummary(found);
      expect(found.summary).toMatch(/on LinkedIn outside your connections/);
      const results = (modelResult('find_people', found).data as { results: { recommendationId: string }[] })
        .results;
      expect(results[0]!.recommendationId).toMatch(/^li:/);
      // finding people adds no one, and says so
      expect(found.summary).toMatch(/None are in your People until you pick them\./);
      expect((await db.people.toArray()).filter((p) => p.id !== 'p_priya')).toHaveLength(0);
      // the model asking to add them gets an Approve card naming who would join People, and nothing is added yet
      const asked = await execute(
        'add_sourced',
        { recommendationIds: [results[0]!.recommendationId] },
        makeCtx(user, { caller: 'llm', toolUseId: nextToolUseId() }),
      );
      expect(asked.kind).toBe('needs_confirmation');
      expect(asked.summary).toMatch(/^Save .+ to your People\. Nothing happens until you approve it\.$/);
      expect((await db.people.toArray()).filter((p) => p.id !== 'p_priya')).toHaveLength(0);
      expect(await db.chats.count()).toBe(0);
      // the student presses Approve
      const added = await execute(
        'add_sourced',
        { recommendationIds: [results[0]!.recommendationId] },
        makeCtx(user, { caller: 'ui', confirmation: asked.confirmationId, toolUseId: nextToolUseId() }),
      );
      expect(added.summary).toMatch(/^Saved .+ to People, ready to write to on LinkedIn/);
      const person = (await db.people.toArray()).find((p) => p.id !== 'p_priya')!;
      expect(person.linkedinMemberId).toMatch(/^demo-search-/);
      // saved is only saved: they are in People, and nothing went on the pipeline
      expect(added.summary).not.toMatch(/pipeline/);
      expect(await db.chats.count()).toBe(0);
      // someone saved from a search is the student's own add, so People lists them, but not someone they know
      expect(person.sources).toEqual(['linkedin_search', 'manual']);
      expect(isKnownContact(person, { hasChat: false })).toBe(true);
      expect(hasHistoryWith(person)).toBe(false);
      // asked for the pipeline in the student's own words: the Approve card says so before it happens, and only
      // then is there a card at To contact
      const toPipeline = { recommendationIds: [results[4]!.recommendationId], pipeline: true };
      const askedCard = await execute(
        'add_sourced',
        toPipeline,
        makeCtx(user, { caller: 'llm', toolUseId: nextToolUseId() }),
      );
      expect(askedCard.kind).toBe('needs_confirmation');
      expect(askedCard.summary).toMatch(
        /^Save .+ to your People and add to your pipeline \(To contact\)\. Nothing happens until you approve it\.$/,
      );
      expect(await db.chats.count()).toBe(0);
      const carded = await execute(
        'add_sourced',
        toPipeline,
        makeCtx(user, { caller: 'ui', confirmation: askedCard.confirmationId, toolUseId: nextToolUseId() }),
      );
      expect(carded.summary).toMatch(/^Saved .+ to People and added them to your pipeline, under To contact/);
      const chats = await db.chats.toArray();
      expect(chats).toHaveLength(1);
      expect(chats[0]).toMatchObject({ stage: 'identified', outreachChannel: 'linkedin' });
      expect(chats[0]!.personId).not.toBe(person.id);
      // two more picked on the card, with the routes to each in the same turn: one card, both named as added
      const more = results.slice(1, 3).map((r) => r.recommendationId);
      // pressing Add and find routes on the card is the student's own words: it runs at once
      const routed = await execute(
        'add_sourced',
        { recommendationIds: more, next: 'routes' },
        makeCtx(user, { caller: 'router', toolUseId: nextToolUseId() }),
      );
      expect(routed.kind).toBe('routes_many');
      expect(routed.summary).toMatch(/^Saved .* to People\. Routes to 2 people\./);
      const many = (routed.data as { ui: { people: { target: { id: string } }[] } }).ui.people;
      expect(many).toHaveLength(2);
      const picked = await execute(
        'find_routes',
        { personIds: many.map((m) => m.target.id) },
        makeCtx(user, { toolUseId: nextToolUseId() }),
      );
      expect(picked.kind).toBe('routes_many');
      // and a draft to each, the same way
      const drafted = await execute(
        'add_sourced',
        { recommendationIds: [results[3]!.recommendationId], next: 'drafts' },
        makeCtx(user, { caller: 'router', toolUseId: nextToolUseId() }),
      );
      expect(drafted.summary).toMatch(/^Saved .* to People\./);
      // routes and drafts are not the pipeline either: still the one card the student asked for
      expect(await db.chats.count()).toBe(1);
    } finally {
      setConnectorsMockForTests(undefined);
    }
  });

  it('the account tools answer in plain words that they need an Orbit account, never an error', async () => {
    const reads: [string, Record<string, unknown>][] = [
      ['find_people', { purpose: 'sales' }],
      ['add_sourced', { recommendationIds: ['r1'] }],
      ['list_replies', {}],
      ['list_inbox', {}],
      ['draft_reply', { messageId: 'm1' }],
      ['pause_outreach', { until: '2026-12-20' }],
      ['list_due', {}],
    ];
    for (const [name, input] of reads) {
      // add_sourced asks first; the student's own "Add to People" words reach the account check
      const caller = name === 'add_sourced' ? 'router' : 'ui';
      const env = await execute(name, input, makeCtx(user, { caller, toolUseId: nextToolUseId() }));
      expect(env.kind, name).toBe('text');
      expect(env.summary, name).toMatch(/needs an Orbit account/);
      plainSummary(env);
    }
    // risky ones explain on the Approve card why they cannot run
    for (const [name, input] of [
      ['ask_for_intro', { pathId: 'x' }],
      ['set_autonomy', { level: 1 }],
    ] as const) {
      const env = await execute(name, input, makeCtx(user, { toolUseId: nextToolUseId() }));
      expect(env.kind, name).toBe('needs_confirmation');
      expect((env.data as { blockedReason?: string }).blockedReason, name).toMatch(/Orbit account/);
    }
    // book_call works in this browser too (Google sends the invite); it only needs to know who the call is with
    const book = await execute(
      'book_call',
      { slotStart: '2026-10-21T14:00:00Z' },
      makeCtx(user, { toolUseId: nextToolUseId() }),
    );
    expect(book.kind).toBe('needs_confirmation');
    expect((book.data as { blockedReason?: string }).blockedReason).toMatch(/who the call is with/);
  });
});

describe('account mode, against a fake orbit-api', () => {
  let api: FakeOrbitApi;
  let user: User;
  const P1 = '0b8f6a0e-1111-4c2e-8d1a-000000000001';
  const P2 = '0b8f6a0e-1111-4c2e-8d1a-000000000002';
  const ctx = () => makeCtx(user, { toolUseId: nextToolUseId() });

  beforeEach(async () => {
    await wipeDatabase();
    clearPathCacheForTests();
    ({ api, user } = await signInToFakeApi());
    await addPerson(user, P1, 'Priya Shah');
    await addPerson(user, P2, 'Sam Lee');
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('goals go through /goals/upsert and /goals/archive', async () => {
    const set = await execute('set_goal', { kind: 'sales', title: 'Find 10 dental clinics' }, ctx());
    expect(set.kind).toBe('list');
    expect(api.routes()).toContain('/goals/upsert');
    const goal = (await db.userGoals.toArray())[0]!;
    expect(api.state.goals[0]!.id).toBe(goal.id);
    await execute('archive_goal', { goalId: goal.id }, ctx());
    expect(api.routes()).toContain('/goals/archive');
  });

  it('explain_score and rate_closeness ask the server', async () => {
    api.state.scores.set(P1, { score: 81, band: 'close', explanation: ['4 meetings in the last 2 years'] });
    const ex = await execute('explain_score', { personId: P1 }, ctx());
    expect(ex.summary).toMatch(/81 · Close\. 4 meetings/);
    await execute('rate_closeness', { personId: P1, closeness: 2 }, ctx());
    expect(api.state.labels.get(P1)).toBe(2);
    // kept here without being queued to go up again
    expect(await db.tieLabels.get(P1)).toMatchObject({ closeness: 2 });
  });

  it('show_research never starts research: it says where the button is, then shows a brief once there is one', async () => {
    api.state.researchQueue.set(P1, fakeDossier(user.id, P1));
    const where = await execute('show_research', { personId: P1 }, ctx());
    expect(where.kind).toBe('text');
    expect(where.summary).toMatch(/Deep research button on Priya Shah's About tab, not from the chat/);
    expect(where.href).toBe(`/people/${P1}?tab=facts`);
    // nothing was asked of the server: no research was queued
    expect(api.state.dossiers.get(P1)).toBeUndefined();
    // a brief the student ran on their page reads back, with its openers and sources
    api.state.dossiers.set(P1, fakeDossier(user.id, P1));
    const got = await execute('get_dossier', { personId: P1 }, ctx());
    expect(got.kind).toBe('list');
    expect(got.summary).toMatch(/1 opener, 2 sources/);
    const m = JSON.stringify(modelResult('get_dossier', got));
    expect(m).toContain('Your talk on fraud models stuck with me.');
    expect(m).toContain('<untrusted_');
    const items = (got.data as { ui: { items: { chip?: string; links: { url: string }[] }[] } }).ui.items;
    expect(items.find((i) => i.chip === 'Opener')?.links[0]?.url).toBe('https://example.com/talk');
    expect(await db.dossiers.where('personId').equals(P1).count()).toBe(1);
    const shown = await execute('show_research', { personId: P1 }, ctx());
    expect(shown.kind).toBe('list');
  });

  it('a "which one?" brief points to the About tab, where the student picks', async () => {
    api.state.dossiers.set(
      P1,
      fakeDossier(user.id, P1, {
        status: 'needs_disambiguation',
        candidates: [
          { name: 'Priya Shah', org: 'Stripe' },
          { name: 'Priya Shah', org: 'Ramp' },
        ],
      }),
    );
    const env = await execute('show_research', { personId: P1 }, ctx());
    expect(env.kind).toBe('text');
    expect(env.summary).toMatch(/Pick which one on their About tab/);
    expect(JSON.stringify(modelResult('show_research', env))).toContain('Priya Shah, Ramp');
  });

  it('find_people ranks with reasons, says who you know, and add_sourced pulls the new people in', async () => {
    api.state.sourced = [
      {
        id: 'rec_a',
        name: 'Maya Chen',
        title: 'Partner',
        org: 'Seed Fund',
        source: 'exa',
        rank: 0.81,
        fit: 0.9,
        reach: 0.4,
        responsiveness: 0.5,
        reasons: ['Invests in climate software at seed'],
      },
      {
        id: 'rec_b',
        name: 'Sam Lee',
        title: 'Principal',
        org: 'Climate VC',
        source: 'apollo',
        rank: 0.6,
        fit: 0.7,
        reach: 0.9,
        responsiveness: 0.4,
        reasons: ['You know them'],
        knownPersonId: P2,
      },
    ];
    const found = await execute(
      'find_people',
      { purpose: 'fundraising', query: 'seed investors in climate' },
      ctx(),
    );
    expect(found.kind).toBe('list');
    expect(found.summary).toBe(
      'Found 2 people: 1 you know and 1 new. None of the new ones are in your People until you add them.',
    );
    // the same search Discover's Find people runs, kept with the message so the card draws the same table
    const data = found.data as {
      ui: {
        items: { id?: string; known?: string }[];
        table: {
          query: string;
          result: {
            rows: { name: string; personId?: string; recommendationId?: string; match: number }[];
            form: { filters: { reach: string } };
          };
        };
      };
      forModel: {
        results: { knownPersonId?: string; recommendationId?: string }[];
        notes: string[];
        howToAnswer: string;
      };
    };
    expect(data.ui.table.query).toBe('seed investors in climate');
    expect(data.ui.table.result.form.filters.reach).toBe('everyone');
    const rows = data.ui.table.result.rows;
    expect(rows.map((r) => r.name).sort()).toEqual(['Maya Chen', 'Sam Lee']);
    // someone the student already has is their own person in the table; the new one can be added
    expect(rows.find((r) => r.name === 'Sam Lee')).toMatchObject({ personId: P2 });
    expect(rows.find((r) => r.name === 'Maya Chen')).toMatchObject({ recommendationId: 'rec_a' });
    expect(data.ui.items.map((i) => i.id ?? i.known).sort()).toEqual([P2, 'rec_a'].sort());
    // the model is told who is known and who is new, what was not searched, and not to list them again
    expect(data.forModel.results.map((r) => r.knownPersonId ?? r.recommendationId).sort()).toEqual(
      [P2, 'rec_a'].sort(),
    );
    expect(data.forModel.notes.join(' ')).toMatch(/Not searched yet: Apollo/);
    expect(data.forModel.howToAnswer).toMatch(/do not list them again/);
    // the model never adds on its own: the Approve card names Maya, and nothing joins People until it is pressed
    const asked = await execute('add_sourced', { recommendationIds: ['rec_a'] }, { ...ctx(), caller: 'llm' });
    expect(asked.kind).toBe('needs_confirmation');
    expect(asked.summary).toMatch(/^Save Maya Chen, Partner at Seed Fund to your People\./);
    expect((await db.people.toArray()).some((p) => p.displayName === 'Maya Chen')).toBe(false);
    const added = await execute(
      'add_sourced',
      { recommendationIds: ['rec_a'] },
      { ...ctx(), caller: 'router' },
    );
    expect(added.summary).toMatch(
      /^Saved Maya Chen to People\. Nothing was sent to them\. Deep research starts only when you press it/,
    );
    expect(added.summary).not.toMatch(/has started/);
    expect((await db.people.toArray()).some((p) => p.displayName === 'Maya Chen')).toBe(true);
    // the server was asked to save only, and no pipeline card came down
    expect(api.calls.find((c) => c.route === '/source/add')!.body).toEqual({
      recommendationIds: ['rec_a'],
      pipeline: false,
    });
    expect(await db.chats.count()).toBe(0);
    // "add Maya to my pipeline": the card says so, and the same person gets her card at To contact
    const asksCard = await execute(
      'add_sourced',
      { recommendationIds: ['rec_a'], pipeline: true },
      { ...ctx(), caller: 'llm' },
    );
    expect(asksCard.summary).toMatch(
      /^Save Maya Chen, Partner at Seed Fund to your People and add to your pipeline \(To contact\)\./,
    );
    expect(await db.chats.count()).toBe(0);
    const carded = await execute(
      'add_sourced',
      { recommendationIds: ['rec_a'], pipeline: true },
      { ...ctx(), caller: 'router' },
    );
    expect(carded.summary).toMatch(
      /^Saved Maya Chen to People and added them to your pipeline, under To contact\./,
    );
    expect((await db.chats.toArray()).map((c) => c.stage)).toEqual(['identified']);
  });

  it('find_routes uses /paths/find with reasons and chances, and ask_for_intro drafts through the chosen route', async () => {
    api.state.paths.set(P1, [
      {
        id: 'path_1',
        nodes: ['user', P2, P1],
        hops: [
          { fromId: 'user', toId: P2, p: 0.7, kind: 'strength' },
          { fromId: P2, toId: P1, p: 0.6, kind: 'email_exchange' },
        ],
        p: 0.42,
        band: 'high',
        firstHopId: P2,
        otherWays: 1,
        reasonText: 'Sam (Strong · 71) emails with Priya.',
        names: { [P1]: 'Priya Shah', [P2]: 'Sam Lee' },
      },
    ]);
    const routes = await execute('find_routes', { personId: P1 }, ctx());
    expect(routes.kind).toBe('routes');
    expect(routes.summary).toMatch(/1 route to Priya Shah\. Best: through Sam Lee \(likely\)/);
    expect(JSON.stringify(modelResult('find_routes', routes))).toContain('path_1');
    const asked = await run('ask_for_intro', { pathId: 'path_1' }, ctx());
    expect(asked.kind).toBe('text');
    expect(asked.summary).toMatch(/Drafted the intro request to Sam Lee about Priya Shah.*Nothing was sent/);
    expect(api.calls.find((c) => c.route === '/intros/ask')?.body).toMatchObject({
      introducerPersonId: P2,
      targetPersonId: P1,
      pathScore: 0.42,
    });
  });

  it('find_routes says when you know someone directly', async () => {
    const env = await execute('find_routes', { personId: P1 }, ctx());
    expect(env.summary).toMatch(/No warm route to Priya Shah/);
  });

  it('list_inbox: email and LinkedIn in one card, one row a person, with faces, and says what it could not read', async () => {
    const item = (key: string, name: string, channel: 'email' | 'linkedin', minsAgo: number, extra = {}) => ({
      key,
      channel,
      fromName: name,
      personId: name === 'Priya Shah' ? P1 : null,
      photoUrl: name === 'Priya Shah' ? 'https://img.test/p.jpg' : null,
      snippet: `From ${name}`,
      receivedAt: new Date(Date.now() - minsAgo * 60_000).toISOString(),
      count: 1,
      href: `https://mail.google.com/mail/#inbox/${key}`,
      ...extra,
    });
    api.state.inbox = {
      items: [
        item('gmail:a', 'Priya Shah', 'email', 5, { unread: true, subject: 'Coffee' }),
        item('gmail:b', 'Priya Shah', 'email', 50, { count: 2 }),
        item('linkedin:c', 'Tom Dee', 'linkedin', 20, { replyToYou: true }),
      ],
      email: 'ok',
      linkedin: 'ok',
    };
    const all = await execute('list_inbox', {}, ctx());
    expect(all.kind).toBe('messages');
    expect(all.summary).toBe('2 conversations: 1 email, 1 LinkedIn in the last 7 days.');
    const rows = (
      all.data as { ui: { rows: { name: string; count: number; photoUrl: string | null; tag?: string }[] } }
    ).ui.rows;
    expect(rows.map((r) => [r.name, r.count])).toEqual([
      ['Priya Shah', 3],
      ['Tom Dee', 1],
    ]);
    expect(rows[0]).toMatchObject({ photoUrl: 'https://img.test/p.jpg', tag: 'Unread' });
    expect(rows[1]!.tag).toBe('Replied to you');
    const mail = await execute('list_inbox', { channel: 'email' }, ctx());
    expect(mail.summary).toBe('1 conversation in the last 7 days.');
    api.state.inbox = { items: [], email: 'needs_reauth', linkedin: 'not_connected' };
    const none = await execute('list_inbox', { days: 1 }, ctx());
    expect(none.summary).toMatch(/^Nothing today\. Google needs you to sign in again/);
    plainSummary(none);
  });

  it('list_replies, draft_reply (a question blocks approval) and book_call', async () => {
    api.state.replies = [
      {
        messageId: 'm1',
        threadId: 't1',
        personId: P1,
        personName: 'Priya Shah',
        channel: 'gmail',
        replyClass: 'scheduling',
        confidence: 0.9,
        receivedAt: at,
        snippet: 'Tuesday works',
        draftId: null,
      },
      {
        messageId: 'm2',
        threadId: 't2',
        personId: P2,
        personName: 'Sam Lee',
        channel: 'gmail',
        replyClass: 'question',
        confidence: 0.8,
        receivedAt: at,
        snippet: 'When do you start?',
        draftId: null,
      },
    ];
    const list = await execute('list_replies', {}, ctx());
    expect(list.summary).toBe('2 people replied to your outreach in the last 30 days.');
    expect(list.kind).toBe('messages');
    const only = await execute('list_replies', { replyClass: 'question' }, ctx());
    expect(only.summary).toBe('1 person replied to your outreach in the last 30 days.');
    const q = await execute('draft_reply', { messageId: 'm2' }, ctx());
    expect(q.summary).toMatch(/needs one answer from you first: What is your start date\?/);
    const d = await execute('draft_reply', { messageId: 'm1' }, ctx());
    expect(d.summary).toMatch(/Nothing is sent until you approve it/);
    const draftId = (modelResult('draft_reply', d).data as { draftId: string }).draftId;
    const booked = await run(
      'book_call',
      { draftId, slotStart: '2026-10-07T14:00:00Z', label: 'Wed Oct 7, 10:00 ET' },
      ctx(),
    );
    expect(booked.summary).toBe('Booked Wed Oct 7, 10:00 ET and sent the invite.');
  });

  it('set_autonomy needs approval, then sets the level (for a goal too); pause_outreach and list_due', async () => {
    const first = await execute('set_autonomy', { level: 1 }, ctx());
    expect(first.kind).toBe('needs_confirmation');
    expect(api.state.autonomy).toEqual([]);
    const done = await execute(
      'set_autonomy',
      { level: 1 },
      { ...ctx(), confirmation: first.confirmationId },
    );
    expect(done.summary).toMatch(/Send after I approve/);
    expect(api.state.autonomy).toEqual([{ level: 1 }]);
    const paused = await execute('pause_outreach', { until: '2026-12-20' }, ctx());
    expect(paused.summary).toMatch(/paused until 2026-12-20/);
    expect(api.state.pausedUntil).toBe('2026-12-20');
    // "until I say": no end date the student never chose, said as theirs to lift
    const open = await execute('pause_outreach', { untilResumed: true }, ctx());
    expect(open.summary).toBe(
      'Outreach is paused until you say resume. Nothing is drafted or sent until then.',
    );
    expect(api.state.pausedUntil).toBe('2099-12-31');
    await execute('pause_outreach', {}, ctx());
    expect(api.state.pausedUntil).toBeNull();
    api.state.due = [
      {
        kind: 'bump',
        personId: P1,
        chatId: null,
        draftId: null,
        reason: 'No reply in 5 business days',
        dueAt: at,
      },
    ];
    const due = await execute('list_due', {}, ctx());
    expect(due.summary).toBe('1 thing due.');
    expect((due.data as { ui: { items: { text: string; chip: string }[] } }).ui.items[0]).toMatchObject({
      text: 'Priya Shah',
      chip: 'Follow-up',
    });
  });

  it('remember, recall and forget (everything about a person, after approval)', async () => {
    const saved = await execute('remember', { text: 'Prefers morning calls', kind: 'preference' }, ctx());
    expect(saved.summary).toBe('Saved to memory.');
    const dup = await execute('remember', { text: 'prefers morning calls', kind: 'preference' }, ctx());
    expect(dup.summary).toMatch(/Already in memory/);
    await execute('remember', { text: 'Priya prefers LinkedIn', kind: 'person_fact', personId: P1 }, ctx());
    const found = await execute('recall', { query: 'morning calls' }, ctx());
    expect(found.summary).toMatch(/1 memory found/);
    const gone = await run('forget', { personId: P1 }, ctx());
    expect(gone.summary).toBe('Deleted 1 memory.');
    expect(api.state.memories.map((m) => m.text)).toEqual(['Prefers morning calls']);
  });
});
