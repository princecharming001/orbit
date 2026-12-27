/**
 * The draft matrix bench: every scenario of draft-matrix-scenarios.ts through the real composeDraft, with the model's
 * part done outside the test, so any model can stand in for the writer without a key. Run by hand, never in CI, in two
 * passes over one folder:
 *
 *   ORBIT_DRAFT_MATRIX=dump DRAFT_MATRIX_DIR=/abs/dir pnpm --filter @orbit/supabase-tests exec vitest run functions/draft-matrix-live.test.ts
 *     writes <id>.req1.json for each scenario: the system prompt, the user turn and the output schema exactly as the
 *     server would send them. A model answers each into <id>.ans1.json (the JSON object the schema asks for).
 *   ORBIT_DRAFT_MATRIX=score DRAFT_MATRIX_DIR=/abs/dir …
 *     replays the answers through the same checks, fitting and storing a real answer gets, and writes <id>.out.json:
 *     the message as the student would see it, the note under it, and what the checks refused. A refused first answer
 *     leaves <id>.req2.json (the retry turn) to answer into <id>.ans2.json before scoring again.
 *
 * DRAFT_MATRIX_ONLY=id1,id2 runs a few scenarios.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeDraft, DraftHeld } from '../../functions/_shared/compose/compose.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import {
  type AnthropicRequest,
  addPerson,
  addThread,
  agentConfig,
  anthropicMessage,
  DAY,
  fakeNet,
  iso,
  jsonRes,
  type NetCall,
  signedInUser,
  systemText,
  userText,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';
import { type MatrixScenario, SCENARIOS, STUDENTS } from './draft-matrix-scenarios.ts';

const MODE = process.env.ORBIT_DRAFT_MATRIX;
const DIR = process.env.DRAFT_MATRIX_DIR ?? '';
const LIVE = (MODE === 'dump' || MODE === 'score') && !!DIR;
const only = (process.env.DRAFT_MATRIX_ONLY ?? '').split(',').filter(Boolean);
const scenarios = only.length ? SCENARIOS.filter((x) => only.includes(x.id)) : SCENARIOS;

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
  if (LIVE) mkdirSync(DIR, { recursive: true });
});
afterAll(async () => {
  await t.pg.close();
});

/** The writer's calls answered from the folder; any other model call fails closed, as with no key. */
function replayNet(id: string) {
  let n = 0;
  return fakeNet((c: NetCall) => {
    if (!c.url.startsWith('https://api.anthropic.com/')) return undefined;
    const req = c.body as AnthropicRequest;
    if (!systemText(req).startsWith('You write one message')) return jsonRes(500, { type: 'error' });
    n++;
    const ans = join(DIR, `${id}.ans${n}.json`);
    if (MODE === 'score' && existsSync(ans))
      return jsonRes(200, anthropicMessage(JSON.parse(readFileSync(ans, 'utf8'))));
    writeFileSync(
      join(DIR, `${id}.req${n}.json`),
      JSON.stringify(
        { system: systemText(req), user: userText(req), schema: req.output_config.format },
        null,
        2,
      ),
    );
    // a refusal the client does not retry, so one request is written once
    return jsonRes(400, {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'no answer yet' },
    });
  });
}

async function seed(x: MatrixScenario) {
  const st = STUDENTS[x.student];
  const { userId } = await signedInUser(t, { firstName: st.firstName, settings: { about: st.about } });
  await t.db.sql`
    update orbit.users set full_name = ${st.fullName}, school = ${st.school}, grad_year = ${st.gradYear},
           degree = ${st.degree}, majors = ${st.majors}::text[]
     where id = ${userId}::uuid`;
  await t.db.sql`
    insert into orbit.uploads (user_id, kind, filename, text, parsed, is_current)
    values (${userId}::uuid, 'resume', 'resume.pdf', ${st.resume}, ${{ facets: [] }}::jsonb, true)`;
  const [goal] = await t.db.sql<{ id: string }>`
    insert into orbit.goals (user_id, kind, title, targets, criteria)
    values (${userId}::uuid, ${st.goal.kind}, ${st.goal.title},
            ${{ organizations: [], roles: st.goal.roles, geographies: [], people: [] }}::jsonb, ${{}}::jsonb)
    returning id`;
  const slug = x.to.name.toLowerCase().replace(/\s+/g, '.');
  const personId = await addPerson(t, userId, {
    name: x.to.name,
    title: x.to.title,
    org: x.to.org,
    email: `${slug}@example.com`,
    linkedinUrl: `https://www.linkedin.com/in/${slug.replace('.', '-')}-example`,
    ...(x.to.score !== undefined ? { score: x.to.score } : {}),
  });
  if (x.to.alum) await t.db.sql`update orbit.people set is_alumni = true where id = ${personId}::uuid`;
  for (const f of x.to.facts ?? [])
    await t.db.sql`
      insert into orbit.facts (user_id, person_id, type, text)
      values (${userId}::uuid, ${personId}::uuid, 'research', ${f})`;
  let replyTo: string | undefined;
  for (const h of x.history ?? []) {
    const th = await addThread(
      t,
      userId,
      personId,
      h.msgs.map(([d, direction, body, replyClass]) => ({ direction, at: iso(d * DAY), body, replyClass })),
      { provider: h.provider },
    );
    if (x.reply) replyTo = th.messageIds.at(-1);
  }
  const targetId = x.target
    ? await addPerson(t, userId, { name: x.target.name, title: x.target.title, org: x.target.org })
    : undefined;
  return { userId, goalId: goal!.id, personId, targetId, replyTo };
}

describe.skipIf(!LIVE)('the draft matrix, model answers replayed from a folder', () => {
  for (const x of scenarios)
    it(`${x.id}: ${x.kind} on ${x.channel}`, async () => {
      const s = makeServices(agentConfig(replayNet(x.id)), { db: t.db });
      const { userId, goalId, personId, targetId, replyTo } = await seed(x);
      let out: Record<string, unknown>;
      try {
        const r = await composeDraft(s, {
          userId,
          personId,
          kind: x.kind,
          channel: x.channel,
          goalId,
          ...(targetId ? { targetPersonId: targetId } : {}),
          ...(replyTo ? { replyToMessageId: replyTo } : {}),
        });
        const [row] = await t.db.sql<{
          kind: string;
          generated_by: string;
          validator: Record<string, unknown>;
          ask: Record<string, unknown>;
          needs: string[];
        }>`select kind, generated_by, validator, ask, needs from orbit.drafts where id = ${r.draft.id}::uuid`;
        const [log] = await t.db.sql<{ d: { detail?: string[]; niche?: string; attempts?: number } }>`
          select details as d from orbit.audit_log where target_id = ${r.draft.id} and action = 'draft.compose'`;
        out = {
          id: x.id,
          expect: x.expect,
          wantNiche: x.niche,
          niche: log?.d.niche,
          kind: row!.kind,
          generatedBy: row!.generated_by,
          subject: r.composed.subject,
          body: r.composed.body,
          words: r.composed.body.split(/\s+/).filter(Boolean).length,
          reason: r.plan.reason,
          note: row!.validator.note,
          unanswered: row!.ask.question,
          needs: row!.needs,
          issues: row!.validator.issues,
          attempts: log?.d.attempts,
          refused: log?.d.detail,
        };
      } catch (e) {
        if (!(e instanceof DraftHeld)) throw e;
        out = { id: x.id, expect: x.expect, held: e.message };
      }
      writeFileSync(join(DIR, `${x.id}.out.json`), JSON.stringify(out, null, 2));
      expect(out.id).toBe(x.id);
    }, 60_000);
});
