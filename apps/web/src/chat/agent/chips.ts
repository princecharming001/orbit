import { db } from '../../db/schema';
import type { ChipSpec, ToolSpec } from '../types';
import { CHIPS } from './chipList';
import { routePick, WHO_TODAY_LEAD } from './routePick';
import { SETUP_CHIPS } from './setupChips';

export {
  CHIPS,
  chipRows,
  HOME_CHIP_IDS,
  homeChips,
  STARTER_MESSAGE_CHIPS,
  starterChips,
} from './chipList';
export { SETUP_CHIPS };

/** The setup chips whose tool exists in this registry. */
export function setupChipsFor(registry: ReadonlyMap<string, ToolSpec>): ChipSpec[] {
  return SETUP_CHIPS.filter((c) => !!registry.get(c.tool)?.input.safeParse(c.input).success);
}

/** What a chip runs once its resolver looked at the data. `lead` is said before the result. */
export interface ChipRun {
  tool: string;
  input: Record<string, unknown>;
  lead?: string;
}

type Resolver = (userId: string, now: Date) => Promise<ChipRun | undefined>;

const DAY = 86_400_000;

/** The person with the newest open thank-you card, else the most recent finished chat. */
const thankYou: Resolver = async (userId) => {
  const card = (
    await db.suggestions
      .where('userId')
      .equals(userId)
      .filter((s) => s.kind === 'thank_you' && s.status === 'pending' && !!s.personId)
      .toArray()
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const personId =
    card?.personId ??
    (
      await db.chats
        .where('userId')
        .equals(userId)
        .filter((c) => c.stage === 'completed')
        .toArray()
    ).sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))[0]?.personId;
  if (personId) return { tool: 'create_draft', input: { personId, kind: 'thank_you' } };
  return {
    tool: 'list_pipeline',
    input: { stage: 'completed' },
    lead: 'Nobody is waiting on a thank-you from you right now.',
  };
};

/** The open target companies, top priority first: one runs at once, several are offered as choices to tap. The same
 * words typed read the same way (routePick.ts). */
const route: Resolver = async (userId) =>
  routePick(
    (await db.targetCompanies.where('userId').equals(userId).toArray()).map((t) => ({
      name: t.nameRaw,
      priority: t.priority,
      closed: t.status === 'closed',
    })),
  );

const NOTE_HOW = 'Or use the + button, then Add a note.';

/** The person from the most recent chat that already happened, so the note page opens on them. */
const addNote: Resolver = async (userId, now) => {
  const recent = (
    await db.events
      .where('userId')
      .equals(userId)
      .filter(
        (e) =>
          e.status !== 'cancelled' &&
          !!e.chatId &&
          new Date(e.startAt).getTime() <= now.getTime() &&
          new Date(e.startAt).getTime() > now.getTime() - 7 * DAY,
      )
      .toArray()
  ).sort((a, b) => b.startAt.localeCompare(a.startAt))[0];
  const chat = recent?.chatId ? await db.chats.get(recent.chatId) : undefined;
  const person = chat ? await db.people.get(chat.personId) : undefined;
  if (person)
    return {
      tool: 'open_page',
      input: { page: 'add_note', personId: person.id },
      lead: `Type what you talked about here, like: note about ${person.firstName}: she suggested the platform team. ${NOTE_HOW}`,
    };
  return {
    tool: 'open_page',
    input: { page: 'add_note' },
    lead: `Type what you talked about here, like: note about Priya: she suggested the platform team. ${NOTE_HOW}`,
  };
};

/** The person of the next booked chat. */
const prep: Resolver = async (userId, now) => {
  const next = (
    await db.events
      .where('userId')
      .equals(userId)
      .filter((e) => e.status !== 'cancelled' && !!e.chatId && new Date(e.startAt).getTime() > now.getTime())
      .toArray()
  ).sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  const chat = next?.chatId ? await db.chats.get(next.chatId) : undefined;
  if (chat) return { tool: 'get_person', input: { personId: chat.personId, include: ['prep', 'facts'] } };
  return {
    tool: 'list_pipeline',
    input: { stage: 'scheduled' },
    lead: 'No chat is booked yet, so there is nothing to prep. These are the chats already scheduled.',
  };
};

/** "Who should I message today": the brief, with a line that says what it is. */
const whoToday: Resolver = async () => ({ tool: 'get_today_brief', input: {}, lead: WHO_TODAY_LEAD });

export const CHIP_RESOLVERS: Record<string, Resolver> = {
  'who-today': whoToday,
  'thank-you': thankYou,
  route,
  'add-note': addNote,
  prep,
};

/** The chips whose tool exists in this registry and accepts the chip's input. */
export function chipsFor(registry: ReadonlyMap<string, ToolSpec>): ChipSpec[] {
  return CHIPS.filter((c) => {
    const spec = registry.get(c.tool);
    return !!spec && spec.input.safeParse(c.input).success;
  });
}

/**
 * What a chip runs right now: the resolver's pick when it names a tool the registry has and an input that tool
 * accepts, else the chip's own tool and input.
 */
export async function resolveChip(
  chip: ChipSpec,
  registry: ReadonlyMap<string, ToolSpec>,
  userId: string,
  now: Date,
): Promise<ChipRun> {
  const fallback: ChipRun = { tool: chip.tool, input: chip.input };
  const resolver = CHIP_RESOLVERS[chip.id];
  if (!resolver) return fallback;
  try {
    const run = await resolver(userId, now);
    const spec = run && registry.get(run.tool);
    if (run && spec?.input.safeParse(run.input).success) return run;
  } catch {
    // a lookup failed: the chip still runs its own tool
  }
  return fallback;
}
