/**
 * Plan 46: every limit Comments keeps, in one place (like warmup/auto.ts for the warm-up). LinkedIn bans automated
 * commenting and publishes no safe numbers, so comments go one at a time with random gaps and stop at 30 a day.
 */
export const COMMENT_CAPS = {
  /** comments posted from a student's account in one of their days, sent by hand and by autopilot together */
  perDay: 30,
  /** any two comments of one student are at least this far apart, and up to `jitterSeconds` more at random */
  minGapSeconds: 8 * 60,
  jitterSeconds: 12 * 60,
  /** daytime hours in the student's time zone */
  workStartHour: 9,
  workEndHour: 17,
  /** one comment on one author's posts in this many days */
  perAuthorDays: 7,
  /** only posts at most this old, with fewer than this many comments, are offered or posted */
  maxPostAgeDays: 5,
  maxPostComments: 100,
  /** the shortest post text that can be judged */
  minPostChars: 40,
  /** an insider's post (someone at a target company, nobody hiring) needs a little more to comment on */
  minInsiderChars: 120,
  /** searches in one look, looks in a day, and how many posts a look drafts */
  searchesPerLook: 4,
  looksPerDay: 4,
  draftsPerLook: 10,
  /** a ready post nobody acted on goes stale after this many days */
  readyDays: 6,
  /** a failed post is tried once more */
  maxAttempts: 2,
} as const;

/**
 * How many comments a student may post today, by hand and by autopilot together: 30. Autopilot also stops at the
 * student's own number when they set a lower one.
 */
export function allowedToday(o: { settingsCap: number; by?: 'auto' | 'user' }): number {
  if (o.by !== 'auto') return COMMENT_CAPS.perDay;
  return Math.max(0, Math.min(o.settingsCap, COMMENT_CAPS.perDay));
}

/** When the next comment may go: after the last one by the gap and a random extra. */
export function nextGap(random: () => number = Math.random): number {
  return (COMMENT_CAPS.minGapSeconds + Math.floor(random() * COMMENT_CAPS.jitterSeconds)) * 1000;
}
