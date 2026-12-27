import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

interface Goal {
  id: string;
  kind: string;
  title: string;
  description?: string | null;
  targets?: { organizations?: string[]; roles?: string[]; geographies?: string[] } | null;
  status: string;
  dueAt?: string | null;
}

export const getGoals = tool<Record<string, never>>({
  name: 'get_goals',
  title: 'Get goals',
  description:
    "The student's networking goals (what they are after, target companies, roles and places). Use it before suggesting who to write to.",
  input: { type: 'object', properties: {}, additionalProperties: false },
  scope: 'read',
  hints: { readOnly: true },
  async run(c) {
    const { goals } = await c.route<{ goals: Goal[] }>('/goals/list');
    if (!goals.length) return { text: 'No goals yet. update_goals can add one.' };
    return {
      text: goals
        .map((g) =>
          joined(
            `- ${line(g.title)} (${g.kind}, ${g.status}${g.dueAt ? `, by ${String(g.dueAt).slice(0, 10)}` : ''}) id ${g.id}`,
            g.description && `  ${line(g.description, 400)}`,
            g.targets?.organizations?.length &&
              `  Companies: ${g.targets.organizations.map((x) => line(x, 60)).join(', ')}`,
            g.targets?.roles?.length && `  Roles: ${g.targets.roles.map((x) => line(x, 60)).join(', ')}`,
            g.targets?.geographies?.length &&
              `  Places: ${g.targets.geographies.map((x) => line(x, 60)).join(', ')}`,
          ),
        )
        .join('\n'),
    };
  },
});
