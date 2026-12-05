/**
 * Cold pitches on the server (ingest/coldPitch.ts). People who wrote to sell the student something are marked on
 * orbit.people.cold_pitch, even when the student answered with a quick no or the chat became a pipeline card; their
 * reply raises no Needs you card and is not listed as a reply; cadence writes them no bump; what waited for them is put
 * away quietly; and the student's own word, pushed from the app, is final. Never calls Unipile: messages are rows.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dueItems } from '../../functions/_shared/cadence/cadence.ts';
import { markColdPitches } from '../../functions/_shared/ingest/coldPitch.ts';
import { listReplies, maybeAutoReply } from '../../functions/_shared/replies/replies.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const NOW = new Date('2026-11-24T15:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);
let n = 0;

/** One LinkedIn conversation with someone: [direction, text, days ago], oldest first. Returns the message ids. */
async function convo(
  userId: string,
  personId: string,
  turns: ['in' | 'out', string, number][],
  o: { contentType?: string; replyClass?: string } = {},
): Promise<string[]> {
  n++;
  const last = turns[turns.length - 1]!;
  const [th] = await t.db.sql<{ id: string }>`
    insert into orbit.threads (user_id, provider, external_id, participant_person_ids, participant_count,
                               first_at, last_at, message_count, last_direction, content_type, is_networking)
    values (${userId}::uuid, 'linkedin', ${`li-th-${n}`}, ${[personId]}::uuid[], 1, ${ago(turns[0]![2])}::timestamptz,
            ${ago(last[2])}::timestamptz, ${turns.length}, ${last[0]}, ${o.contentType ?? null}, true)
    returning id`;
  const ids: string[] = [];
  for (const [i, [dir, text, days]] of turns.entries()) {
    const [m] = await t.db.sql<{ id: string }>`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, to_person_ids,
                                  sent_at, body_text, snippet, reply_class)
      values (${userId}::uuid, ${th!.id}::uuid, 'linkedin', ${`li-m-${n}-${i}`}, ${dir},
              ${dir === 'in' ? personId : null}::uuid, ${dir === 'out' ? [personId] : []}::uuid[],
              ${ago(days)}::timestamptz, ${text}, ${text.slice(0, 200)},
              ${dir === 'in' && i === turns.length - 1 ? (o.replyClass ?? null) : null})
      returning id`;
    ids.push(m!.id);
  }
  return ids;
}

const marks = async (userId: string) =>
  Object.fromEntries(
    (
      await t.db.sql<{ display_name: string; cold_pitch: { verdict: string; by: string } | null }>`
        select display_name, cold_pitch from orbit.people where user_id = ${userId}::uuid and not is_self`
    ).map((r) => [r.display_name, r.cold_pitch ? `${r.cold_pitch.verdict}:${r.cold_pitch.by}` : null]),
  );

const PITCH =
  'Hi Ana, thanks for connecting! I help B2B founders book 15-20 qualified meetings a month with done-for-you outbound. Open to a quick call this week?';

describe('who is flagged', () => {
  it('a pitcher the student brushed off, or whose chat became a pipeline card; never anyone the student knows', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Ana' });
    // the case the marketer sweep missed: answered with a quick no, then bumped
    const brushed = await addPerson(t, userId, {
      name: 'Brushed Pitch',
      title: 'Business Development Representative',
    });
    await convo(userId, brushed, [
      ['in', PITCH, 10],
      ['out', 'Thanks, not interested.', 9],
      ['in', 'Totally understand! Just circling back in case timing is better. Worth a quick chat?', 3],
    ]);
    // a pipeline card Orbit opened from the thread
    const carded = await addPerson(t, userId, { name: 'Carded Pitch' });
    await convo(userId, carded, [['in', PITCH, 8]]);
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
      values (${userId}::uuid, ${carded}::uuid, 'identified', now(), ${{ source: 'detected' }}::jsonb)`;
    // a sponsored message
    const ad = await addPerson(t, userId, { name: 'Sponsored Ad' });
    await convo(userId, ad, [['in', 'Advance your career with our online MBA.', 5]], {
      contentType: 'sponsored',
    });
    // the student wrote first: a recruiter at a target company
    const recruiter = await addPerson(t, userId, { name: 'Target Recruiter', title: 'Technical Recruiter' });
    await convo(userId, recruiter, [
      ['out', 'Hi Priya, I am applying to the Stripe APM role. Could I ask two questions?', 6],
      ['in', 'Happy to! Our team helps companies with payments. Grab 15 minutes on my calendar.', 5],
    ]);
    // a real exchange
    const talked = await addPerson(t, userId, { name: 'Real Exchange' });
    await convo(userId, talked, [
      ['in', PITCH, 20],
      [
        'out',
        'I am a student, so not a buyer, but I would love to hear how you got into sales. Could I ask you a couple of questions about it?',
        19,
      ],
      ['in', 'Of course, happy to help.', 18],
    ]);
    // met them
    const met = await addPerson(t, userId, { name: 'Met Seller' });
    await convo(userId, met, [['in', PITCH, 30]]);
    await t.db.sql`
      insert into orbit.calendar_events (user_id, external_id, title, start_at, end_at, attendee_person_ids)
      values (${userId}::uuid, 'ev-met', 'Coffee', ${ago(25)}::timestamptz, ${ago(25)}::timestamptz,
              ${[met]}::uuid[])`;
    // asking for a call is not selling
    const ask = await addPerson(t, userId, { name: 'Real Ask' });
    await convo(userId, ask, [
      ['in', 'Loved your demo day pitch. Do you have 15 minutes for a quick call?', 2],
    ]);

    const out = await markColdPitches(t.db, userId, NOW);
    expect(out.flagged.length).toBe(3);
    expect(await marks(userId)).toEqual({
      'Brushed Pitch': 'pitch:orbit',
      'Carded Pitch': 'pitch:orbit',
      'Sponsored Ad': 'pitch:orbit',
      'Target Recruiter': null,
      'Real Exchange': null,
      'Met Seller': null,
      'Real Ask': null,
    });
    const [why] = await t.db.sql<{ reasons: string[] }>`
      select cold_pitch->'reasons' as reasons from orbit.people where id = ${brushed}::uuid`;
    expect(why!.reasons.length).toBeGreaterThan(0);
    // a second look changes nothing
    expect((await markColdPitches(t.db, userId, NOW)).flagged).toEqual([]);
  });

  it('a tax strategy pitch to business owners, bumped for months and answered once in a line', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Ana' });
    const coo = await addPerson(t, userId, { name: 'Tax Pitch', title: 'COO' });
    await convo(userId, coo, [
      [
        'in',
        'Hi Ana, great to connect. I work with business owners on tax planning and asset protection.',
        200,
      ],
      [
        'in',
        'Most business owners overpay the IRS because their CPA only files. Our clients keep $40k a year with a proper tax strategy.',
        110,
      ],
      ['in', 'Following up. Happy to share how our tax strategy works for owners like you.', 80],
      ['in', 'Reaching out once more about tax planning before the year ends. Let me know.', 1],
      ['out', 'Hi John, hope you are doing well and that the end of the year is going great.', 0],
    ]);
    // a tax associate writing once to an accounting student is not flagged
    const associate = await addPerson(t, userId, { name: 'Tax Associate', title: 'Tax Associate' });
    await convo(userId, associate, [
      [
        'in',
        'Hi Ana, I am a tax associate at Deloitte working in tax planning. Saw you are in the accounting club, happy to chat about recruiting for 15 minutes.',
        2,
      ],
    ]);
    await markColdPitches(t.db, userId, NOW);
    expect(await marks(userId)).toMatchObject({ 'Tax Pitch': 'pitch:orbit', 'Tax Associate': null });
  });

  it("the student's word is final, pushed from the app", async () => {
    const me = await signedInUser(t, { firstName: 'Ben' });
    const call = api(t, fakeNet(), { env: {} });
    const seller = await addPerson(t, me.userId, { name: 'Useful Seller' });
    await convo(me.userId, seller, [['in', PITCH, 4]]);
    await markColdPitches(t.db, me.userId, NOW);
    expect((await marks(me.userId))['Useful Seller']).toBe('pitch:orbit');
    // "Not a cold pitch" on the person's page
    const res = await call('/sync/push', me.token, {
      changes: [
        {
          table: 'people',
          op: 'upsert',
          id: seller,
          row: { coldPitch: { verdict: 'not', by: 'student', at: NOW.toISOString() } },
        },
      ],
    });
    expect(res.status).toBe(200);
    expect((await marks(me.userId))['Useful Seller']).toBe('not:student');
    await convo(me.userId, seller, [['in', 'Circling back, worth a quick call?', 1]]);
    await markColdPitches(t.db, me.userId, NOW);
    expect((await marks(me.userId))['Useful Seller']).toBe('not:student');
    // a bad mark is refused
    const bad = await call('/sync/push', me.token, {
      changes: [{ table: 'people', op: 'upsert', id: seller, row: { coldPitch: { verdict: 'maybe' } } }],
    });
    expect((bad.body as { results: { ok: boolean }[] }).results[0]!.ok).toBe(false);
  });
});

describe('kept out of what the server raises', () => {
  it('no Needs you card, no reply listed, no nudge or bump; open cards and Orbit’s drafts put away', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Cal' });
    const seller = await addPerson(t, userId, { name: 'Pushy Seller' });
    const ids = await convo(
      userId,
      seller,
      [
        ['in', PITCH, 12],
        ['out', 'No thanks.', 11],
        ['in', 'Understood! Quick question though: what tools do you use for outbound today?', 1],
      ],
      { replyClass: 'question' },
    );
    // a card and a bump draft written before Orbit knew
    await t.db.sql`
      insert into orbit.suggestions (user_id, kind, person_id, priority_score, reason_text, signals, payload, status,
                                     dedupe_key, expires_at, created_at, updated_at)
      values (${userId}::uuid, 'follow_up_bump', ${seller}::uuid, 0.9, 'Follow up', '{}'::jsonb, '{}'::jsonb, 'pending',
              'bump:old', ${ago(-3)}::timestamptz, ${ago(2)}::timestamptz, ${ago(2)}::timestamptz)`;
    await t.db.sql`
      insert into orbit.drafts (user_id, person_id, channel, kind, body, status)
      values (${userId}::uuid, ${seller}::uuid, 'linkedin', 'bump', 'Hi, following up.', 'draft')`;
    // a pipeline card for them, waiting long enough for a bump
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
      values (${userId}::uuid, ${seller}::uuid, 'outreach_sent', ${ago(11)}::timestamptz,
              ${{ source: 'detected', outreachChannel: 'linkedin', lastOutboundAt: ago(11).toISOString(), firstOutreachAt: ago(11).toISOString() }}::jsonb)`;
    // the same, for someone real, as the control
    const real = await addPerson(t, userId, {
      name: 'Real Contact',
      title: 'Software Engineer',
      org: 'Figma',
    });
    await convo(userId, real, [['out', 'Hi Lee, could I ask about your path into design engineering?', 11]]);
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at, data)
      values (${userId}::uuid, ${real}::uuid, 'outreach_sent', ${ago(11)}::timestamptz,
              ${{ source: 'manual', outreachChannel: 'linkedin', lastOutboundAt: ago(11).toISOString(), firstOutreachAt: ago(11).toISOString() }}::jsonb)`;

    const s = makeServices({ env: {} }, { db: t.db, now: () => NOW });
    // the reply is read before any sweep: the sender is judged on the spot
    expect(await maybeAutoReply(t.db, userId, ids[2]!, { services: s })).toEqual({
      action: 'none',
      reason: 'cold_pitch',
    });
    const cards = await t.db.sql<{ kind: string; status: string }>`
      select kind, status from orbit.suggestions where user_id = ${userId}::uuid and person_id = ${seller}::uuid`;
    expect(cards).toEqual([{ kind: 'follow_up_bump', status: 'expired' }]);
    const [draft] = await t.db.sql<{ status: string; cancel_reason: string }>`
      select status, cancel_reason from orbit.drafts where user_id = ${userId}::uuid and person_id = ${seller}::uuid`;
    expect(draft).toEqual({ status: 'cancelled', cancel_reason: 'cold_pitch' });

    expect((await listReplies(t.db, userId, NOW)).some((r) => r.personId === seller)).toBe(false);
    const due = await dueItems(t.db, userId, NOW);
    // no went-quiet nudge, bump, check-in or thank-you for them (the stage timer may still move their card along)
    expect(due.filter((d) => d.personId === seller && d.kind !== 'stage_timer')).toEqual([]);
    // the same card for someone real is nudged
    expect(due.some((d) => d.personId === real && d.kind === 'went_quiet')).toBe(true);
  });
});

describe('prospecting questions with no selling words (the "Who should I message today?" rows)', () => {
  it('a stranger’s hook questions raise no Needs you card, even after a short reply; a real question does', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Dee' });
    const s = makeServices({ env: {} }, { db: t.db, now: () => NOW });
    const seller = await addPerson(t, userId, { name: 'Hook Seller', title: 'Co-founder' });
    const ids = await convo(
      userId,
      seller,
      [
        ['in', 'How are you handling product discovery across markets today?', 6],
        ['out', 'Thanks!', 5],
        ['in', 'Worth comparing notes on this?', 1],
      ],
      { replyClass: 'question' },
    );
    const payroll = await addPerson(t, userId, { name: 'Payroll Seller' });
    await convo(userId, payroll, [
      [
        'in',
        'Was wondering if payroll is mostly automated for your team, or does it still take a lot of time?',
        3,
      ],
    ]);
    // the student wrote first: their question is a real one
    const friend = await addPerson(t, userId, { name: 'Real Friend' });
    const fids = await convo(
      userId,
      friend,
      [
        ['out', 'Hey, are you around this weekend?', 3],
        ['in', 'Yes. Is it true you can skip school in Washington?', 1],
      ],
      { replyClass: 'question' },
    );
    expect(await maybeAutoReply(t.db, userId, ids[2]!, { services: s })).toEqual({
      action: 'none',
      reason: 'cold_pitch',
    });
    expect(await maybeAutoReply(t.db, userId, fids[1]!, { services: s })).toMatchObject({
      action: 'needs_you',
    });
    await markColdPitches(t.db, userId, NOW);
    expect(await marks(userId)).toMatchObject({
      'Hook Seller': 'pitch:orbit',
      'Payroll Seller': 'pitch:orbit',
      'Real Friend': null,
    });
    const asks = await t.db.sql<{ person_id: string }>`
      select person_id from orbit.suggestions where user_id = ${userId}::uuid and kind = 'needs_you' and status = 'pending'`;
    expect(asks.map((r) => r.person_id)).toEqual([friend]);
  });
});
