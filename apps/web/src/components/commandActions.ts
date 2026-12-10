/**
 * What the command palette can do besides open a person: every page in the sidebar, the settings sections, the
 * things a student does often (add a person, send to many, scheduled messages, import connections), and the morning
 * summary. Each action has the words a student might type for it ("calendar" finds Conversations, "resume" finds
 * Integrations), so nothing in the app is a typed word away from "No matches" (audit PP-24, SH-32, PL-21).
 */
import { searchTerms } from '../engine/search';

export interface PaletteAction {
  id: string;
  label: string;
  /** a page to go to, or `run` for something that opens in place */
  to?: string;
  run?: 'morning' | 'add-person' | 'tour';
  /** other words that find it */
  words: string;
}

/**
 * In the order of the sidebar, then the things done often, then Settings by section. `roles`: the Roles page is on for
 * this student. `account`: the student has an Orbit account (Friends needs one, so a browser-only student is not
 * offered it).
 */
export function paletteActions({
  roles,
  comments = false,
  account = true,
}: {
  roles: boolean;
  /** plan 46: the Comments page is on for this student */
  comments?: boolean;
  account?: boolean;
}): PaletteAction[] {
  return [
    { id: 'chat', label: 'Ask Orbit', to: '/', words: 'chat home assistant talk question help' },
    { id: 'people', label: 'Go to People', to: '/people', words: 'pipeline board list companies contacts' },
    ...(account
      ? [{ id: 'friends', label: 'Go to Friends', to: '/friends', words: 'share network invite' }]
      : []),
    {
      id: 'drafts',
      label: 'Go to Drafts',
      to: '/inbox',
      words: 'messages send inbox review waiting queue',
    },
    {
      id: 'chats',
      label: 'Go to Conversations',
      to: '/chats',
      words: 'chats calls calendar coffee meetings week schedule',
    },
    {
      id: 'morning',
      label: "Open this morning's summary",
      run: 'morning',
      words: 'morning brief today deck',
    },
    {
      id: 'tour',
      label: 'Take the tour',
      run: 'tour',
      words: 'walkthrough guide help tutorial onboarding intro show me around how it works',
    },
    {
      id: 'add-person',
      label: 'Add a person',
      run: 'add-person',
      words: 'new someone contact met person people name',
    },
    {
      id: 'send-many',
      label: 'Send to many',
      to: '/send',
      words: 'batch bulk group several many people mass',
    },
    {
      id: 'scheduled',
      label: 'Scheduled messages',
      to: '/inbox?tab=scheduled',
      words: 'scheduled actions queue later timed send outbox',
    },
    {
      id: 'import',
      label: 'Import connections',
      to: '/settings/integrations#linkedin',
      words: 'linkedin upload file csv export contacts connections people',
    },
    { id: 'note', label: 'Add a note', to: '/notes/new', words: 'log call after chat' },
    { id: 'map', label: 'Open the map', to: '/map', words: 'network graph connections' },
    {
      id: 'reach',
      label: 'Find someone who can introduce you',
      to: '/map?reach=1',
      words: 'intro introduction warm',
    },
    { id: 'discover', label: 'Discover people to meet', to: '/discover', words: 'find recommend search' },
    ...(roles
      ? [{ id: 'roles', label: 'Roles that fit you', to: '/roles', words: 'jobs internships openings' }]
      : []),
    ...(comments
      ? [
          {
            id: 'comments',
            label: 'Comments on hiring posts',
            to: '/comments',
            words: 'linkedin posts internships hiring comment',
          },
        ]
      : []),
    { id: 'settings', label: 'Settings', to: '/settings', words: 'preferences options' },
    {
      id: 'settings-profile',
      label: 'Settings: Profile',
      to: '/settings/profile',
      words: 'name school major year',
    },
    {
      id: 'settings-goals',
      label: 'Settings: Goals',
      to: '/settings/goals',
      words: 'goals roles companies industries locations morning brief',
    },
    {
      id: 'settings-limits',
      label: 'Settings: Sending limits',
      to: '/settings/limits',
      words: 'sending limits pace week emails day linkedin follow-ups cap how many',
    },
    {
      id: 'settings-ai',
      label: 'Settings: AI',
      to: '/settings/ai',
      words: 'ai claude openai gemini key usage monthly limit budget provider',
    },
    {
      id: 'settings-integrations',
      label: 'Settings: Integrations',
      to: '/settings/integrations',
      words: 'connect gmail linkedin calendar zoom resume import claude key',
    },
    {
      id: 'settings-style',
      label: 'Settings: Writing style',
      to: '/settings/style',
      words: 'writing style tone voice drafts greeting sign-off length',
    },
    {
      id: 'settings-privacy',
      label: 'Settings: Data and privacy',
      to: '/settings/privacy',
      words: 'account delete export privacy data',
    },
  ];
}

/** The actions every typed word is found in (the label or its other words); all of them for an empty box. */
export function matchActions(actions: PaletteAction[], query: string): PaletteAction[] {
  const terms = searchTerms(query);
  if (!terms.length) return actions;
  return actions.filter((a) => {
    const hay = searchTerms(`${a.label} ${a.words}`).join(' ');
    return terms.every((t) => hay.includes(t));
  });
}
