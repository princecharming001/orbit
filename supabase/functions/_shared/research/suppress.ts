/** Who asked to be left out: the hashed keys of public.orbit_research_suppressions, one way in for everyone who reads it. */
import { sha256Hex } from '../crypto.ts';
import { norm, normOrg } from './guards.ts';
import { slugOf } from './identity.ts';

/** The removal-list keys one person matches: their LinkedIn name, an email, or name with a company. */
export async function suppressionKeys(p: {
  name?: string;
  linkedinUrl?: string;
  slug?: string;
  emails?: string[];
  orgs?: string[];
}): Promise<string[]> {
  const raw: string[] = [];
  const slug = p.slug ?? slugOf(p.linkedinUrl);
  if (slug) raw.push(`slug:${slug.toLowerCase()}`);
  for (const e of p.emails ?? []) raw.push(`email:${e.trim().toLowerCase()}`);
  const name = norm(p.name);
  if (name) for (const o of p.orgs ?? []) if (normOrg(o)) raw.push(`name_org:${name}|${normOrg(o)}`);
  return Promise.all([...new Set(raw)].map((k) => sha256Hex(`orbit-research-suppression:${k}`)));
}
