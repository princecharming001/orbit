import type { ChipSpec } from '../types';

/**
 * Suggestion chips under the composer on the home page. Each one runs a tool directly through `execute()`: no
 * parsing, no model call, the same in both modes, so the first click costs nothing. A chip whose best target depends
 * on the student's data (who is owed a thank-you, which chat is next) has a resolver that picks the tool input when
 * it is clicked; the chip's own `tool` and `input` are what runs when the resolver finds nothing better.
 */
export const CHIPS: ChipSpec[] = [
  {
    id: 'who-today',
    label: 'Who should I message today',
    tool: 'get_today_brief',
    input: {},
    asUser: 'Who should I message today?',
  },
  {
    id: 'thank-you',
    label: 'Draft a thank-you',
    tool: 'list_pipeline',
    input: { stage: 'completed' },
    asUser: 'Draft a thank-you.',
  },
  {
    id: 'route',
    label: 'Find a route to a company',
    tool: 'open_page',
    input: { page: 'reach' },
    asUser: 'Find a route to a company.',
  },
  {
    id: 'add-note',
    label: 'Add a note from a chat',
    tool: 'open_page',
    input: { page: 'add_note' },
    asUser: 'Add a note from a chat.',
  },
  {
    id: 'quiet',
    label: 'Who went quiet',
    tool: 'list_pipeline',
    input: { quietOnly: true },
    asUser: 'Who went quiet?',
  },
  {
    id: 'prep',
    label: 'Prep for my next chat',
    tool: 'list_pipeline',
    input: { stage: 'scheduled' },
    asUser: 'Prep me for my next chat.',
  },
  {
    // the home page opens the file picker for this one and hands the file to attach(); run on its own it asks for
    // the file
    id: 'linkedin',
    label: 'Import my LinkedIn',
    tool: 'import_linkedin',
    input: {},
    asUser: 'Import my LinkedIn connections.',
  },
  {
    id: 'pipeline',
    label: 'Show my pipeline',
    tool: 'list_pipeline',
    input: {},
    asUser: 'Show my pipeline.',
  },
];

/**
 * The three chips an empty account starts with, instead of the full set. The first is the registry's own LinkedIn
 * chip (same id, so it opens the same file picker), the other two just say something: the home sends their
 * `message` as a normal turn, so the assistant (or the no-key router) answers the way it would if it were typed.
 */
export const STARTER_MESSAGE_CHIPS: ChipSpec[] = [
  {
    id: 'add-person',
    label: 'Add someone I met',
    tool: '',
    input: {},
    asUser: 'Add someone I met',
    message: 'Add someone I met',
  },
  {
    id: 'what-can-you-do',
    label: 'What can you do?',
    tool: '',
    input: {},
    asUser: 'What can you do?',
    message: 'What can you do?',
  },
];

/** The starter set for an account with nobody in it: bring in LinkedIn, add someone, ask what Orbit does. */
export function starterChips(all: ChipSpec[]): ChipSpec[] {
  const linkedin = all.find((c) => c.id === 'linkedin');
  const [addPerson, whatCanYouDo] = STARTER_MESSAGE_CHIPS as [ChipSpec, ChipSpec];
  return [...(linkedin ? [{ ...linkedin, label: 'Bring in my LinkedIn' }] : []), addPerson, whatCanYouDo];
}

/** The four everyday asks the home offers once there are people; the rest are a message (or the AI off menu) away. */
export const HOME_CHIP_IDS = ['who-today', 'thank-you', 'route', 'pipeline'] as const;

/** The chips the home shows: the starter three while there is nobody in the account, else one row of four. */
export function homeChips(all: ChipSpec[], emptyAccount: boolean): ChipSpec[] {
  if (emptyAccount) return starterChips(all);
  const picked = HOME_CHIP_IDS.map((id) => all.find((c) => c.id === id)).filter((c): c is ChipSpec => !!c);
  return picked.length ? picked : all.slice(0, 4);
}

/** Chips in rows of four (two rows of four for the full set, one row for the starter three). */
export function chipRows(chips: ChipSpec[], perRow = 4): ChipSpec[][] {
  const rows: ChipSpec[][] = [];
  for (let i = 0; i < chips.length; i += perRow) rows.push(chips.slice(i, i + perRow));
  return rows;
}
