/**
 * /email and /linkedin (docs/plan/47-outreach-commands.md §4.4): one tool that finds who a mass outreach could go to
 * and hands the card everything it needs. It only reads: nobody is saved, looked up or written to until the student
 * presses a button on the card. The command runs it (chat/agent/index.ts); the model is never offered it.
 */
import { type OutreachPerson, sourceOutreach } from '../../engine/outreachFind';
import type { PeopleSearchResult } from '../../engine/peopleSearch';
import { z } from '../../zod';
import type { OutreachAsk } from '../commands';
import { type AnyTool, defineTool, err, ok, toModel } from './_shared';

/** What the card reads: the ask, and the people found or the one step before anyone can be. */
export interface OutreachData {
  ask: OutreachAsk;
  people: OutreachPerson[];
  /** the search as the people table reads it; none for a saved or a pasted list */
  result?: PeopleSearchResult;
  /** what the search could not do, in plain words */
  notes: string[];
  /** the channel is not connected, so nothing was searched */
  blocked?: { error: string; fix: { label: string; to: string } };
}

const plural = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

const pastedPerson = z.object({
  email: z.string().max(320),
  name: z.string().max(200),
  company: z.string().max(200).optional(),
  checkName: z.literal(true).optional(),
});

export const outreachTool = defineTool({
  name: 'outreach',
  kind: 'write',
  description:
    'Call this when the student types /email or /linkedin with who they want to reach: it finds the people and opens the card where they choose who gets what, read a sample for each group, and send. It saves and sends nothing by itself.',
  input: z.object({
    channel: z.enum(['email', 'linkedin']).describe('How they are reached.'),
    purpose: z.enum(['coffee', 'investors', 'beta', 'other']).describe('What the student wants from them.'),
    query: z.string().max(4_000).describe("Who to look for, in the student's words. Empty for a list."),
    count: z.number().int().min(1).max(40).optional().describe('How many they asked for.'),
    list: z.enum(['to_contact', 'targets']).optional().describe('A list the student already keeps.'),
    pasted: z.array(pastedPerson).max(500).optional().describe('The people in a pasted list.'),
    message: z
      .string()
      .max(8_000)
      .optional()
      .describe('The whole message, when it names groups and what each one gets.'),
    title: z.string().max(200).describe("The conversation's name."),
    turn: z.string().max(8_000).describe('The message as it is kept.'),
  }),
  capabilities: ['source_find'],
  progress: 'Finding people',
  async execute(input, ctx) {
    const ask = input as OutreachAsk;
    const found = await sourceOutreach(ctx.user, ask, { signal: ctx.signal, now: ctx.now });
    if (!found.ok) {
      if (!('blocked' in found)) return err(found.error);
      const data: OutreachData = {
        ask,
        people: [],
        notes: [],
        blocked: { error: found.error, fix: found.fix },
      };
      return ok('outreach', data, { blocked: found.error }, found.error);
    }
    const data: OutreachData = {
      ask,
      people: found.people,
      ...(found.result ? { result: { ...found.result, setId: undefined } } : {}),
      notes: found.notes,
    };
    const picked = found.people.filter((p) => p.picked);
    return ok(
      'outreach',
      data,
      { found: found.people.length, picked: picked.length, who: picked.slice(0, 10).map((p) => p.name) },
      found.people.length
        ? `Found ${plural(found.people.length)}. Nothing is sent until you press Send.`
        : 'No one matched that.',
    );
  },
  toModel,
});

export const outreachTools: AnyTool[] = [outreachTool];

/** The envelope's data as the card reads it, or nothing when it is not one. */
export function readOutreachData(d: unknown): OutreachData | undefined {
  const ui = (d as { ui?: unknown } | undefined)?.ui as Partial<OutreachData> | undefined;
  if (!ui?.ask?.channel || !Array.isArray(ui.people)) return undefined;
  return { ...ui, notes: ui.notes ?? [] } as OutreachData;
}
