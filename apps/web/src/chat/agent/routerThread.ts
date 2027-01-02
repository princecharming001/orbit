import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { readClarify } from '../clarify';
import type { ChatAction, ChoiceOption, ResultEnvelope } from '../types';
import type { NextStep } from '../ui/cards/parts';
import {
  readChoices,
  readCompany,
  readConfirm,
  readDraft,
  readDrafts,
  readList,
  readPeople,
  readPerson,
  readPipeline,
  readRoutes,
  readRoutesMany,
  readSkipped,
  readText,
} from '../ui/cards/shapes';
import { cardSteps } from '../ui/cards/steps';
import { isOrbitNote } from './orbitNote';
import { mentioned } from './routerMore';
import type { ChatStore } from './store';

/**
 * What the conversation so far shows, for the no-key router: the person it is about, the last list of people, the
 * drafts just made or shown, the target of the last routes, the last card's next steps and a confirmation waiting
 * for Approve. With it the router can follow "write to her", "draft to the top 3", "send the first", "make it
 * shorter", "and Dan?", "do it" or "ask Maya" the way a person would, instead of reading each message alone.
 */
export interface PersonRef {
  id: string;
  name: string;
}

export interface ThreadContext {
  /** the one person the conversation is about now */
  focus?: PersonRef;
  /** the last list of people shown, in the order shown */
  list?: PersonRef[];
  /** the newest thing shown was the list, not one person ("write to them" means all of them) */
  listIsNewest?: boolean;
  /** the drafts made or shown last, in order, with the text of each */
  drafts?: { id: string; personId: string; name: string; status: string; body: string; subject?: string }[];
  /** the person the last routes were found to */
  target?: PersonRef;
  /** other people the last few cards were about (the routes' target, who a draft is for), when they are not the focus */
  others?: PersonRef[];
  /** the last search table, for "show more" and "the others" */
  table?: { setId: string };
  /** the last search found one person, said in a sentence: "show more" then looks past the student's own people */
  onlyOne?: { setId: string; ask: string; person: PersonRef; newPeople?: boolean };
  /** the first hops of the last routes, best first */
  introducers?: string[];
  /** the last card's next steps (what "do it" means) */
  steps?: NextStep[];
  /** the last card's tap-to-answer pills */
  choices?: ChoiceOption[];
  /** the words of every pill this conversation has offered, so the same nudge is not made twice */
  offered?: string[];
  /** a confirmation waiting for Approve */
  pending?: { id: string; tool: string };
  /** the kind of the newest card ("yes" after a draft means send it) */
  lastKind?: string;
  /** the last tool and its input, to ask the same about someone else ("and Dan?") */
  last?: { tool: string; input: Record<string, unknown> };
  /** what the student last typed before this message ("write to Priya"), so "the first one" keeps its meaning */
  said?: string;
  /** the person the newest card just added by hand: the next short answer says where they met */
  justAdded?: PersonRef;
}

const LOOK_BACK = 8;

export async function threadContextFor(store: ChatStore, conversationId: string): Promise<ThreadContext> {
  const [all, messages] = await Promise.all([store.actions(conversationId), store.messages(conversationId)]);
  // newest first: by time, then by the message each run belongs to (runs in one second share a time); a confirmation
  // the registry stored sits with the run that asked for it
  const seq = new Map(messages.map((m) => [m.id, m.seq]));
  const askedBy = new Map(
    all.flatMap((a) => (a.envelope?.confirmationId ? [[a.envelope.confirmationId, a]] : [])),
  );
  const order = (a: ChatAction) => seq.get(a.messageId ?? askedBy.get(a.id)?.messageId ?? '') ?? -1;
  const actions = all
    .filter((a) => a.status === 'done' || a.status === 'pending')
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) ||
        order(b) - order(a) ||
        (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0),
    )
    .slice(0, LOOK_BACK);
  const out: ThreadContext = {};
  const offered = all.flatMap((a) =>
    a.envelope?.kind === 'choices' ? readChoices(a.envelope.data).map((c) => c.message) : [],
  );
  if (offered.length) out.offered = offered;
  // the person the student's last message named, when no card since then has been about anyone ("should I email
  // Marcus again?" then "ok, follow up with him")
  const current = messages.at(-1)?.role === 'user' ? messages.at(-1) : undefined;
  const lastSaid = [...messages]
    .reverse()
    .find((m) => m.role === 'user' && !m.meta && !isOrbitNote(m) && m !== current);
  const saidText = (Array.isArray(lastSaid?.content) ? lastSaid.content : [])
    .map((b: { type?: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : ''))
    .join(' ')
    .trim();
  if (saidText) out.said = saidText.slice(0, 300);
  const spoken = async (): Promise<PersonRef | undefined> => {
    const text = saidText;
    if (!text || !lastSaid) return undefined;
    const people = (await allPeople(lastSaid.userId)).filter((p) => p.isHuman && !p.hiddenAt);
    const m = mentioned(text, people);
    return m.person ? { id: m.person.id, name: m.person.displayName } : undefined;
  };
  if (!actions.length) {
    const p = await spoken();
    if (p) out.focus = p;
    return out;
  }
  const nameOf = async (id: string) => {
    const p = await db.people.get(id);
    return p ? { id, name: p.displayName } : undefined;
  };
  const newest = actions[0]!;
  if (newest.status === 'pending') out.pending = { id: newest.id, tool: newest.toolName };
  // the newest card answered: its next steps and pills are what "do it" or "the second one" mean
  const shown = actions.find((a) => a.status === 'done' && a.envelope);
  if (shown?.envelope) {
    out.lastKind = shown.envelope.kind;
    if (shown.toolName === 'add_person') {
      const added = readPerson(shown.envelope.data);
      if (added) out.justAdded = { id: added.person.id, name: added.person.displayName };
    }
    out.steps = cardSteps(shown.toolName, shown.envelope);
    if (shown.envelope.kind === 'choices') out.choices = readChoices(shown.envelope.data);
    if (isRunnable(shown))
      out.last = { tool: shown.toolName, input: (shown.input ?? {}) as Record<string, unknown> };
  }
  // the people the newest cards were about besides the focus: "him" is then not obviously the focus
  const nearby: PersonRef[] = [];
  for (const [at, a] of actions.entries()) {
    const env = a.envelope;
    if (!env) continue;
    const refs = await peopleIn(a, env, nameOf);
    if (at < NEARBY && refs.one) nearby.push(refs.one);
    // a search table among the newest cards: "show more", "the others" and "why" are about it
    if (!out.table && !out.onlyOne && at < NEARBY && env.kind === 'text') out.onlyOne = onlyOneOf(env.data);
    if (!out.table && !out.onlyOne && at < NEARBY && env.kind === 'people_table') {
      const setId = tableOf(env.data).setId;
      if (setId) out.table = { setId };
    }
    if (!out.list && refs.list && refs.list.length > 1) {
      out.list = refs.list;
      if (!out.focus) out.listIsNewest = true;
    }
    if (!out.focus && refs.one) out.focus = refs.one;
    if (!out.drafts) {
      const drafts = await draftsIn(env);
      if (drafts.length) out.drafts = drafts;
    }
    if (!out.target && (a.toolName === 'find_routes' || a.toolName === 'get_mutual_connections')) {
      const r = readRoutes(env.data);
      if (r.to) out.target = { id: r.to.id, name: r.to.displayName };
      const firsts = r.routes.map((x) => x.names[0]).filter((n): n is string => !!n && n !== 'someone');
      const warm = r.warmIntros.map((w) => w.introducer);
      const mutuals = readPeople(env.data).map((p) => p.person.displayName);
      out.introducers = [...new Set([...firsts, ...warm, ...mutuals])];
      if (at < NEARBY && out.target) nearby.push(out.target);
    }
    if (out.focus && out.list && out.drafts) break;
  }
  // the newest turn said something without a card about anyone: the name in the student's words is the focus
  const newestMessage = actions[0]!.messageId;
  const lastUserSeq = lastSaid?.seq ?? -1;
  if (!out.focus || (seq.get(newestMessage ?? '') ?? -1) < lastUserSeq) {
    const p = await spoken();
    if (p) out.focus = p;
  }
  const seen = new Set(out.focus ? [out.focus.id] : []);
  const others = [...nearby, ...(out.drafts ?? []).slice(0, 3).map((d) => ({ id: d.personId, name: d.name }))]
    .filter((p) => p.name && !seen.has(p.id) && !!seen.add(p.id))
    .slice(0, 2);
  if (others.length && out.focus) out.others = others;
  return out;
}

/** How many of the newest cards count as "just now" for who a pronoun may mean. */
const NEARBY = 3;

/** A search table's own data, as the card reads it (the rows sit under `ui` when the result carries more). */
function tableOf(d: unknown): {
  setId?: string;
  rows: { person?: { id?: string; displayName?: string }; band?: string }[];
  fallback: unknown[];
} {
  const o = d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  const ui = o.ui && typeof o.ui === 'object' ? (o.ui as Record<string, unknown>) : o;
  return {
    setId: typeof ui.setId === 'string' ? ui.setId : undefined,
    rows: Array.isArray(ui.rows) ? (ui.rows as never[]) : [],
    fallback: Array.isArray(ui.fallback) ? ui.fallback : [],
  };
}

/** The one person a search found, when it was answered in a sentence. */
export function onlyOneOf(d: unknown): ThreadContext['onlyOne'] {
  const ui = (d as { ui?: { onlyOne?: unknown } } | null)?.ui;
  const o = ui?.onlyOne as
    | { person?: { id?: string; displayName?: string }; setId?: string; ask?: string; newPeople?: boolean }
    | undefined;
  if (!o?.person?.id || !o.person.displayName || !o.setId || !o.ask) return undefined;
  return {
    setId: o.setId,
    ask: o.ask,
    person: { id: o.person.id, name: o.person.displayName },
    ...(o.newPeople ? { newPeople: true } : {}),
  };
}

/** A tool whose input names one person, so the same question can be asked about someone else. */
function isRunnable(a: ChatAction): boolean {
  const input = a.input as Record<string, unknown> | undefined;
  return !!input && typeof input.personId === 'string';
}

async function peopleIn(
  a: ChatAction,
  env: ResultEnvelope,
  nameOf: (id: string) => Promise<PersonRef | undefined>,
): Promise<{ one?: PersonRef; list?: PersonRef[] }> {
  const d = env.data;
  const input = (a.input ?? {}) as Record<string, unknown>;
  const ref = (p: { id: string; displayName: string }) => ({ id: p.id, name: p.displayName });
  switch (env.kind) {
    case 'person': {
      const r = readPerson(d);
      return r ? { one: ref(r.person) } : {};
    }
    case 'people': {
      const list = readPeople(d).map((p) => ref(p.person));
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'people_table': {
      // a search's table: the people it lists, in the order shown (a fallback table lists its sections' people)
      const t = tableOf(d);
      const fromFallback = t.fallback.flatMap((f) => {
        const rows = (f as { rows?: unknown }).rows;
        return Array.isArray(rows) ? (rows as typeof t.rows) : [];
      });
      const rows = t.rows.length ? t.rows.filter((r) => r.band !== 'no') : fromFallback;
      const list: PersonRef[] = [];
      for (const r of rows) {
        const id = r.person?.id;
        if (id && r.person?.displayName && !list.some((x) => x.id === id))
          list.push({ id, name: r.person.displayName });
        if (list.length >= 10) break;
      }
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'list': {
      // find_people: the people the student knows lead the list, so "the second one" is the second shown
      const lead: PersonRef[] = [];
      for (const it of readList(d).items) {
        if (!it.known) break;
        lead.push({ id: it.known, name: it.person?.name ?? it.text.split(',')[0]! });
      }
      return lead.length === 1 ? { one: lead[0] } : { list: lead };
    }
    case 'clarify': {
      // "which Keiko?": "the second one" is the second option (plan 37)
      const c = readClarify(d);
      return c?.about === 'person' ? { list: c.options.map((o) => ({ id: o.id, name: o.label })) } : {};
    }
    case 'pipeline': {
      const list = readPipeline(d).items.map((i) => ref(i.person));
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'company': {
      const list = readCompany(d).people.map(ref);
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'routes': {
      const to = readRoutes(d).to;
      const mutuals = readPeople(d).map((p) => ref(p.person));
      return { one: to ? ref(to) : undefined, list: mutuals.length > 1 ? mutuals : undefined };
    }
    case 'routes_many': {
      const list = readRoutesMany(d).map((r) => ref(r.to!));
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'drafts': {
      const ids = await Promise.all(readDrafts(d).map((r) => db.outbound.get(r.id)));
      const list = (await Promise.all(ids.filter((o) => !!o).map((o) => nameOf(o!.personId)))).filter(
        (p): p is PersonRef => !!p,
      );
      return list.length === 1 ? { one: list[0] } : { list };
    }
    case 'draft': {
      const r = readDraft(d);
      const row = r ? await db.outbound.get(r.draftId) : undefined;
      const one = row ? await nameOf(row.personId) : undefined;
      return { one };
    }
    case 'needs_confirmation': {
      const c = readConfirm(d);
      if (c.person) return { one: ref(c.person) };
      const row = c.draftId ? await db.outbound.get(c.draftId) : undefined;
      if (row) return { one: await nameOf(row.personId) };
      break;
    }
    case 'text': {
      const t = readText(d);
      const p = t.writeTo ?? t.wait?.person;
      if (p) return { one: ref(p) };
      const only = onlyOneOf(d);
      if (only) return { one: only.person };
      break;
    }
    default:
      break;
  }
  // the tool's own input names the person (a move, a note, a hide, a draft that was skipped)
  if (typeof input.personId === 'string') {
    const one = await nameOf(input.personId);
    if (one) return { one };
  }
  if (Array.isArray(input.personIds)) {
    const list = (await Promise.all(input.personIds.map((id) => nameOf(String(id))))).filter(
      (p): p is PersonRef => !!p,
    );
    return list.length === 1 ? { one: list[0] } : { list };
  }
  const skipped = readSkipped(d);
  if (skipped.length === 1) {
    const p = await db.people
      .toCollection()
      .filter((x) => x.displayName === skipped[0]!.name)
      .first();
    if (p) return { one: { id: p.id, name: p.displayName } };
  }
  return {};
}

async function draftsIn(env: ResultEnvelope): Promise<NonNullable<ThreadContext['drafts']>> {
  const ids =
    env.kind === 'draft'
      ? [readDraft(env.data)?.draftId]
      : env.kind === 'drafts'
        ? readDrafts(env.data).map((r) => r.id)
        : env.kind === 'needs_confirmation'
          ? [readConfirm(env.data).draftId]
          : [];
  const out: NonNullable<ThreadContext['drafts']> = [];
  for (const id of ids) {
    if (!id) continue;
    const o = await db.outbound.get(id);
    if (!o) continue;
    const p = await db.people.get(o.personId);
    out.push({
      id: o.id,
      personId: o.personId,
      name: p?.displayName ?? '',
      status: o.status,
      body: o.bodyFinal ?? o.bodyDraft ?? '',
      subject: o.subject ?? undefined,
    });
  }
  return out;
}
