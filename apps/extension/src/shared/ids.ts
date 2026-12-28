/**
 * What LinkedIn's two names for a person look like, the same rules the server checks (orbit-api/routes/extension.ts).
 * One odd row would have the server refuse the whole batch it is in, so what does not fit is left out here.
 */
/** LinkedIn's own id: "ACoAA…" */
export const isMemberId = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 100 && /^ACoAA[A-Za-z0-9_-]{20,}$/.test(v);

/** The public name in a profile's address, in any alphabet. */
export const isSlug = (v: unknown): v is string =>
  typeof v === 'string' && /^[\p{L}\p{N}\p{M}%._~'’-]{1,200}$/u.test(v);
