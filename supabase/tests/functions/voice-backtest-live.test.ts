/**
 * "Would the student have written this?": the backtest of the draft writer against messages a student really sent.
 * Run by hand, never in CI, on an account whose owner agreed. The messages come from a file outside the repo
 * (VOICE_BACKTEST_DATA) and only scores and drafts go to VOICE_BACKTEST_OUT, a folder outside the repo too.
 *
 * Each case is one real message. An empty database is given only what existed before it was sent: the conversation,
 * what the student had written on that channel, who the person is. The writer drafts it; a judge then compares.
 *
 *   write:  ORBIT_VOICE_BACKTEST=write VOICE_BACKTEST_ARM=new VOICE_BACKTEST_SHARD=0/3 …   (once per arm, in its checkout)
 *   judge:  ORBIT_VOICE_BACKTEST=judge VOICE_BACKTEST_ARMS=old,new …
 *
 * VOICE_BACKTEST_VIA=files leaves each model call as a file under OUT/asks and reads its answer from OUT/answers, for a
 * machine with no key and no command line login: run it, have the asks answered, and run it again until none is new.
 *
 * Two modes. `said`: the writer is told what to say (the real message's points, style taken out), so only how it is
 * said is compared. `asked`: replies only, told nothing, so what it chooses to say is compared too.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeDraft } from '../../functions/_shared/compose/compose.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { addPerson, addThread, agentConfig, fakeNet, signedInUser } from '../helpers/agents.ts';
import { cliMessages } from '../helpers/cli-anthropic.ts';
import { freshDb } from '../helpers/pglite.ts';

const MODE = process.env.ORBIT_VOICE_BACKTEST;
const DATA = process.env.VOICE_BACKTEST_DATA ?? '';
const OUT = process.env.VOICE_BACKTEST_OUT ?? '';
const LIVE = !!MODE && !!DATA && !!OUT;
const JUDGE = 'claude-sonnet-5-5';
const DAY = 86_400_000;

type Channel = 'gmail' | 'linkedin';
interface Case {
  id: string;
  ch: Channel;
  mv: 'first' | 'restart' | 'reply';
  at: string;
  pid: string;
  body: string;
  hist: { at: string; out: boolean; ch: Channel; t: string }[] | null;
}
interface Data {
  user: {
    first: string;
    full: string;
    school: string | null;
    about: Record<string, unknown> | null;
    tz: string;
  };
  cases: Case[];
  /** what the student sent: `o` when Orbit sent it, `pd`/`pa` the message before it in that conversation */
  corpus: {
    ch: Channel;
    at: string;
    pid: string;
    t: string;
    o: boolean;
    pd: 'in' | 'out' | null;
    pa: string | null;
  }[];
  people: { id: string; n: string; title: string | null; org: string | null; hl: string | null }[];
}
interface Written {
  id: string;
  mode: 'said' | 'asked';
  body: string;
  by: string;
}

type Ask = Parameters<typeof cliMessages>[0];
const VIA_FILES = process.env.VOICE_BACKTEST_VIA === 'files';
const textOf = (c: Ask['system'] | Ask['messages'][number]['content']) =>
  typeof c === 'string' ? c : (c ?? []).map((b) => b.text ?? '').join('\n');
let waiting = 0;

/** One model call: the command line, or a file answered between runs. Row ids are new every run, so they are numbered. */
async function model(key: string, body: Ask): Promise<Response> {
  if (!VIA_FILES) return cliMessages(body);
  const ids: string[] = [];
  const steady = (t: string) =>
    t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
      if (!ids.includes(id)) ids.push(id);
      return `id-${ids.indexOf(id) + 1}`;
    });
  const asked = [
    `<system>\n${steady(textOf(body.system))}\n</system>`,
    ...body.messages.map((m) => `<${m.role}>\n${steady(textOf(m.content))}\n</${m.role}>`),
    body.output_config?.format?.schema
      ? `<answer_format>\nOnly JSON of this schema: ${JSON.stringify(body.output_config.format.schema)}\n</answer_format>`
      : '',
  ].join('\n\n');
  const answer = join(OUT, 'answers', `${key}.json`);
  if (!existsSync(answer)) {
    waiting++;
    writeFileSync(join(OUT, 'asks', `${key}.txt`), asked);
    return new Response(
      '{"type":"error","error":{"type":"invalid_request_error","message":"not answered yet"}}',
      {
        status: 400,
        headers: { 'content-type': 'application/json' },
      },
    );
  }
  const text = readFileSync(answer, 'utf8').replace(/\bid-(\d+)\b/g, (all, n) => ids[Number(n) - 1] ?? all);
  return new Response(
    JSON.stringify({
      id: `msg_${key}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function ask(key: string, system: string, user: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < (VIA_FILES ? 1 : 3); i++) {
    const r = await model(key, { model: JUDGE, system, messages: [{ role: 'user', content: user }] });
    const j = (await r.json()) as { content?: { text?: string }[] };
    const m = j.content?.[0]?.text?.match(/\{[\s\S]*\}/);
    if (!m) continue;
    try {
      return JSON.parse(m[0]) as Record<string, unknown>;
    } catch {}
  }
  return {};
}

const historyText = (c: Case) =>
  (c.hist ?? []).map((h) => `[${h.at.slice(0, 10)} ${h.ch}] ${h.out ? 'them' : 'other'}: ${h.t}`).join('\n');

/** What the real message says, with how it says it taken out. Read once and kept for every arm. */
async function pointsOf(c: Case): Promise<string> {
  const file = join(OUT, `points-${c.id}.json`);
  if (existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { points: string }).points;
  const r = await ask(
    `points-${c.id}`,
    'You list what a message says so that someone else could write it again in their own words. Plain neutral English in the third person ("says they are free Thursday; asks for the deck"), every fact, question and ask, no quotes, nothing about tone, greeting, sign-off, length or style. Return only JSON: {"points":"..."}',
    `<message>\n${c.body}\n</message>`,
  );
  const points = String(r.points ?? '');
  if (!points) return '';
  writeFileSync(file, JSON.stringify({ points }));
  return points;
}

async function write(data: Data, arm: string, cases: Case[]) {
  const t = await freshDb();
  const people = new Map(data.people.map((p) => [p.id, p]));
  for (const c of cases) {
    const file = join(OUT, `${arm}-${c.id}.json`);
    if (existsSync(file)) continue;
    const at = Date.parse(c.at);
    const { userId } = await signedInUser(t, {
      firstName: data.user.first,
      settings: { about: data.user.about ?? {} },
    });
    await t.db.sql`
      update orbit.users set full_name = ${data.user.full}, school = ${data.user.school}, timezone = ${data.user.tz}
       where id = ${userId}::uuid`;
    const ids = new Map<string, string>();
    const person = async (pid: string) => {
      if (ids.has(pid)) return ids.get(pid)!;
      const p = people.get(pid);
      const id = await addPerson(t, userId, {
        name: p?.n ?? 'Someone Else',
        title: p?.title ?? undefined,
        org: p?.org ?? undefined,
        ...(c.ch === 'gmail' && pid === c.pid
          ? { email: `${/^\S+$/.test(p?.n ?? ' ') ? p!.n : `them-${ids.size}`}@example.com` }
          : {}),
      });
      if (p?.hl) await t.db.sql`update orbit.people set headline = ${p.hl} where id = ${id}::uuid`;
      ids.set(pid, id);
      return id;
    };
    const them = await person(c.pid);
    // what the student had sent on this channel to others by then, each with the message it followed
    const sent = data.corpus
      .filter((m) => m.ch === c.ch && !m.o && m.pid !== c.pid && Date.parse(m.at) < at)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 100);
    for (const m of sent)
      await addThread(
        t,
        userId,
        await person(m.pid),
        [
          ...(m.pa && m.pd
            ? [{ direction: m.pd, at: m.pa, body: m.pd === 'in' ? 'ok' : 'following up' }]
            : []),
          { direction: 'out' as const, at: m.at, body: m.t },
        ],
        { provider: m.ch },
      );
    let replyTo: string | undefined;
    for (const ch of ['gmail', 'linkedin'] as const) {
      const here = (c.hist ?? []).filter((h) => h.ch === ch);
      if (!here.length) continue;
      const th = await addThread(
        t,
        userId,
        them,
        here.map((h) => ({ direction: h.out ? ('out' as const) : ('in' as const), at: h.at, body: h.t })),
        { provider: ch },
      );
      const last = here.map((h) => h.out).lastIndexOf(false);
      if (last >= 0 && (ch === c.ch || !replyTo)) replyTo = th.messageIds[last];
    }
    // a placeholder says only that there was a message there, and when
    await t.db.sql`
      update orbit.messages set body_text = null
       where user_id = ${userId}::uuid and body_text in ('following up', 'ok') and snippet in ('following up', 'ok')
         and thread_id <> all(select id from orbit.threads where user_id = ${userId}::uuid
                               and participant_person_ids @> ${[them]}::uuid[])`;
    let mode: Written['mode'] = 'said';
    let turn = 0;
    const before = waiting;
    const net = fakeNet((call) =>
      call.url.startsWith('https://api.anthropic.com/')
        ? model(`${arm}-${c.id}-${mode}-${turn++}`, call.body as Ask)
        : undefined,
    );
    const s = makeServices(agentConfig(net, { anthropicKey: 'cli-bench' }), {
      db: t.db,
      now: () => new Date(at),
    });
    const kind = c.mv === 'reply' && replyTo ? 'reply' : c.mv === 'restart' ? 'reengage' : 'first_touch';
    const out: Written[] = [];
    for (mode of ['said', 'asked'] as const) {
      if (mode === 'asked' && kind !== 'reply') continue;
      turn = 0;
      if (mode === 'said' && !(await pointsOf(c))) continue;
      try {
        const r = await composeDraft(s, {
          userId,
          personId: them,
          kind,
          channel: c.ch,
          ...(kind === 'reply' ? { replyToMessageId: replyTo } : {}),
          ...(mode === 'said' ? { brief: (await pointsOf(c)).slice(0, 550) } : {}),
        });
        out.push({ id: c.id, mode, body: r.composed.body, by: r.draft.generated_by ?? '' });
      } catch (e) {
        out.push({ id: c.id, mode, body: '', by: `refused: ${e instanceof Error ? e.message : e}` });
      }
    }
    if (waiting === before) writeFileSync(file, JSON.stringify(out));
  }
  await t.pg.close();
  if (waiting) console.info(`${arm}: ${waiting} model calls left for asks/`);
}

// ---- the numbers that need no judge -----------------------------------------------------------------------------

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const lower = (s: string) => /^[a-z]/.test(s.trim().replace(/^[^A-Za-z]+/, ''));
const greets = (s: string) => /^(hi|hey|hello|dear|yo|good (morning|afternoon|evening))\b/i.test(s.trim());
const signs = (s: string, first: string) =>
  new RegExp(
    `(best|thanks|thank you|cheers|regards),?\\s*(\\n\\s*${first}.*)?$|\\n\\s*${first}\\s*$`,
    'i',
  ).test(s.trim());
const ends = (s: string) => /[.!?]$/.test(s.trim());

function numbers(real: string, draft: string, first: string) {
  const ratio = words(draft) / Math.max(1, words(real));
  return {
    ratio,
    // within half to twice the length the student wrote
    length: ratio >= 0.5 && ratio <= 2 ? 1 : 0,
    casing: +(lower(real) === lower(draft)),
    greeting: +(greets(real) === greets(draft)),
    signoff: +(signs(real, first) === signs(draft, first)),
    ending: +(ends(real) === ends(draft)),
  };
}

/** A fixed coin per case, so a rerun shows the judge the same order. */
const coin = (id: string, salt: string) =>
  [...`${id}${salt}`].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % 2 === 0;

async function judge(data: Data, arms: string[]) {
  const first = data.user.first;
  const read = (arm: string) =>
    readdirSync(OUT)
      .filter((f) => f.startsWith(`${arm}-`) && f.endsWith('.json'))
      .flatMap((f) => JSON.parse(readFileSync(join(OUT, f), 'utf8')) as Written[]);
  const by = new Map(arms.map((a) => [a, new Map(read(a).map((w) => [`${w.id}:${w.mode}`, w]))]));
  const rows: Record<string, unknown>[] = [];
  // the message being judged is never among the examples of another case: one judge reads them all
  const judged = new Set(data.cases.map((c) => c.body.trim().slice(0, 900)));
  const jobs = data.cases.flatMap((c) =>
    (['said', 'asked'] as const).map((mode) => async () => {
      const drafts = arms.map((a) => by.get(a)!.get(`${c.id}:${mode}`));
      if (drafts.some((d) => !d)) return;
      const row: Record<string, unknown> = { id: c.id, group: `${c.ch}/${c.mv}`, mode };
      const others = data.corpus
        .filter(
          (m) =>
            m.ch === c.ch && !m.o && !judged.has(m.t.trim()) && Date.parse(m.at) < Date.parse(c.at) + DAY,
        )
        .sort((a, b) => Number(b.pid === c.pid) - Number(a.pid === c.pid) || b.at.localeCompare(a.at))
        .slice(0, 5)
        .map((m) => `- ${m.t.slice(0, 500)}`)
        .join('\n');
      await Promise.all(
        arms.map(async (arm, i) => {
          const d = drafts[i]!;
          row[`${arm}.by`] = d.by;
          if (!d.body) return;
          row[`${arm}.n`] = numbers(c.body, d.body, first);
          if (mode === 'asked') {
            const v = await ask(
              `judge-deals-${arm}-${c.id}`,
              'You compare a draft reply with the reply that was really sent. Answer whether the draft deals with the same things: every question or request the real reply answers is also answered or addressed in the draft, whatever the wording. A different answer to the same question counts as dealing with it, since only the sender knew the answer; so does leaving a marked blank for it. Return only JSON: {"deals":true|false,"why":"<=20 words"}',
              `<conversation>\n${historyText(c)}\n</conversation>\n<real>\n${c.body}\n</real>\n<draft>\n${d.body}\n</draft>`,
            );
            row[`${arm}.deals`] = v.deals === true;
            return;
          }
          const realFirst = coin(c.id, arm);
          const v = await ask(
            `judge-real-${arm}-${c.id}`,
            'One of two messages was written by a person, the other by software imitating them. You are shown other messages the person really wrote. Pick the one the person wrote. Return only JSON: {"person":"A"|"B"}',
            `<their_other_messages>\n${others}\n</their_other_messages>\n<A>\n${realFirst ? c.body : d.body}\n</A>\n<B>\n${realFirst ? d.body : c.body}\n</B>`,
          );
          row[`${arm}.caught`] = v.person === (realFirst ? 'A' : 'B');
        }),
      );
      const [a, b] = drafts;
      if (arms.length === 2 && a!.body && b!.body) {
        const aFirst = coin(c.id, `pair${mode}`);
        const v = await ask(
          `judge-pair-${mode}-${c.id}`,
          'You are shown a message a person really sent and two drafts of it written by software. Pick the draft closer to the real one: how long it is, how formal, how it opens and ends, how it deals with the other person, and what it says. Return only JSON: {"closer":"A"|"B"}',
          `<conversation>\n${historyText(c)}\n</conversation>\n<real>\n${c.body}\n</real>\n<A>\n${aFirst ? a!.body : b!.body}\n</A>\n<B>\n${aFirst ? b!.body : a!.body}\n</B>`,
        );
        row.closer =
          v.closer === 'A' || v.closer === 'B' ? arms[(v.closer === 'A') === aFirst ? 0 : 1] : undefined;
      }
      rows.push(row);
    }),
  );
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let j = jobs.shift(); j; j = jobs.shift()) await j();
    }),
  );
  writeFileSync(join(OUT, `scores-${arms.join('-')}.json`), JSON.stringify(rows, null, 1));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN);
  const lines: string[] = [];
  for (const mode of ['said', 'asked'])
    for (const group of ['all', ...new Set(rows.map((r) => String(r.group)))].sort()) {
      const rs = rows.filter((r) => r.mode === mode && (group === 'all' || r.group === group));
      if (!rs.length) continue;
      for (const arm of arms) {
        const ns = rs.map((r) => r[`${arm}.n`] as ReturnType<typeof numbers>).filter(Boolean);
        const pct = (xs: number[]) => (xs.length ? `${Math.round(mean(xs) * 100)}%` : '-');
        const flag = (k: string) => pct(rs.filter((r) => r[k] !== undefined).map((r) => +(r[k] as boolean)));
        const ratios = ns.map((n) => n.ratio).sort((x, y) => x - y);
        lines.push(
          `${mode} ${group} ${arm}: n ${ns.length} | length ok ${pct(ns.map((n) => n.length))} (median x${ratios[ratios.length >> 1]?.toFixed(1)}) | casing ${pct(ns.map((n) => n.casing))} | greeting ${pct(ns.map((n) => n.greeting))} | sign-off ${pct(ns.map((n) => n.signoff))} | ending ${pct(ns.map((n) => n.ending))} | caught ${flag(`${arm}.caught`)} | deals ${flag(`${arm}.deals`)} | closer ${pct(rs.filter((r) => r.closer).map((r) => +(r.closer === arm)))} | template ${rs.filter((r) => r[`${arm}.by`] === 'template').length}`,
        );
      }
    }
  writeFileSync(join(OUT, `report-${arms.join('-')}.txt`), lines.join('\n'));
  return lines;
}

describe.skipIf(!LIVE)('the backtest against messages really sent', () => {
  it(`${MODE}`, async () => {
    for (const dir of ['', 'asks', 'answers']) mkdirSync(join(OUT, dir), { recursive: true });
    const data = JSON.parse(readFileSync(DATA, 'utf8')) as Data;
    const arm = process.env.VOICE_BACKTEST_ARM ?? 'new';
    if (MODE === 'judge') {
      const lines = await judge(data, (process.env.VOICE_BACKTEST_ARMS ?? arm).split(','));
      expect(lines.length).toBeGreaterThan(0);
      return;
    }
    const [i, n] = (process.env.VOICE_BACKTEST_SHARD ?? '0/1').split('/').map(Number) as [number, number];
    await write(
      data,
      arm,
      data.cases.filter((_, k) => k % n === i),
    );
  }, 3_600_000);
});
