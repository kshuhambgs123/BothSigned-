import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import type { NestInterceptor } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createLocalJWKSet, jwtVerify, SignJWT, UnsecuredJWT, type JSONWebKeySet } from 'jose';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { tap } from 'rxjs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { OrganizationsService } from '../src/identity/organizations.service.js';
import { ServerKeysService } from '../src/identity/server-keys.service.js';
import { ACCESS_RULE } from '../src/platform/access.js';
import { loadConfig } from '../src/platform/config.js';
import { createDatabase, withOrganization, type Db } from '../src/platform/database.js';
import { DOCUMENTATION, type RouteDocumentation } from '../src/platform/documented.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { assertion, Client, dpop, newKeys, PUBLIC_URL, type TestAgent } from './identity-client.js';

const ENCRYPTION_KEY = 'ab'.repeat(32);
const lines: string[] = [];
const logger = createLogger('info', 'test', { write: (l) => void lines.push(l) });
let app: NestExpressApplication;
let db: Db;
let organizations: OrganizationsService;
let anyone: Client;

async function newApp(change: Record<string, string> = {}) {
  const config = loadConfig('api', {
    APP_DATABASE_URL: inject('app'),
    VALKEY_URL: `${inject('valkey')}/7`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: ENCRYPTION_KEY,
    RATE_LIMIT_PER_MINUTE: '100000',
    ...change,
  });
  const module = ApiModule.forRoot(config, logger);
  module.imports?.push(DiscoveryModule);
  const created = await createHttpApp(module, logger);
  created.useGlobalInterceptors(checkResponses);
  await created.init();
  return created;
}

/** Compares every successful response in this file with its documented shape. */
const checkResponses: NestInterceptor = {
  intercept: (context, next) =>
    next.handle().pipe(
      tap((value: unknown) => {
        const documented = Reflect.getMetadata(DOCUMENTATION, context.getHandler()) as
          RouteDocumentation | undefined;
        const sent: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
        if (documented?.response) documented.response.parse(sent);
        else expect(sent).toBeUndefined();
      }),
    ),
};

async function newOrganization(name = 'Acme') {
  const created = await organizations.createOrganization({
    name,
    ownerName: 'Olga Owner',
    ownerEmail: `${randomUUID()}@example.com`,
  });
  return { ...created, client: new Client(app, created.apiKey) };
}

beforeAll(async () => {
  db = createDatabase(inject('app'), () => undefined);
  organizations = new OrganizationsService(db);
  app = await newApp();
  anyone = new Client(app);
});
afterAll(async () => {
  await app.close();
  await db.destroy();
});

describe('the normal path', () => {
  it.each(['Ed25519', 'ES256'] as const)(
    'registers an agent, signs in with %s and is recognized',
    async (alg) => {
      const org = await newOrganization();
      const agent = await org.client.createAgent(alg);
      const token = await anyone.signIn(agent);
      const proof = await dpop(agent.keys, 'GET', '/v1/agent', token);
      const { body }: { body: unknown } = await anyone.whoAmI(token, proof).expect(200);
      expect(body).toMatchObject({ id: agent.uri, status: 'active' });
    },
  );

  it('lets anyone look up an agent by its ID, without internal details', async () => {
    const org = await newOrganization('Public Name');
    const agent = await org.client.createAgent();
    const { body }: { body: unknown } = await anyone.get(new URL(agent.uri).pathname).expect(200);
    expect(body).toEqual({
      id: agent.uri,
      status: 'active',
      organization: { id: org.organizationId, name: 'Public Name', verified: false },
      keys: [
        {
          key_id: agent.keyId,
          public_jwk: agent.keys.jwk,
          valid_from: expect.any(String) as string,
          expires_at: null,
          revoked_at: null,
        },
      ],
    });
  });

  it('publishes keys that verify its tokens', async () => {
    const agent = await (await newOrganization()).client.createAgent();
    const { body }: { body: unknown } = await anyone.get('/.well-known/jwks.json').expect(200);
    expect(JSON.stringify(body)).not.toContain('"d"');
    const { payload } = await jwtVerify(
      await anyone.signIn(agent),
      createLocalJWKSet(body as JSONWebKeySet),
      { issuer: PUBLIC_URL, audience: PUBLIC_URL, typ: 'at+jwt' },
    );
    expect(payload.exp! - payload.iat!).toBe(300);
    await anyone
      .get('/.well-known/oauth-authorization-server')
      .expect(200)
      .expect((r) => expect((r.body as { issuer: string }).issuer).toBe(PUBLIC_URL));
  });
});

describe('sign-in attacks', () => {
  let agent: TestAgent;
  let other: TestAgent;
  beforeAll(async () => {
    const org = await newOrganization();
    agent = await org.client.createAgent();
    other = await (await newOrganization()).client.createAgent();
  });
  const proof = () => dpop(agent.keys, 'POST', '/oauth/token');
  const refused = async (clientAssertion: string) => {
    const res = await anyone.requestToken(clientAssertion, await proof()).expect(401);
    expect(res.body).toEqual({
      error: 'invalid_client',
      error_description: 'Client authentication failed',
    });
  };
  const in_ = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

  it('refuses a repeated assertion', async () => {
    const once = await assertion(agent);
    await anyone.requestToken(once, await proof()).expect(200);
    await refused(once);
  });

  it('accepts a copied assertion only once when sent many times together', async () => {
    const copy = await assertion(agent);
    const proofs = await Promise.all(Array.from({ length: 6 }, proof));
    const all = await Promise.all(proofs.map((p) => anyone.requestToken(copy, p)));
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it.each<[string, () => { claims?: object; header?: object }]>([
    ['another audience', () => ({ claims: { aud: 'https://evil.test' } })],
    ['the token address as audience', () => ({ claims: { aud: `${PUBLIC_URL}/oauth/token` } })],
    ['several audiences', () => ({ claims: { aud: [PUBLIC_URL, 'https://evil.test'] } })],
    ['an expired assertion', () => ({ claims: { exp: in_(-30) } })],
    ['no expiry', () => ({ claims: { exp: undefined } })],
    ['a very long life', () => ({ claims: { exp: in_(3600) } })],
    ['an old issue time', () => ({ claims: { iat: in_(-3600) } })],
    ['no jti', () => ({ claims: { jti: undefined } })],
    ['a jti that is not text', () => ({ claims: { jti: { a: 1 } } })],
    ['another issuer', () => ({ claims: { iss: other.uri } })],
    ['another agent as subject', () => ({ claims: { iss: other.uri, sub: other.uri } })],
    ['the key ID of another agent', () => ({ header: { kid: other.keyId } })],
    ['the wrong message type', () => ({ header: { typ: 'at+jwt' } })],
    ['a subject on another server', () => ({ claims: { sub: `https://evil.test/v1/agents/1` } })],
  ])('refuses %s', async (_name, change) => {
    await refused(await assertion(agent, change() as Parameters<typeof assertion>[1]));
  });

  it('refuses unsigned assertions and signatures made with the public key as a password', async () => {
    const claims = { jti: randomUUID() };
    await refused(
      new UnsecuredJWT(claims)
        .setIssuer(agent.uri)
        .setSubject(agent.uri)
        .setAudience(PUBLIC_URL)
        .setIssuedAt()
        .setExpirationTime('1m')
        .encode(),
    );
    await refused(
      await new SignJWT(claims)
        .setProtectedHeader({
          alg: 'HS256',
          typ: 'client-authentication+jwt',
          kid: agent.keyId,
        })
        .setIssuer(agent.uri)
        .setSubject(agent.uri)
        .setAudience(PUBLIC_URL)
        .setIssuedAt()
        .setExpirationTime('1m')
        .sign(Buffer.from(agent.keys.jwk.x!.padEnd(64, 'x'))),
    );
  });

  it('requires a valid DPoP proof', async () => {
    const send = async (p?: string) => {
      const res = await anyone.requestToken(await assertion(agent), p).expect(400);
      expect((res.body as { error: string }).error).toBe('invalid_dpop_proof');
    };
    await send();
    await send('garbage');
    await send(`${await proof()}, ${await proof()}`);
  });

  it.each([
    [{ grant_type: 'password' }, 'unsupported_grant_type'],
    [{ grant_type: ['client_credentials', 'x'] }, 'invalid_request'],
    [{}, 'invalid_request'],
  ])('answers a malformed request %j with a standard error', async (form, error) => {
    const res = await anyone
      .post('/oauth/token')
      .type('form')
      .send({ client_assertion: 'x', client_assertion_type: 'x', ...form })
      .expect(400);
    expect((res.body as { error: string }).error).toBe(error);
    await anyone.post('/oauth/token', form).expect(400);
  });

  it('does not write credentials to the log', async () => {
    const secret = await assertion(agent, { claims: { aud: 'https://evil.test' } });
    await refused(secret);
    const log = lines.join('');
    expect(log).toContain('Token request refused');
    expect(log).not.toContain(secret);
    expect(log).not.toMatch(/bsk_[0-9a-f]{32}_/);
  });
});

describe('stolen or altered access tokens', () => {
  let agent: TestAgent;
  let token: string;
  beforeAll(async () => {
    agent = await (await newOrganization()).client.createAgent();
    token = await anyone.signIn(agent);
  });
  const path = '/v1/agent';

  it('is useless without the key it is bound to', async () => {
    const thief = await newKeys();
    await anyone.whoAmI(token).expect(401);
    await anyone.whoAmI(token, undefined, 'Bearer').expect(401);
    const res = await anyone.whoAmI(token, await dpop(thief, 'GET', path, token)).expect(401);
    expect(res.headers['www-authenticate']).toContain('DPoP error="invalid_token"');
    expect(res.text).not.toContain('different key');
  });

  it('refuses a repeated proof', async () => {
    const proof = await dpop(agent.keys, 'GET', path, token);
    await anyone.whoAmI(token, proof).expect(200);
    await anyone.whoAmI(token, proof).expect(401);
  });

  it.each<[string, Parameters<typeof dpop>[4]]>([
    ['another method', { claims: { htm: 'POST' } }],
    ['another path', { claims: { htu: `${PUBLIC_URL}/v1/agents` } }],
    ['another host', { claims: { htu: 'https://evil.test/v1/agent' } }],
    ['an old time', { claims: { iat: Math.floor(Date.now() / 1000) - 300 } }],
    ['a future time', { claims: { iat: Math.floor(Date.now() / 1000) + 300 } }],
    ['another token', { claims: { ath: 'x' } }],
    ['no token hash', { claims: { ath: undefined } }],
    ['no jti', { claims: { jti: undefined } }],
    ['the wrong type', { header: { typ: 'JWT' } }],
  ])('refuses a proof for %s', async (_name, change) => {
    await anyone.whoAmI(token, await dpop(agent.keys, 'GET', path, token, change)).expect(401);
  });

  it('refuses a proof that contains a private key', async () => {
    const header = { jwk: { ...agent.keys.jwk, d: randomBytes(32).toString('base64url') } };
    const proof = await dpop(agent.keys, 'GET', path, token, { header });
    await anyone.whoAmI(token, proof).expect(401);
  });

  it('refuses a changed token and one the agent signed itself', async () => {
    const [head, body, signature] = token.split('.') as [string, string, string];
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    const edited = Buffer.from(JSON.stringify({ ...claims, exp: 9_999_999_999 }));
    const changed = `${head}.${edited.toString('base64url')}.${signature}`;
    await anyone.whoAmI(changed, await dpop(agent.keys, 'GET', path, changed)).expect(401);
    const forged = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'Ed25519', typ: 'at+jwt', kid: agent.keyId })
      .sign(agent.keys.privateKey);
    await anyone.whoAmI(forged, await dpop(agent.keys, 'GET', path, forged)).expect(401);
  });
});

describe('revocation and rotation', () => {
  const works = async (agent: TestAgent, token: string) =>
    (await anyone.whoAmI(token, await dpop(agent.keys, 'GET', '/v1/agent', token))).status;
  const signIn = async (agent: TestAgent) =>
    (
      await anyone.requestToken(
        await assertion(agent),
        await dpop(agent.keys, 'POST', '/oauth/token'),
      )
    ).status;

  it('stops existing tokens and new sign-ins as soon as a key is revoked', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const token = await anyone.signIn(agent);
    expect(await works(agent, token)).toBe(200);
    const url = `/v1/agents/${agent.id}/keys/${agent.keyId}/revoke`;
    await client.post(url, { reason: 'Laptop stolen' }).expect(204);
    expect(await works(agent, token)).toBe(401);
    expect(await signIn(agent)).toBe(401);
    await client.post(url, { reason: 'again' }).expect(404);
    // The key can never come back, for this agent or another one.
    expect((await client.addKey(agent.id, agent.keys)).status).toBe(409);
    const { body }: { body: unknown } = await anyone.get(new URL(agent.uri).pathname).expect(200);
    expect((body as { keys: { revoked_at: string }[] }).keys[0]?.revoked_at).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain('Laptop');
  });

  it('keeps the old key during the overlap and ends it afterwards', async () => {
    const { client } = await newOrganization();
    const old = await client.createAgent();
    const keys = await newKeys('ES256');
    const added = await client.addKey(old.id, keys, {
      replaces: { keyId: old.keyId, overlapSeconds: 3 },
    });
    expect(added.status).toBe(201);
    const fresh = { ...old, keys, keyId: (added.body as { key_id: string }).key_id };
    const oldToken = await anyone.signIn(old);
    expect(await signIn(fresh)).toBe(200);
    await new Promise((done) => setTimeout(done, 3_100));
    expect(await signIn(old)).toBe(401);
    expect(await works(old, oldToken)).toBe(401);
    expect(await signIn(fresh)).toBe(200);
  });

  it('can end the old key at once', async () => {
    const { client } = await newOrganization();
    const old = await client.createAgent();
    const replaces = { keyId: old.keyId, overlapSeconds: 0 };
    expect((await client.addKey(old.id, await newKeys(), { replaces })).status).toBe(201);
    expect(await signIn(old)).toBe(401);
    expect((await client.addKey(old.id, await newKeys(), { replaces })).status).toBe(400);
  });

  it('does not change the old key when the new one is refused', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const used = await client.createAgent();
    const replaces = { keyId: agent.keyId, overlapSeconds: 0 };
    expect((await client.addKey(agent.id, used.keys, { replaces })).status).toBe(409);
    expect(await signIn(agent)).toBe(200);
  });

  it('suspends and resumes an agent, but revokes it for ever', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const token = await anyone.signIn(agent);
    await client.post(`/v1/agents/${agent.id}/suspend`).expect(200);
    expect(await works(agent, token)).toBe(401);
    await client.post(`/v1/agents/${agent.id}/resume`).expect(200);
    expect(await works(agent, token)).toBe(200);
    await client.post(`/v1/agents/${agent.id}/revoke`).expect(200);
    expect(await works(agent, token)).toBe(401);
    await client.post(`/v1/agents/${agent.id}/resume`).expect(409);
    await client.post(`/v1/agents/${agent.id}/key-challenges`).expect(409);
  });

  it('stops everyone in a suspended organization', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    const token = await anyone.signIn(agent);
    await organizations.setOrganizationStatus(org.organizationId, 'suspended');
    expect(await works(agent, token)).toBe(401);
    expect(await signIn(agent)).toBe(401);
    await org.client.get('/v1/organization').expect(401);
    const { body }: { body: unknown } = await anyone.get(new URL(agent.uri).pathname).expect(200);
    expect((body as { status: string }).status).toBe('suspended');
  });
});

describe('proving possession of a key', () => {
  it('refuses an expired challenge', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const good = await client.prove(agent.id, await newKeys());
    await withOwner(async (c) => {
      // Even the owner of the tables is held by tenant isolation, so it is lifted for this test.
      await c.query('begin; alter table identity.key_challenge no force row level security');
      const changed = await c.query(
        "update identity.key_challenge set expires_at = now() - interval '1 second' where agent_id = $1",
        [agent.id],
      );
      expect(changed.rowCount).toBe(1);
      await c.query('alter table identity.key_challenge force row level security; commit');
    });
    await client.post(`/v1/agents/${agent.id}/keys`, good).expect(400);
  });

  it('refuses a proof by another key, for another agent, or used twice', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const second = await client.createAgent();
    const [mine, theirs] = [await newKeys(), await newKeys()];
    const url = `/v1/agents/${agent.id}/keys`;
    const good = await client.prove(agent.id, mine);
    await client.post(url, { ...good, publicKey: theirs.jwk }).expect(400);
    await client.post(url, await client.prove(second.id, mine)).expect(400);
    await client.post(url, good).expect(201);
    await client.post(url, { ...good, publicKey: mine.jwk }).expect(400);
  });

  it('refuses a key that another organization already uses', async () => {
    const theirs = await (await newOrganization()).client.createAgent();
    const { client } = await newOrganization();
    const mine = await client.createAgent();
    expect((await client.addKey(mine.id, theirs.keys)).status).toBe(409);
  });

  it('refuses private, weak and unsupported keys', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    const good = await client.prove(agent.id, await newKeys());
    for (const publicKey of [
      { ...good.publicKey, d: 'x' },
      { kty: 'oct', k: 'c2VjcmV0' },
      { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' },
      {},
    ]) {
      await client.post(`/v1/agents/${agent.id}/keys`, { ...good, publicKey }).expect(400);
    }
  });

  it('limits an agent to five usable keys', async () => {
    const { client } = await newOrganization();
    const agent = await client.createAgent();
    for (let i = 0; i < 4; i++) {
      expect((await client.addKey(agent.id, await newKeys())).status).toBe(201);
    }
    expect((await client.addKey(agent.id, await newKeys())).status).toBe(409);
  });
});

describe('separation between organizations', () => {
  it('answers 404 for every operation on another organization’s agent', async () => {
    const victim = await (await newOrganization()).client.createAgent();
    const { client } = await newOrganization();
    const base = `/v1/agents/${victim.id}`;
    await client.get(base).expect(404);
    for (const action of ['suspend', 'resume', 'revoke', 'key-challenges']) {
      await client.post(`${base}/${action}`).expect(404);
    }
    await client.post(`${base}/keys/${victim.keyId}/revoke`, { reason: 'x' }).expect(404);
    const { body }: { body: unknown } = await client.get('/v1/agents').expect(200);
    expect(body).toEqual({ items: [] });
    await anyone.signIn(victim);
  });

  it('hides developers, API keys and audit events of others', async () => {
    const [a, b] = [await newOrganization('A'), await newOrganization('B')];
    await a.client.post(`/v1/developers/${b.developerId}/disable`).expect(404);
    await a.client.post('/v1/api-keys', { name: 'x', developerId: b.developerId }).expect(404);
    const { body: keys }: { body: unknown } = await b.client.get('/v1/api-keys').expect(200);
    const [key] = (keys as { items: { id: string }[] }).items;
    await a.client.delete(`/v1/api-keys/${key!.id}`).expect(404);
    const { body: audit }: { body: unknown } = await a.client
      .get('/v1/organization/audit-events')
      .expect(200);
    expect(JSON.stringify(audit)).not.toContain(b.developerId);
  });

  it('refuses an API key whose organization part was changed', async () => {
    const [a, b] = [await newOrganization(), await newOrganization()];
    const parts = a.apiKey.split('_');
    parts[1] = b.apiKey.split('_')[1]!;
    await new Client(app, parts.join('_')).get('/v1/organization').expect(401);
  });
});

describe('developers, roles and API keys', () => {
  async function member(org: Awaited<ReturnType<typeof newOrganization>>, role: string) {
    const { body }: { body: unknown } = await org.client
      .post('/v1/developers', { email: `${randomUUID()}@example.com`, name: 'Dev', role })
      .expect(201);
    const { id } = body as { id: string };
    const res = await org.client.post('/v1/api-keys', { name: 'k', developerId: id }).expect(201);
    const key = res.body as { id: string; apiKey: string };
    return { id, keyId: key.id, client: new Client(app, key.apiKey) };
  }

  it('gives each role only its own rights', async () => {
    const org = await newOrganization();
    const [admin, reader] = [await member(org, 'admin'), await member(org, 'member')];
    const agent = { name: 'x' };
    const developer = { email: 'new@example.com', name: 'x', role: 'owner' };
    await reader.client.get('/v1/agents').expect(200);
    await reader.client.post('/v1/agents', agent).expect(403);
    await reader.client.get('/v1/organization/audit-events').expect(403);
    await admin.client.post('/v1/agents', agent).expect(201);
    // An admin must not be able to make an owner.
    await admin.client.post('/v1/developers', developer).expect(403);
    await admin.client.post(`/v1/developers/${org.developerId}/disable`).expect(403);
    await admin.client
      .post('/v1/api-keys', { name: 'x', developerId: org.developerId })
      .expect(403);
    const { body }: { body: unknown } = await reader.client.get('/v1/api-keys').expect(200);
    expect((body as { items: unknown[] }).items).toHaveLength(1);
  });

  it('refuses wrong, revoked and expired API keys and disabled developers', async () => {
    const org = await newOrganization();
    const status = async (key: string) =>
      (await new Client(app, key).get('/v1/organization')).status;
    expect(await status(`${org.apiKey.slice(0, -4)}0000`)).toBe(401);
    expect(await status('nonsense')).toBe(401);
    await anyone.get('/v1/organization').expect(401);

    const expiresAt = new Date(Date.now() + 1_000).toISOString();
    const { body }: { body: unknown } = await org.client
      .post('/v1/api-keys', { name: 's', expiresAt })
      .expect(201);
    const { apiKey } = body as { apiKey: string };
    expect(await status(apiKey)).toBe(200);
    await new Promise((done) => setTimeout(done, 1_100));
    expect(await status(apiKey)).toBe(401);

    const revoked = await member(org, 'member');
    await org.client.delete(`/v1/api-keys/${revoked.keyId}`).expect(204);
    await revoked.client.get('/v1/organization').expect(401);
    const disabled = await member(org, 'member');
    await org.client.post(`/v1/developers/${disabled.id}/disable`).expect(204);
    await disabled.client.get('/v1/organization').expect(401);
  });

  it('never leaves an organization without an owner, even with simultaneous requests', async () => {
    const org = await newOrganization();
    await org.client.post(`/v1/developers/${org.developerId}/disable`).expect(409);
    // Many pairs at once, because a single attempt rarely hits the dangerous moment.
    const pairs = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const first = await newOrganization();
        return { first, second: await member(first, 'owner') };
      }),
    );
    for (const { first, second } of pairs) {
      const results = await Promise.all([
        first.client.post(`/v1/developers/${second.id}/disable`),
        second.client.post(`/v1/developers/${first.developerId}/disable`),
      ]);
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    }
  });

  it('pages through the audit log without skipping or repeating events', async () => {
    const org = await newOrganization();
    for (let i = 0; i < 4; i++) await org.client.post('/v1/agents', { name: `a${i}` }).expect(201);
    const seen: string[] = [];
    let before = '';
    for (;;) {
      const page = await org.client.get(`/v1/organization/audit-events?limit=1${before}`);
      const { items } = page.body as { items: { id: string; action: string }[] };
      if (items.length === 0) break;
      seen.push(items[0]!.action);
      before = `&before=${items[0]!.id}`;
    }
    // The first two were written in one transaction, so their times are identical.
    const agents = Array<string>(4).fill('agent.created');
    expect(seen).toEqual([...agents, 'api_key.created', 'organization.created']);
  });

  it('stores only a hash of each API key', async () => {
    const org = await newOrganization();
    const secret = org.apiKey.split('_')[3]!;
    const rows = await withOrganization(db, org.organizationId, (tx) =>
      tx.selectFrom('identity.api_key').selectAll().execute(),
    );
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(rows[0]?.secret_hash.toString('utf8')).not.toContain(secret);
  });

  it('records changes, and nobody can edit the record', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    const { body }: { body: unknown } = await org.client
      .get('/v1/organization/audit-events')
      .expect(200);
    const actions = (body as { items: { action: string }[] }).items.map((i) => i.action);
    expect(actions.sort()).toEqual([
      'agent.created',
      'agent_key.added',
      'api_key.created',
      'organization.created',
    ]);
    const change = (run: (tx: Parameters<Parameters<typeof withOrganization>[2]>[0]) => unknown) =>
      withOrganization(db, org.organizationId, async (tx) => {
        await run(tx);
      });
    await expect(change((tx) => tx.deleteFrom('identity.audit_event').execute())).rejects.toThrow(
      'permission denied',
    );
    await org.client
      .post(`/v1/agents/${agent.id}/keys/${agent.keyId}/revoke`, { reason: 'x' })
      .expect(204);
    await expect(
      change((tx) => tx.updateTable('identity.agent_key').set({ revoked_at: null }).execute()),
    ).rejects.toThrow('a revocation cannot be changed');
  });
});

describe('input checks', () => {
  it('names bad fields and refuses unknown ones', async () => {
    const { client } = await newOrganization();
    const res = await client.post('/v1/agents', { name: '', admin: true }).expect(400);
    const { errors } = JSON.parse(res.text) as { errors: { field: string }[] };
    expect(errors.map((e) => e.field)).toContain('name');
    await client.get('/v1/agents/not-a-uuid').expect(400);
    await client.get('/v1/agents?limit=1000').expect(400);
    const twice = { email: 'same@example.com', name: 'x', role: 'member' };
    await client.post('/v1/developers', twice).expect(201);
    await client.post('/v1/developers', { ...twice, email: 'SAME@example.com' }).expect(409);
  });

  it('pages through every agent exactly once', async () => {
    const { client } = await newOrganization();
    for (let i = 0; i < 5; i++) await client.post('/v1/agents', { name: `a${i}` }).expect(201);
    const seen: string[] = [];
    let after = '';
    for (;;) {
      const { body }: { body: unknown } = await client
        .get(`/v1/agents?limit=2${after}`)
        .expect(200);
      const { items } = body as { items: { id: string }[] };
      if (items.length === 0) break;
      seen.push(...items.map((i) => i.id));
      after = `&after=${items.at(-1)!.id}`;
    }
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
  });
});

describe('the server itself', () => {
  it('has a declared access rule on every route', () => {
    const reflector = app.get(Reflector);
    const scanner = new MetadataScanner();
    const missing: string[] = [];
    let routes = 0;
    for (const { instance, metatype } of app.get(DiscoveryService).getControllers()) {
      const prototype = Object.getPrototypeOf(instance) as Record<string, () => unknown>;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[name]!;
        if (Reflect.getMetadata('path', handler) === undefined) continue;
        routes++;
        if (!reflector.getAllAndOverride(ACCESS_RULE, [handler, metatype!])) missing.push(name);
      }
    }
    expect(routes).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('stores its signing key encrypted, and will not start with the wrong encryption key', async () => {
    const { rows } = await withOwner((c) =>
      c.query<{ encrypted_private_key: Buffer }>('select * from identity.server_key'),
    );
    expect(rows.length).toBeGreaterThan(0);
    // The fixed start of every unencrypted Ed25519 private key.
    const plainStart = Buffer.from('302e020100300506032b6570', 'hex');
    expect(rows.every((r) => !r.encrypted_private_key.includes(plainStart))).toBe(true);
    await expect(newApp({ KEY_ENCRYPTION_KEY: 'cd'.repeat(32) })).rejects.toThrow(
      'KEY_ENCRYPTION_KEY does not match',
    );
  });

  it('keeps tokens valid when the server key is rotated by another process', async () => {
    const agent = await (await newOrganization()).client.createAgent();
    const before = await anyone.signIn(agent);
    const outside = new ServerKeysService(db, Buffer.from(ENCRYPTION_KEY, 'hex'));
    await outside.rotate();
    const second = await newApp();
    try {
      const there = new Client(second);
      const after = await there.signIn(agent);
      expect(after.split('.')[0]).not.toBe(before.split('.')[0]);
      const proof = (t: string) => dpop(agent.keys, 'GET', '/v1/agent', t);
      await there.whoAmI(before, await proof(before)).expect(200);
      await there.whoAmI(after, await proof(after)).expect(200);
    } finally {
      await second.close();
    }
  });

  it('refuses sign-in when replay protection is unavailable', async () => {
    const agent = await (await newOrganization()).client.createAgent();
    const broken = await newApp({ VALKEY_URL: 'redis://127.0.0.1:1' });
    try {
      const proof = await dpop(agent.keys, 'POST', '/oauth/token');
      await new Client(broken).requestToken(await assertion(agent), proof).expect(503);
    } finally {
      await broken.close();
    }
  });

  it('limits how often one address may call', async () => {
    const limited = await newApp({
      RATE_LIMIT_PER_MINUTE: '20',
      VALKEY_URL: `${inject('valkey')}/8`,
    });
    try {
      const client = new Client(limited);
      const statuses: number[] = [];
      for (let i = 0; i < 45; i++) statuses.push((await client.get('/v1/info')).status);
      expect(statuses[0]).toBe(200);
      expect(statuses).toContain(429);
      await client.get('/health/live').expect(200);
    } finally {
      await limited.close();
    }
  });
});

async function withOwner<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: inject('owner') });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
