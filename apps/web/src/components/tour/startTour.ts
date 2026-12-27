import { askable } from '../../lib/askable';

const tour = askable();

/** Opens the tour from the start: the account menu, search and Settings call this. */
export const startTour = tour.ask;
/** The walkthrough (walk/WalkHost) listens here; it is told at once when someone asked before it was downloaded. */
export const onStartTour = tour.onAsk;
