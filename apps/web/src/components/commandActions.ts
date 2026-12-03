/**
 * What the command palette can do besides open a person: every page in the sidebar, the settings sections, and the
 * morning summary. Each action has the words a student might type for it ("calendar" finds Chats, "resume" finds
 * Integrations), so nothing in the app is a typed word away from "No matches" (audit PP-24, SH-32).
 */
import { searchTerms } from '../engine/search';

export interface PaletteAction {
  id: string;
  label: string;
  /** a page to go to, or `run` for something that opens in place */
  to?: string;
  run?: 'morning';
  /** other words that find it */
  words: string;
}

/** In the order of the sidebar, then Settings by section. `roles`: the Roles page is on for this student. */
export function paletteActions({ roles }: { roles: boolean }): PaletteAction[] {
  return [
    { id: 'chat', label: 'Chat with Orbit', to: '/', words: 'home ask assistant talk' },
    { id: 'people', label: 'Go to People', to: '/people', words: 'pipeline board list companies contacts' },
    { id: 'friends', label: 'Go to Friends', to: '/friends', words: 'share network invite' },
    { id: 'drafts', label: 'Go to Drafts', to: '/inbox', words: 'messages send inbox review waiting' },
    {
      id: 'chats',
      label: 'Go to Chats',
      to: '/chats',
      words: 'calls calendar coffee meetings week schedule',
    },
    {
      id: 'morning',
      label: "Open this morning's summary",
      run: 'morning',
      words: 'morning brief today deck',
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
    { id: 'settings', label: 'Settings', to: '/settings', words: 'preferences options' },
    {
      id: 'settings-profile',
      label: 'Settings: Profile',
      to: '/settings/profile',
      words: 'name school major year',
    },
    {
      id: 'settings-goals',
      label: 'Settings: Goals and sending limits',
      to: '/settings/goals',
      words: 'goals pace limits week morning brief follow-ups',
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
      words: 'tone voice drafts writing',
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
