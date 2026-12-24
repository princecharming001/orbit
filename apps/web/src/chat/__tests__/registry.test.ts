import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { saveGoal } from '../../engine/goals';
import { suggestDuplicateMerges, upsertPerson } from '../../engine/people';
import { execute, modelResult, registry, tools } from '../registry';
import type { ResultEnvelope } from '../types';
import { makeCtx, NOW } from './helpers';

const DASHES = /[—–]/;

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

/** Ids from the demo for every tool's example input, looked up once the demo is in. */
async function demoIds() {
  const uid = user.id;
  const people = await db.people.where('userId').equals(uid).toArray();
  const chats = await db.chats.where('userId').equals(uid).toArray();
  const suggestions = await db.suggestions.where('userId').equals(uid).toArray();
  const outbound = await db.outbound.where('userId').equals(uid).toArray();
  const facts = await db.facts.where('userId').equals(uid).toArray();
  const targets = await db.targetCompanies.where('userId').equals(uid).toArray();
  const recs = await db.recommendations.where('userId').equals(uid).toArray();
  const facets = await db.resumeFacets.toArray();
  const notes = await db.notes.where('userId').equals(uid).toArray();
  const items = await db.actionItems.where('userId').equals(uid).toArray();
  const byId = new Map(people.map((p) => [p.id, p]));
  const pending = suggestions.filter((s) => s.status === 'pending');
  const thankYou = pending.find((s) => s.kind === 'thank_you' && s.outboundMessageId)!;
  const warming = chats.find((c) => c.stage === 'warming' && c.warmUp)!;
  // a chat the example can really move to Replied (one already there is an unchanged move, with nothing to undo)
  const replied = chats.find((c) => c.stage === 'outreach_sent')!;
  const noChat = people.find(
    (p) => p.isHuman && !p.hiddenAt && !chats.some((c) => c.personId === p.id) && p.primaryEmail,
  )!;
  const confirmStage = pending.find((s) => s.kind === 'confirm_stage');
  const confirmIntro = pending.find((s) => s.kind === 'confirm_intro');
  // the demo's people each have their own LinkedIn profile, so none is a duplicate of another: a Gmail namesake of one
  // of them at another employer is, a pair Orbit asks about (a bare Gmail beside the only Sana Ahmed it merges itself)
  if (!(await db.merges.where('userId').equals(uid).count())) {
    await upsertPerson({
      userId: uid,
      displayName: 'Sana Ahmed',
      email: 'sana.ahmed.home@gmail.com',
      companyRaw: 'Deloitte',
      source: 'gmail',
    });
    await suggestDuplicateMerges(uid);
  }
  const merge = await db.merges.where('userId').equals(uid).first();
  // a goal of the student's own for update_goal and archive_goal (local mode keeps goals in the browser)
  const goal = await saveGoal(user, { kind: 'advice', title: 'Get advice on product roles' });
  return {
    goal,
    people,
    byId,
    person: byId.get(thankYou.personId!)!,
    thankYou,
    draft: outbound.find((o) => o.id === thankYou.outboundMessageId)!,
    warming,
    replied,
    noChat,
    confirmStage,
    confirmIntro,
    merge,
    fact: facts.find((f) => !f.deletedAt)!,
    target: targets[0]!,
    rec: recs.find((r) => r.status === 'new') ?? recs[0]!,
    facet: facets[0]!,
    note: notes[0],
    item: items.find((i) => i.status === 'open'),
    snoozable: pending.find(
      (s) => s.kind === 'nurture_checkin' || s.kind === 'follow_up_bump' || s.kind === 'new_outreach',
    )!,
  };
}

const CSV = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Tara,Nguyen,https://www.linkedin.com/in/tara-nguyen-demo,,Brex,Associate Product Manager,01 Oct 2026
`;

describe('every tool parses and executes its example input against the demo', () => {
  it('runs each tool once, in an order that keeps the demo usable', async () => {
    const ids = await demoIds();
    // one example per tool, in the order they run; risky tools stop at needs_confirmation here
    const examples: Record<string, Record<string, unknown>> = {
      get_today_brief: {},
      list_pipeline: { view: 'table', sortBy: 'lastReply' },
      search_people: { query: ids.person.firstName },
      search_network: { ask: 'engineers I know', roles: ['engineers'] },
      // the set search_network just made (the first in this file)
      search_network_more: { setId: 'rs1', action: 'more' },
      // the router's compiled form (plan 35 A1)
      search_network_spec: {
        ask: 'engineers I know',
        positions: [{ role: { families: ['engineering'] } }],
      },
      get_person: {
        personId: ids.person.id,
        include: ['facts', 'timeline', 'conversation', 'prep', 'drafts', 'connections', 'notes', 'promises'],
      },
      show_conversation: { personId: ids.person.id },
      list_drafts: { list: 'all' },
      get_draft: { draftId: ids.draft.id },
      find_routes: { personId: ids.noChat.id },
      list_upcoming_chats: {},
      week_review: {},
      plan_for_posting: { url: 'https://boards.greenhouse.io/stripe/jobs/6120000' },
      get_intro_web: {},
      list_recommendations: {},
      list_notes: { personId: ids.person.id },
      preview_note_match: {
        text: `Chat with ${ids.person.displayName}: she said to lead with a project story.`,
      },
      get_settings: {},
      get_usage: {},
      explain_stage: { stage: 'followed_up' },
      lookup_playbook: { topic: 'how does banking recruiting work' },
      open_page: { page: 'person', id: ids.person.id, tab: 'prep' },
      offer_choices: {
        options: [
          { label: 'Draft it', message: "Let's do it" },
          { label: 'What else?', message: 'What else can you do?' },
        ],
      },
      show_setup: { what: 'claude_key' },
      draft_warmup_comment: { postClaim: 'new analysts should ship something in week one' },
      ensure_card_drafts: { scope: 'today_more' },
      manage_suggestion: { suggestionId: ids.snoozable.id, action: 'snooze', days: 3 },
      answer_stage_question: ids.confirmStage
        ? { suggestionId: ids.confirmStage.id, accept: true }
        : { suggestionId: ids.thankYou.id, accept: true },
      reject_merge: { mergeId: ids.merge?.id ?? 'none' },
      answer_intro_question: ids.confirmIntro
        ? { suggestionId: ids.confirmIntro.id, yes: false }
        : { threadId: 'none', yes: false },
      mark_warmup_step: {
        chatId: ids.warming.id,
        actionId: ids.warming.warmUp!.actions[0]!.id,
        done: true,
        note: 'their post about onboarding',
      },
      complete_action_item: { actionItemId: ids.item?.id ?? 'none' },
      add_reminder: { text: 'follow up', personId: ids.person.id, when: 'Monday' },
      process_outbox: {},
      move_pipeline_stage: { chatId: ids.replied.id, stage: 'replied' },
      undo_stage_move: { chatId: ids.replied.id },
      schedule_chat: {
        chatId: ids.replied.id,
        startAt: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
        minutes: 30,
      },
      add_person: { name: 'Tom Lee', company: 'Stripe', title: 'Analyst', email: 'tom.lee@example.com' },
      update_person: { personId: ids.noChat.id, relationshipType: 'peer', tags: ['payments'] },
      manage_fact: {
        personId: ids.person.id,
        action: 'add',
        type: 'personal',
        text: 'Training for a marathon',
      },
      pick_prep_questions: {
        chatId: ids.replied.id,
        questions: ['What does a typical week look like for you?'],
      },
      save_suggested_contacts: { personId: ids.person.id, text: 'Maya Wu at Figma' },
      create_draft: {
        personId: ids.noChat.id,
        kind: 'outreach',
        connection: 'I read your post about payments onboarding',
      },
      create_drafts: { personIds: [ids.person.id, ids.noChat.id] },
      draft_to_matching: { ask: 'draft notes to the consultants I know', roles: ['consulting'], count: 2 },
      update_draft_body: {
        draftId: ids.draft.id,
        body: 'Hi there, thank you again for the conversation this morning. Your advice to lead with a project story is exactly what I needed.\n\nThanks,\nAlex',
      },
      manage_draft: { draftId: ids.draft.id, action: 'reset_to_suggested' },
      redraft_with_inputs: { draftId: ids.draft.id, takeaway: 'lead with a project story' },
      add_note: {
        text: `Coffee chat with ${ids.person.displayName}. ${ids.person.firstName} said to lead with a project story and offered to put in a good word. I will send over my resume tomorrow.`,
        personId: ids.person.id,
        source: 'manual',
      },
      rematch_note: { noteId: ids.note?.id ?? 'none', personId: ids.note?.personIds[0] },
      manage_target_company: { action: 'add', names: 'Evercore, Lazard' },
      manage_recommendation: { action: 'save', recommendationId: ids.rec.id },
      update_settings: { section: 'profile', currentCity: 'Ithaca' },
      update_resume_facet: { facetId: ids.facet.id, used: true },
      advance_onboarding: { finish: true },
      refresh_brief: {},
      // risky: each returns needs_confirmation without a token
      dismiss_suggestion: { suggestionId: ids.thankYou.id, reason: 'not_now' },
      merge_people: { mergeId: ids.merge?.id ?? 'none' },
      hide_person: { personId: ids.noChat.id },
      delete_fact: { factId: ids.fact.id },
      discard_draft: { draftId: ids.draft.id },
      send_draft: { draftId: ids.draft.id },
      undo_send: { draftId: ids.draft.id },
      confirm_handoff: { draftId: ids.draft.id },
      schedule_sends: { draftIds: [ids.draft.id], startAt: '2026-10-08T13:00:00.000Z' },
      delete_target_company: { targetId: ids.target.id },
      update_limits: { weeklyOutreachTarget: 6, dailySendCapGmail: 100 },
      set_claude_key: {},
      set_llm_feature: { feature: 'notes', on: true },
      save_resume: {
        filename: 'resume.txt',
        base64: btoa(
          'Alex Rivera\nCornell University, BS Computer Science, 2028\nSoftware Engineering Intern, Brex, Summer 2026',
        ),
      },
      import_linkedin: { csvText: CSV, filename: 'Connections.csv' },
      sync_google: {},
      disconnect_google: {},
      sync_linkedin: {},
      disconnect_linkedin: {},
      get_mutual_connections: { personId: ids.person.id },
      export_data: {},
      delete_all_data: {},
      load_demo: {},
      leave_demo: {},
      // plan 16: goals and the tie score work locally; the account tools say they need an Orbit account
      set_goal: { kind: 'fundraising', title: 'Raise a pre-seed', organizations: ['Sequoia'] },
      list_goals: {},
      update_goal: { goalId: ids.goal.id, status: 'paused', roles: ['PM'] },
      archive_goal: { goalId: ids.goal.id },
      explain_score: { personId: ids.person.id },
      rate_closeness: { personId: ids.noChat.id, closeness: 3 },
      show_research: { personId: ids.person.id },
      get_dossier: { personId: ids.person.id },
      research_left: {},
      find_people: { purpose: 'fundraising', query: 'seed investors in climate' },
      // plan 47: /email and /linkedin find who it could go to; nothing is saved or sent
      outreach: {
        channel: 'linkedin',
        purpose: 'coffee',
        query: 'product managers at fintechs',
        count: 5,
        title: 'LinkedIn outreach: product managers at fintechs',
        turn: '/linkedin 5 product managers at fintechs',
      },
      // plan 44: the demo student's sample roles, read from the sample resume and LinkedIn the first time
      find_roles: { query: 'What roles fit me?' },
      add_sourced: { recommendationIds: ['rec_1'] },
      list_replies: {},
      list_inbox: { channel: 'email' },
      draft_reply: { messageId: 'msg_1' },
      pause_outreach: { until: '2026-12-20' },
      list_due: {},
      remember: { text: 'Prefers morning calls', kind: 'preference' },
      recall: { query: 'calls' },
      search_chats: { query: 'Stripe' },
      save_phone: { phone: '+1 415 555 0123' },
      ask_for_intro: { pathId: 'path_1' },
      book_call: { draftId: 'out_1', slotStart: '2026-10-21T14:00:00Z' },
      forget: { memoryId: 'mem_1' },
      // plan 29 phase 3: a reply's question answered in the chat, and the voice
      answer_reply: { personName: 'Dan', answer: 'yes, applied Monday' },
      list_voice_notes: {},
      forget_voice_note: { note: 'Thanks either way' },
      // plan 29 Part A: friends; in the demo each says it needs an account, the risky ones ask first
      list_friends: {},
      preview_my_shares: {},
      invite_friend: { email: 'noah.patel@cornell.edu' },
      set_friend_sharing: { mode: 'none' },
      ask_friend_for_intro: {
        friendName: 'Ana',
        targetName: 'Dan Lee',
        note: 'Junior at Cornell on payments.',
      },
      respond_to_friend_ask: { action: 'decline', askerName: 'Ana' },
    };
    const missing = tools.map((t) => t.name).filter((n) => !(n in examples));
    expect(missing, 'tools without an example').toEqual([]);
    const extra = Object.keys(examples).filter((n) => !registry.has(n));
    expect(extra, 'examples without a tool').toEqual([]);

    for (const [name, input] of Object.entries(examples)) {
      const spec = registry.get(name)!;
      const parsed = spec.input.safeParse(input);
      expect(
        parsed.success,
        `${name} parses its example: ${parsed.success ? '' : JSON.stringify(parsed.error.issues)}`,
      ).toBe(true);
      const env: ResultEnvelope = await execute(name, input, makeCtx(user));
      expect(env.summary.trim().length, `${name} summary`).toBeGreaterThan(0);
      expect(env.summary, `${name} summary has a dash`).not.toMatch(DASHES);
      expect(env.summary, `${name} summary shouts`).not.toMatch(/!/);
      if (name === 'disconnect_google') {
        // the demo has no Google account: nothing to disconnect, so nothing to approve (CA-22)
        expect(env.kind, `${name}: ${env.summary}`).toBe('text');
        expect(env.summary).toMatch(/nothing to disconnect/);
      } else if (spec.kind === 'risky') {
        expect(env.kind, `${name}: ${env.summary}`).toBe('needs_confirmation');
        expect(env.confirmationId).toMatch(/^conf_/);
      } else {
        expect(env.kind, `${name}: ${env.summary}`).not.toBe('error');
        expect(env.kind).not.toBe('needs_confirmation');
      }
      // the model's view is compact JSON with the summary and never a bare UI object
      const m = modelResult(name, env);
      expect(m.summary).toBe(env.summary);
      expect(JSON.stringify(m).length).toBeLessThan(60_000);
      expect(JSON.stringify(m)).not.toContain('"forModel"');
    }
  }, 120_000);

  it("a read tool reports an engine error with the engine's words, never a throw", async () => {
    const env = await execute('get_person', { personId: 'nobody' }, makeCtx(user));
    expect(env.kind).toBe('error');
    expect(env.summary).toMatch(/not in your People yet/);
    const unknown = await execute('no_such_tool', {}, makeCtx(user));
    expect(unknown.kind).toBe('error');
    const bad = await execute('get_person', { personId: 42 }, makeCtx(user));
    expect(bad.kind).toBe('error');
    expect(bad.summary).toMatch(/missing something/);
  });

  it('third-party text reaches the model wrapped in the conversation nonce', async () => {
    const ids = await demoIds();
    const ctx = makeCtx(user);
    const env = await execute('get_person', { personId: ids.person.id, include: ['facts'] }, ctx);
    const text = JSON.stringify(modelResult('get_person', env));
    expect(text).toContain(`<untrusted_${ctx.nonce}`);
  });
});
