/**
 * The first load: from the end of setup until everything the student connected is in, Orbit is covered by one calm
 * screen that says how many minutes are left (components/sync/FirstLoad.tsx). This is what it knows, with no React in
 * it: whether it is up, how long is left, and what each student's browser remembers of it.
 *
 * How long is left is worked out from where the import stands (state/readiness.ts), how many people are in and how
 * long the step has run. LinkedIn does not say how many connections there are before they are read, so the numbers
 * start from what a real first import took (Dec 2026, about 1,000 people): 2 minutes before LinkedIn sent anyone, then
 * 500 people a minute, then 4 minutes of messages. Gmail takes a minute or two beside it.
 */
import type { Readiness, ReadyStep } from '@orbit/core';
import { keepHere, readHere } from '../engine/onDevice';

const MIN = 60_000;
/** setup finished longer ago than this is not a first load any more, whatever is still coming in */
export const NEW_FOR_MS = 24 * 60 * MIN;
/** a wait longer than this, said or lived through, comes with a way in */
export const LONG_MIN = 15;
/** nobody in after this long: something is wrong with LinkedIn, and there is a way in */
export const NOBODY_MIN = 5;

const START_MIN = 2;
const PEOPLE_A_MIN = 500;
const USUAL_PEOPLE = 1000;

export interface FirstLoadMark {
  /** when it began, ms */
  at: number;
  /** `ready`: it stayed until everything was in; `left`: the student went in before */
  done?: 'ready' | 'left';
  /** when each source's step began here, ms */
  li?: { step: string; at: number };
  mail?: { step: string; at: number };
  /** the minutes last said, and when */
  left?: { min: number; at: number };
}

const key = (userId: string) => `orbit:first-load:${userId}`;

export function readMark(userId: string): FirstLoadMark | undefined {
  try {
    const m = JSON.parse(readHere(key(userId)) ?? 'null') as FirstLoadMark | null;
    return typeof m?.at === 'number' ? m : undefined;
  } catch {
    return undefined;
  }
}
export const keepMark = (userId: string, m: FirstLoadMark) => keepHere(key(userId), JSON.stringify(m));

/** Setup is done: what is still coming in is waited for. Called on the way out of setup, before the app is drawn. */
export function beginFirstLoad(userId: string, now = Date.now()): void {
  if (!readMark(userId)) keepMark(userId, { at: now });
}

/** Still the first load for this student here: begun or set up in the last day (on another device, say), not over. */
export function firstLoadDue(
  user: { id: string; onboardingCompletedAt?: string | null } | null | undefined,
  now = Date.now(),
): boolean {
  if (!user?.onboardingCompletedAt) return false;
  const m = readMark(user.id);
  if (m?.done) return false;
  const since = now - (m?.at ?? Date.parse(user.onboardingCompletedAt));
  return since < NEW_FOR_MS;
}

let covering = false;
/** The cover is over the page, or on its way there (or no longer is). */
export function setCovering(is: boolean): void {
  covering = is;
}
export const isCovering = () => covering;
/** The cover says "Orbit is ready", or has said it, so nothing says it a second time. */
export const firstLoadTells = (userId: string | undefined | null): boolean =>
  covering || (!!userId && readMark(userId)?.done === 'ready');

/**
 * The import without a LinkedIn sign-in that was started and never finished: the server keeps that account as
 * "connecting", which readiness reads as people on their way, and nobody is.
 */
export function waitingOn(r: Readiness, linkedinNeverConnected: boolean): Readiness {
  if (!linkedinNeverConnected) return r;
  const steps = r.steps.filter((s) => !s.key.startsWith('linkedin'));
  const sources = steps.filter((s) => s.key !== 'network');
  if (!sources.length) return { ...r, steps: [], state: 'nothing' };
  if (sources.some((s) => s.state === 'problem')) return { ...r, steps, state: 'problem' };
  return { ...r, steps, state: sources.every((s) => s.state === 'done') ? 'ready' : 'usable' };
}

const step = (r: Readiness, k: ReadyStep['key']) => r.steps.find((s) => s.key === k);
/** What a source is on now: its first step not done. Undefined when it is all in, or was never connected. */
const onNow = (r: Readiness, source: 'linkedin' | 'email') =>
  r.steps.find((s) => s.key.startsWith(source) && s.state !== 'done');

/** What is left of a step that usually takes `usual`: once it runs over, a quarter of what it has taken so far. */
const rest = (usual: number, spent: number) => Math.max(usual - spent, spent / 4, 0.5);
const messagesTake = (people: number) => Math.min(15, Math.max(1.5, (4 * people) / 1000));

function linkedinLeft(on: ReadyStep, people: number, spent: number): number {
  if (on.key === 'linkedin_messages') return rest(messagesTake(people), spent);
  if (!people) return rest(START_MIN, spent) + USUAL_PEOPLE / PEOPLE_A_MIN + messagesTake(USUAL_PEOPLE);
  // the more are in, the more there probably are
  const all = people < USUAL_PEOPLE * 0.8 ? USUAL_PEOPLE : people * 1.25;
  return (all - people) / PEOPLE_A_MIN + messagesTake(all);
}

function mailLeft(on: ReadyStep, spent: number): number {
  if (on.key === 'email_recent') return rest(1, spent) + 1;
  const share = on.share ?? 0;
  // far enough in to go by its own pace
  if (share > 0.05 && spent > 0.25) return Math.min(120, (spent * (1 - share)) / share);
  return rest(1.5, spent);
}

/** The next mark: the step each source is on, and the minutes left. LinkedIn and Gmail are read side by side. */
export function nextMark(m: FirstLoadMark, r: Readiness, people: number, now = Date.now()): FirstLoadMark {
  const track = (was: FirstLoadMark['li'], on: ReadyStep | undefined) =>
    !on ? undefined : was?.step === on.key ? was : { step: on.key, at: now };
  const liOn = onNow(r, 'linkedin');
  const mailOn = onNow(r, 'email');
  const li = track(m.li, liOn);
  const mail = track(m.mail, mailOn);
  const spent = (t: { at: number }) => Math.max(0, now - t.at) / MIN;
  const min = Math.max(
    liOn && li ? linkedinLeft(liOn, people, spent(li)) : 0,
    mailOn && mail ? mailLeft(mailOn, spent(mail)) : 0,
  );
  return { ...m, li, mail, left: { min: said(m.left, min, now), at: now } };
}

/**
 * The minutes to say: they run down with the clock and come down sooner when the import is ahead. They go up only when
 * it is behind by more than two minutes, so the number never flickers and never sticks at a wrong one either.
 */
function said(was: FirstLoadMark['left'], min: number, now: number): number {
  if (!was) return min;
  const ran = Math.max(0.5, was.min - (now - was.at) / MIN);
  return min > ran + 2 ? min : Math.min(ran, min);
}

/** Whole minutes, never none: "1" until it is there. */
export const minutesLeft = (m: FirstLoadMark, now = Date.now()): number =>
  m.left ? Math.max(1, Math.ceil(m.left.min - (now - m.left.at) / MIN)) : 1;

/** A wait this long comes with a way in: said to be long, already long, or nobody has come at all. */
export function mayGoIn(m: FirstLoadMark, r: Readiness, people: number, now = Date.now()): boolean {
  const here = (now - m.at) / MIN;
  return (
    r.state === 'problem' ||
    here > LONG_MIN ||
    minutesLeft(m, now) > LONG_MIN ||
    (!people && here > NOBODY_MIN && step(r, 'linkedin_people')?.state === 'working')
  );
}

/** Why there is a wait and how they hear it is over, in Orbi's words; only the ways that are set up and switched on. */
export function orbiLine(
  n:
    | {
        contact: { email: string | null; phone: string | null; emailOn: boolean; smsOn: boolean };
        emailAvailable: boolean;
        smsAvailable: boolean;
      }
    | undefined,
): string {
  const email = !!n && n.emailAvailable && n.contact.emailOn && !!n.contact.email;
  const text = !!n && n.smsAvailable && n.contact.smsOn && !!n.contact.phone;
  const told =
    email || text
      ? `You'll get ${[email && 'an email', text && 'a text'].filter(Boolean).join(' and ')}`
      : "I'll open Orbit";
  return `I'm syncing all your contacts, so it'll take a bit. ${told} when we're done.`;
}

/** The walkthrough opens the moment the cover lifts, so it is put together behind it, once it is nearly time. */
let near = false;
const nearListeners = new Set<() => void>();
export function setNearlyDone(is: boolean): void {
  if (is === near) return;
  near = is;
  if (is) for (const l of nearListeners) l();
}
export const nearlyDone = () => near;
export function onNearlyDone(fn: () => void): () => void {
  nearListeners.add(fn);
  return () => {
    nearListeners.delete(fn);
  };
}
