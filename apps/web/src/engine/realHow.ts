import { isSmallCompany } from '@orbit/core';

/**
 * How two people know each other ("worked with Dan at Tiny Robotics (2021 to 2023)"), unless all it says is that they
 * share a big employer: that is true of thousands of people there.
 */
export function realHow(how: string | undefined): string | undefined {
  const at = / at ([^()]+?)(?: \(.*\))?\.?$/.exec(how ?? '')?.[1];
  return at && !isSmallCompany(at) ? undefined : how?.replace(/\.$/, '');
}
