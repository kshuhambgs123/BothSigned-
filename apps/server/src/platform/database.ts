import {
  Kysely,
  PostgresDialect,
  sql,
  type ColumnType,
  type Generated,
  type Transaction,
} from 'kysely';
import pg from 'pg';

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
