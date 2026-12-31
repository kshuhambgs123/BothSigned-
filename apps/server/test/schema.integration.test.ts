import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { recordEvent } from '../src/events/outbox.js';
import { createDatabase, withOrganization, type Db } from '../src/platform/database.js';
import { migrate } from '../src/platform/migrate.js';
import { MIGRATIONS } from './containers.js';

let app: Db;
let owner: pg.Client;
const [orgA, orgB] = [randomUUID(), randomUUID()];
const event = (organizationId: string) => ({ organizationId, type: 'test.schema', payload: {} });

beforeAll(async () => {
  app = createDatabase(inject('app'), () => undefined);
  owner = new pg.Client({ connectionString: inject('owner') });
  await owner.connect();
  await withOrganization(app, orgA, (tx) => recordEvent(tx, event(orgA)));
  await withOrganization(app, orgB, (tx) => recordEvent(tx, event(orgB)));
});
afterAll(async () => {
  await app.destroy();
  await owner.end();
});

describe('tenant isolation enforced by PostgreSQL', () => {
  it('returns only the current organization, although the query has no filter', async () => {
    const rows = await withOrganization(app, orgA, (tx) =>
      tx.selectFrom('core.outbox_event').select('organization_id').execute(),
    );
    expect(rows).toEqual([{ organization_id: orgA }]);
  });

  it('returns nothing when another organization is asked for directly', async () => {
    const rows = await withOrganization(app, orgA, (tx) =>
      tx.selectFrom('core.outbox_event').selectAll().where('organization_id', '=', orgB).execute(),
    );
    expect(rows).toEqual([]);
  });

  it('refuses to write a row for another organization', async () => {
    await expect(withOrganization(app, orgA, (tx) => recordEvent(tx, event(orgB)))).rejects.toThrow(
      'row-level security',
    );
  });

  it('returns nothing when no organization is set, also on a reused connection', async () => {
    const single = new pg.Pool({ connectionString: inject('app'), max: 1 });
    const count = async () => (await single.query('select 1 from core.outbox_event')).rowCount;
    expect(await count()).toBe(0);
    const client = await single.connect();
    await client.query('begin');
    await client.query("select set_config('app.organization_id', $1, true)", [orgA]);
    expect((await client.query('select 1 from core.outbox_event')).rowCount).toBe(1);
    await client.query('commit');
    client.release();
    expect(await count()).toBe(0);
    await single.end();
  });

  it('rejects an organization ID that is not a UUID', async () => {
    await expect(withOrganization(app, "' or 1=1", () => Promise.resolve())).rejects.toThrow(
      'must be a UUID',
    );
  });

  it('protects every table that has an organization_id', async () => {
    const { rows } = await owner.query<{ name: string; safe: boolean }>(`
      select c.oid::regclass::text as name,
             c.relrowsecurity and c.relforcerowsecurity
               and exists (select 1 from pg_policy p where p.polrelid = c.oid) as safe
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id'
      where c.relkind in ('r', 'p') and not a.attisdropped`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !r.safe)).toEqual([]);
  });

  it('gives runtime roles no way around the policies', async () => {
    const { rows } = await owner.query(`
      select rolname from pg_roles
      where rolname like 'bothsigned_%' and (rolsuper or rolbypassrls or rolcreaterole)`);
    expect(rows).toEqual([]);
  });

  it('does not let the API change or delete saved events', async () => {
    await expect(
      withOrganization(app, orgA, (tx) => tx.deleteFrom('core.outbox_event').execute()),
    ).rejects.toThrow('permission denied');
    await expect(
      withOrganization(app, orgA, (tx) =>
        tx.updateTable('core.outbox_event').set({ type: 'x' }).execute(),
      ),
    ).rejects.toThrow('permission denied');
  });
});

it('has TypeScript table types that match the real columns', async () => {
  const { rows } = await owner.query<{ t: string; columns: string[] }>(`
    select table_schema || '.' || table_name as t,
           array_agg(column_name::text order by column_name) as columns
    from information_schema.columns where table_schema = 'core' group by 1 order by 1`);
  // Update this list and the Database interface together.
  expect(rows).toEqual([
    {
      t: 'core.outbox_event',
      columns: ['created_at', 'id', 'organization_id', 'payload', 'published_at', 'type'],
    },
    { t: 'core.processed_event', columns: ['event_id', 'handler', 'processed_at'] },
  ]);
});

describe('migrations', () => {
  async function emptyDatabase(): Promise<string> {
    const name = `m_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Client({ connectionString: inject('admin') });
    await admin.connect();
    await admin.query(`create database ${name} owner bothsigned_owner`);
    await admin.end();
    const url = new URL(inject('owner'));
    url.pathname = `/${name}`;
    return url.href;
  }
  async function copyOfMigrations() {
    const dir = await mkdtemp(join(tmpdir(), 'migrations-'));
    await cp(MIGRATIONS, dir, { recursive: true });
    return { dir, url: pathToFileURL(`${dir}/`) };
  }

  it('applies once when two processes start together', async () => {
    const url = await emptyDatabase();
    const runs = await Promise.all([migrate(url, MIGRATIONS), migrate(url, MIGRATIONS)]);
    expect(runs.flat()).toEqual(['0001_foundation.sql']);
  });

  it('rolls back a broken migration completely', async () => {
    const url = await emptyDatabase();
    const copy = await copyOfMigrations();
    await writeFile(
      join(copy.dir, '0002_bad.sql'),
      'create table half_done (id int); select nope;',
    );
    await expect(migrate(url, copy.url)).rejects.toThrow('0002_bad.sql failed');
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const { rows } = await client.query(
      "select to_regclass('half_done') as t, (select count(*)::int from schema_migration) as n",
    );
    await client.end();
    expect(rows).toEqual([{ t: null, n: 1 }]);
  });

  it('refuses edited history and a database newer than the code', async () => {
    const url = await emptyDatabase();
    const copy = await copyOfMigrations();
    await writeFile(join(copy.dir, '0002_more.sql'), 'select 1;');
    await migrate(url, copy.url);
    await expect(migrate(url, MIGRATIONS)).rejects.toThrow('newer than this code');
    await writeFile(join(copy.dir, '0002_more.sql'), 'select 2;');
    await expect(migrate(url, copy.url)).rejects.toThrow('was changed after it was applied');
  });
});
