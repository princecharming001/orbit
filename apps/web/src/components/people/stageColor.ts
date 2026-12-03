import type { ChatStage } from '@orbit/core';

// in a file of its own so the landing page's board can use the colours without the people components behind shared.tsx
/** One colour per stage: the board's column dots, the stage legend, the map's stage rings and the person page. */
export const STAGE_COLOR: Record<ChatStage, string> = {
  identified: '#a59f97',
  warming: '#c07a14',
  outreach_sent: '#2b59ff',
  replied: '#00733a',
  scheduling: '#2b59ff',
  scheduled: '#00733a',
  completed: '#00733a',
  followed_up: '#00733a',
  nurturing: '#4f4b45',
  declined: '#c62a1f',
  no_response: '#a59f97',
  archived: '#d6d3cf',
};
