import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';

/** Creates a separate database for a test. Returns its address for the owner role. */
export async function emptyDatabase(): Promise<string> {
  const name = `m_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: inject('admin') });
  await admin.connect();
  await admin.query(`create database ${name} owner bothsigned_owner`);
  await admin.end();
  const url = new URL(inject('owner'));
  url.pathname = `/${name}`;
  return url.href;
}
