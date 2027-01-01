import {
  AgentCard as SdkCard,
  generateAgentCardSignature,
  verifyAgentCardSignature,
} from '@a2a-js/sdk';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { OrganizationsService } from '../src/identity/organizations.service.js';
import { loadConfig } from '../src/platform/config.js';
import { createDatabase, withOrganization, type Db } from '../src/platform/database.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { migrate } from '../src/platform/migrate.js';
import { card } from './agent-card.js';
import { checkResponses } from './check-responses.js';
import { MIGRATIONS } from './containers.js';
import { startDns } from './dns-server.js';
import { emptyDatabase } from './empty-database.js';
import { Client, dpop, newKeys, PUBLIC_URL, type TestAgent } from './identity-client.js';

let app: NestExpressApplication;
let db: Db;
let ownerUrl: string;
let organizations: OrganizationsService;
let dns: Awaited<ReturnType<typeof startDns>>;
let anyone: Client;

beforeAll(async () => {
  dns = await startDns();
  // A separate database, so that searches find only what these tests publish.
  ownerUrl = await emptyDatabase();
  await migrate(ownerUrl, MIGRATIONS);
  const url = new URL(inject('app'));
  url.pathname = new URL(ownerUrl).pathname;
  db = createDatabase(url.href, () => undefined);
  organizations = new OrganizationsService(db);
  const silent = createLogger('silent', 'test');
  const config = loadConfig('api', {
    APP_DATABASE_URL: url.href,
    VALKEY_URL: `${inject('valkey')}/11`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
    WEBHOOK_KEY: 'cd'.repeat(32),
    RATE_LIMIT_PER_MINUTE: '100000',
    DNS_SERVERS: dns.address,
  });
  app = await createHttpApp(ApiModule.forRoot(config, silent), silent);
  app.useGlobalInterceptors(checkResponses);
  await app.init();
  anyone = new Client(app);
});
afterAll(async () => {
  await app.close();
  await db.destroy();
  dns.stop();
});

async function newOrganization(name = 'Acme') {
  const created = await organizations.createOrganization({
    name,
    ownerName: 'Olga',
    ownerEmail: `${randomUUID()}@example.com`,
  });
  return { ...created, client: new Client(app, created.apiKey) };
}
interface Found {
  items: Record<string, unknown>[];
  next: string | null;
}
const search = async (query: string): Promise<Found> =>
  (await anyone.get(`/v1/registry/agents?${query}`).expect(200)).body as Found;
const names = async (query: string) => (await search(query)).items.map((i) => i['name']);
const publish = (client: Client, agent: { id: string }, body: object) =>
  client.put(`/v1/agents/${agent.id}/card`, body);

async function asAgent(agent: TestAgent, method: 'put' | 'delete', body?: object) {
  const token = await anyone.signIn(agent);
  const server = request(app.getHttpServer());
  const test = method === 'put' ? server.put('/v1/agent/card') : server.delete('/v1/agent/card');
  test
    .set('authorization', `DPoP ${token}`)
    .set('dpop', await dpop(agent.keys, method.toUpperCase(), '/v1/agent/card', token));
  return body ? test.send(body) : test;
}

describe('publishing', () => {
  it('lets an agent publish its own card, which others can then find and read', async () => {
    const org = await newOrganization('Geo Ltd');
    const agent = await org.client.createAgent();
    const name = `Self ${randomUUID()}`;
    const res = await asAgent(agent, 'put', card({ name }));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'listed', card_number: 1, ignored_fields: [] });

    const { items } = await search(`q=${encodeURIComponent(name)}`);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: agent.uri,
      organization: { id: org.organizationId, name: 'Geo Ltd', verified_domains: [] },
      signed_by_key_id: null,
    });
    const { body }: { body: unknown } = await anyone
      .get(`/v1/registry/agents/${agent.id}`)
      .expect(200);
    expect((body as { card: unknown }).card).toEqual(card({ name }));

    const { body: audit }: { body: unknown } = await org.client
      .get('/v1/organization/audit-events?limit=1')
      .expect(200);
    expect((audit as Found).items[0]).toMatchObject({
      actor_type: 'agent',
      actor_id: agent.id,
      action: 'agent_card.published',
    });
  });

  it('keeps every version, and does not add one for the same card', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const numbers: unknown[] = [];
    for (const version of ['1', '1', '2', '1']) {
      const { body }: { body: unknown } = await publish(client, agent, card({ version })).expect(
        200,
      );
      numbers.push((body as { card_number: number }).card_number);
    }
    expect(numbers).toEqual([1, 1, 2, 3]);
    const base = `/v1/registry/agents/${agent.id}/versions`;
    const { body }: { body: unknown } = await anyone.get(base).expect(200);
    expect((body as Found).items.map((i) => i['card_number'])).toEqual([3, 2, 1]);
    const second = await anyone.get(`${base}/2`).expect(200);
    expect(second.body).toMatchObject({ card: { version: '2' } });
    await anyone.get(`${base}/4`).expect(404);
    await anyone.get(`${base}/0`).expect(400);
  });

  it('numbers versions correctly when many arrive at once', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, i) => publish(client, agent, card({ version: `${i}` }))),
    );
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(200));
    const numbers = all.map((r) => (r.body as { card_number: number }).card_number);
    expect(numbers.sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('withdraws a card everywhere, and can list it again', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    await publish(client, agent, card()).expect(200);
    expect((await asAgent(agent, 'delete')).status).toBe(204);
    const base = `/v1/registry/agents/${agent.id}`;
    for (const path of ['', '/versions', '/versions/1', '/agent-card.json']) {
      await anyone.get(`${base}${path}`).expect(404);
    }
    const { body }: { body: unknown } = await client
      .get('/v1/listings?status=withdrawn')
      .expect(200);
    expect((body as Found).items).toHaveLength(1);
    await client.delete(`/v1/agents/${agent.id}/card`).expect(404);
    await publish(client, agent, card()).expect(200, /"card_number":1/);
    await anyone.get(base).expect(200);
  });

  it('names bad fields, and fields it ignored', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const bad = await publish(client, agent, card({ version: '' })).expect(400);
    expect(bad.text).toContain('"field":"version"');
    const ok = await publish(client, agent, card({ security: [{ main: ['x'] }] })).expect(200);
    expect(ok.body).toMatchObject({ ignored_fields: ['security'] });
  });
});

describe('unauthorized changes', () => {
  it('refuses strangers, members and other organizations', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    const other = await newOrganization();
    const intruder = await other.client.createAgent();
    await publish(org.client, agent, card()).expect(200);
    const path = `/v1/agents/${agent.id}/card`;
    const evil = card({ name: 'Hijacked' });

    await anyone.put(path, evil).expect(401);
    await other.client.put(path, evil).expect(404);
    await other.client.delete(path).expect(404);
    const { body: dev }: { body: unknown } = await org.client
      .post('/v1/developers', { email: `${randomUUID()}@example.com`, name: 'M', role: 'member' })
      .expect(201);
    const { body: key }: { body: unknown } = await org.client
      .post('/v1/api-keys', { name: 'k', developerId: (dev as { id: string }).id })
      .expect(201);
    const member = new Client(app, (key as { apiKey: string }).apiKey);
    await member.put(path, evil).expect(403);
    await member.delete(path).expect(403);
    // An agent's token gives no access to the developer endpoint, not even for itself.
    const token = await anyone.signIn(intruder);
    await request(app.getHttpServer())
      .put(path)
      .set('authorization', `DPoP ${token}`)
      .set('dpop', await dpop(intruder.keys, 'PUT', path, token))
      .send(evil)
      .expect(401);
    const { body }: { body: unknown } = await other.client.get('/v1/listings').expect(200);
    expect((body as Found).items).toEqual([]);
    const now = await anyone.get(`/v1/registry/agents/${agent.id}`).expect(200);
    expect(now.body).toMatchObject({ card_number: 1, card: { name: 'Route planner' } });
  });

  it('is also refused by the database itself', async () => {
    const [a, b] = [await newOrganization(), await newOrganization()];
    const agent = await a.client.createAgent();
    await publish(a.client, agent, card()).expect(200);
    const changed = await withOrganization(db, b.organizationId, (tx) =>
      tx.updateTable('registry.listing').set({ status: 'withdrawn' }).executeTakeFirst(),
    );
    expect(changed.numUpdatedRows).toBe(0n);
    // Publishing under another organization's agent breaks the link between the two.
    await expect(
      withOrganization(db, b.organizationId, (tx) =>
        tx
          .insertInto('registry.card_version')
          .values({
            organization_id: b.organizationId,
            agent_id: agent.id,
            number: 99,
            card: '{}',
            card_sha256: '0'.repeat(64),
            signed_by_key_id: null,
          })
          .execute(),
      ),
    ).rejects.toThrow('foreign key');
    await expect(
      withOrganization(db, a.organizationId, (tx) =>
        tx.updateTable('registry.card_version').set({ number: 5 }).execute(),
      ),
    ).rejects.toThrow('permission denied');
  });

  it('hides suspended agents and organizations at once', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    await publish(org.client, agent, card()).expect(200);
    const status = async () => (await anyone.get(`/v1/registry/agents/${agent.id}`)).status;
    await org.client.post(`/v1/agents/${agent.id}/suspend`).expect(200);
    expect(await status()).toBe(404);
    await org.client.post(`/v1/agents/${agent.id}/resume`).expect(200);
    expect(await status()).toBe(200);
    await organizations.setOrganizationStatus(org.organizationId, 'suspended');
    expect(await status()).toBe(404);
    expect((await search(`organizationId=${org.organizationId}`)).items).toEqual([]);
    await organizations.setOrganizationStatus(org.organizationId, 'active');
    await org.client.post(`/v1/agents/${agent.id}/revoke`).expect(200);
    expect(await status()).toBe(404);
    await publish(org.client, agent, card({ version: '9' })).expect(409);
  });
});

describe('search', () => {
  let org: Awaited<ReturnType<typeof newOrganization>>;
  const skill = (id: string, tags: string[], description = 'x') => ({
    id,
    name: id,
    description,
    tags,
  });
  beforeAll(async () => {
    org = await newOrganization('Finder');
    const grpc = { url: 'https://g.example', protocolBinding: 'GRPC', protocolVersion: '1.0' };
    const cards = [
      card({ name: 'Alpha', skills: [skill('translate', ['Language', 'legal'])] }),
      card({ name: 'Beta', skills: [skill('translate', ['language'])] }),
      card({ name: 'Gamma', skills: [skill('ocr', ['scan'], 'Reads invoices')] }),
      card({ name: 'Delta', supportedInterfaces: [grpc] }),
    ];
    for (const body of cards)
      await publish(org.client, await org.client.createAgent(), body).expect(200);
  });
  const here = (query: string) => names(`organizationId=${org.organizationId}&${query}`);

  it.each([
    ['', ['Delta', 'Gamma', 'Beta', 'Alpha']],
    ['q=INVOICES', ['Gamma']],
    ['q=translate', ['Beta', 'Alpha']],
    ['q=translate -legal', ['Beta']],
    ['q=nothing-like-this', []],
    ['tag=LANGUAGE', ['Beta', 'Alpha']],
    ['tag=language&tag=legal', ['Alpha']],
    ['tag=lang', []],
    ['binding=GRPC', ['Delta']],
    ['binding=GRPC&tag=language', []],
    ['verified=true', []],
    ['verified=false&q=ocr', ['Gamma']],
  ])('filters with "%s"', async (query, expected) => {
    expect(await here(query)).toEqual(expected);
  });

  it('treats strange input as text', async () => {
    for (const q of ["'; drop table registry.listing; --", '((&|!', '"', '%', '\\', ':*']) {
      await anyone.get('/v1/registry/agents').query({ q, tag: q, binding: q }).expect(200);
    }
    await anyone.get('/v1/registry/agents?q=%00').expect(400);
    await anyone.get('/v1/registry/agents?unknown=1').expect(400);
    await anyone.get('/v1/registry/agents?limit=101').expect(400);
  });

  it('pages without skipping or repeating, even while cards change', async () => {
    const seen: unknown[] = [];
    let after = '';
    do {
      const page = await search(`organizationId=${org.organizationId}&limit=1${after}`);
      seen.push(...page.items.map((i) => i['name']));
      // Updating a card that was already seen must not move it to another page.
      if (seen.length === 1) {
        await publish(
          org.client,
          { id: page.items[0]!['agent_id'] as string },
          card({ name: 'Delta', version: '2' }),
        ).expect(200);
      }
      after = page.next ? `&after=${page.next}` : '';
    } while (after);
    expect(seen).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha']);
  });
});

describe('domain verification', () => {
  interface Domain {
    id: string;
    verified_at: string | null;
    dns_record: { name: string; value: string };
  }
  const add = async (client: Client, domain: string) =>
    (await client.post('/v1/domains', { domain }).expect(201)).body as Domain;
  const verify = async (client: Client, id: string) =>
    (await client.post(`/v1/domains/${id}/verify`).expect(200)).body as Domain;

  it('counts only while the right record is in DNS', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    await publish(org.client, agent, card()).expect(200);
    const added = await add(org.client, 'Shop.Example');
    const found = async () => names(`domain=shop.example&verified=true`);
    const shown = async () =>
      ((await anyone.get(new URL(agent.uri).pathname).expect(200)).body as Record<string, unknown>)[
        'organization'
      ];
    expect(added.dns_record.name).toBe('_bothsigned.shop.example');
    expect((await verify(org.client, added.id)).verified_at).toBeNull();
    dns.records.set(added.dns_record.name, ['something else', `${added.dns_record.value}x`]);
    expect((await verify(org.client, added.id)).verified_at).toBeNull();
    expect(await found()).toEqual([]);

    dns.records.set(added.dns_record.name, ['something else', added.dns_record.value]);
    expect((await verify(org.client, added.id)).verified_at).not.toBeNull();
    expect(await found()).toEqual(['Route planner']);
    expect(await shown()).toMatchObject({ verified_domains: ['shop.example'] });

    // A DNS failure is not a "no".
    dns.state.failing = true;
    await org.client.post(`/v1/domains/${added.id}/verify`).expect(503);
    dns.state.failing = false;
    expect(await found()).toEqual(['Route planner']);

    dns.records.delete(added.dns_record.name);
    expect((await verify(org.client, added.id)).verified_at).toBeNull();
    expect(await found()).toEqual([]);
    expect(await shown()).toMatchObject({ verified_domains: [] });
  });

  it('expires after 90 days', async () => {
    const org = await newOrganization();
    await publish(org.client, await org.client.createAgent(), card()).expect(200);
    const added = await add(org.client, 'old.example');
    const age = async (days: number) => {
      await withOrganization(db, org.organizationId, (tx) =>
        tx
          .updateTable('identity.domain')
          .set({ verified_at: new Date(Date.now() - days * 86_400_000) })
          .where('id', '=', added.id)
          .execute(),
      );
      return names('domain=old.example');
    };
    expect(await age(89)).toHaveLength(1);
    expect(await age(91)).toHaveLength(0);
  });

  it('cannot use the record of another organization', async () => {
    const [owner, thief] = [await newOrganization(), await newOrganization()];
    const real = await add(owner.client, 'bank.example');
    dns.records.set(real.dns_record.name, [real.dns_record.value]);
    const fake = await add(thief.client, 'bank.example');
    expect(fake.dns_record.value).not.toBe(real.dns_record.value);
    expect((await verify(thief.client, fake.id)).verified_at).toBeNull();
    await thief.client.post(`/v1/domains/${real.id}/verify`).expect(404);
    await thief.client.delete(`/v1/domains/${real.id}`).expect(404);
    await owner.client.post('/v1/domains', { domain: 'BANK.example.' }).expect(409);
    await owner.client.post('/v1/domains', { domain: '10.0.0.1' }).expect(400);
    await owner.client.delete(`/v1/domains/${real.id}`).expect(204);
  });
});

describe('compatibility with the official A2A SDK 1.3.0', () => {
  const signer = (agent: TestAgent) =>
    generateAgentCardSignature(agent.keys.privateKey, {
      alg: agent.keys.alg,
      kid: agent.keyId,
      typ: 'JOSE',
    });
  // The SDK follows the specification only when it gets the plain JSON of a card. See below.
  const plain = (value: unknown) => value as SdkCard;
  const sign = async (agent: TestAgent, value: object) =>
    ({ ...(await signer(agent)(plain(value))) }) as Record<string, unknown>;
  const verify = (agent: TestAgent, value: unknown) =>
    verifyAgentCardSignature(() => Promise.resolve(agent.keys.jwk))(plain(value));

  it.each(['Ed25519', 'ES256'] as const)(
    'accepts a card the SDK signed with %s, and the SDK accepts what we serve',
    async (alg) => {
      const { client } = await newOrganization();
      const agent = await client.createAgent(alg);
      const res = await publish(client, agent, await sign(agent, card())).expect(200);
      expect(res.body).toMatchObject({ signed_by_key_id: agent.keyId, ignored_fields: [] });
      const served = await anyone
        .get(`/v1/registry/agents/${agent.id}/agent-card.json`)
        .expect(200);
      expect(SdkCard.fromJSON(served.body).skills[0]?.id).toBe('plan-route');
      await verify(agent, served.body);
      await expect(verify(agent, { ...served.body, version: '9' })).rejects.toThrow('No valid');
      await anyone
        .get(`/v1/registry/agents/${agent.id}/agent-card.json`)
        .set('if-none-match', served.headers['etag'] as string)
        .expect(304);
    },
  );

  it('refuses a changed card, and a signature by a revoked key is not trusted', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const signed = await sign(agent, card());
    await publish(client, agent, { ...signed, description: 'Changed' }).expect(400);
    const second = await newKeys();
    await client.addKey(agent.id, second);
    await client
      .post(`/v1/agents/${agent.id}/keys/${agent.keyId}/revoke`, { reason: 'x' })
      .expect(204);
    const res = await publish(client, agent, signed).expect(200);
    expect(res.body).toMatchObject({ signed_by_key_id: null });
  });

  it('does not trust the key of another agent', async () => {
    const { client } = await newOrganization();
    const [agent, other] = [await client.createAgent(), await client.createAgent()];
    const res = await publish(client, agent, await sign(other, card())).expect(200);
    expect(res.body).toMatchObject({ signed_by_key_id: null });
  });

  it('known problem: with its own card type, the SDK does not sign the security schemes', async () => {
    // Its verifier then accepts a card whose security schemes were changed. We must not.
    // If this test fails, the SDK was fixed: update docs/REGISTRY.md.
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const typed = await signer(agent)(SdkCard.fromJSON(card()));
    const changed = card({
      securitySchemes: { main: { httpAuthSecurityScheme: { scheme: 'Basic' } } },
    });
    await verifyAgentCardSignature(() => Promise.resolve(agent.keys.jwk))({
      ...SdkCard.fromJSON(changed),
      signatures: typed.signatures,
    });
    for (const value of [card(), changed]) {
      const signed = { ...value, signatures: typed.signatures };
      await publish(client, agent, signed).expect(400);
    }
  });

  it('known difference: the SDK drops empty required values before signing', async () => {
    // A2A 8.4.1 keeps an empty entry such as {"main": {}}. SDK 1.3.0 removes it, so its signature
    // does not cover the requirement. If this test fails, the SDK was fixed: update REGISTRY.md.
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const value = card({ securityRequirements: [{ schemes: { main: { list: [] } } }] });
    await publish(client, agent, await sign(agent, value)).expect(400);
  });
});

it('can use its search index, although access rules apply', async () => {
  const client = new pg.Client({
    connectionString: ownerUrl.replace(/\/\/[^@]+@/, '//bothsigned_app:app-test@'),
  });
  await client.connect();
  try {
    await client.query('set enable_seqscan = off');
    const { rows } = await client.query<Record<string, string>>(
      "explain select * from registry.public_listing where search @@ websearch_to_tsquery('simple', 'route')",
    );
    expect(rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('listing_search');
  } finally {
    await client.end();
  }
});
