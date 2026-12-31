import {
  Kysely,
  PostgresDialect,
  sql,
  type ColumnType,
  type Generated,
  type Transaction,
} from 'kysely';
import pg from 'pg';
import type { PublicJwk } from '@bothsigned/evidence';

type CreatedAt = ColumnType<Date, never, never>;
export type Role = 'owner' | 'admin' | 'member';
export type AgentStatus = 'active' | 'suspended' | 'revoked';

/** Kept in step with the migrated database by schema.integration.test.ts. */
export interface Database {
  'core.outbox_event': {
    id: Generated<string>;
    organization_id: string;
    type: string;
    payload: ColumnType<Record<string, unknown>, string, never>;
    created_at: ColumnType<Date, never, never>;
    published_at: ColumnType<Date | null, never, Date>;
  };
  'identity.organization': {
    id: string;
    name: string;
    status: Generated<'active' | 'suspended'>;
    created_at: CreatedAt;
  };
  'identity.developer': {
    id: Generated<string>;
    organization_id: string;
    email: string;
    name: string;
    role: Role;
    disabled_at: Date | null;
    created_at: CreatedAt;
  };
  'identity.api_key': {
    id: Generated<string>;
    organization_id: string;
    developer_id: string;
    name: string;
    secret_hash: Buffer;
    expires_at: Date | null;
    revoked_at: Date | null;
    last_used_at: Date | null;
    created_at: CreatedAt;
  };
  'identity.agent': {
    id: Generated<string>;
    organization_id: string;
    name: string;
    status: Generated<AgentStatus>;
    created_at: CreatedAt;
  };
  'identity.agent_key': {
    id: Generated<string>;
    organization_id: string;
    agent_id: string;
    key_id: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    valid_from: CreatedAt;
    expires_at: Date | null;
    revoked_at: Date | null;
    revocation_reason: string | null;
  };
  'identity.key_challenge': {
    id: Generated<string>;
    organization_id: string;
    agent_id: string;
    nonce_hash: Buffer;
    expires_at: Date;
  };
  'identity.audit_event': {
    id: Generated<string>;
    organization_id: string;
    actor_type: 'developer' | 'operator';
    actor_id: string | null;
    action: string;
    target_id: string;
    details: ColumnType<Record<string, unknown>, string, never>;
    created_at: CreatedAt;
  };
  'identity.server_key': {
    kid: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    encrypted_private_key: Buffer;
    created_at: CreatedAt;
    retire_at: Date | null;
  };
  'identity.deployment': {
    only_row: Generated<boolean>;
    public_url: string;
  };
  'core.processed_event': {
    event_id: string;
    handler: string;
    processed_at: ColumnType<Date, never, never>;
  };
}
export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

export function createDatabase(url: string, onError: (error: Error) => void): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', onError);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Runs work as one organization. The setting lasts only for this transaction, so a pooled
 * connection cannot carry it into another request.
 */
export async function withOrganization<T>(
  db: Db,
  organizationId: string,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!UUID.test(organizationId)) throw new TypeError('organizationId must be a UUID');
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.organization_id', ${organizationId}, true)`.execute(tx);
    return work(tx);
  });
}

/** True when a row broke a uniqueness rule (PostgreSQL error 23505). */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof pg.DatabaseError && error.code === '23505';
