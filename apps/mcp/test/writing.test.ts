import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { forgetConnectSwitches } from '../../../supabase/functions/_shared/connect/switches.ts';
import {
  addPerson,
  addThread,
  DAY,
  fakeNet,
  iso,
  signedInUser,
} from '../../../supabase/tests/helpers/agents.ts';
import { freshDb, type TestDb } from '../../../supabase/tests/helpers/pglite.ts';
import { assistant, connect, type Running, start } from './helpers.ts';

let t: TestDb;
let r: Running;
let me: string;
let a: Awaited<ReturnType<typeof assistant>>;

beforeAll(async () => {
  t = await freshDb();
  r = await start(t, fakeNet());
});
afterAll(async () => {
  await r.stop();
  await t.pg.close();
});
beforeEach(async () => {
  const u = await signedInUser(t);
  me = u.userId;
  a = await assistant(r, (await connect(r, u.userId)).access_token);
});

const drafts = (user = me) =>
  t.db.sql<{
    id: string;
    body: string;
    subject: string | null;
    kind: string;
    status: string;
    generated_by: string;
  }>`
    select id, body, subject, kind, status, generated_by from orbit.drafts where user_id = ${user}::uuid order by created_at`;

const GOOD =
  "Hi Priya,\n\nI'm a junior at Stanford, and I read your post on the new payouts page at Stripe. I'm trying to work out how product managers pick what to build first. How did you choose what to leave out of the first version? If you have 15 minutes for a call in the next few weeks, I'd love to hear it. No worries if not.\n\nThanks,\nMaya";

async function priya() {
  const id = await addPerson(t, me, {
    name: 'Priya Shah',
    title: 'Product Manager',
    org: 'Stripe',
    email: 'priya@stripe.com',
    score: 30,
  });
  return id;
}

describe('writing a message', () => {
  it('gives the rules, the person and the student, then checks and saves the words', async () => {
    const id = await priya();
    const research = await a.call('save_research', {
      person: 'Priya Shah',
      findings: [
        { text: 'Wrote a post on the new payouts page at Stripe', url: 'https://example.com/payouts' },
      ],
    });
    expect(research.isError).toBe(false);
    const ctx = await a.call('get_writing_context', { messages: [{ person: id }] });
    expect(ctx.isError).toBe(false);
    expect(ctx.text).toContain('payouts page');
    expect(ctx.text).toContain('[W1]');
    expect(ctx.text).toContain('<voice>');
    expect(ctx.text.length).toBeLessThan(20_000);

    const bad = await a.call('save_drafts', {
      drafts: [
        {
          person: id,
          subject: 'Your work',
          body: 'I hope this finds you well! Your amazing work inspires me.',
        },
      ],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('NOT saved');
    expect(await drafts()).toHaveLength(0);

    const good = await a.call('save_drafts', {
      drafts: [{ person: id, subject: 'Your payouts post', body: GOOD, sources: ['[W1]'] }],
    });
    expect(good.text).toMatch(/Saved 1 of 1/);
    const [d] = await drafts();
    expect(d).toMatchObject({ kind: 'first_touch', status: 'draft', generated_by: 'llm' });
    expect(good.card).toMatchObject({ drafts: [{ draftId: d!.id, name: 'Priya Shah', channel: 'gmail' }] });
    expect(r.refused).toEqual([]);
  });

  it('saves the same message once when asked twice, and replaces a draft', async () => {
    const id = await priya();
    const one = { drafts: [{ person: id, subject: 'Your payouts post', body: GOOD, students_words: true }] };
    await a.call('save_drafts', one);
    await a.call('save_drafts', one);
    let rows = await drafts();
    expect(rows).toHaveLength(1);
    await a.call('save_drafts', {
      drafts: [{ ...one.drafts[0], body: 'yo priya, coffee?', replaces: rows[0]!.id }],
    });
    rows = await drafts();
    expect(rows.map((x) => x.status).sort()).toEqual(['discarded', 'draft']);
    expect(rows.find((x) => x.status === 'draft')!.body).toBe('yo priya, coffee?');
  });

  it('answers their latest message on the channel it came by', async () => {
    const id = await priya();
    await addThread(t, me, id, [
      { direction: 'out', at: iso(5 * DAY), body: 'Hi Priya, could we talk?' },
      { direction: 'in', at: iso(DAY), body: 'Happy to help. What are you working on?' },
    ]);
    const ctx = await a.call('get_writing_context', { messages: [{ person: id, kind: 'reply' }] });
    expect(ctx.isError).toBe(false);
    expect(ctx.text).toContain('What are you working on?');
    const s = await a.call('save_drafts', {
      drafts: [
        {
          person: id,
          kind: 'reply',
          body: "Hi Priya,\n\nThanks for writing back. I'm working on a small app for my class that splits bills.\n\nMaya",
          students_words: true,
        },
      ],
    });
    expect(s.isError).toBe(false);
    expect((await drafts())[0]).toMatchObject({ kind: 'reply' });
  });

  it('will not write to someone who asked not to be contacted, and says so beside the ones it can', async () => {
    const id = await priya();
    const no = await addPerson(t, me, { name: 'Dan Quiet', email: 'dan@x.com' });
    await a.call('update_person', { person: no, do_not_contact: true });
    const out = await a.call('get_writing_context', {
      messages: [{ person: id }, { person: no }],
      say: 'hello',
    });
    expect(out.text).toContain('Cannot be written to');
    const s = await a.call('save_drafts', {
      drafts: [
        { person: id, subject: 'Your payouts post', body: GOOD, students_words: true },
        { person: no, subject: 'Hello there', body: GOOD, students_words: true },
      ],
    });
    expect(s.text).toContain('Saved 1 of 2');
    expect(await drafts()).toHaveLength(1);
  });

  it('asks for an introduction with a note to forward, and keeps the route', async () => {
    const id = await priya();
    const target = await addPerson(t, me, { name: 'Lee Target', title: 'Partner', org: 'Sequoia' });
    const without = await a.call('save_drafts', {
      drafts: [
        { person: id, kind: 'intro_request', introduce_to: target, subject: 'Intro to Lee', body: GOOD },
      ],
    });
    expect(without.text).toContain('forward_note is missing');
    const s = await a.call('save_drafts', {
      drafts: [
        {
          person: id,
          kind: 'intro_request',
          introduce_to: 'Lee Target',
          subject: 'Intro to Lee',
          body: 'Hi Priya,\n\nWould you be open to introducing me to Lee Target? A note you can forward is below.\n\nMaya',
          forward_note: 'Hi Lee,\n\nMaya is a junior at Stanford who wants to ask you about early investing.',
          students_words: true,
        },
      ],
    });
    expect(s.isError).toBe(false);
    const [row] = await t.db.sql<{ target_person_id: string; introducer_person_id: string }>`
      select target_person_id, introducer_person_id from orbit.intro_requests where user_id = ${me}::uuid`;
    expect(row).toEqual({ target_person_id: target, introducer_person_id: id });
  });

  it('keeps one request when the same introduction is asked for again', async () => {
    const id = await priya();
    const target = await addPerson(t, me, { name: 'Lee Target', title: 'Partner', org: 'Sequoia' });
    const ask = (body: string) =>
      a.call('save_drafts', {
        drafts: [
          {
            person: id,
            kind: 'intro_request',
            introduce_to: target,
            subject: 'Intro to Lee',
            body,
            forward_note: 'Hi Lee,\n\nMaya is a junior at Stanford who wants to ask about early investing.',
            students_words: true,
          },
        ],
      });
    await ask('Hi Priya, would you introduce me to Lee Target? A note you can forward is below.');
    const first = (await drafts()).filter((d) => d.status === 'draft').length;
    expect((await ask('Hi Priya, could you introduce me to Lee? The note is below.')).isError).toBe(false);
    expect((await drafts()).filter((d) => d.status === 'draft')).toHaveLength(first);
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.intro_requests where user_id = ${me}::uuid`;
    expect(n!.n).toBe(1);
  });

  it('will not ask for an introduction to someone who asked not to be contacted', async () => {
    const id = await priya();
    const target = await addPerson(t, me, { name: 'Lee Target', org: 'Sequoia', doNotContact: true });
    const out = await a.call('get_writing_context', {
      messages: [{ person: id, kind: 'intro_request', introduce_to: target }],
    });
    expect(out.text).toContain('asked not to be contacted');
    expect(out.isError).toBe(true);
  });

  const selling = async (people: string[]) => {
    await t.db.sql`
      insert into orbit.goals (user_id, kind, title, status) values (${me}::uuid, 'sales', 'Sell my app', 'active')`;
    await t.db.sql`
      update orbit.users set settings = settings || ${{ postal_address: '1 Main St, Palo Alto CA' }}::jsonb
       where id = ${me}::uuid`;
    for (const p of people)
      await t.db.sql`
        insert into orbit.chats (user_id, person_id, goal_id, stage, stage_entered_at)
        select ${me}::uuid, ${p}::uuid, id, 'identified', now() from orbit.goals where user_id = ${me}::uuid`;
  };

  it("keeps the lines a sales message must carry under the student's own words, saved once", async () => {
    const id = await priya();
    await selling([id]);
    const one = {
      drafts: [
        { person: id, subject: 'Our app', body: 'Hi Priya, want to try our app?', students_words: true },
      ],
    };
    await a.call('save_drafts', one);
    await a.call('save_drafts', one);
    const rows = await drafts();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toMatch(/^Hi Priya, want to try our app\?\n\n[\s\S]*1 Main St, Palo Alto CA/);
  });

  it('keeps the rules of a group for one message of it saved again', async () => {
    const id = await priya();
    const bo = await addPerson(t, me, { name: 'Bo Chen', email: 'bo@x.com' });
    await selling([id, bo]);
    const d = (person: string, body: string) => ({
      person,
      subject: 'Demo day',
      body,
      students_words: true,
    });
    await a.call('save_drafts', {
      say: 'come to our demo day',
      drafts: [d(id, 'Hi Priya, come to our demo day?'), d(bo, 'Hi Bo, come to our demo day?')],
    });
    const mine = (await drafts()).find((x) => x.body.includes('Priya'))!;
    expect(mine.body).toBe('Hi Priya, come to our demo day?');
    await a.call('save_drafts', {
      drafts: [{ ...d(id, 'Hi Priya, will you come on Friday?'), replaces: mine.id }],
    });
    expect((await drafts()).find((x) => x.body.includes('Friday'))!.body).toBe(
      'Hi Priya, will you come on Friday?',
    );
  });

  it('takes hidden characters out of what is saved', async () => {
    const id = await priya();
    await a.call('save_drafts', {
      drafts: [
        { person: id, subject: 'Hi\u200b there', body: 'hey\u202e priya\u{e0041}', students_words: true },
      ],
    });
    expect((await drafts())[0]).toMatchObject({ body: 'hey priya', subject: 'Hi there' });
  });

  it('writes to someone they know from what the two of them said, and answers what waits first', async () => {
    const id = await priya();
    await addThread(t, me, id, [
      { direction: 'out', at: iso(9 * DAY), body: 'hey priya, how was the launch?' },
      { direction: 'in', at: iso(2 * DAY), body: 'Went well! Which team are you applying to at Stripe?' },
    ]);
    const ctx = await a.call('get_writing_context', { messages: [{ person: id, kind: 'check_in' }] });
    expect(ctx.text).toContain('how was the launch?');
    expect(ctx.text).toContain('Which team are you applying to at Stripe?');
    expect(ctx.text).toContain("Answers Priya's question");
    expect(ctx.text).toContain('have dealt with each other before');
    expect(ctx.text).not.toContain('Nothing specific is known');
    // a check-in to someone waiting on an answer is that answer, as the app writes it
    const body = 'hey priya, glad it went well. applying to the payments team this week';
    const s = await a.call('save_drafts', { drafts: [{ person: id, kind: 'check_in', body }] });
    expect(s.text).toContain('Saved 1 of 1');
    const again = await a.call('save_drafts', { drafts: [{ person: id, kind: 'check_in', body }] });
    expect(again.isError).toBe(false);
    const rows = await t.db.sql<{ kind: string; asked_kind: string | null; plan: { do: string } }>`
      select kind, asked_kind, plan from orbit.drafts where user_id = ${me}::uuid`;
    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'reply',
        asked_kind: 'nurture',
        plan: expect.objectContaining({ do: 'answer_first' }),
      }),
    ]);
    expect(r.refused).toEqual([]);
  });

  it('saves a message that does not fit the two of them, and says once what to change', async () => {
    const id = await priya();
    await addThread(t, me, id, [
      { direction: 'out', at: iso(9 * DAY), body: 'hey priya, how was the launch?' },
      { direction: 'in', at: iso(8 * DAY), body: 'Went well, thank you!' },
    ]);
    const stranger =
      "Hey Priya, my name is Sam and I'm a junior at Stanford. How did you pick what to build first at Stripe?";
    const s = await a.call('save_drafts', { drafts: [{ person: id, kind: 'check_in', body: stranger }] });
    expect(s.text).toContain('Saved 1 of 1');
    expect(s.text).toContain('already knows them');
    const [d] = await drafts();
    const next = await a.call('save_drafts', {
      drafts: [{ person: id, kind: 'check_in', body: `${stranger} Thanks`, replaces: d!.id }],
    });
    expect(next.text).toContain('Saved 1 of 1');
    expect(next.text).not.toContain('already knows them');
  });

  it('has the student asked, never saves a blank to fill in', async () => {
    const id = await priya();
    const s = await a.call('save_drafts', {
      drafts: [{ person: id, body: 'Hey Priya, [ASK USER: which team]', students_words: true }],
    });
    expect(s.isError).toBe(true);
    expect(s.text).toContain('ask the student');
    expect(await drafts()).toHaveLength(0);
  });

  it('says the rules a group shares once, with what differs beside the name', async () => {
    const known = await priya();
    await addThread(t, me, known, [
      { direction: 'out', at: iso(9 * DAY), body: 'hey priya, how was the launch?' },
      { direction: 'in', at: iso(8 * DAY), body: 'Went well, thank you!' },
    ]);
    const others: string[] = [];
    for (const name of ['Ada Byron', 'Lin Chen', 'Omar Diaz'])
      others.push(
        await addPerson(t, me, { name, title: 'Engineer', org: 'Stripe', email: `${name[0]}@s.com` }),
      );
    const ctx = await a.call('get_writing_context', {
      messages: [known, ...others].map((person) => ({ person })),
      say: 'I am looking for a summer internship and want to ask how they got in',
    });
    expect(ctx.text.split('You write one message that a college student').length - 1).toBe(1);
    expect(ctx.text).toContain('Also, for Priya Shah:');
    expect(ctx.text).toContain('Also, for Ada Byron, Lin Chen, Omar Diaz:');
    expect(ctx.text.length).toBeLessThan(25_000);
  });

  it('keeps what was said out while reading messages from here is switched off', async () => {
    const id = await priya();
    await addThread(t, me, id, [
      { direction: 'out', at: iso(9 * DAY), body: 'hey priya, how was the launch?' },
      { direction: 'in', at: iso(8 * DAY), body: 'Went well, thank you!' },
    ]);
    await t.db.sql`insert into orbit_private.connect_switches (name, enabled) values ('reading_email', false)
                     on conflict (name) do update set enabled = false`;
    forgetConnectSwitches(t.db);
    try {
      const ctx = await a.call('get_writing_context', { messages: [{ person: id, kind: 'check_in' }] });
      expect(ctx.isError).toBe(false);
      expect(ctx.text).not.toContain('Went well');
      expect(ctx.text).not.toContain('how was the launch');
    } finally {
      await t.db.sql`delete from orbit_private.connect_switches where name = 'reading_email'`;
      forgetConnectSwitches(t.db);
    }
  });

  it("never touches another student's people or drafts", async () => {
    const id = await priya();
    await a.call('save_drafts', {
      drafts: [{ person: id, subject: 'Your post', body: GOOD, students_words: true }],
    });
    const [mine] = await drafts();
    const other = await signedInUser(t);
    const b = await assistant(r, (await connect(r, other.userId)).access_token);
    for (const [name, args] of [
      ['get_writing_context', { messages: [{ person: id }] }],
      ['save_drafts', { drafts: [{ person: id, body: 'x', students_words: true }] }],
      ['save_research', { person: id, findings: [{ text: 'a fact', url: 'https://x.com' }] }],
      ['update_person', { person: id, add_note: 'x' }],
    ] as const)
      expect((await b.call(name, args as Record<string, unknown>)).isError).toBe(true);
    const own = await addPerson(t, other.userId, { name: 'Own Person', email: 'o@x.com' });
    const steal = await b.call('save_drafts', {
      drafts: [{ person: own, body: 'x', students_words: true, replaces: mine!.id }],
    });
    expect(steal.isError).toBe(true);
    expect((await drafts())[0]!.status).toBe('draft');
  });
});

describe('keeping things', () => {
  it('adds people once, with a card to contact, and fills in what was missing', async () => {
    const first = await a.call('save_people', {
      people: [{ name: 'Ana Ruiz', company: 'Figma', title: 'PM' }],
    });
    expect(first.text).toContain('Ana Ruiz: added');
    const again = await a.call('save_people', {
      people: [
        { name: 'Ana Ruiz', company: 'Figma', email: 'ana@figma.com', linkedin_url: 'javascript:alert(1)' },
      ],
    });
    expect(again.text).toContain('already in Orbit');
    expect(again.text).toContain('LinkedIn link is not a profile');
    const rows = await t.db.sql<{ primary_email: string | null; stage: string }>`
      select p.primary_email, c.stage from orbit.people p join orbit.chats c on c.person_id = p.id
       where p.user_id = ${me}::uuid and p.display_name = 'Ana Ruiz'`;
    expect(rows).toEqual([{ primary_email: 'ana@figma.com', stage: 'identified' }]);
  });

  it('adds nobody twice from a name alone, and says who it could be', async () => {
    const id = await priya();
    const out = await a.call('save_people', { people: [{ name: 'Priya Shah' }] });
    expect(out.text).toContain(id);
    expect(out.text).toContain('Not added again');
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.people where user_id = ${me}::uuid and deleted_at is null and display_name = 'Priya Shah'`;
    expect(n!.n).toBe(1);
  });

  it('keeps the company when only a new role was found', async () => {
    const id = await priya();
    const find = (x: Record<string, unknown>) =>
      a.call('save_research', {
        person: id,
        findings: [{ text: `A fact ${JSON.stringify(x)}`, url: 'https://a.com/1' }],
        ...x,
      });
    const now = async () =>
      (
        await t.db.sql<{ now: { role: string; org: string } }>`
          select content->'now' as now from orbit.dossiers where person_id = ${id}::uuid`
      )[0]!.now;
    await find({ role: 'Product Manager', company: 'Stripe' });
    await find({ role: 'Group PM' });
    expect(await now()).toMatchObject({ role: 'Group PM', org: 'Stripe' });
    await find({ company: 'Figma' });
    expect(await now()).toMatchObject({ role: '', org: 'Figma' });
  });

  it('keeps research with its links, joins a second save, and refuses a finding with no link', async () => {
    const id = await priya();
    const bad = await a.call('save_research', {
      person: id,
      findings: [{ text: 'a fact', url: 'file:///etc/passwd' }],
    });
    expect(bad.isError).toBe(true);
    await a.call('save_research', {
      person: id,
      role: 'Product Manager',
      company: 'Stripe',
      findings: [{ text: 'Spoke at Config', url: 'https://a.com/1', date: '2026-06' }],
    });
    await a.call('save_research', {
      person: id,
      findings: [
        { text: 'Spoke at Config', url: 'https://a.com/1' },
        { text: 'Went to Stanford too', url: 'https://b.com', about: 'in_common' },
      ],
    });
    const [d] = await t.db.sql<{
      content: { recently: unknown[]; in_common: unknown[] };
      sources: unknown[];
    }>`
      select content, sources from orbit.dossiers where user_id = ${me}::uuid and person_id = ${id}::uuid`;
    expect(d!.content.recently).toHaveLength(1);
    expect(d!.content.in_common).toHaveLength(1);
    expect(d!.sources).toHaveLength(2);
    const p = await a.call('get_person', { person: id });
    expect(p.text).toContain('Product Manager at Stripe');
    expect(p.text).toContain('Went to Stanford too');
  });

  it('keeps both of two notes added at the same moment', async () => {
    const id = await priya();
    await Promise.all(
      ['One', 'Two', 'One'].map((add_note) => a.call('update_person', { person: id, add_note })),
    );
    const [p] = await t.db.sql<{ notes: string }>`select notes from orbit.people where id = ${id}::uuid`;
    expect(p!.notes.split('\n').sort()).toEqual(['One', 'Two']);
  });

  it('updates a person: notes, stage, closeness, call notes', async () => {
    const id = await priya();
    await a.call('update_person', { person: id, add_note: 'Met at the career fair' });
    const out = await a.call('update_person', {
      person: 'Priya Shah',
      add_note: 'Likes climbing',
      stage: 'talked',
      closeness: 4,
      tags: ['mentor'],
      meeting_notes: { text: 'We spoke about payouts', date: '2026-12-20' },
    });
    expect(out.isError).toBe(false);
    const [p] = await t.db.sql<{
      notes: string;
      tags: string[];
      stage: string;
      closeness: number;
      n: number;
      ev: number;
    }>`
      select p.notes, p.tags, c.stage, l.closeness,
             (select count(*)::int from orbit.notes where user_id = p.user_id) as n,
             (select count(*)::int from orbit.stage_events where user_id = p.user_id) as ev
        from orbit.people p join orbit.chats c on c.person_id = p.id join orbit.tie_labels l on l.person_id = p.id
       where p.id = ${id}::uuid`;
    expect(p).toEqual({
      notes: 'Met at the career fair\nLikes climbing',
      tags: ['mentor'],
      stage: 'completed',
      closeness: 4,
      n: 1,
      // the card made for them, then the move
      ev: 2,
    });
  });

  it('sets, moves and finishes a reminder', async () => {
    const id = await priya();
    const made = await a.call('set_reminder', {
      text: 'Send Priya my resume',
      due: '2027-01-15',
      person: id,
    });
    await a.call('set_reminder', { text: 'Send Priya my resume', due: '2027-01-15', person: id });
    const rows = () => t.db.sql<{ id: string; status: string; due_at: Date }>`
      select id, status, due_at from orbit.action_items where user_id = ${me}::uuid and deleted_at is null`;
    let [one, ...more] = await rows();
    expect(more).toEqual([]);
    expect(made.text).toContain(one!.id);
    await a.call('set_reminder', { reminder_id: one!.id, due: '2027-01-20 14:30', done: true });
    [one, ...more] = await rows();
    expect(one!.status).toBe('done');
    expect((await a.call('set_reminder', { text: 'x', due: 'next week' })).isError).toBe(true);
  });

  it('keeps two reminders with the same words on two days', async () => {
    for (const due of ['2027-01-15', '2027-02-15']) await a.call('set_reminder', { text: 'Check in', due });
    const rows = await t.db.sql`
      select id from orbit.action_items where user_id = ${me}::uuid and deleted_at is null`;
    expect(rows).toHaveLength(2);
  });

  it('adds and changes goals and target companies without losing what was there', async () => {
    await a.call('update_goals', {
      goal: { title: 'PM internship', roles: ['Product manager'], companies: ['Stripe'], due: '2027-05-01' },
      target_companies: [{ company: 'Stripe', status: 'applied', role: 'APM' }, { company: 'Figma' }],
    });
    const g = await a.call('get_goals');
    const goalId = /goal id (\S+)/.exec(g.text)![1];
    await a.call('update_goals', {
      goal: { goal_id: goalId, companies: ['Stripe', 'Figma'] },
      target_companies: [
        { company: 'Stripe Inc', status: 'interviewing' },
        { company: 'Figma', remove: true },
      ],
    });
    const after = await a.call('get_goals');
    expect(after.text).toContain('Companies: Stripe, Figma');
    expect(after.text).toContain('Roles: Product manager');
    expect(after.text).toContain('2027-05-01');
    expect(after.text).toContain('Stripe (interviewing, APM)');
    expect(after.text).not.toContain('Figma (');
  });

  it('needs permission to write', async () => {
    const u = await signedInUser(t);
    const only = await assistant(r, (await connect(r, u.userId, { scope: 'read' })).access_token);
    expect((await only.call('save_people', { people: [{ name: 'X Y' }] })).text).toContain(
      'without permission',
    );
  });
});
