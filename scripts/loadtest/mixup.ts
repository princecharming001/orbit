/**
 * Can one student's rows answer another's when many functions share a few connections? Forty functions send
 * overlapping statements through the pooler for LT_SECONDS, each asking for a value only it knows: different
 * statements, transactions, statements that fail, and clients that vanish mid-answer. Every answer is checked.
 *   mixup.sh            (through the pooler setup.sh starts)
 */
import { connectDb, dbRoute } from "../../supabase/functions/_shared/db.ts";

const url = process.env.SUPABASE_DB_URL!;
const until = Date.now() + Number(process.env.LT_SECONDS ?? 20) * 1000;
let asked = 0;
let wrong = 0;
let failedAsMeant = 0;
let lost = 0;
const check = (ok: boolean) => {
  asked++;
  if (!ok) wrong++;
};

async function oneFunction(id: number) {
  const db = connectDb(url, 4, 5);
  let n = 0;
  while (Date.now() < until) {
    await Promise.all(
      Array.from({ length: 12 }, async (_, k) => {
        const mine = id * 1_000_000 + n++;
        try {
          if (k === 0) {
            // must fail, and take nobody else's answer with it
            await db.query(`select ($1::text)::int as v`, [
              `not a number ${mine}`,
            ]);
            wrong++;
          } else if (k === 1) {
            const v = await db.begin(async (tx) => {
              await tx.query(
                `select set_config('orbit.mine', $1::text, true)`,
                [String(mine)],
              );
              await tx.query(`select pg_sleep($1::float8)`, [
                Math.random() / 200,
              ]);
              const [r] = await tx.query<{ v: string }>(
                `select current_setting('orbit.mine') as v`,
              );
              return r?.v;
            });
            check(v === String(mine));
          } else if (k === 2) {
            const rows = await db.query<{ v: number }>(
              `select $1::int + i * 0 as v from generate_series(1, $2::int) i`,
              [mine, 300],
            );
            check(rows.length === 300 && rows.every((r) => r.v === mine));
          } else {
            // a different statement for each k, so the pooler keeps many prepared at once
            const [r] = await db.query<{ v: number; s: string }>(
              `select $1::int as v, $2::text as s, ${id % 10} as f, ${k} as k, pg_sleep($3::float8)`,
              [mine, `s${mine}`, Math.random() / 500],
            );
            check(r?.v === mine && r?.s === `s${mine}`);
          }
        } catch (e) {
          if (
            k === 0 &&
            /invalid input syntax/.test(String((e as Error).message))
          )
            failedAsMeant++;
          else lost++;
        }
      }),
    );
  }
}

await Promise.all(Array.from({ length: 40 }, (_, i) => oneFunction(i + 1)));
console.log(
  `route ${dbRoute(url)}: ${asked} answers checked, ${wrong} wrong, ${lost} not answered, ${failedAsMeant} failed as meant`,
);
process.exit(wrong || lost ? 1 : 0);
