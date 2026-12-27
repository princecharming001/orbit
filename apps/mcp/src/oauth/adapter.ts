/**
 * Where the sign-in library keeps its records: orbit_private.connect_oauth. Every id (a client's, a code's, a token's)
 * is stored as its SHA-256 hash and taken out of the record, so the table alone can sign nobody in.
 *
 * An assistant sometimes refreshes twice at once with the same refresh token. The second would look like a stolen token
 * and end the connection, so one used less than a minute ago still works (REFRESH_GRACE_MS).
 */
import { type Db, isUuid, sha256Hex } from '../db.ts';

export const REFRESH_GRACE_MS = 60_000;

type Payload = Record<string, unknown>;
type Row = { payload: Payload; consumed_at: Date | string | null };

export function sqlAdapter(db: Db, now: () => Date) {
  return class SqlAdapter {
    constructor(readonly model: string) {}

    #read(id: string, row: Row | undefined): Payload | undefined {
      if (!row) return undefined;
      const consumed = row.consumed_at ? new Date(row.consumed_at).getTime() : undefined;
      const spent =
        consumed !== undefined &&
        !(this.model === 'RefreshToken' && now().getTime() - consumed < REFRESH_GRACE_MS);
      return {
        ...row.payload,
        // back in only for whoever already holds it
        ...(this.model === 'Client' ? {} : { jti: id }),
        ...(spent ? { consumed: Math.floor(consumed / 1000) } : {}),
      };
    }

    async upsert(id: string, payload: Payload, expiresIn?: number) {
      const { jti: _, ...kept } = payload;
      // an app may say who it thinks is signing in: the student says that themselves, so it is not kept
      if (kept.params) {
        const { login_hint: _hint, id_token_hint: _token, ...params } = kept.params as Payload;
        kept.params = params;
      }
      const grantId = this.model === 'Grant' ? id : payload.grantId;
      const expires = expiresIn ? new Date(now().getTime() + expiresIn * 1000) : null;
      await db.sql`
        insert into orbit_private.connect_oauth (model, id_hash, user_id, grant_id, uid, payload, expires_at)
        values (${this.model}, ${await sha256Hex(id)}, ${isUuid(payload.accountId) ? payload.accountId : null}::uuid,
                ${typeof grantId === 'string' ? grantId : null},
                ${typeof payload.uid === 'string' ? payload.uid : null}, ${kept}::jsonb, ${expires}::timestamptz)
        on conflict (model, id_hash) do update
          set payload = excluded.payload, expires_at = excluded.expires_at, user_id = excluded.user_id,
              grant_id = excluded.grant_id, uid = excluded.uid`;
    }

    async find(id: string) {
      const [row] = await db.sql<Row>`
        select payload, consumed_at from orbit_private.connect_oauth
         where model = ${this.model} and id_hash = ${await sha256Hex(id)}
           and (expires_at is null or expires_at > ${now()}::timestamptz)`;
      return this.#read(id, row);
    }

    // the browser's earlier session, checked when it connects a second time. Its own id is only known by its hash.
    async findByUid(uid: string) {
      const [row] = await db.sql<Row>`
        select payload, consumed_at from orbit_private.connect_oauth
         where model = ${this.model} and uid = ${uid}
           and (expires_at is null or expires_at > ${now()}::timestamptz)`;
      return row?.payload;
    }

    // device codes are not offered
    async findByUserCode() {
      return undefined;
    }

    async consume(id: string) {
      await db.sql`
        update orbit_private.connect_oauth set consumed_at = coalesce(consumed_at, ${now()}::timestamptz)
         where model = ${this.model} and id_hash = ${await sha256Hex(id)}`;
    }

    async destroy(id: string) {
      await db.sql`
        delete from orbit_private.connect_oauth where model = ${this.model} and id_hash = ${await sha256Hex(id)}`;
    }

    async revokeByGrantId(grantId: string) {
      await db.sql`delete from orbit_private.connect_oauth where grant_id = ${grantId}`;
      await db.sql`
        update orbit.connected_apps set disconnected_at = ${now()}::timestamptz
         where grant_id = ${grantId} and disconnected_at is null`;
    }
  };
}
