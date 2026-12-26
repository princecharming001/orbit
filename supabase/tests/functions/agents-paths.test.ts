import { carriesNote, promisesNote } from '@orbit/core/drafts/introAsk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mutuals from '../../functions/_shared/__fixtures__/unipile-mutuals.json';
import villageCompany from '../../functions/_shared/__fixtures__/village-company-paths.json';
import villagePerson from '../../functions/_shared/__fixtures__/village-person-paths.json';
import villageToken from '../../functions/_shared/__fixtures__/village-token.json';
import {
  type AnthropicRequest,
  addPerson,
  addThread,
  addTie,
  anthropic,
  api,
  DAY,
  fakeNet,
  iso,
  jsonRes,
  type NetCall,
  signedInUser,
  systemText,
  UNIPILE,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Found = {
  paths: {
    id: string;
    nodes: string[];
    p: number;
    firstHopId: string;
    reasonText: string;
    names: Record<string, string>;
  }[];
  fallback?: string;
  direct?: { personId: string; score: number };
  sources: string[];
  unconfigured: string[];
};

function villageAndUnipile() {
  return fakeNet((c: NetCall) => {
    if (c.url === 'https://api.village.do/v2/auth/tokens') return jsonRes(200, villageToken);
    if (c.url === 'https://api.village.do/v2/people/paths') return jsonRes(200, villagePerson);
    if (c.url === 'https://api.village.do/v2/companies/paths') return jsonRes(200, villageCompany);
    if (c.url.startsWith(`${UNIPILE}/api/v1/linkedin/search`)) return jsonRes(200, mutuals);
    if (c.url.startsWith(`${UNIPILE}/api/v1/users/ACoAADanaLee?`))
      return jsonRes(200, { provider_id: 'ACoAADanaLee', shared_connections_count: 2 });
    return undefined;
  });
}

describe('warm paths (§4)', () => {
  it('§4.8 test 1: a mutual who emails the target outranks a same-company-only pair', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const priya = await addPerson(t, userId, { name: 'Priya Ahmed', title: 'Product Manager', org: 'Figma' });
    const ana = await addPerson(t, userId, { name: 'Ana Silva', score: 60 });
    const ben = await addPerson(t, userId, { name: 'Ben Cole', score: 60 });
    await addTie(t, userId, ana, priya, 'email_exchange', 0.8, 0.95);
    await addTie(t, userId, ben, priya, 'same_current_company', 0.6, 0.6, { orgName: 'Figma' });
    const r = await call<Found>('/paths/find', token, { target: { personId: priya } });
    expect(r.status).toBe(200);
    expect(r.body.paths.length).toBe(2);
    expect(r.body.paths[0]!.firstHopId).toBe(ana);
    expect(r.body.paths[0]!.p).toBeGreaterThan(r.body.paths[1]!.p);
    expect(r.body.paths[0]!.reasonText).toContain('emails with Priya');
    expect(r.body.paths[0]!.names).toMatchObject({ user: 'You', [ana]: 'Ana Silva', [priya]: 'Priya Ahmed' });
    expect(r.body.paths[0]!.id).toMatch(/^path_[0-9a-f]{16}$/);
    // stable ids
    const again = await call<Found>('/paths/find', token, { target: { personId: priya } });
    expect(again.body.paths.map((p) => p.id)).toEqual(r.body.paths.map((p) => p.id));
    expect(r.body.sources).toEqual(['graph']);
    expect(r.body.unconfigured.sort()).toEqual(['unipile', 'village']);
  });

  it('§4.8 test 2: p_ask rises with the first hop’s score and falls after a recent ask', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const target = await addPerson(t, userId, { name: 'Tess Moore' });
    const a = await addPerson(t, userId, { name: 'Abe Long', score: 50 });
    await addTie(t, userId, a, target, 'email_exchange', 0.8, 0.95);
    const p0 = (await call<Found>('/paths/find', token, { target: { personId: target } })).body.paths[0]!.p;
    await t.db.sql`update orbit.tie_scores set score = 85 where person_id = ${a}::uuid`;
    const p1 = (await call<Found>('/paths/find', token, { target: { personId: target } })).body.paths[0]!.p;
    expect(p1).toBeGreaterThan(p0);
    await t.db.sql`
      insert into orbit.intro_requests (user_id, target_person_id, introducer_person_id, path, path_score, rank, asked_at)
      values (${userId}::uuid, ${target}::uuid, ${a}::uuid, '{}'::jsonb, 0.3, 1, now() - interval '5 days')`;
    const p2 = (await call<Found>('/paths/find', token, { target: { personId: target } })).body.paths[0]!.p;
    expect(p2).toBeLessThan(p1);
  });

  it('§4.8 test 4: mutuals and Village introducers become candidates and ties, cached for 30 days', async () => {
    const net = villageAndUnipile();
    const call = api(t, net);
    const { userId, token } = await signedInUser(t);
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${userId}::uuid, 'linkedin', 'acc1', 'active')`;
    const dana = await addPerson(t, userId, {
      name: 'Dana Lee',
      title: 'Partner',
      linkedinUrl: 'https://www.linkedin.com/in/dana-lee',
      memberId: 'ACoAADanaLee',
    });
    const mia = await addPerson(t, userId, {
      name: 'Mia Chen',
      score: 55,
      linkedinUrl: 'https://www.linkedin.com/in/mia-chen',
    });
    const omar = await addPerson(t, userId, {
      name: 'Omar Hale',
      score: 45,
      linkedinUrl: 'https://www.linkedin.com/in/omar-hale',
    });
    const sam = await addPerson(t, userId, {
      name: 'Sam Ortiz',
      score: 70,
      linkedinUrl: 'https://www.linkedin.com/in/sam-ortiz',
    });
    const r = await call<Found>('/paths/find', token, { target: { personId: dana } });
    expect(r.status).toBe(200);
    expect(r.body.sources).toEqual(['graph', 'linkedin_mutual', 'village']);
    const ties = await t.db.sql<{ a: string; b: string; kind: string; weight: number; confidence: number }>`
      select a_person_id as a, b_person_id as b, kind, weight, confidence from orbit.ties
       where user_id = ${userId}::uuid order by kind, weight`;
    const other = (x: { a: string; b: string }) => (x.a === dana ? x.b : x.a);
    const mutualTies = ties.filter((x) => x.kind === 'linkedin_mutual');
    expect(mutualTies.map(other).sort()).toEqual([mia, omar].sort());
    for (const m of mutualTies) {
      expect(m.weight).toBeCloseTo(0.3);
      expect(m.confidence).toBeCloseTo(0.95);
    }
    const village = ties.filter((x) => x.kind === 'village_path');
    expect(village.map(other).sort()).toEqual([mia, sam].sort());
    for (const v of village) expect(v.confidence).toBeCloseTo(0.7);
    expect(village.find((v) => other(v) === sam)!.weight).toBeCloseTo(0.82);
    expect(r.body.paths.map((p) => p.firstHopId)).toEqual(expect.arrayContaining([sam, mia]));
    // Village token + paths, the target's profile (LinkedIn's shared count) and the filtered search
    const firstCalls = net.calls.length;
    expect(firstCalls).toBe(4);
    // the second request inside 30 days asks nobody upstream
    const r2 = await call<Found>('/paths/find', token, { target: { personId: dana } });
    expect(net.calls.length).toBe(firstCalls);
    expect(r2.body.paths.map((p) => p.id)).toEqual(r.body.paths.map((p) => p.id));
    const ledger = await t.db.sql<{ units: string }>`
      select units::text from orbit.usage_ledger where user_id = ${userId}::uuid and provider = 'village'`;
    expect(ledger.map((l) => Number(l.units))).toEqual([5]);
  });

  it('§4.8 test 5: a fundraising path whose first hop scores 25 is excluded; the same path for advice is kept', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const target = await addPerson(t, userId, { name: 'Vera Stone', title: 'Partner' });
    const weak = await addPerson(t, userId, { name: 'Will Park', score: 25 });
    await addTie(t, userId, weak, target, 'email_exchange', 0.9, 0.95);
    const fund = await call<{ goal: { id: string } }>('/goals/upsert', token, {
      goal: { kind: 'fundraising', title: 'Seed' },
    });
    const advice = await call<{ goal: { id: string } }>('/goals/upsert', token, {
      goal: { kind: 'advice', title: 'Learn' },
    });
    const f = await call<Found>('/paths/find', token, {
      target: { personId: target },
      goalId: fund.body.goal.id,
    });
    expect(f.body.paths).toEqual([]);
    expect(f.body.fallback).toBe('cold');
    const a = await call<Found>('/paths/find', token, {
      target: { personId: target },
      goalId: advice.body.goal.id,
    });
    expect(a.body.paths.map((p) => p.firstHopId)).toEqual([weak]);
  });

  it('answers a direct tie, a LinkedIn URL target and a company target', async () => {
    const net = villageAndUnipile();
    const call = api(t, net);
    const { userId, token } = await signedInUser(t);
    const close = await addPerson(t, userId, { name: 'Cleo Park', score: 72 });
    const d = await call<Found>('/paths/find', token, { target: { personId: close } });
    expect(d.body.direct).toMatchObject({ personId: close, score: 72 });
    expect(d.body.paths).toEqual([]);
    // a LinkedIn URL Orbit has not seen becomes a person, then is routed
    const u = await call<Found>('/paths/find', token, {
      target: {
        linkedinUrl: 'https://www.linkedin.com/in/new-person?trk=x',
        name: 'New Person',
        company: 'Acme',
      },
    });
    expect(u.status).toBe(200);
    const [np] = await t.db.sql<{ display_name: string; org_raw: string }>`
      select display_name, org_raw from orbit.people where user_id = ${userId}::uuid and linkedin_slug = 'new-person'`;
    expect(np).toEqual({ display_name: 'New Person', org_raw: 'Acme' });
    // a company: Village's people at Stripe become targets reachable through Sam
    const sam = await addPerson(t, userId, {
      name: 'Sam Ortiz',
      score: 70,
      linkedinUrl: 'https://www.linkedin.com/in/sam-ortiz',
    });
    const c = await call<Found>('/paths/find', token, {
      target: { company: 'Stripe', domain: 'stripe.com' },
    });
    expect(c.status).toBe(200);
    expect(c.body.paths.length).toBeGreaterThan(0);
    expect(c.body.paths[0]!.firstHopId).toBe(sam);
    expect(Object.values(c.body.paths[0]!.names)).toContain('Ana Ruiz');
    expect((await call('/paths/find', token, { target: {} })).status).toBe(400);
  });
});

describe('intros/ask (§4.3, §7.3)', () => {
  /** A student, the person they ask (how well they know them) and the target (how well the two know each other). */
  const setUp = async (
    call: ReturnType<typeof api>,
    o: { score?: number; pKnow?: number } = {},
  ): Promise<{
    token: string;
    userId: string;
    intro: string;
    target: string;
    path: Found['paths'][number];
  }> => {
    const { userId, token } = await signedInUser(t);
    const target = await addPerson(t, userId, {
      name: 'Priya Ahmed',
      title: 'Product Manager',
      org: 'Figma',
    });
    const intro = await addPerson(t, userId, {
      name: 'Ana Silva',
      email: 'ana@example.com',
      score: o.score ?? 60,
    });
    await addTie(t, userId, intro, target, 'email_exchange', o.pKnow ?? 0.8, 0.95);
    const found = await call<Found>('/paths/find', token, { target: { personId: target } });
    return { token, userId, intro, target, path: found.body.paths[0]! };
  };
  type Row = {
    kind: string;
    status: string;
    person_id: string;
    via: { introRequestId: string };
    subject: string | null;
    body: string;
    generated_by: string;
  };
  const draftsOf = (ids: string[]) => t.db.sql<Row>`
    select kind, status, person_id, via, subject, body, generated_by from orbit.drafts
     where id = any(${ids}::uuid[]) order by kind`;

  it('someone the student knows, who knows the target: one draft, the ask with the note to forward inside it', async () => {
    const net = fakeNet();
    const call = api(t, net, { env: {} });
    const { token, intro, target, path } = await setUp(call);
    const r = await call<{ introRequestId: string; draftIds: string[] }>('/intros/ask', token, {
      introducerPersonId: intro,
      targetPersonId: target,
      pathScore: path.p,
      path,
    });
    expect(r.status).toBe(200);
    // one message: the note is in the ask, so there is no second draft to send or to forget
    expect(r.body.draftIds).toHaveLength(1);
    const [d] = await draftsOf(r.body.draftIds);
    expect(d).toMatchObject({
      kind: 'intro_request',
      status: 'draft',
      person_id: intro,
      generated_by: 'template',
    });
    expect(d!.via.introRequestId).toBe(r.body.introRequestId);
    expect(d!.body).toContain('Priya');
    // it says a note is there, and the note is there, said to Priya about Sam
    expect(promisesNote(d!.body)).toBe(true);
    expect(carriesNote(d!.body)).toBe(true);
    expect(d!.body).toMatch(
      /here's a short note you could forward:\n\n"Hi Priya, [^"\n]*Sam[^"\n]*"\n\nNo worries/,
    );
    expect(await t.db.sql`select 1 from orbit.drafts where kind = 'forwardable_blurb'`).toHaveLength(0);
    const [ir] = await t.db.sql<{ status: string; introducer_person_id: string; target_person_id: string }>`
      select status, introducer_person_id, target_person_id from orbit.intro_requests where id = ${r.body.introRequestId}::uuid`;
    expect(ir).toEqual({ status: 'asked', introducer_person_id: intro, target_person_id: target });
    expect(net.calls).toHaveLength(0);
  });

  it('the ask goes where the two of them already talk', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { token, intro, target, path } = await setUp(call);
    const [u] = await t.db.sql<{ user_id: string }>`
      update orbit.people set linkedin_member_id = 'ACoAAintro', linkedin_connected_on = now()
       where id = ${intro}::uuid returning user_id`;
    await addThread(
      t,
      u!.user_id,
      intro,
      [
        { direction: 'out', at: iso(3 * DAY), body: 'good to see you friday' },
        { direction: 'in', at: iso(2 * DAY), body: 'you too!' },
      ],
      { provider: 'linkedin' },
    );
    const r = await call<{ draftIds: string[] }>('/intros/ask', token, {
      introducerPersonId: intro,
      targetPersonId: target,
      pathScore: path.p,
      path,
    });
    expect(r.status).toBe(200);
    const rows = await t.db.sql<{ channel: string }>`
      select channel from orbit.drafts where id = any(${r.body.draftIds}::uuid[])`;
    expect(rows.map((x) => x.channel)).toEqual(r.body.draftIds.map(() => 'linkedin'));
  });

  it('a thin tie is asked first: the ask offers a note and never says one is there; the note waits beside it', async () => {
    const call = api(t, fakeNet(), { env: {} });
    // the student barely knows Ana
    const { token, intro, target, path } = await setUp(call, { score: 12 });
    const r = await call<{ draftIds: string[] }>('/intros/ask', token, {
      introducerPersonId: intro,
      targetPersonId: target,
      pathScore: path.p,
      path,
    });
    expect(r.status).toBe(200);
    const drafts = await draftsOf(r.body.draftIds);
    expect(drafts.map((d) => d.kind)).toEqual(['forwardable_blurb', 'intro_request']);
    const ask = drafts[1]!;
    expect(ask.body).toMatch(/Do you know them well enough to introduce us\?/);
    expect(ask.body).toMatch(/I can send a short note you could forward/);
    expect(promisesNote(ask.body)).toBe(false);
    expect(carriesNote(ask.body)).toBe(false);
    expect(drafts[0]!.body).toContain('Sam');
  });

  it('plan 35 C1: with Claude, one model call writes the request and the note, kept as one message', async () => {
    const claude = anthropic(() => ({
      request: {
        subject: 'an intro to Priya',
        // the model points to a note and writes none: the note is put under that line
        body: "Hi Ana,\n\nI'm hoping to meet Priya Ahmed at Figma to hear about her work as a product manager. It looks like you two know each other, so a word from you would mean a lot.\n\nWould you be open to introducing us? If so, there's a short note below you could forward.\n\nNo worries at all if it's not a good time.\n\nSam",
        ask: { kind: 'intro', text: 'an intro' },
        hooks: [],
      },
      blurb: {
        subject: null,
        body: 'Hi Priya,\n\nSam is a student who wants to learn about your work at Figma and would value 15 minutes with you.\n\nSam has a few clear questions and will keep the call short. If now is not a good time, no worries at all.',
        ask: { kind: 'none', text: '' },
        hooks: [],
      },
    }));
    const call = api(t, fakeNet(claude.answer), { env: { anthropicKey: 'sk-ant-placeholder' } });
    const { token, intro, target, path } = await setUp(call);
    const r = await call<{ draftIds: string[] }>('/intros/ask', token, {
      introducerPersonId: intro,
      targetPersonId: target,
      pathScore: path.p,
      path,
    });
    expect(r.status).toBe(200);
    expect(claude.requests).toHaveLength(1);
    const system = systemText(claude.requests[0]!);
    expect(system).toContain('<request_rules>');
    expect(system).toContain('<blurb_rules>');
    // the model is told the note is added under its message, so it never writes or invents one
    expect(system).toContain('Do not write that note: it is added under your message as written.');
    const drafts = await draftsOf(r.body.draftIds);
    expect(drafts.map((d) => d.kind)).toEqual(['intro_request']);
    expect(drafts[0]!.generated_by).toBe('llm');
    expect(drafts[0]!.body).toMatch(
      /If so, here's a short note you could forward:\n\n"Hi Priya, Sam is a student[^"\n]*"\n\nNo worries at all if it's not a good time\.\n\nSam$/,
    );
  });

  it('whatever the model says, an ask that carries no note never says one is attached', async () => {
    const claude = anthropic(() => ({
      request: {
        subject: 'an intro to Priya',
        body: "Hi Ana,\n\nI'm hoping to meet Priya Ahmed at Figma to hear about her work as a product manager. It looks like you two are connected, so I wanted to ask you before writing to her cold. Do you know her well enough to introduce us? There's a short note below you could forward.\n\nNo worries at all if it's not a good time or you'd rather not.\n\nSam",
        ask: { kind: 'intro', text: 'an intro' },
        hooks: [],
      },
      blurb: {
        subject: null,
        body: 'Hi Priya,\n\nSam is a student who wants to learn about your work at Figma and would value 15 minutes with you.\n\nSam has a few clear questions and will keep the call short. If now is not a good time, no worries at all.',
        ask: { kind: 'none', text: '' },
        hooks: [],
      },
    }));
    const call = api(t, fakeNet(claude.answer), { env: { anthropicKey: 'sk-ant-placeholder' } });
    const { token, intro, target, path } = await setUp(call, { score: 12 });
    const r = await call<{ draftIds: string[] }>('/intros/ask', token, {
      introducerPersonId: intro,
      targetPersonId: target,
      pathScore: path.p,
      path,
    });
    expect(r.status).toBe(200);
    const system = systemText(claude.requests[0]!);
    expect(system).toContain('Never say that a note, blurb or anything else is attached, included or below');
    const ask = (await draftsOf(r.body.draftIds)).find((d) => d.kind === 'intro_request')!;
    expect(ask.body).toContain('Do you know her well enough to introduce us?');
    expect(ask.generated_by).toBe('llm');
    expect(ask.body).not.toMatch(/note below/i);
    expect(promisesNote(ask.body)).toBe(false);
  });
});
