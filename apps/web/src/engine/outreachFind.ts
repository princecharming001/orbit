/**
 * Who a mass outreach could go to (docs/plan/47-outreach-commands.md §4.5, §5.1): a search, a list the student keeps,
 * or one they pasted, each person with where they stand for this channel and why someone is left out. Reads only:
 * nobody is saved, looked up or written to here (engine/outreachBatch.ts does that on the student's press).
 */
import { type GoalKind, normalizeCompany, type Person, type User } from '@orbit/core';
import type { OutreachAsk, PastedPerson } from '../chat/commands';
import { sourcingAsk, TABLE_ROWS, withNamed } from '../chat/tools/network';
import { type BatchOutreach, db } from '../db/schema';
import { mockSourcedPeople, usesMockConnectors } from '../integrations/connectorsMock';
import { isServerUser } from '../integrations/orbitApi';
import { batchCanSend, linkedInBatchReady, recipientState, stateWords } from './batch';
import { activeGoals } from './goals';
import { linkedinReachFor, messageableAmong } from './linkedinReach';
import { rememberFound } from './linkedinSearch';
import type { GroupablePerson } from './outreachGroups';
import { interpretAsk, type PeopleSearchResult, type ResultRow, runPeopleSearch } from './peopleSearch';
import { oneCardEach } from './pipelineAdd';
import { filterPeople } from './search';

export type EmailStanding =
  | 'has_address'
  /** no address yet: Orbit looks once they are picked */
  | 'to_look_up'
  /** the only address is a guess: not picked unless the student includes them */
  | 'guess';
export type LinkedInStanding =
  /** a message goes to them now */
  | 'connection'
  /** a connection request goes first, the message once they accept */
  | 'needs_request';

export interface OutreachPerson extends GroupablePerson {
  /** the row's key: what `startOutreach` and the groups name them by until they are saved */
  id: string;
  name: string;
  photoUrl?: string;
  location?: string;
  /** someone already in People */
  personId?: string;
  /** someone a search found: the server's row, or the demo's (`li:`) */
  recommendationId?: string;
  pasted?: PastedPerson;
  email?: string;
  /** the name was made from the address */
  checkName?: true;
  state: EmailStanding | LinkedInStanding | 'left_out';
  /** why they are left out, or what to know about their address */
  reason?: string;
  /** the student wrote to them and saw no reply, on a list of people they haven't talked to: only picked by hand */
  wrote?: true;
  /** picked to start with: the best ones not left out, up to how many were asked for */
  picked: boolean;
}

export type OutreachFound =
  | {
      ok: true;
      people: OutreachPerson[];
      /** the search as the people table reads it; none for a saved or a pasted list */
      result?: PeopleSearchResult;
      /** what the search could not do, in plain words */
      notes: string[];
    }
  /** the channel is not connected: nothing was searched, and `fix` is the one step */
  | { ok: false; blocked: 'gmail' | 'linkedin'; error: string; fix: { label: string; to: string } }
  | { ok: false; error: string };

const INTEGRATIONS = '/settings/integrations';
const GUESSED = 'The address is a guess';

/** Whether this channel can send at all, asked before a search is spent. */
export async function outreachBlock(
  user: Pick<User, 'id'>,
  channel: BatchOutreach['channel'],
): Promise<Extract<OutreachFound, { blocked: string }> | undefined> {
  const ready = channel === 'email' ? await batchCanSend(user) : await linkedInBatchReady(user);
  if (ready) return undefined;
  return channel === 'email'
    ? {
        ok: false,
        blocked: 'gmail',
        error: 'Connect Gmail to send email from Orbit.',
        fix: { label: 'Connect Gmail', to: INTEGRATIONS },
      }
    : {
        ok: false,
        blocked: 'linkedin',
        error: 'Connect LinkedIn to send from Orbit.',
        fix: { label: 'Connect LinkedIn', to: INTEGRATIONS },
      };
}

/** What the people are for, as the search ranks them. */
async function searchPurpose(userId: string, purpose: BatchOutreach['purpose']): Promise<GoalKind> {
  if (purpose === 'investors') return 'fundraising';
  if (purpose !== 'coffee') return 'advice';
  const kind = (await activeGoals(userId).catch(() => []))[0]?.kind;
  return kind && kind !== 'sales' ? kind : 'recruiting';
}

/** Where someone in People stands. An outreach never moves a person to the other channel. */
async function standingOf(
  user: Pick<User, 'id' | 'timezone'>,
  p: Person,
  channel: BatchOutreach['channel'],
  connected: boolean,
  now: Date,
): Promise<Pick<OutreachPerson, 'state' | 'reason'>> {
  const s = await recipientState(user, p, now, { linkedIn: true, only: channel });
  if (s.state === 'ready') {
    if (channel === 'linkedin') {
      if (connected) return { state: 'connection' };
      const { move } = await linkedinReachFor(p);
      if (move === 'wait') return { state: 'left_out', reason: 'Your request is still waiting' };
      if (move === 'accept') return { state: 'left_out', reason: 'Their request is waiting for you' };
      return { state: 'needs_request' };
    }
    if (p.emailConfidence === 'guess') return { state: 'guess', reason: GUESSED };
    const note = stateWords(s, p.firstName);
    return { state: 'has_address', ...(note ? { reason: note } : {}) };
  }
  // only an account can look an address up
  if (s.state === 'no_email' && channel === 'email' && isServerUser(user.id)) return { state: 'to_look_up' };
  return { state: 'left_out', reason: stateWords(s, p.firstName) };
}

async function fromPeople(
  user: Pick<User, 'id' | 'timezone'>,
  people: Person[],
  channel: BatchOutreach['channel'],
  now: Date,
): Promise<OutreachPerson[]> {
  const connected = await messageableAmong(people);
  return Promise.all(
    people.map(async (p) => ({
      id: p.id,
      personId: p.id,
      name: p.displayName,
      title: p.currentTitle,
      headline: p.headline,
      company: p.currentOrganizationRaw,
      school: p.school,
      location: p.location,
      photoUrl: p.photoUrl,
      email: p.primaryEmail,
      connected: connected.has(p.id),
      picked: false,
      ...(await standingOf(user, p, channel, connected.has(p.id), now)),
    })),
  );
}

/** Someone a search found who is not in People yet. */
function fromRow(r: ResultRow, channel: BatchOutreach['channel']): OutreachPerson {
  const base = {
    id: r.key,
    recommendationId: r.recommendationId,
    name: r.name,
    title: r.title,
    headline: r.headline,
    company: r.company,
    location: r.location,
    photoUrl: r.photoUrl,
    email: r.email,
    connected: !!r.connected,
    picked: false,
  };
  if (!r.recommendationId) return { ...base, state: 'left_out', reason: 'Orbit cannot save them' };
  if (channel === 'linkedin') {
    if (r.connected) return { ...base, state: 'connection' };
    return r.linkedinUrl
      ? { ...base, state: 'needs_request' }
      : { ...base, state: 'left_out', reason: 'No LinkedIn profile' };
  }
  if (r.email)
    return r.emailConfidence === 'guess'
      ? { ...base, state: 'guess', reason: GUESSED }
      : { ...base, state: 'has_address' };
  return r.emailStatus === 'not found'
    ? { ...base, state: 'left_out', reason: 'No address found' }
    : { ...base, state: 'to_look_up' };
}

/** The first ones not left out (and not a guessed address), up to how many were asked for. */
function pick(people: OutreachPerson[], count = TABLE_ROWS): OutreachPerson[] {
  let left = count;
  return people.map((p) => {
    if (p.state === 'left_out' || p.state === 'guess' || p.wrote || left <= 0) return p;
    left--;
    return { ...p, picked: true };
  });
}

/** The people on a list the student keeps: To contact, or everyone at a target company. */
async function listed(userId: string, list: NonNullable<OutreachAsk['list']>): Promise<Person[]> {
  const chats = await db.chats
    .where('userId')
    .equals(userId)
    .filter((c) => !c.archivedAt && c.stage !== 'archived')
    .toArray();
  if (list === 'to_contact') {
    const ids = oneCardEach(chats)
      .filter((c) => c.stage === 'identified')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => c.personId);
    return (await db.people.bulkGet([...new Set(ids)])).filter((p): p is Person => !!p && !p.hiddenAt);
  }
  const [people, targets] = await Promise.all([
    db.people.where('userId').equals(userId).toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
  ]);
  return filterPeople(
    people.filter((p) => p.isHuman && !p.hiddenAt),
    {
      filter: 'targets',
      sort: 'strength',
      activeChat: new Set(chats.map((c) => c.personId)),
      targetNames: new Set(targets.flatMap((t) => [normalizeCompany(t.nameRaw), t.nameRaw.toLowerCase()])),
    },
  );
}

/** Pasted addresses: someone already in People is that person; the rest are saved only on the student's press. */
async function pastedPeople(
  user: Pick<User, 'id' | 'timezone'>,
  pasted: PastedPerson[],
  now: Date,
): Promise<OutreachPerson[]> {
  const mine = await db.people.where('userId').equals(user.id).toArray();
  const byEmail = new Map<string, Person>();
  for (const p of mine)
    for (const e of [p.primaryEmail, ...(p.emails ?? [])]) if (e) byEmail.set(e.toLowerCase(), p);
  const out: OutreachPerson[] = [];
  for (const [i, row] of pasted.entries()) {
    const known = byEmail.get(row.email);
    if (known) {
      if (out.some((p) => p.personId === known.id)) continue;
      const [p] = await fromPeople(user, [known], 'email', now);
      out.push(p!);
    } else
      out.push({
        id: `pasted:${i}`,
        pasted: row,
        name: row.name,
        company: row.company,
        email: row.email,
        ...(row.checkName ? { checkName: true as const } : {}),
        state: 'has_address',
        picked: false,
      });
  }
  return out;
}

export async function sourceOutreach(
  user: User,
  ask: Pick<OutreachAsk, 'channel' | 'purpose' | 'query' | 'count' | 'list' | 'pasted'>,
  opts: { signal?: AbortSignal; now?: Date } = {},
): Promise<OutreachFound> {
  const now = opts.now ?? new Date();
  const blocked = await outreachBlock(user, ask.channel);
  if (blocked) return blocked;
  if (ask.pasted?.length)
    // everyone pasted is who they asked for, however many
    return {
      ok: true,
      people: pick(await pastedPeople(user, ask.pasted, now), ask.pasted.length),
      notes: [],
    };
  if (ask.list) {
    const people = await fromPeople(user, await listed(user.id, ask.list), ask.channel, now);
    return { ok: true, people: pick(people, ask.count), notes: [] };
  }
  if (!ask.query.trim()) return { ok: false, error: 'Say who to look for: a role, a company or a school.' };

  const purpose = await searchPurpose(user.id, ask.purpose);
  const input = { purpose, query: ask.query };
  const { form } = await interpretAsk(sourcingAsk(input));
  const result = await runPeopleSearch(user, withNamed(form, input), { signal: opts.signal, purpose });
  // the sample student has no search outside their network: made-up people stand in, on LinkedIn, where they can be
  // "sent" to (none has an address)
  const made =
    ask.channel === 'linkedin' && usesMockConnectors(user.id) && !isServerUser(user.id)
      ? mockSourcedPeople(input, 20)
      : [];
  const rows = result.rows.slice(0, TABLE_ROWS - made.length);
  const saved = (await db.people.bulkGet(rows.flatMap((r) => r.personId ?? []))).filter(
    (p): p is Person => !!p,
  );
  const known = new Map((await fromPeople(user, saved, ask.channel, now)).map((p) => [p.personId!, p]));
  const people: OutreachPerson[] = [];
  for (const r of rows) {
    const k = r.personId ? known.get(r.personId) : undefined;
    if (k) people.push(r.wrote ? { ...k, wrote: true, reason: k.reason ?? 'You wrote, no reply yet' } : k);
    else if (!r.personId) people.push(fromRow(r, ask.channel));
  }
  for (const m of made) {
    const id = rememberFound(m.found);
    people.push({
      id,
      recommendationId: id,
      name: m.found.name,
      title: m.title,
      company: m.org,
      location: m.location,
      connected: false,
      state: 'needs_request',
      picked: false,
    });
  }
  return {
    ok: true,
    people: pick(people, ask.count),
    result: { ...result, rows },
    notes: [...result.notes, ...(result.outsideMessage ? [result.outsideMessage] : [])],
  };
}
