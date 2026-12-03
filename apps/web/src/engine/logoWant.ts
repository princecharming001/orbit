import { normalizeCompany } from '@orbit/core';

/**
 * What the company logo tiles ask for, apart from the queue that answers it (logoQueue.ts, which pulls in the sync
 * engine): a page that only draws logos, the landing page's sample map among them, imports this and not that.
 */

/** Company names shown without a LinkedIn logo, with when they were last shown. */
export const wanted = new Map<string, { name: string; at: number }>();
export const listeners = new Set<() => void>();

/** A tile shows this company and has no LinkedIn logo for it: ask LinkedIn when the queue next runs. */
export function wantCompanyLogo(name: string | undefined): void {
  const key = normalizeCompany(name);
  if (!key || !name) return;
  const had = wanted.has(key);
  wanted.set(key, { name: name.trim(), at: Date.now() });
  if (!had) for (const fn of listeners) fn();
}

/** A row shows this company's logo tile (plan 35 B4's name for wantCompanyLogo). */
export const seenCompany = wantCompanyLogo;
