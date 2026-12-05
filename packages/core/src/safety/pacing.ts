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
 * Warm-up steps Orbit runs itself (a profile view, a like, a comment on the person's post). Off: every warm-up step
 * that puts something in front of the other person is a suggested step with a button the student presses; Orbit no
 * longer runs any step for them. Kept apart from pacing so either can come back alone.
 */
export const AUTO_WARMUP_ENABLED = false;

/** How far ahead a student may schedule a send themselves (Schedule send). */
export const SCHEDULE_MAX_DAYS = 60;

/** A picked time must be at least this far ahead; nearer than that, Send is the button. */
export const SCHEDULE_MIN_LEAD_MS = 2 * 60_000;
