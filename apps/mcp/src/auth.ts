import type { ConnectHost, ConnectScope } from '../../../supabase/functions/_shared/connect/apps.ts';
import { isOwnerId } from '../../../supabase/functions/_shared/membership.ts';
import { sha256Hex } from './db.ts';
import type { Caller, Deps } from './deps.ts';
import { resourceOf } from './oauth/provider.ts';

/**
 * Who a request is from: one read, by the token's hash. It fails for a token that ran out or was made for something
 * else, an app the student disconnected and an account that is gone, so each of those ends access at once. Whether the
 * student is a member is read with it: without a membership the connection stays, but no tool runs (tool.ts).
 */
export async function callerOf(deps: Deps, authorization: string | null): Promise<Caller | undefined> {
  const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/i.exec(authorization ?? '')?.[1];
  if (!token) return undefined;
  const [r] = await deps.db.sql<{
    user_id: string;
    app_id: string;
    client_id: string;
    host: ConnectHost;
    scope: string | null;
    aud: string | string[] | null;
    email: string;
    member: boolean;
  }>`
    select o.user_id, a.id as app_id, a.client_id, a.host, o.payload->>'scope' as scope, o.payload->'aud' as aud,
           u.email, exists (select 1 from orbit.memberships m
                             where m.user_id = u.id and m.revoked_at is null) as member
      from orbit_private.connect_oauth o
      join orbit.connected_apps a on a.grant_id = o.grant_id and a.disconnected_at is null and a.user_id = o.user_id
      join orbit.users u on u.id = o.user_id and u.deleted_at is null
     where o.model = 'AccessToken' and o.id_hash = ${await sha256Hex(token)}
       and o.expires_at > ${deps.now()}::timestamptz`;
  if (!r || ![r.aud].flat().includes(resourceOf(deps))) return undefined;
  const scopes = (r.scope ?? '').split(' ') as ConnectScope[];
  return {
    userId: r.user_id,
    appId: r.app_id,
    clientId: r.client_id,
    host: r.host,
    scopes,
    email: r.email,
    member: r.member || isOwnerId(deps.ownerId, r.user_id),
  };
}
