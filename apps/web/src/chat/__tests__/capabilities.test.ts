import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_IDS } from '../capabilities';
import { inputJsonSchema, registry, toolCountByKind, tools } from '../registry';

const DASHES = /[—–]/;

describe('capability manifest', () => {
  it('lists every inventory id once, with an area, a title, a kind and three utterances', () => {
    // the 184 of the capability inventory plus the networking agent's 22 (plan 16, and plan 20's research), and small talk
    // (plan 19), plus plan 23's job plan and chats, plan 28's playbook lookup, plan 29's replies, voice and five friends
    // capabilities, and plan 32's network search
    // plan 43 added five (connect Instagram, X and texts, where they stand, a check for a way in); they are gone again:
    // Orbit reads LinkedIn and email only
    // plan 44 adds one: roles that fit (find_roles)
    // autopilot's seven are gone (the mode, its status, hold, the batch tap, its pause, autonomy, the trust ladder)
    // and one more: what someone actually said, as a thread (show_conversation)
    // and one more: drafts to the people who fit a description (draft_to_matching)
    // and LinkedIn warm-ups are gone: their card buttons, starting one, and both settings
    expect(CAPABILITIES).toHaveLength(220);
    expect(CAPABILITY_IDS.size).toBe(220);
    for (const gone of [
      'autopilot_mode',
      'autopilot_status',
      'autopilot_hold',
      'autopilot_tap',
      'autopilot_pause',
      'autonomy_set',
      'trust_ladder',
      'limits_warmup_days',
      'limits_warmup_toggle',
      'card_start_warmup',
      'card_warmup_open_linkedin',
      'card_warmup_done',
      'card_warmup_skip',
      'card_warmup_comment_draft',
    ])
      expect(CAPABILITY_IDS.has(gone), gone).toBe(false);
    for (const c of CAPABILITIES) expect(`${c.title} ${c.utterances.join(' ')}`).not.toMatch(/auto-?pilot/i);
    for (const c of CAPABILITIES) {
      expect(c.id).toMatch(/^[a-z0-9_]+$/);
      expect(c.area.length).toBeGreaterThan(0);
      expect(c.title.length).toBeGreaterThan(3);
      expect(['read', 'write', 'risky']).toContain(c.kind);
      expect(c.utterances).toHaveLength(3);
      for (const u of c.utterances) expect(u.trim().length).toBeGreaterThan(0);
      expect(`${c.title} ${c.utterances.join(' ')}`).not.toMatch(DASHES);
    }
  });
});

describe('registry coverage', () => {
  it('every capability id is claimed by at least one tool', () => {
    const claimed = new Set(tools.flatMap((t) => t.capabilities));
    const missing = CAPABILITIES.filter((c) => !claimed.has(c.id)).map((c) => c.id);
    expect(missing).toEqual([]);
  });

  it('every tool claims at least one capability and no unknown ids', () => {
    // tools that only draw something in the chat serve no inventory capability
    const presentationOnly = new Set(['offer_choices']);
    for (const t of tools) {
      if (!presentationOnly.has(t.name)) expect(t.capabilities.length, t.name).toBeGreaterThan(0);
      const unknown = t.capabilities.filter((id) => !CAPABILITY_IDS.has(id));
      expect(unknown, t.name).toEqual([]);
    }
  });

  it('a risky capability is served by at least one risky tool', () => {
    for (const c of CAPABILITIES.filter((x) => x.kind === 'risky')) {
      const servers = tools.filter((t) => t.capabilities.includes(c.id));
      expect(
        servers.some((t) => t.kind === 'risky'),
        `${c.id} is served only by ${servers.map((t) => `${t.name} (${t.kind})`).join(', ')}`,
      ).toBe(true);
    }
  });

  it('names are unique, snake_case and sorted; the set is between 45 and 95 tools', () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]*$/);
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
    expect(names.length).toBeGreaterThanOrEqual(45);
    // 69 before plan 16's networking agent added 20, then schedule_sends and create_drafts, then plan 20's
    // research_left (show_research took research_person's place: the chat reads briefs, it never starts one)
    // plan 23: plan_for_posting, list_upcoming_chats and week_review; plan 28: lookup_playbook; plan 29 Part A: the
    // five friends tools; plan 29 phase 3: answer_reply and the two voice tools (autopilot's five and set_autonomy are gone);
    // plan 32: search_network and search_network_more; plan 35 A1: search_network_spec, the router's compiled form
    // (the model sees the flat search_network)
    // plan 43's social_status and check_social_paths are gone again
    // plan 44: find_roles; then show_conversation (what someone said, as a thread)
    // then draft_to_matching: a request for drafts to people who fit a description, answered in one call
    // then outreach (plan 47): what /email and /linkedin run; the model is never offered it
    // the two warm-up tools are gone with the warm-up
    expect(names.length).toBe(113);
    expect(names.length).toBeLessThanOrEqual(113);
    for (const gone of [
      'set_autopilot_mode',
      'autopilot_status',
      'hold_send',
      'approve_batch',
      'pause_autopilot',
      'set_autonomy',
      'social_status',
      'check_social_paths',
      'draft_warmup_comment',
      'mark_warmup_step',
    ])
      expect(registry.has(gone), gone).toBe(false);
    for (const t of tools) expect(t.description, t.name).not.toMatch(/auto-?pilot/i);
    // Orbit reads LinkedIn and email only: no tool offers Instagram, X or texts
    for (const t of tools) expect(t.description, t.name).not.toMatch(/Instagram|iMessage|Twitter|\bon X\b/);
    expect(registry.size).toBe(names.length);
    const counts = toolCountByKind();
    expect(counts.read + counts.write + counts.risky).toBe(names.length);
  });

  it('every description says when to call it, every field is described, and schemas are strict', () => {
    for (const t of tools) {
      expect(t.description.length, t.name).toBeGreaterThanOrEqual(60);
      expect(t.description, t.name).toMatch(/call this (only )?(when|first|after|during|before)/i);
      expect(t.description).not.toMatch(DASHES);
      expect(t.progress, t.name).toBeTruthy();
      const schema = inputJsonSchema(t) as {
        type: string;
        additionalProperties?: boolean;
        properties?: Record<string, { description?: string }>;
      };
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties, t.name).toBe(false);
      for (const [field, def] of Object.entries(schema.properties ?? {}))
        expect(def.description, `${t.name}.${field}`).toBeTruthy();
    }
  });

  it('every risky tool explains itself on the Approve card', () => {
    for (const t of tools.filter((x) => x.kind === 'risky'))
      expect(t.summarizeIntent, t.name).toBeTypeOf('function');
  });
});
