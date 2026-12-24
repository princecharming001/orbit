import { askable } from '../lib/askable';

const review = askable();

/** Open the week's review from anywhere (Drafts, the palette). */
export const openWeekReview = review.ask;
/** The review (WeekReviewLauncher) listens here. */
export const onOpenWeekReview = review.onAsk;
