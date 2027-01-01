import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { OrganizationsService } from '../src/identity/organizations.service.js';
import { ServerKeysService } from '../src/identity/server-keys.service.js';
import { loadConfig } from '../src/platform/config.js';
import { createDatabase, type Db } from '../src/platform/database.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { migrate } from '../src/platform/migrate.js';
import { MIGRATIONS } from './containers.js';
import { emptyDatabase } from './empty-database.js';
import { Client, dpop, PUBLIC_URL, type TestAgent } from './identity-client.js';

// Each test has its own database, because these actions affect a whole deployment.
const KEY = 'ab'.repeat(32);
let url: string;
let db: Db;
let organizations: OrganizationsService;
let apps: NestExpressApplication[];

beforeEach(async () => {
  const owner = await emptyDatabase();
  await migrate(owner, MIGRATIONS);
  const app = new URL(inject('app'));
  app.pathname = new URL(owner).pathname;
  url = app.href;
  db = createDatabase(url, () => undefined);
  organizations = new OrganizationsService(db);
  apps = [];
});
afterEach(async () => {
  await Promise.all(apps.map((a) => a.close()));
  await db.destroy();
});

async function startApi(change: Record<string, string> = {}) {
  const config = loadConfig('api', {
    APP_DATABASE_URL: url,
    VALKEY_URL: `${inject('valkey')}/9`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: KEY,
    WEBHOOK_KEY: 'cd'.repeat(32),
    RATE_LIMIT_PER_MINUTE: '100000',
    ...change,
  });
  const silent = createLogger('silent', 'test');
  const app = await createHttpApp(ApiModule.forRoot(config, silent), silent);
  apps.push(app);
  await app.init();
  return app;
}
const newOrganization = (ownerEmail = 'olga@example.com') =>
  organizations.createOrganization({ name: 'Acme', ownerName: 'Olga', ownerEmail });
const status = async (client: Client, agent: TestAgent, token: string) =>
  (await client.whoAmI(token, await dpop(agent.keys, 'GET', '/v1/agent', token))).status;

describe('a developer who lost their API key', () => {
  it('gets a new one from the operator, and it is recorded', async () => {
    const app = await startApi();
    const org = await newOrganization();
    const old = new Client(app, org.apiKey);
    const first = await organizations.issueRecoveryKey(
      org.organizationId,
      'OLGA@example.com',
      false,
    );
    expect(first.revoked).toBe(0);
    await old.get('/v1/organization').expect(200);

    const second = await organizations.issueRecoveryKey(
      org.organizationId,
      'olga@example.com',
      true,
    );
    expect(second.revoked).toBe(2);
    await old.get('/v1/organization').expect(401);
    await new Client(app, first.apiKey).get('/v1/organization').expect(401);
    const { body }: { body: unknown } = await new Client(app, second.apiKey)
      .get('/v1/organization/audit-events?limit=3')
      .expect(200);
    const { items } = body as { items: { action: string; actor_type: string }[] };
    expect(items.map((i) => `${i.actor_type} ${i.action}`)).toEqual([
      'operator api_key.created',
      'operator api_key.revoked',
      'operator api_key.revoked',
    ]);
  });

  it('cannot get one for another organization, an unknown email or a disabled account', async () => {
    const app = await startApi();
    const [a, b] = [await newOrganization(), await newOrganization('bob@example.com')];
    const issue = (organizationId: string, email: string) =>
      organizations.issueRecoveryKey(organizationId, email, true);
    await expect(issue(a.organizationId, 'bob@example.com')).rejects.toThrow('No active developer');
    await expect(issue(randomUUID(), 'olga@example.com')).rejects.toThrow('No active developer');
    const client = new Client(app, b.apiKey);
    const { body }: { body: unknown } = await client
      .post('/v1/developers', { email: 'dan@example.com', name: 'Dan', role: 'member' })
      .expect(201);
    await client.post(`/v1/developers/${(body as { id: string }).id}/disable`).expect(204);
    await expect(issue(b.organizationId, 'dan@example.com')).rejects.toThrow('No active developer');
  });
});

describe('a leaked server key', () => {
  it('stops working within seconds on a server that is already running', async () => {
    const app = await startApi();
    const client = new Client(app, (await newOrganization()).apiKey);
    const agent = await client.createAgent();
    const keys = new ServerKeysService(db, Buffer.from(KEY, 'hex'));

    // After a normal rotation, both the old key and its tokens remain valid for a while.
    const first = await client.signIn(agent);
    await keys.rotate();
    await new Promise((done) => setTimeout(done, 5_100));
    expect(await status(client, agent, first)).toBe(200);
    const second = await client.signIn(agent);
    expect(second.split('.')[0]).not.toBe(first.split('.')[0]);

    // Withdrawing ends the current key and also the one that was still being phased out.
    await keys.rotate({ withdrawOld: true });
    await new Promise((done) => setTimeout(done, 5_100));
    expect(await status(client, agent, first)).toBe(401);
    expect(await status(client, agent, second)).toBe(401);
    expect(await status(client, agent, await client.signIn(agent))).toBe(200);
    const { body }: { body: unknown } = await client.get('/.well-known/jwks.json').expect(200);
    expect((body as { keys: unknown[] }).keys).toHaveLength(1);
  });

  it('can be replaced together with the encryption key', async () => {
    await startApi();
    const newKey = 'cd'.repeat(32);
    await expect(startApi({ KEY_ENCRYPTION_KEY: newKey })).rejects.toThrow('does not match');
    await new ServerKeysService(db, Buffer.from(newKey, 'hex')).rotate({ withdrawOld: true });
    const client = new Client(
      await startApi({ KEY_ENCRYPTION_KEY: newKey }),
      (await newOrganization()).apiKey,
    );
    await client.signIn(await client.createAgent());
    await expect(startApi()).rejects.toThrow('does not match');
  });
});

describe('the public address', () => {
  it('can change before the first agent exists, but not afterwards', async () => {
    const other = 'https://other.test';
    const { apiKey } = await newOrganization();
    await startApi({ PUBLIC_URL: other });
    const running = await startApi({ PUBLIC_URL: other });
    await new Client(await startApi(), apiKey).createAgent();
    await expect(startApi({ PUBLIC_URL: other })).rejects.toThrow(
      `PUBLIC_URL is ${other}, but agents were already registered under ${PUBLIC_URL}`,
    );
    // A server that was already running with the other address cannot create agents either.
    await new Client(running, apiKey).post('/v1/agents', { name: 'x' }).expect(500);
    await startApi();
  });
});
