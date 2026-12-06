/**
 * The one switch for pacing (docs/pacing.md). Pacing is Orbit choosing when a message goes: Send to many spreading
 * emails over days at a pace (Steady, Faster, Gentle), the LinkedIn one click that paced messages a few minutes apart,
 * the chat's "schedule my drafts" plan, moving a held send to the next morning, and the student's own lower daily caps
 * that fed those plans.
 *
 * Off: nothing leaves Orbit unless the student presses Send at that moment, or picked the exact time themselves
 * (Schedule send, email only). No pace words, chips or plans appear anywhere, the browser outbox and the server's send
 * job leave anything Orbit timed itself unsent (it waits for the student's Send now, or comes back as a draft), and a
 * daily limit says so plainly instead of moving the rest to another day. The pacing code and its tests stay, so turning
 * this back on brings it all back.
 */
export const PACING_ENABLED = false;

/**
 * The warm-up Orbit runs itself, on. One press of Warm up starts it, and Orbit does the steps from the student's
 * LinkedIn over two days: a profile view and a like on one recent post, then the connection request with its note
 * (warmup/auto.ts holds every limit). Off: every warm-up step is a suggested step with a button the student presses.
 * Kept apart from pacing so either can change alone.
 */
export const AUTO_WARMUP_ENABLED = true;

/** How far ahead a student may schedule a send themselves (Schedule send). */
export const SCHEDULE_MAX_DAYS = 60;

/** A picked time must be at least this far ahead; nearer than that, Send is the button. */
export const SCHEDULE_MIN_LEAD_MS = 2 * 60_000;
