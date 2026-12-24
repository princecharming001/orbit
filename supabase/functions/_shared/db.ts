/**
 * The one way Orbit's functions reach Postgres (§11.3): postgres.js over SUPABASE_DB_URL, behind a small `Db` interface so
 * all business logic also runs against PGlite in unit tests.
 *
 * Values always travel as parameters. Arrays become Postgres array literals and plain objects JSON text, so every
 * array or json parameter needs an explicit cast in the SQL (`${tags}::text[]`, `${data}::jsonb`); both adapters
 * then behave the same.
 */
import postgres from 'postgres';

export type Row = Record<string, unknown>;

export interface Db {
  /** A parameterised query: every interpolated value is a parameter, never SQL text. */
  sql<T extends Row = Row>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  /** Dynamic SQL, for table names taken from a fixed allowlist in code. Values still go as parameters. */
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn in a transaction (a savepoint when already inside one). */
  begin<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** Template strings → `$1 … $n` text. */
export function toText(strings: TemplateStringsArray): string {
  let text = strings[0] ?? '';
  for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
  return text;
}

function arrayLiteral(values: unknown[]): string {
  const items = values.map((v) => {
    if (v === null || v === undefined) return 'NULL';
    if (Array.isArray(v)) return arrayLiteral(v);
    const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  });
  return `{${items.join(',')}}`;
}

/** The wire form of one parameter, identical for both adapters. */
export function toParam(v: unknown): unknown {
  if (v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return arrayLiteral(v);
  if (typeof v === 'bigint') return v.toString();
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}

// ---- postgres.js ---------------------------------------------------------------------------------------------------

type PgSql = postgres.Sql | postgres.TransactionSql;

function wrapPostgres(sql: PgSql, inTx: boolean): Db {
  const run = async <T extends Row>(text: string, params: unknown[]): Promise<T[]> => {
    const rows = await sql.unsafe(text, params.map(toParam) as postgres.ParameterOrJSON<never>[], {
      prepare: true,
    });
    return Array.from(rows) as unknown as T[];
  };
  return {
    sql: (strings, ...values) => run(toText(strings), values),
    query: (text, params = []) => run(text, params),
    begin: async (fn) => {
      if (inTx)
        return (await (sql as postgres.TransactionSql).savepoint((tx) =>
          fn(wrapPostgres(tx, true)),
        )) as never;
      return (await (sql as postgres.Sql).begin((tx) => fn(wrapPostgres(tx, true)))) as never;
    },
  };
}

/**
 * `toParam` already sends JSON as text. postgres.js learns from the server that a `${x}::jsonb` parameter is jsonb and
 * runs its own JSON.stringify on it, which stored every object as a JSON string (queue messages without a kind,
 * attendee lists that are not arrays, sync state that grew into an array). Text passes through as it is.
 */
export const pgTypes = {
  json: {
    to: 114,
    from: [114, 3802],
    serialize: (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x)),
    parse: (x: string) => JSON.parse(x),
  },
};

/**
 * How arrays come back, by the array type's fixed oid in Postgres. postgres.js otherwise asks the server for every array
 * type on each new connection, one more round trip before the first query of a cold start (140,000 times in a few weeks).
 * An array type not listed here comes back as its text, so a new one is added here (functions/db-arrays.test.ts).
 */
export const PG_ARRAYS: Readonly<Record<number, (x: string) => unknown>> = {
  1000: (x) => x === 't', // boolean
  1005: Number, // smallint
  1007: Number, // integer
  1009: (x) => x, // text
  1015: (x) => x, // varchar
  1016: (x) => x, // bigint, as postgres.js gives one
  1021: Number, // real
  1022: Number, // double precision
  1182: (x) => new Date(x), // date
  1185: (x) => new Date(x), // timestamptz
  1231: (x) => x, // numeric, as postgres.js gives one
  2951: (x) => x, // uuid
  3807: (x) => JSON.parse(x), // jsonb
};

/** Postgres's text form of an array (`{a,"b c",NULL}`, nested too) as a JavaScript one. */
export function parseArray(text: string, item: (x: string) => unknown): unknown[] {
  let i = 0;
  const read = (): unknown[] => {
    const out: unknown[] = [];
    i++; // the opening brace
    while (i < text.length) {
      const c = text[i];
      if (c === '}') {
        i++;
        return out;
      }
      if (c === ',') i++;
      else if (c === '{') out.push(read());
      else if (c === '"') {
        let s = '';
        for (i++; text[i] !== '"'; i++) {
          if (text[i] === '\\') i++;
          s += text[i];
        }
        i++;
        out.push(item(s));
      } else {
        const from = i;
        while (i < text.length && text[i] !== ',' && text[i] !== '}') i++;
        const s = text.slice(from, i);
        out.push(s === 'NULL' ? null : item(s));
      }
    }
    return out;
  };
  // an array with its own bounds starts with them: [0:2]={...}
  i = Math.max(0, text.indexOf('{'));
  return text.includes('{') ? read() : [];
}

const arrayTypes = Object.fromEntries(
  Object.entries(PG_ARRAYS).map(([oid, item]) => [
    `array${oid}`,
    {
      to: Number(oid),
      from: [Number(oid)],
      // toParam has already written an array as Postgres's own text
      serialize: (x: unknown) => String(x),
      parse: (x: string) => parseArray(x, item),
    },
  ]),
);

/**
 * How long an unused connection stays open. The API keeps its own between a student's clicks: a new one costs TCP, TLS
 * and the password handshake across regions, about 0.6 s, which was most of /sync/status's time at 20 s. Nobody waits
 * on the other functions, and each of their short-lived instances held its share of the 60 for as long.
 */
export const CLICKS_IDLE_SEC = 240;
export const BEHIND_IDLE_SEC = 30;

/**
 * The production database: one small pool per function instance. The connections are the database's own (60 for every
 * app on the project, about half of them taken at rest), so a pool stays small: prepared statements share a connection's
 * wire, so four carry more than they did.
 */
export function connectDb(url: string, max = 4, idleSec = BEHIND_IDLE_SEC): Db {
  // A statement with parameters takes two round trips the first time a connection sees it (what types are they, then
  // run it) and one from then on, and only then can several share the wire. The transaction pooler (port 6543) keeps no
  // statements between transactions, so there every one takes two.
  const pooled = new URL(url).port === '6543';
  const sql = postgres(url, {
    prepare: !pooled,
    // planned for the values given, as an unprepared statement is: students' tables differ a hundredfold in size
    ...(pooled ? {} : { connection: { plan_cache_mode: 'force_custom_plan' } as Record<string, string> }),
    types: { ...pgTypes, ...arrayTypes },
    fetch_types: false,
    max,
    idle_timeout: idleSec,
    connect_timeout: 10,
    onnotice: () => {},
  });
  return wrapPostgres(sql, false);
}

// ---- PGlite (tests) -------------------------------------------------------------------------------------------------

/** The part of PGlite's API the adapter uses; structural, so this module never imports PGlite. */
export interface PgliteLike {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface PgliteRoot extends PgliteLike {
  transaction<T>(fn: (tx: PgliteLike) => Promise<T>): Promise<T>;
}

let savepoints = 0;

function wrapPglite(pg: PgliteLike, root: PgliteRoot | null): Db {
  const run = async <T extends Row>(text: string, params: unknown[]): Promise<T[]> =>
    (await pg.query<T>(text, params.map(toParam))).rows;
  const db: Db = {
    sql: (strings, ...values) => run(toText(strings), values),
    query: (text, params = []) => run(text, params),
    begin: async (fn) => {
      if (root) return root.transaction((tx) => fn(wrapPglite(tx, null)));
      const name = `sp_${++savepoints}`;
      await pg.query(`savepoint ${name}`);
      try {
        const out = await fn(db);
        await pg.query(`release savepoint ${name}`);
        return out;
      } catch (e) {
        await pg.query(`rollback to savepoint ${name}`);
        throw e;
      }
    },
  };
  return db;
}

/** A `Db` over an in-process PGlite instance, for tests. */
export function pgliteDb(pg: PgliteRoot): Db {
  return wrapPglite(pg, pg);
}
