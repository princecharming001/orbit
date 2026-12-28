/**
 * Who can introduce the student to someone, asked of Orbit once and kept for a few minutes, so moving between a few
 * profiles and back does not ask again. Kept only until Chrome closes, and dropped when the student signs out or
 * sends an ask, which changes the answer.
 *
 * There are two answers: a quick one, and a deep one that asks LinkedIn too. The deep one has all the quick one has
 * and more, so it takes its place, and a quick one that was on its way meanwhile never takes it back.
 */
import type { ExtensionLookupResponse, ExtensionProfile } from '@orbit/core/extension';
import type { Result } from '../shared/bridge';
import { isMemberId, isSlug } from '../shared/ids';
import type { Api } from './api';

export const KEEP_MS = 5 * 60 * 1000;
const PREFIX = 'lookup:';
interface Kept {
  at: number;
  deep: boolean;
  value: ExtensionLookupResponse;
}

const str = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

/** Only the fields the server is meant to get, whatever the page or the sidebar put beside them. */
export function onlyProfile(p: ExtensionProfile): ExtensionProfile | undefined {
  const slug = isSlug(p?.slug) ? p.slug : undefined;
  const name = str(p?.name, 200);
  if (!slug || !name) return undefined;
  const out: ExtensionProfile = { slug, name };
  const headline = str(p.headline, 400);
  const company = str(p.company, 200);
  const photoUrl = str(p.photoUrl, 1000);
  if (isMemberId(p.memberId)) out.memberId = p.memberId;
  if (headline) out.headline = headline;
  if (company) out.company = company;
  if (photoUrl?.startsWith('https://')) out.photoUrl = photoUrl;
  if (p.degree === 1 || p.degree === 2 || p.degree === 3) out.degree = p.degree;
  if (Array.isArray(p.mutuals)) {
    const mutuals = p.mutuals.slice(0, 3).flatMap((m) => {
      const n = str(m?.name, 200);
      return n ? [{ name: n, ...(isSlug(m.slug) ? { slug: m.slug } : {}) }] : [];
    });
    if (mutuals.length) out.mutuals = mutuals;
  }
  return out;
}

export class Lookups {
  private flying = new Map<string, Promise<Result<ExtensionLookupResponse>>>();
  /** goes up when everything kept is dropped: an answer asked for before that is not kept after it */
  private round = 0;

  constructor(
    private api: Pick<Api, 'lookup'>,
    private user: () => string | undefined,
  ) {}

  async get(
    raw: ExtensionProfile,
    { fresh = false, deep = false }: { fresh?: boolean; deep?: boolean } = {},
  ): Promise<Result<ExtensionLookupResponse>> {
    const profile = onlyProfile(raw);
    const user = this.user();
    if (!user) return { ok: false, error: 'signed_out' };
    if (!profile) return { ok: false, error: 'failed' };
    // the shared connections are part of the answer, so a card that names them later is asked about again
    const key = `${PREFIX}${user}:${profile.slug}:${(profile.mutuals ?? []).map((m) => m.name).join('|')}`;
    const keptNow = async () => {
      const kept = (await chrome.storage.session.get(key))[key] as Kept | undefined;
      return kept && Date.now() - kept.at < KEEP_MS ? kept : undefined;
    };
    if (!fresh) {
      const kept = await keptNow();
      if (kept && (kept.deep || !deep)) return { ok: true, value: kept.value };
    }
    const flight = deep ? `${key}:deep` : key;
    const flying = this.flying.get(flight);
    if (flying) return flying;
    const round = this.round;
    const asked = Date.now();
    const p = this.api.lookup(profile, deep).then(async (res): Promise<Result<ExtensionLookupResponse>> => {
      if (!res.ok) return { ok: false, error: res.error, ...(res.message ? { message: res.message } : {}) };
      const before = deep ? undefined : await keptNow();
      const overtaken = !!before?.deep && before.at >= asked;
      if (round === this.round && !overtaken) {
        const kept: Kept = { at: Date.now(), deep, value: res.value };
        // a full store is no reason to lose the answer
        await chrome.storage.session.set({ [key]: kept }).catch(() => undefined);
      }
      return { ok: true, value: res.value };
    });
    this.flying.set(flight, p);
    try {
      return await p;
    } finally {
      if (this.flying.get(flight) === p) this.flying.delete(flight);
    }
  }

  async drop(): Promise<void> {
    this.round++;
    this.flying.clear();
    const all = await chrome.storage.session.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX));
    if (keys.length) await chrome.storage.session.remove(keys);
  }
}
