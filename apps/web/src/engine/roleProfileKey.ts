import type { RoleProfile } from '@orbit/core';

/** A short key for a profile: a change to it starts a new search. */
export function profileKey(p: RoleProfile): string {
  const s = JSON.stringify({
    k: p.kinds.filter((k) => k.on).map((k) => k.title),
    w: p.wants,
    e: p.eligibility,
    s: p.skills.map((x) => x.name),
    l: p.level,
    x: p.experience.map((e) => e.text),
  });
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
