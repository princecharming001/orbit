const NUMBERS = ['no', 'one', 'both', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** "both" or "all five": how many people a line is about, in words up to ten. */
export const allOf = (n: number) => (n === 2 ? 'both' : `all ${NUMBERS[n] ?? n}`);

/**
 * People the student knows only slightly are said once for the whole list ("You know all five only slightly"), never
 * once a row: five rows of "A long shot" or "Barely" told the student the same fact five times and nothing about who
 * to pick (audit F-21).
 */
export const slightlyLine = (n: number) => `You know ${allOf(n)} only slightly`;
