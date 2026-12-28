/**
 * What the API/MCP page says. The tools are the connector's own (apps/mcp/src/tools): a test there fails when one is
 * added, renamed or taken away and this list is not.
 */
import { MCP_URL } from '../integrations/connector';

export const TOOL_GROUPS: { title: string; tools: [name: string, does: string][] }[] = [
  {
    title: 'Find people',
    tools: [
      ['get_today', 'See who to write to today'],
      ['search_people', 'Search everyone you know'],
      ['get_person', 'Read up on one person'],
      ['find_intro', 'Find who can introduce you'],
      ['search_linkedin', 'Find people you don’t know yet'],
    ],
  },
  {
    title: 'Write to them',
    tools: [
      ['read_messages', 'Read your email and LinkedIn messages'],
      ['get_writing_context', 'Learn how you write'],
      ['get_free_times', 'Find when you’re free to talk'],
      ['save_drafts', 'Save messages to your drafts'],
      ['review_and_send', 'Show you a message to send'],
    ],
  },
  {
    title: 'Keep track',
    tools: [
      ['save_people', 'Add people to Orbit'],
      ['save_research', 'Keep what it finds, with links'],
      ['update_person', 'Add notes, stages and tags'],
      ['set_reminder', 'Remind you on a day'],
      ['get_goals', 'Read what you’re looking for'],
      ['update_goals', 'Change what you’re looking for'],
    ],
  },
];

export const CODE_SAMPLE = `import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';

const url = new URL('${MCP_URL}');
const orbit = new Client({ name: 'my-app', version: '1.0.0' });

// authProvider is your OAuth sign-in
await orbit.connect(
  new StreamableHTTPClientTransport(url, { authProvider }),
);

const people = await orbit.callTool({
  name: 'search_people',
  arguments: { companies: ['Stripe'] },
});`;

/** Questions to try first; each works for anyone with a few people in Orbit. */
export const PROMPTS = [
  'Who should I follow up with today?',
  'Who do I know at Stripe?',
  'Who can introduce me to someone at Figma?',
];

export const API_FAQ: [question: string, answer: string][] = [
  [
    'Do I need a membership?',
    'Yes, connecting is part of an Orbit membership. If you are not a member yet, you can join on the way and come straight back.',
  ],
  [
    'Can it send messages without me?',
    'No. A box shows the exact words, and nothing goes out until you press Send.',
  ],
  [
    'Who pays for the AI?',
    'Your own Claude or ChatGPT account does the thinking, so nothing extra is charged by Orbit. A free Claude account works too. It can have one connector of its own.',
  ],
  [
    'What can it see?',
    'Only what it looks up to answer you: your people, messages, goals and free times. It goes to Claude or ChatGPT under your own account there.',
  ],
  [
    'Does it work in Claude Code?',
    `Yes. Sign in to Claude Code with the same Claude account and Orbit is already there. If you use an API key instead, run: claude mcp add --transport http orbit ${MCP_URL}`,
  ],
  [
    'Does it work in ChatGPT?',
    'Yes, on the web with a Business, Enterprise or Edu plan. Your admin may have to allow it. OpenAI does not list personal plans yet.',
  ],
  [
    'Do I need an API key?',
    'No, there are none. Each app signs in with your Orbit account, and you can disconnect any of them in Settings, under Integrations.',
  ],
];
