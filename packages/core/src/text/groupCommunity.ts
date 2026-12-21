/**
 * The community inside a school group: forums by recruiting track, intro bounties, and the reputation (ELO) both feed.
 * One list for the browser and the server, so the tracks, the points and the levels are written once.
 *
 * ELO here is reputation, never money: a member starts at 1000, a helpful vote on a post mints a little, and a bounty
 * moves its reward from the one who asked to the one who helped. Paying for referrals breaks many companies' referral
 * policies and could cost students their offers, so nothing here is worth anything outside Orbit.
 */

export const FORUM_TRACKS = [
  { id: 'banking', name: 'Banking', hint: 'Investment banking, S&T, ER' },
  { id: 'consulting', name: 'Consulting', hint: 'Strategy and management consulting' },
  { id: 'pm', name: 'Product', hint: 'Product management and design' },
  { id: 'software', name: 'Software', hint: 'Engineering, data and ML roles' },
  { id: 'vc', name: 'Venture', hint: 'VC, growth equity and PE' },
  { id: 'startups', name: 'Startups', hint: 'Early-stage companies and founders' },
  { id: 'research', name: 'Research', hint: 'Labs, PhDs and research roles' },
] as const;

export type ForumTrackId = (typeof FORUM_TRACKS)[number]['id'];
export const FORUM_TRACK_IDS: readonly ForumTrackId[] = FORUM_TRACKS.map((t) => t.id);

export const forumTrack = (id: string | undefined | null) => FORUM_TRACKS.find((t) => t.id === id);

/** Where every member's ELO starts. */
export const ELO_START = 1000;
/** What a helpful vote on a post gives its author. */
export const ELO_HELPFUL = 2;
/** The smallest and largest reward a bounty may stake. */
export const BOUNTY_MIN = 10;
export const BOUNTY_MAX = 100;
/** A member never stakes below this: the reward comes out of what they have earned above it. */
export const ELO_FLOOR = 900;
/** How long a bounty stands before it runs out and the stake goes back. */
export const BOUNTY_DAYS = 21;
/** Open bounties one member may have at once, and posts a day. */
export const BOUNTIES_OPEN_MAX = 3;
export const POSTS_PER_DAY = 20;
export const POST_MAX = 1500;
export const ASK_MAX = 200;

/** The score at which a student reads as Trusted: it also earns the Connector medal. */
export const ELO_TRUSTED = 1050;

export type EloLevel = 'Member' | 'Regular' | 'Trusted' | 'Insider' | 'Pillar';

const LEVELS: readonly { at: number; name: EloLevel }[] = [
  { at: 1250, name: 'Pillar' },
  { at: 1120, name: 'Insider' },
  { at: ELO_TRUSTED, name: 'Trusted' },
  { at: 1010, name: 'Regular' },
  { at: 0, name: 'Member' },
];

/** The level a score reaches, like a Reddit flair: "Trusted". */
export function eloLevel(elo: number): EloLevel {
  return LEVELS.find((l) => elo >= l.at)!.name;
}

/** The next level and how many points away it is; undefined at the top. */
export function eloNext(elo: number): { name: EloLevel; away: number } | undefined {
  const next = [...LEVELS].reverse().find((l) => l.at > elo);
  return next ? { name: next.name, away: next.at - elo } : undefined;
}

/** The most a member may stake now, or 0 when they have nothing above the floor. */
export function maxStake(elo: number): number {
  return Math.max(0, Math.min(BOUNTY_MAX, elo - ELO_FLOOR));
}
