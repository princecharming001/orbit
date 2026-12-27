import type { ConnectScope } from '../../../supabase/functions/_shared/connect/apps.ts';
import { noSpendQueue } from '../../../supabase/functions/_shared/connect/noSpend.ts';
import { connectOff, switchedOff } from '../../../supabase/functions/_shared/connect/switches.ts';
import { isMember } from '../../../supabase/functions/_shared/membership.ts';
import { sqlQueue } from '../../../supabase/functions/_shared/queue.ts';
import { userBuckets } from '../../../supabase/functions/_shared/ratelimit.ts';
import { googleConfigOf, makeServices, type Services } from '../../../supabase/functions/_shared/services.ts';
import { type Ctx, ROUTES } from '../../../supabase/functions/orbit-api/api.ts';
import { applyChanges } from '../../../supabase/functions/orbit-api/sync.ts';
import { type Db, HttpError, sha256Hex } from './db.ts';
import type { Caller, Deps } from './deps.ts';
import { loadWorld, type World } from './network/world.ts';
import { storable } from './text.ts';

/** Which card shows a result, where the assistant can show one. */
export type CardName = 'people' | 'drafts' | 'send';
export const cardUri = (c: CardName) => `ui://orbit/${c}.html`;

export interface ToolResult {
  /** what the assistant reads */
  text: string;
  /** what the card draws; assistants pass it to the card and not to the model */
  card?: Record<string, unknown>;
}

export type JsonSchema = Record<string, unknown>;

export interface Tool {
  name: string;
  title: string;
  description: string;
  input: JsonSchema;
  scope: ConnectScope;
  /** switches that stop it, beside its own */
  needs?: readonly ('sending' | 'reading_email' | 'linkedin')[];
  hints: { readOnly: boolean; destructive?: boolean; idempotent?: boolean; openWorld?: boolean };
  card?: CardName;
  /** called by a card, never offered to the assistant */
  cardOnly?: true;
  /** still answers, but no longer offered (a tool that was renamed or replaced) */
  retired?: true;
  run(c: Call, args: never): Promise<ToolResult>;
}

/** Keeps each tool's own argument type while the list holds them all. */
export function tool<A>(t: Omit<Tool, 'run'> & { run(c: Call, args: A): Promise<ToolResult> }): Tool {
  return t as unknown as Tool;
}

/**
 * Orbit's own routes the connector may run for the student: the same code the app calls, so a rule or a limit changed
 * there holds here. None of these calls a paid provider. A route that is not listed cannot be run.
 */
export const APP_ROUTES = [
  '/linkedin/search',
  '/source/add',
  '/source/connect',
  '/paths/find',
  '/people/history',
  '/messages/fill',
  '/inbox/list',
  '/replies/list',
  '/calendar/slots',
  '/goals/list',
  '/goals/upsert',
  '/goals/archive',
  '/memory/list',
  '/research/get',
  '/cadence/due',
  '/sync/push',
] as const;
export type AppRoute = (typeof APP_ROUTES)[number];

/** One tool call: who asks, and what it may use. */
export class Call {
  readonly db: Db;
  readonly userId: string;
  #services: Services | undefined;
  #member: Promise<boolean> | undefined;
  #world: Promise<World> | undefined;

  constructor(
    readonly deps: Deps,
    readonly caller: Caller,
    /** the student's hashed id, as the request counters key it */
    readonly who: string,
  ) {
    this.db = deps.db;
    this.userId = caller.userId;
  }

  now(): Date {
    return this.deps.now();
  }

  get services(): Services {
    const { db, agent, now, behind } = this.deps;
    this.#services ??= makeServices(agent, { db, now, behind, queue: noSpendQueue(sqlQueue(db)) });
    return this.#services;
  }

  /** The student's network as it is now; one call reads it once. */
  world(): Promise<World> {
    this.#world ??= loadWorld(this.db, this.userId, this.now());
    return this.#world;
  }

  /** After a change: the next read sees it. */
  changed(): void {
    this.#world = undefined;
  }

  /** Saves rows the way the app's own changes are saved: the same checks, the same tables, seen on every device. */
  async save(changes: { table: string; id: string; row: Record<string, unknown> }[]): Promise<void> {
    const out = await applyChanges(
      this.db,
      this.userId,
      changes.map((x) => ({ ...x, op: 'upsert' })),
    );
    this.changed();
    const bad = out.find((r) => !r.ok);
    if (bad && !bad.ok)
      throw new HttpError(400, bad.error.code, `Orbit did not save that: ${bad.error.message}.`);
  }

  /** One of the off switches that takes something out of an answer without ending the tool. */
  async paused(what: 'reading_email' | 'linkedin'): Promise<boolean> {
    return (await connectOff(this.db, () => this.now().getTime())).has(what);
  }

  member(): Promise<boolean> {
    this.#member ??= isMember(this.db, this.userId, this.deps.ownerId);
    return this.#member;
  }

  /** LinkedIn work runs on a seat Orbit pays for each month, so it needs a membership, as in the app. */
  async needMember(what: string): Promise<void> {
    if (!(await this.member()))
      throw new HttpError(
        402,
        'membership_required',
        `${what} needs an Orbit membership. The student can join at ${this.deps.appUrl}. Everything else here works without one.`,
      );
  }

  /** Runs one of Orbit's own routes for this student and returns its answer. */
  async route<T>(path: AppRoute, body: Record<string, unknown> = {}): Promise<T> {
    const { deps } = this;
    if (!(APP_ROUTES as readonly string[]).includes(path)) throw new Error(`${path} is not allowed here`);
    const url = new URL(`${deps.url}${path}`);
    const ctx: Ctx = {
      req: new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      url,
      db: this.db,
      env: { ...deps.api, appUrl: deps.appUrl },
      session: { secret: deps.api.sessionSecret ?? '', now: deps.now },
      google: googleConfigOf(deps.agent.env, deps.agent.fetch, deps.now),
      fetch: deps.agent.fetch ?? fetch,
      now: deps.now,
      requestId: crypto.randomUUID(),
      pullLagMs: 2000,
      userId: this.userId,
      who: this.who,
      take: deps.take,
      services: () => this.services,
      offered: [],
      // none of the routes run here asks how a student can be told
      secret: async () => undefined,
      waitUntil: (p) => deps.behind(p),
    };
    const res = await ROUTES[path]!.run(ctx);
    const out = (await res.json()) as T & { error?: string; message?: string };
    if (res.status >= 400) throw new HttpError(res.status, out.error ?? 'failed', out.message);
    return out;
  }
}

/** The most requests a minute from one student, whatever tools they are. It stops a runaway loop, not a person. */
const PER_MINUTE = 120;
const PER_DAY = 20_000;

export interface Outcome {
  ok: boolean;
  text: string;
  card?: Record<string, unknown>;
}

/** Runs one tool for one caller: the switches, the permission, the counter, the tool, then its line in the log. */
export async function runTool(deps: Deps, caller: Caller, t: Tool, args: unknown): Promise<Outcome> {
  const started = performance.now();
  let error: string | undefined;
  let out: Outcome;
  try {
    const off = switchedOff(await connectOff(deps.db, () => deps.now().getTime()), {
      userId: caller.userId,
      clientId: caller.clientId,
      tool: t.name,
      needs: t.needs,
    });
    if (off) throw new HttpError(503, 'switched_off', off);
    if (!caller.scopes.includes(t.scope))
      throw new HttpError(
        403,
        'not_permitted',
        `This app was connected without permission to ${t.scope === 'send' ? 'send messages' : t.scope === 'draft' ? 'write to Orbit' : 'read from Orbit'}. The student can connect Orbit again and allow it.`,
      );
    const who = (await sha256Hex(`${deps.salt}:${caller.userId}`)).slice(0, 32);
    const verdict = await deps.take(
      userBuckets('mcp', who, deps.now(), { perMinute: PER_MINUTE, perDay: PER_DAY }),
    );
    if (!verdict.allowed)
      throw new HttpError(
        429,
        'rate_limited',
        'Too many requests in a short time. Wait a minute, then go on.',
      );
    const r = await t.run(new Call(deps, caller, who), storable(args) as never);
    out = { ok: true, ...r };
  } catch (e) {
    if (e instanceof HttpError) {
      error = e.code;
      out = { ok: false, text: e.message };
    } else {
      error = e instanceof Error ? e.name : 'error';
      deps.log({
        step: 'tool_error',
        tool: t.name,
        error,
        at:
          // the places in the code only: an error's own words can run over several lines and quote a message
          e instanceof Error
            ? (e.stack ?? '')
                .split('\n')
                .filter((l) => l.startsWith('    at '))
                .slice(0, 3)
                .join(' | ')
                .slice(0, 400)
            : undefined,
      });
      out = {
        ok: false,
        text: 'Orbit could not do that just now. Try once more; if it fails again, use the Orbit site.',
      };
    }
  }
  const ms = Math.round(performance.now() - started);
  const bytes = Buffer.byteLength(out.text) + (out.card ? Buffer.byteLength(JSON.stringify(out.card)) : 0);
  deps.behind(record(deps, caller, t.name, ms, bytes, out.ok, error));
  return out;
}

async function record(
  deps: Deps,
  caller: Caller,
  name: string,
  ms: number,
  bytes: number,
  ok: boolean,
  error: string | undefined,
): Promise<void> {
  await deps.db.sql`
    with used as (
      update orbit.connected_apps set last_used_at = ${deps.now()}::timestamptz where id = ${caller.appId}::uuid)
    insert into orbit_private.connect_calls (user_id, app_id, host, tool, ms, result_bytes, ok, error_code)
    values (${caller.userId}::uuid, ${caller.appId}::uuid, ${caller.host}, ${name}, ${ms}::int, ${bytes}::int,
            ${ok}::boolean, ${error ?? null})`;
}
