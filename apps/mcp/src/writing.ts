/**
 * Writing to someone. The assistant writes the words; Orbit gives it what it needs to know and checks the result with
 * the app's own compose code, so a message written here follows the rules a message written in the app does.
 */
import type { MessageKind } from '@orbit/core';
import type { PathsFindResponse } from '@orbit/core/server/api';
import type { ComposeRequest } from '../../../supabase/functions/_shared/compose/compose.ts';
import {
  askChannel,
  introHopFeatures,
  introKnows,
} from '../../../supabase/functions/_shared/paths/outcomes.ts';
import { HttpError } from './db.ts';
import { findPerson, nameOf } from './network/find.ts';
import type { Call } from './tool.ts';

/** What the student wants to write, in plain words, and the app's name for it. */
export const KINDS = {
  first_message: 'first_touch',
  follow_up: 'bump',
  reply: 'reply',
  offer_times: 'schedule',
  thank_you: 'thank_you',
  check_in: 'nurture',
  reconnect: 'reengage',
  congratulate: 'congratulate',
  ask_referral: 'referral_ask',
  report_back: 'report_back',
  intro_request: 'intro_request',
} as const satisfies Record<string, MessageKind>;
export type Kind = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as Kind[];
export const kindName = (k: string): string =>
  KIND_NAMES.find((n) => KINDS[n] === k)?.replace(/_/g, ' ') ?? k.replace(/_/g, ' ');

export type Channel = 'email' | 'linkedin';

/** Which message: the same fields for asking what to know and for saving, so both are judged alike. */
export interface Wanted {
  person: string;
  kind?: Kind;
  channel?: Channel;
  /** intro_request: who the student wants to meet; `person` is the one asked */
  introduce_to?: string;
  /** reply: the message answered, else their latest */
  message_id?: string;
  /** something true about this person that the student said */
  note?: string;
}

export const WANTED_SCHEMA = {
  person: { type: 'string', maxLength: 120, description: 'Name or id. For intro_request, who is asked.' },
  kind: {
    type: 'string',
    enum: KIND_NAMES,
    description: 'What the message is. Default first_message.',
  },
  channel: {
    type: 'string',
    enum: ['email', 'linkedin'],
    description: 'Default: email when Orbit has an address, else LinkedIn.',
  },
  introduce_to: {
    type: 'string',
    maxLength: 120,
    description: 'intro_request only: who the student wants to meet (name or id).',
  },
  message_id: { type: 'string', maxLength: 60, description: 'reply only. Default: their latest message.' },
  note: {
    type: 'string',
    maxLength: 500,
    description: 'Something true about this person that the student told you, for this message.',
  },
} as const;

export interface Route {
  path: unknown;
  pathScore: number;
}

export interface Ready {
  req: ComposeRequest;
  name: string;
  /** intro_request: the route it is asked along, kept when the draft is saved */
  route?: Route;
  noEmail: boolean;
}

export async function readyToWrite(
  c: Call,
  d: Wanted,
  shared: { say?: string; group: boolean },
): Promise<Ready> {
  const w = await c.world();
  const { person: p } = await findPerson(c, d.person, w);
  const kind: MessageKind = KINDS[d.kind ?? 'first_message'];
  let channel: 'gmail' | 'linkedin' =
    d.channel === 'linkedin' || (!d.channel && !p.primaryEmail && !!(p.linkedinMemberId || p.linkedinUrl))
      ? 'linkedin'
      : 'gmail';
  let replyToMessageId: string | undefined;
  if (kind === 'reply') {
    const [m] = await c.db.sql<{ id: string; provider: string }>`
      select id, provider from orbit.messages
       where user_id = ${c.userId}::uuid and from_person_id = ${p.id}::uuid and direction = 'in'
         and provider = any(${d.channel ? [d.channel === 'email' ? 'gmail' : 'linkedin'] : ['gmail', 'linkedin']}::text[])
         and (${d.message_id ?? null}::text is not null or not coalesce(is_automated, false))
         and (${d.message_id ?? null}::text is null or id::text = ${d.message_id ?? null})
       order by sent_at desc limit 1`;
    if (!m) throw new HttpError(404, 'not_found', `There is no message from ${nameOf(p)} to answer.`);
    replyToMessageId = m.id;
    channel = m.provider as 'gmail' | 'linkedin';
  }
  const req: ComposeRequest = {
    userId: c.userId,
    personId: p.id,
    kind,
    channel,
    actor: 'user',
    ...(replyToMessageId ? { replyToMessageId } : {}),
    ...(d.note?.trim() ? { note: d.note.trim() } : {}),
    ...(shared.say?.trim() ? { brief: shared.say.trim() } : {}),
    ...(shared.group ? { outreach: true } : {}),
  };
  let route: Route | undefined;
  if (kind === 'intro_request') {
    if (!d.introduce_to)
      throw new HttpError(
        400,
        'bad_request',
        'An intro_request needs introduce_to: who the student wants to meet.',
      );
    if (!d.channel)
      req.channel = channel = await askChannel(c.db, c.userId, {
        id: p.id,
        primary_email: p.primaryEmail ?? null,
        linkedin_member_id: p.linkedinMemberId ?? null,
      });
    const { person: target } = await findPerson(c, d.introduce_to, w);
    if (target.id === p.id)
      throw new HttpError(400, 'bad_request', 'person is who is asked; introduce_to is who they introduce.');
    const [t] = await c.db.sql<{ do_not_contact: boolean }>`
      select do_not_contact from orbit.people where id = ${target.id}::uuid and user_id = ${c.userId}::uuid`;
    if (t?.do_not_contact)
      throw new HttpError(409, 'do_not_contact', `${nameOf(target)} asked not to be contacted.`);
    const found = await c.route<PathsFindResponse>('/paths/find', { target: { personId: target.id } });
    const path = found.paths.find((x) => x.firstHopId === p.id);
    route = { path: path ?? {}, pathScore: path?.p ?? 0 };
    const knows = introKnows(introHopFeatures(route.path, route.pathScore), target.id);
    req.targetPersonId = target.id;
    req.via = { introducerId: p.id, pathScore: route.pathScore, ...(knows ? { knows } : {}) };
  }
  return {
    req,
    name: nameOf(p),
    ...(route ? { route } : {}),
    noEmail: channel === 'gmail' && !p.primaryEmail,
  };
}

export const GROUP_SCHEMA = {
  type: 'boolean',
  description:
    'true: the same message going to many people, also when only one of them is passed here. Give both tools the same. Default: true for several people with say.',
} as const;

/** Whether these are one message to many people, which follows other rules than a message to one person. */
export const isGroup = (a: { group?: boolean; say?: string }, n: number): boolean =>
  a.group ?? (n > 1 && !!a.say?.trim());

/** Runs `f` over the items, a few at a time, in order. */
export async function few<T, R>(items: readonly T[], f: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) out[i] = await f(items[i]!, i);
    }),
  );
  return out;
}
