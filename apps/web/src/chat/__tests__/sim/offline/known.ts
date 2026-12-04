import type { Known } from './report';

/**
 * Failures that are understood: owned by another workstream, or a request the no-key chat answers honestly with
 * "this needs a Claude key" by design. Each names the case id (or a prefix) and why. A failure not listed here fails
 * the run.
 */
export const KNOWN: Known[] = [
  // forget deletes one memory by id, or everything about a person. "delete what you remember about my schedule" names
  // a topic, so the router shows what Orbit keeps about it (recall, each memory with its own delete) instead of
  // pointing at Settings, Data and privacy as it used to. A person ("about Dan") still goes to forget with Approve.
  {
    id: 'cap:memory_forget:2:',
    why: 'a topic, not a person: recall shows each memory with its own delete (forget needs a memory id)',
    match: 'wanted forget, ran recall',
  },
  // list_goals (chat/tools/network.ts, goals are being reworked on ws/memory): with no plan-16 goals its reply is a
  // line written for the model, "No goals yet. Ask what they are working toward, then track it with set_goal.", and
  // the card shows it to the student, tool name and all. The sample student also has a recruiting goal in Settings
  // (the v1 goals row) that list_goals does not count.
  {
    id: 'cap:goal_list:',
    why: 'list_goals shows "track it with set_goal" to the student (goals owner, ws/memory)',
    match: 'set_goal',
  },
  {
    id: 'cap:goal_update:',
    why: 'list_goals shows "track it with set_goal" to the student (goals owner, ws/memory)',
    match: 'set_goal',
  },
  {
    id: 'cap:goal_archive:',
    why: 'list_goals shows "track it with set_goal" to the student (goals owner, ws/memory)',
    match: 'set_goal',
  },
  // add_sourced with a next step reads the picked people from the search card above it in the thread ("[rec li:1]"
  // names a row of that card). On its own, with no search in the thread, the honest answer is to search again; the
  // picking flow is covered end to end in e2e/chat-pick.spec.ts and pick.test.tsx.
  {
    id: 'cap:source_add_then:',
    why: 'needs a LinkedIn search card earlier in the thread to pick from (chat-pick e2e covers the flow)',
    match: 'Search again, then pick who to add',
  },
  // plan 43: Instagram, X and texts are optional sources the owner switches on; the no-key chat's router has no
  // words for them, so these go to the model (show_setup instagram, x or texts; social_status; check_social_paths).
  // Their tools and cards are covered in social.test.ts, SocialRows.test.tsx and e2e/social.spec.ts.
  ...['instagram_connect', 'x_connect', 'texts_connect', 'social_status', 'social_check_paths'].map((c) => ({
    id: `cap:${c}:`,
    why: 'plan 43 optional sources: the no-key router has no words for them; the model routes them',
  })),
  // plan 44: Roles exists only while the owner's switch has it on, and never for a local copy with no Orbit account
  // (the sample student here): there is no tool to route to, by design. The demo routes these (offline-demo), and
  // the tool and card are covered in Roles.test.tsx, roles.test.ts and e2e/roles.spec.ts.
  {
    id: 'cap:roles_find:',
    why: 'plan 44: Roles is off for a local copy with no account (the feature switch); the demo routes it',
    match: 'not understood',
  },
];
