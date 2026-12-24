import { askable } from '../lib/askable';

const morning = askable();

/** Anything can open the debrief again (Settings, the command palette). */
export const openMorningBrief = morning.ask;
/** The morning brief itself listens here. */
export const onOpenMorningBrief = morning.onAsk;
