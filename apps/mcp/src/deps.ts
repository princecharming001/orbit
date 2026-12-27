import type { Behind } from '../../../supabase/functions/_shared/behind.ts';
import type { ConnectHost, ConnectScope } from '../../../supabase/functions/_shared/connect/apps.ts';
import type { Take } from '../../../supabase/functions/_shared/ratelimit.ts';
import type { AgentConfig } from '../../../supabase/functions/_shared/services.ts';
import type { ApiEnv } from '../../../supabase/functions/orbit-api/api.ts';
import type { Db } from './db.ts';

/** What the connector runs on. `main.ts` builds it from the environment, tests by hand. */
export interface Deps {
  db: Db;
  /** this server's own address, https://mcp.tryorbit.today */
  url: string;
  /** Orbit's site, https://tryorbit.today */
  appUrl: string;
  /** signs the cookies that tie a sign-in to the browser that started it */
  cookieSecret: string;
  /** what Orbit's own routes read (the session secret and provider settings), without a paid key */
  api: ApiEnv;
  /** the services' settings, already without a paid key (_shared/connect/noSpend.ts) */
  agent: AgentConfig;
  ownerId?: string;
  take: Take;
  /** mixed into the hashed ids the request counters use */
  salt: string;
  now: () => Date;
  /** work that carries on after the answer */
  behind: Behind;
  /** the token OpenAI asks this address to serve when the app is submitted */
  openaiChallenge?: string;
  /** a line of the log: names and numbers only, never what a student or anyone else wrote */
  log: (line: Record<string, unknown>) => void;
}

/** Who is calling: a student, through one connected app. */
export interface Caller {
  userId: string;
  appId: string;
  clientId: string;
  host: ConnectHost;
  scopes: ConnectScope[];
  /** the account this connection belongs to */
  email: string;
  /** a paid membership, as it is right now */
  member: boolean;
}
