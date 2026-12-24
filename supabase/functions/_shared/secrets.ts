/**
 * Orbit's own secrets (session signing key, cron secret, webhook tokens) are generated inside the database by
 * supabase/migrations/20261014_orbit_secrets.sql and kept in Vault, so no person or tool ever handles their values.
 * A function reads the environment variable first (an operator override) and falls back to orbit.secret(<name>).
 */
import type { Db } from './db.ts';

type Kind = 'vault' | 'provider';
interface Ask {
  kind: Kind;
  name: string;
  done: (v: string | undefined) => void;
}
const asks = new WeakMap<Db, Ask[]>();

/**
 * Every secret asked for in the same moment is read in one query: a cold start asks for a dozen, which took a
 * connection each. A secret that cannot be read (no Vault row, no reader function yet) is undefined, alone.
 */
function readSecret(db: Db, kind: Kind, name: string): Promise<string | undefined> {
  return new Promise((done) => {
    const waiting = asks.get(db);
    if (waiting) {
      waiting.push({ kind, name, done });
      return;
    }
    const batch: Ask[] = [{ kind, name, done }];
    asks.set(db, batch);
    queueMicrotask(async () => {
      asks.delete(db);
      for (const k of ['vault', 'provider'] as const) {
        const mine = batch.filter((a) => a.kind === k);
        if (!mine.length) continue;
        void readNames(db, k, [...new Set(mine.map((a) => a.name))]).then((got) => {
          for (const a of mine) a.done(got.get(a.name));
        });
      }
    });
  });
}

async function readNames(db: Db, kind: Kind, names: string[]): Promise<Map<string, string>> {
  const fn = kind === 'vault' ? 'orbit.secret' : 'public.orbit_secret';
  const read = async (some: string[]) => {
    const rows = await db.query<{ n: string; v: string | null }>(
      `select n, ${fn}(n) as v from unnest($1::text[]) as n`,
      [some],
    );
    return rows.flatMap((r): [string, string][] => (r.v ? [[r.n, r.v]] : []));
  };
  try {
    return new Map(await read(names));
  } catch {
    if (names.length === 1) return new Map();
    // one of them could not be read: each on its own, so it takes none of the others with it
    const each = await Promise.all(names.map((n) => read([n]).catch((): [string, string][] => [])));
    return new Map(each.flat());
  }
}

export async function resolveSecret(
  env: (name: string) => string | undefined,
  db: Db | undefined,
  envName: string,
  vaultName: string,
): Promise<string | undefined> {
  const fromEnv = env(envName);
  if (fromEnv) return fromEnv;
  if (!db) return undefined;
  // no Vault row or no orbit.secret yet: the route answers "unconfigured" until it exists
  return readSecret(db, 'vault', vaultName);
}

/**
 * A provider's key (Unipile, Anthropic, ...): the function secret when set, else the copy kept in
 * orbit_private.secrets, read through orbit_secret() (service role only), so a key stored once serves every function.
 */
export async function providerSecret(
  env: (name: string) => string | undefined,
  db: Db | undefined,
  name: string,
): Promise<string | undefined> {
  const fromEnv = env(name);
  if (fromEnv) return fromEnv;
  if (!db) return undefined;
  return readSecret(db, 'provider', name);
}
