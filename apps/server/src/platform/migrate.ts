import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const LOCK_ID = 727_001;

/** Applies new SQL files in order, each in its own transaction. Returns the names applied. */
export async function migrate(databaseUrl: string, directory: URL): Promise<string[]> {
  const files = (await readdir(directory)).filter((f) => f.endsWith('.sql')).sort();
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // Two deployments starting together must not both migrate.
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`create table if not exists public.schema_migration (
      name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'select name, checksum from public.schema_migration',
    );
    const known = new Map(rows.map((r) => [r.name, r.checksum]));
    const unknown = [...known.keys()].filter((name) => !files.includes(name));
    if (unknown.length > 0) {
      throw new Error(`The database is newer than this code. Unknown: ${unknown.join(', ')}`);
    }

    const applied: string[] = [];
    for (const name of files) {
      const text = await readFile(new URL(name, directory), 'utf8');
      const checksum = createHash('sha256').update(text).digest('hex');
      const previous = known.get(name);
      if (previous === checksum) continue;
      if (previous !== undefined) {
        throw new Error(`${name} was changed after it was applied. Add a new migration instead.`);
      }
      await client.query('begin');
      try {
        await client.query(text);
        await client.query('insert into public.schema_migration (name, checksum) values ($1, $2)', [
          name,
          checksum,
        ]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`${name} failed and was rolled back`, { cause: error });
      }
      applied.push(name);
    }
    return applied;
  } finally {
    // Closing the connection also releases the lock.
    await client.end();
  }
}
