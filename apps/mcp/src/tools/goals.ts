import { GOAL_KINDS, type GoalKind, normalizeCompany } from '@orbit/core';
import { HttpError } from '../db.ts';
import { joined, line } from '../text.ts';
import { type Call, tool } from '../tool.ts';
import { readTime } from '../when.ts';

interface Goal {
  id: string;
  kind: GoalKind;
  title: string;
  description?: string | null;
  targets?: { organizations?: string[]; roles?: string[]; geographies?: string[]; people?: string[] } | null;
  status: string;
  dueAt?: string | null;
}

type Target = { id: string; name_raw: string; status: string; role: string | null; deadline: string | null };
const targetsOf = (c: Call) => c.db.sql<Target>`
  select id, name_raw, status, role, deadline from orbit.target_companies
   where user_id = ${c.userId}::uuid and deleted_at is null order by priority, created_at limit 60`;

async function goalsText(c: Call): Promise<string> {
  const [{ goals }, targets] = await Promise.all([c.route<{ goals: Goal[] }>('/goals/list'), targetsOf(c)]);
  return joined(
    !goals.length && 'No goals yet. update_goals can add one.',
    ...goals.map((g) =>
      joined(
        `- ${line(g.title)} (${g.kind}, ${g.status}${g.dueAt ? `, by ${String(g.dueAt).slice(0, 10)}` : ''}) goal id ${g.id}`,
        g.description && `  ${line(g.description, 400)}`,
        ...(
          [
            ['Companies', g.targets?.organizations],
            ['Roles', g.targets?.roles],
            ['Places', g.targets?.geographies],
          ] as const
        ).map(([label, xs]) => xs?.length && `  ${label}: ${xs.map((x) => line(x, 60)).join(', ')}`),
      ),
    ),
    targets.length > 0 &&
      `Target companies: ${targets
        .map(
          (t) =>
            `${line(t.name_raw, 60)} (${[t.status, t.role && line(t.role, 60), t.deadline && `due ${line(t.deadline, 20)}`].filter(Boolean).join(', ')})`,
        )
        .join('; ')}`,
  );
}

export const getGoals = tool<Record<string, never>>({
  name: 'get_goals',
  title: 'Get goals',
  description:
    "The student's networking goals (what they are after, companies, roles and places) and the companies they are applying to. Use it before suggesting who to write to.",
  input: { type: 'object', properties: {}, additionalProperties: false },
  scope: 'read',
  hints: { readOnly: true },
  run: async (c) => ({ text: await goalsText(c) }),
});

interface GoalArgs {
  goal_id?: string;
  title?: string;
  kind?: GoalKind;
  description?: string;
  companies?: string[];
  roles?: string[];
  places?: string[];
  due?: string;
  status?: 'active' | 'paused' | 'done';
  remove?: boolean;
}
interface TargetArgs {
  company: string;
  status?: 'researching' | 'applied' | 'interviewing' | 'offer' | 'closed';
  role?: string;
  deadline?: string;
  remove?: boolean;
}

const names = (max: number) => ({ type: 'array', maxItems: 30, items: { type: 'string', maxLength: max } });

export const updateGoals = tool<{ goal?: GoalArgs; target_companies?: TargetArgs[] }>({
  name: 'update_goals',
  title: 'Update goals',
  description:
    "Add or change one of the student's goals, or the companies they are targeting, when they ask for it. Without goal_id a new goal is added. Only the fields you pass change; companies, roles and places replace the whole list.",
  input: {
    type: 'object',
    properties: {
      goal: {
        type: 'object',
        properties: {
          goal_id: { type: 'string', maxLength: 60, description: 'From get_goals, to change one.' },
          title: { type: 'string', maxLength: 200 },
          kind: { type: 'string', enum: [...GOAL_KINDS], description: 'Default recruiting.' },
          description: { type: 'string', maxLength: 2000 },
          companies: names(120),
          roles: names(120),
          places: names(120),
          due: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '2027-05-01' },
          status: { type: 'string', enum: ['active', 'paused', 'done'] },
          remove: { type: 'boolean', description: 'true: remove this goal.' },
        },
        additionalProperties: false,
      },
      target_companies: {
        type: 'array',
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            company: { type: 'string', minLength: 1, maxLength: 300 },
            status: { type: 'string', enum: ['researching', 'applied', 'interviewing', 'offer', 'closed'] },
            role: { type: 'string', maxLength: 300 },
            deadline: { type: 'string', maxLength: 40, description: '2027-02-01' },
            remove: { type: 'boolean', description: 'true: no longer a target.' },
          },
          required: ['company'],
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, destructive: true, idempotent: true },
  async run(c, a) {
    if (!a.goal && !a.target_companies?.length)
      throw new HttpError(400, 'bad_request', 'Give a goal or target_companies.');
    // checked before anything is saved, so nothing is left half done
    if (a.target_companies?.some((t) => !line(t.company)))
      throw new HttpError(400, 'bad_request', 'Give the name of each company.');
    if (a.goal) await saveGoal(c, a.goal);
    if (a.target_companies?.length) await saveTargets(c, a.target_companies);
    return { text: `Saved. Now:\n${await goalsText(c)}` };
  },
});

async function saveGoal(c: Call, g: GoalArgs): Promise<void> {
  const { goals } = await c.route<{ goals: Goal[] }>('/goals/list');
  const old = g.goal_id ? goals.find((x) => x.id === g.goal_id) : undefined;
  if (g.goal_id && !old) throw new HttpError(404, 'not_found', 'There is no goal with that id.');
  if (g.remove) {
    if (!old) throw new HttpError(400, 'bad_request', 'Give the goal_id to remove.');
    await c.route('/goals/archive', { id: old.id });
    return;
  }
  if (g.due) readTime(g.due, 'UTC');
  const title = line(g.title, 200) || old?.title;
  if (!title) throw new HttpError(400, 'bad_request', 'A new goal needs a title.');
  // the same goal added twice is one goal
  const base = old ?? goals.find((x) => x.title.toLowerCase() === title.toLowerCase() && x.status !== 'done');
  await c.route('/goals/upsert', {
    goal: {
      // everything it has is sent back, since this route writes every field
      ...(base ?? {}),
      kind: g.kind ?? base?.kind ?? 'recruiting',
      title,
      description: g.description ?? base?.description ?? null,
      targets: {
        organizations: g.companies ?? base?.targets?.organizations ?? [],
        roles: g.roles ?? base?.targets?.roles ?? [],
        geographies: g.places ?? base?.targets?.geographies ?? [],
        people: base?.targets?.people ?? [],
      },
      status: g.status ?? base?.status ?? 'active',
      dueAt: g.due ?? (base?.dueAt ? String(base.dueAt).slice(0, 10) : null),
    },
  });
}

async function saveTargets(c: Call, list: TargetArgs[]): Promise<void> {
  const have = await targetsOf(c);
  const key = (s: string) => normalizeCompany(s) || s.trim().toLowerCase();
  const at = c.now().toISOString();
  for (const t of list) {
    const old = have.find((h) => key(h.name_raw) === key(t.company));
    if (t.remove) {
      if (old)
        await c.db.sql`
          update orbit.target_companies set deleted_at = ${at}::timestamptz
           where id = ${old.id}::uuid and user_id = ${c.userId}::uuid`;
      continue;
    }
    await c.save([
      {
        table: 'target_companies',
        id: old?.id ?? crypto.randomUUID(),
        row: {
          nameRaw: old?.name_raw ?? line(t.company, 300),
          ...(old ? {} : { priority: 2, status: 'researching' }),
          ...(t.status
            ? { status: t.status, ...(t.status !== old?.status ? { statusChangedAt: at } : {}) }
            : {}),
          ...(t.role ? { role: line(t.role, 300) } : {}),
          ...(t.deadline ? { deadline: line(t.deadline, 40) } : {}),
        },
      },
    ]);
  }
}
