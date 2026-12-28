/**
 * How Orbit is used, counted (docs/plan/57-posthog.md): which screens open and which steps are reached, never what
 * anyone wrote or who it was to. Off unless the build has a PostHog key, and then only for a visitor who is not
 * signed in and for a signed-in Orbit account. A profile kept in this browser and the demo are never counted.
 *
 * `EVENTS` is the whole list of what can be sent, with every value each part may have. The same list is held against
 * each event on its way out (`cleanEvent`), so a name, an address, an id or a web address has no way through, not even
 * by a mistake elsewhere. Nothing here throws, and nothing here loads the SDK until it is needed (`pump`).
 */
import type { MessageKind } from '@orbit/core';
import { postHogHost, postHogKey } from './postHogConfig';
import type { CaptureResult } from './postHogSdk';

/** Orbit's pages. One not here is "/other"; the parts that say who or what (":id") are sent just like that. */
export const PAGES = [
  '/',
  '/welcome',
  '/api',
  '/login',
  '/remove-me',
  '/email/stop',
  '/onboarding/:step',
  '/people',
  '/people/:id',
  '/companies/:id',
  '/map',
  '/discover',
  '/roles',
  '/comments',
  '/friends',
  '/friends/join/:code',
  '/inbox',
  '/chats',
  '/notes/new',
  '/send',
  '/settings',
  '/settings/:section',
  '/connect',
  '/connect/send/:id',
  '/extension',
  '/other',
] as const;
export type Page = (typeof PAGES)[number];
/** Addresses that only pass through to another page: the page they end on is the one counted. */
export const PASSING = [
  '/today',
  '/pipeline',
  '/drafts',
  '/auth/done',
  '/auth/app',
  // the owner's tour, which opens on the pages it shows
  '/walkthrough',
  // plain pages outside the app, with no code of Orbit's on them
  '/about',
  '/privacy',
  '/terms',
];

const YES_NO = [true, false] as const;
const DRAFT_KINDS = [
  'outreach',
  'bump',
  'schedule',
  'thank_you',
  'nurture',
  'congratulate',
  'referral_ask',
  'intro_request',
  'reply',
  'report_back',
  'first_touch',
  'warm_first_touch',
  'forwardable_blurb',
  'forward_intro',
  'reengage',
] as const satisfies readonly MessageKind[];

export const EVENTS = {
  $pageview: { page: PAGES },
  app_opened: {},
  landing_viewed: {},
  sign_in_started: {},
  signed_in: { new_account: YES_NO },
  onboarding_step_viewed: {
    step: ['welcome', 'you', 'goals', 'companies', 'pay', 'mail', 'linkedin', 'phone', 'ready'],
  },
  onboarding_finished: {},
  membership_viewed: {},
  checkout_started: {},
  membership_started: { how: ['paid', 'code'] },
  google_account_added: {},
  linkedin_connected: {},
  import_finished: {},
  person_opened: {},
  draft_made: { kind: DRAFT_KINDS, channel: ['gmail', 'linkedin'] },
  message_approved: { channel: ['gmail', 'linkedin'] },
  intro_asked: { through: ['contact', 'friend'] },
  chat_asked: {},
} as const satisfies Record<string, Record<string, readonly (string | boolean)[]>>;
export type EventName = keyof typeof EVENTS;
type Parts<E extends EventName> = {
  [K in keyof (typeof EVENTS)[E]]: (typeof EVENTS)[E][K] extends readonly (infer V)[] ? V : never;
};

/** What PostHog's own code adds that is let through: it needs these to put events in order and tell visits apart. */
const FROM_SDK = [
  'token',
  'distinct_id',
  '$device_id',
  '$session_id',
  '$window_id',
  '$insert_id',
  '$time',
  '$lib',
  '$lib_version',
  '$is_identified',
  '$process_person_profile',
  '$browser',
  '$os',
  '$device_type',
];

/** An event as it may leave: its own parts with values from the list, the SDK's few, and nothing about the person. */
export function cleanEvent(e: CaptureResult | null): CaptureResult | null {
  if (!e) return null;
  const from: Record<string, unknown> = e.properties ?? {};
  const properties: Record<string, unknown> = {};
  // sent once at sign-in: it joins what the same tab did before
  if (e.event === '$identify') properties.$anon_distinct_id = from.$anon_distinct_id;
  else {
    if (!Object.hasOwn(EVENTS, e.event)) return null;
    const parts: Record<string, readonly unknown[]> = EVENTS[e.event as EventName];
    for (const [k, values] of Object.entries(parts)) if (values.includes(from[k])) properties[k] = from[k];
  }
  for (const k of FROM_SDK) if (from[k] !== undefined) properties[k] = from[k];
  // PostHog's page reports read this one: the pattern, never the address
  if (properties.page) properties.$pathname = properties.page;
  // no place worked out from the connection
  properties.$geoip_disable = true;
  return {
    uuid: e.uuid,
    event: e.event,
    properties,
    ...(e.timestamp ? { timestamp: e.timestamp } : {}),
  } as CaptureResult;
}

/** The page's pattern, or undefined for an address that only passes through. */
export function pageOf(pathname: string): Page | undefined {
  const parts = (p: string) => p.split('/').filter(Boolean);
  const at = parts(pathname.split(/[?#]/)[0] ?? '').map((p) => p.toLowerCase());
  if (PASSING.includes(`/${at.join('/')}`)) return undefined;
  const fits = (page: string) => {
    const want = parts(page);
    return want.length === at.length && want.every((w, i) => w.startsWith(':') || w === at[i]);
  };
  return PAGES.find(fits) ?? '/other';
}

// ---- whether anything is counted ------------------------------------------------------------------------------------

const OFF = 'orbit.usage.off';
const told = (userId: string) => `orbit.usage.told:${userId}`;
const QUEUE = 'orbit.usage.queue';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** False where the browser keeps nothing. */
function write(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** The browser asks every site not to track (Do Not Track, Global Privacy Control), or a program is driving it. */
function browserSaysNo(): boolean {
  if (typeof navigator === 'undefined') return true;
  const n = navigator as Navigator & { globalPrivacyControl?: boolean };
  return n.webdriver || n.globalPrivacyControl === true || n.doNotTrack === '1' || n.doNotTrack === 'yes';
}

/** This build can count, and this browser does not forbid it: the only time Settings has anything to switch. */
export function usageAvailable(): boolean {
  return !!postHogKey(import.meta.env.VITE_POSTHOG_KEY) && !browserSaysNo();
}
/** The student's own choice, in this browser. On until they turn it off. */
export function usageOn(): boolean {
  return !turnedOff && read(OFF) === null;
}
let turnedOff = false;

export function setUsageOn(on: boolean): void {
  // held here too, for a browser that keeps nothing
  turnedOff = !on;
  write(OFF, on ? null : '1');
  if (!on) forget();
}

/**
 * Whether this student was told in the app that Orbit counts. The privacy policy promises it before a change applies,
 * so an account from before is not counted until an opening after the one that said so.
 */
export function wasTold(userId: string): boolean {
  return read(told(userId)) !== null;
}
export function markTold(userId: string): void {
  write(told(userId), '1');
}

// ---- who, and what waits --------------------------------------------------------------------------------------------

/**
 * `visitor`: nobody signed in. `account`: a signed-in Orbit account. `none`: someone who is never counted (a profile
 * kept in this browser, the demo). Undefined until it is known, and while a sign-in is finishing.
 */
export type Who = { kind: 'visitor' } | { kind: 'account'; id: string } | { kind: 'none' };
type Waiting = { event: EventName; parts: Record<string, unknown>; at: number };
/** a moment before the SDK is there, not a log: past this many the oldest go */
const MOST_WAITING = 50;

let who: Who | undefined;
let waiting: Waiting[] = [];
let started = false;
let sdk: ReturnType<typeof import('./postHogSdk').openPostHog> | undefined;
let loading = false;
let identified: string | undefined;

/** Count one thing. Costs nothing where nothing is counted, and never fails the caller. */
export function track<E extends EventName>(
  event: E,
  ...[parts]: keyof Parts<E> extends never ? [] : [Parts<E>]
): void {
  try {
    if (!usageAvailable() || !usageOn() || who?.kind === 'none') return;
    waiting.push({ event, parts: { ...parts }, at: Date.now() });
    if (waiting.length > MOST_WAITING) waiting.shift();
    pump();
  } catch {
    // counting is never worth an error
  }
}

/** Who this is now. Someone else than before starts clean: nothing of the last one is kept or sent. */
export function setWho(next: Who | undefined): void {
  try {
    if (!usageAvailable()) return;
    const asId = (w: Who | undefined) => (w?.kind === 'account' ? w.id : undefined);
    if (next?.kind === 'account' && !wasTold(next.id)) next = { kind: 'none' };
    if (next?.kind === who?.kind && asId(next) === asId(who)) return;
    // a sign-in finishing leaves what the visitor did as it is: it is the same person
    if (asId(who) || next?.kind === 'none') forget();
    who = next;
    pump();
  } catch {
    // as above
  }
}

/** After the first page (main.tsx): from here the SDK may be downloaded, if there is someone to count. */
export function startUsage(): void {
  if (!usageAvailable() || started) return;
  started = true;
  waiting = [...takeKept(), ...waiting].slice(-MOST_WAITING);
  // a press that leaves for Google or Stripe before the SDK is here is sent when they come back to this tab
  window.addEventListener('pagehide', () => {
    if (!sdk && waiting.length) keep();
  });
  pump();
}

function keep(): void {
  try {
    sessionStorage.setItem(QUEUE, JSON.stringify(waiting));
  } catch {
    // not kept: a count lost
  }
}
function takeKept(): Waiting[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(QUEUE) ?? '[]');
    sessionStorage.removeItem(QUEUE);
    return Array.isArray(kept)
      ? kept.filter((w): w is Waiting => !!w && Object.hasOwn(EVENTS, w.event) && typeof w.at === 'number')
      : [];
  } catch {
    return [];
  }
}

/** Drop what waits and the id in this tab. */
function forget(): void {
  waiting = [];
  identified = undefined;
  try {
    sessionStorage.removeItem(QUEUE);
    sdk?.reset(true);
  } catch {
    // nothing kept, then
  }
}

function pump(): void {
  // the build without a key drops everything from here on, the SDK's file with it
  if (!import.meta.env.VITE_POSTHOG_KEY) return;
  if (!started || !who || who.kind === 'none' || !waiting.length || !usageOn()) return;
  if (!sdk) {
    if (loading) return;
    loading = true;
    void import('./postHogSdk').then(
      (m) => {
        const key = postHogKey(import.meta.env.VITE_POSTHOG_KEY);
        if (!key) return;
        sdk = m.openPostHog(
          key,
          postHogHost(import.meta.env.VITE_POSTHOG_HOST),
          (e) => (usageOn() ? cleanEvent(e) : null),
          who?.kind === 'account' ? who.id : undefined,
        );
        try {
          pump();
        } catch {
          // as in track
        }
      },
      // blocked or offline: this opening is not counted
      () => undefined,
    );
    return;
  }
  if (who.kind === 'account' && identified !== who.id) {
    identified = who.id;
    sdk.identify(who.id);
  }
  const now = waiting;
  waiting = [];
  for (const w of now) sdk.capture(w.event, w.parts, { timestamp: new Date(w.at) });
}

/** Test hook: as a page just opened. */
export function resetUsageForTests(): void {
  who = undefined;
  waiting = [];
  started = false;
  sdk = undefined;
  loading = false;
  identified = undefined;
  turnedOff = false;
}
