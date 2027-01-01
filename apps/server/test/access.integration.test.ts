import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { OrganizationsService } from '../src/identity/organizations.service.js';
import { loadConfig } from '../src/platform/config.js';
import { createDatabase, withOrganization, type Db } from '../src/platform/database.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { checkResponses } from './check-responses.js';
import { Client, dpop, PUBLIC_URL, type TestAgent } from './identity-client.js';

let app: NestExpressApplication;
let db: Db;
let organizations: OrganizationsService;

beforeAll(async () => {
  db = createDatabase(inject('app'), () => undefined);
  organizations = new OrganizationsService(db);
  const silent = createLogger('silent', 'test');
  const config = loadConfig('api', {
    APP_DATABASE_URL: inject('app'),
    VALKEY_URL: `${inject('valkey')}/12`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
    WEBHOOK_KEY: 'cd'.repeat(32),
    RATE_LIMIT_PER_MINUTE: '100000',
  });
  app = await createHttpApp(ApiModule.forRoot(config, silent), silent);
  app.useGlobalInterceptors(checkResponses);
  await app.init();
});
afterAll(async () => {
  await app.close();
  await db.destroy();
});

async function newOrganization() {
  const created = await organizations.createOrganization({
    name: 'Acme',
    ownerName: 'Olga',
    ownerEmail: `${randomUUID()}@example.com`,
  });
  return { ...created, client: new Client(app, created.apiKey) };
}
type Organization = Awaited<ReturnType<typeof newOrganization>>;
async function member(org: Organization, role: string) {
  const { body: dev }: { body: unknown } = await org.client
    .post('/v1/developers', { email: `${randomUUID()}@example.com`, name: 'M', role })
    .expect(201);
  const { body: key }: { body: unknown } = await org.client
    .post('/v1/api-keys', { name: 'k', developerId: (dev as { id: string }).id })
    .expect(201);
  return new Client(app, (key as { apiKey: string }).apiKey);
}

interface Grant {
  id: string;
  status: string;
  organization_id: string;
  revocation_reason: string | null;
}
interface Decision {
  decision: boolean;
  context: { reason: string; decision_id: string; grant_id: string | null };
}
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const terms = (change: object = {}) => ({
  actions: ['document.read', 'document.write'],
  resources: ['document:reports/'],
  expiresAt: inMinutes(60),
  maxDelegations: 2,
  ...change,
});
const issue = async (org: Organization, holder: TestAgent, change: object = {}) =>
  (await org.client.post('/v1/grants', { holder: holder.uri, ...terms(change) }).expect(201))
    .body as Grant;

/** A signed request by an agent. */
async function as(agent: TestAgent, method: 'GET' | 'POST', path: string, body?: object) {
  const token = await new Client(app).signIn(agent);
  const server = request(app.getHttpServer());
  const test = method === 'GET' ? server.get(path) : server.post(path);
  test
    .set('authorization', `DPoP ${token}`)
    .set('dpop', await dpop(agent.keys, method, path, token));
  return body ? test.send(body) : test;
}
// One fixed time: a grant that ends even a millisecond after its parent is refused.
const soon = inMinutes(30);
const delegate = (from: TestAgent, grant: Grant, to: TestAgent, change: object = {}) =>
  as(from, 'POST', `/v1/organizations/${grant.organization_id}/grants/${grant.id}/delegations`, {
    holder: to.uri,
    ...terms({ maxDelegations: 1, expiresAt: soon, ...change }),
  });
const question = (agent: TestAgent, change: object = {}) => ({
  subject: { type: 'agent', id: agent.uri },
  action: { name: 'document.read' },
  resource: { type: 'document', id: 'reports/2026' },
  ...change,
});
const ask = async (org: Organization, agent: TestAgent, change: object = {}) =>
  (await org.client.post('/access/v1/evaluation', question(agent, change)).expect(200))
    .body as Decision;
const reason = async (org: Organization, agent: TestAgent, change: object = {}) =>
  (await ask(org, agent, change)).context.reason;

describe('grants', () => {
  it('allow exactly what they say, and nothing by default', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    expect(await reason(org, agent)).toBe('no_grant');
    const grant = await issue(org, agent);
    expect(await ask(org, agent)).toMatchObject({
      decision: true,
      context: { reason: 'granted', grant_id: grant.id },
    });
    for (const change of [
      { action: { name: 'document.delete' } },
      { resource: { type: 'document', id: 'reports' } },
      { resource: { type: 'document', id: 'reports-secret/x' } },
      { resource: { type: 'documents', id: 'reports/2026' } },
      { subject: { type: 'user', id: agent.uri } },
      { subject: { type: 'agent', id: 'https://evil.test/agent' } },
    ]) {
      expect((await ask(org, agent, change)).decision).toBe(false);
    }
    // The same grant means nothing for the resources of another organization.
    expect(await reason(await newOrganization(), agent)).toBe('no_grant');
    // A path that a file system might read differently is not even considered.
    for (const id of ['reports/../secret', 'reports//x', 'reports/%2e%2e/x']) {
      const resource = { type: 'document', id };
      await org.client.post('/access/v1/evaluation', question(agent, { resource })).expect(400);
    }
  });

  it('end by themselves', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    const grant = await issue(org, agent, {
      expiresAt: new Date(Date.now() + 1_500).toISOString(),
    });
    expect(await reason(org, agent)).toBe('granted');
    await new Promise((done) => setTimeout(done, 1_600));
    expect(await reason(org, agent)).toBe('no_grant');
    expect((await delegate(agent, grant, agent)).status).toBe(409);
    const { body }: { body: unknown } = await org.client.get(`/v1/grants/${grant.id}`).expect(200);
    expect((body as Grant).status).toBe('expired');
  });

  it('enforce limits in each request', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    await issue(org, agent, { limits: { amount: 100 } });
    expect(await reason(org, agent, { context: { amount: 100 } })).toBe('granted');
    expect(await reason(org, agent, { context: { amount: 101 } })).toBe('limit');
    expect(await reason(org, agent)).toBe('limit');
    await org.client
      .post('/access/v1/evaluation', question(agent, { context: { amount: 1.5 } }))
      .expect(400);
  });

  it('cannot be made or revoked by anyone else', async () => {
    const [org, other] = [await newOrganization(), await newOrganization()];
    const agent = await org.client.createAgent();
    const stranger = await other.client.createAgent();
    const grant = await issue(org, agent);
    const reader = await member(org, 'member');
    const body = { holder: agent.uri, ...terms() };
    await reader.post('/v1/grants', body).expect(403);
    await reader.post(`/v1/grants/${grant.id}/revoke`, { reason: 'x' }).expect(403);
    await other.client.get(`/v1/grants/${grant.id}`).expect(404);
    await other.client.post(`/v1/grants/${grant.id}/revoke`, { reason: 'x' }).expect(404);
    const path = `/v1/organizations/${org.organizationId}/grants/${grant.id}`;
    expect((await as(stranger, 'GET', path)).status).toBe(404);
    expect((await as(stranger, 'POST', `${path}/revoke`, { reason: 'x' })).status).toBe(404);
    expect((await delegate(stranger, grant, stranger)).status).toBe(404);
    expect(await reason(org, agent)).toBe('granted');
    const unknown = agent.uri.replace(agent.id, randomUUID());
    await org.client.post('/v1/grants', { ...body, holder: unknown }).expect(400);
    // The terms of a grant cannot be changed, not even by the API itself.
    await expect(
      withOrganization(db, org.organizationId, (tx) =>
        tx.updateTable('access.permission_grant').set({ delegations_left: 5 }).execute(),
      ),
    ).rejects.toThrow('permission denied');
    await expect(
      withOrganization(db, other.organizationId, (tx) =>
        tx
          .updateTable('access.permission_grant')
          .set({ revoked_at: new Date() })
          .where('id', '=', grant.id)
          .executeTakeFirst(),
      ),
    ).resolves.toMatchObject({ numUpdatedRows: 0n });
  });
});

describe('delegation', () => {
  it('works across organizations, and only within the original rights', async () => {
    const [org, partner] = [await newOrganization(), await newOrganization()];
    const [a, b, c] = [
      await org.client.createAgent(),
      await partner.client.createAgent(),
      await partner.client.createAgent(),
    ];
    const root = await issue(org, a, { limits: { amount: 100 } });
    for (const change of [
      { actions: ['document.delete'] },
      { resources: ['document:'] },
      { resources: ['document:reports-secret/'] },
      { limits: { amount: 101 } },
      { limits: {} },
      { limits: { amount: 1 }, expiresAt: inMinutes(61) },
      { limits: { amount: 1 }, maxDelegations: 2 },
    ]) {
      expect((await delegate(a, root, b, change)).status).toBe(403);
    }
    const narrow = {
      limits: { amount: 50 },
      actions: ['document.read'],
      resources: ['document:reports/2026/'],
    };
    const first = await delegate(a, root, b, narrow);
    expect(first.status).toBe(201);
    const second = await delegate(b, first.body as Grant, c, { ...narrow, maxDelegations: 0 });
    expect(second.status).toBe(201);
    const third = await delegate(c, second.body as Grant, a, { ...narrow, maxDelegations: 0 });
    expect(third.status).toBe(403);

    const resource = { type: 'document', id: 'reports/2026/7' };
    expect(await reason(org, c, { resource, context: { amount: 50 } })).toBe('granted');
    expect(await reason(org, c, { resource, context: { amount: 51 } })).toBe('limit');
    expect(await reason(org, c, { context: { amount: 1 } })).toBe('no_grant');

    const held = (await as(c, 'GET', '/v1/agent/grants')).body as { items: Grant[] };
    expect(held.items.map((g) => g.id)).toEqual([(second.body as Grant).id]);
    // Partner developers do not see grants over other organizations' resources as their own.
    const { body: own }: { body: unknown } = await partner.client.get('/v1/grants').expect(200);
    expect(own).toEqual({ items: [] });
    // The organization whose resources they are sees who passed them on.
    const { body: audit }: { body: unknown } = await org.client
      .get('/v1/organization/audit-events?limit=1')
      .expect(200);
    expect((audit as { items: object[] }).items[0]).toMatchObject({
      action: 'grant.delegated',
      actor_type: 'agent',
      actor_id: b.id,
    });
  });

  async function chain() {
    const org = await newOrganization();
    const agents = [
      await org.client.createAgent(),
      await org.client.createAgent(),
      await org.client.createAgent(),
    ] as const;
    const root = await issue(org, agents[0]);
    const middle = (await delegate(agents[0], root, agents[1])).body as Grant;
    const last = (await delegate(agents[1], middle, agents[2], { maxDelegations: 0 }))
      .body as Grant;
    expect(await reason(org, agents[2])).toBe('granted');
    return { org, agents, root, middle, last };
  }

  it('ends for everyone below when a grant is revoked', async () => {
    const { org, agents, root, middle, last } = await chain();
    await org.client.post(`/v1/grants/${middle.id}/revoke`, { reason: 'Misuse' }).expect(204);
    expect(await reason(org, agents[0])).toBe('granted');
    expect(await reason(org, agents[1])).toBe('no_grant');
    expect(await reason(org, agents[2])).toBe('no_grant');
    const { body }: { body: unknown } = await org.client.get(`/v1/grants/${last.id}`).expect(200);
    expect(body).toMatchObject({ status: 'revoked' });
    await org.client.post(`/v1/grants/${middle.id}/revoke`, { reason: 'x' }).expect(409);
    expect((await delegate(agents[1], middle, agents[2])).status).toBe(409);
    const live = await org.client.get('/v1/grants?live=true').expect(200);
    expect((live.body as { items: Grant[] }).items.map((g) => g.id)).toEqual([root.id]);
  });

  it('is refused at use if a parent is dead, even when the child still looks valid', async () => {
    const { org, agents, root } = await chain();
    // Revokes only the first grant, as if the rest of the revocation had been lost.
    await withOrganization(db, org.organizationId, (tx) =>
      tx
        .updateTable('access.permission_grant')
        .set({ revoked_at: new Date() })
        .where('id', '=', root.id)
        .execute(),
    );
    expect(await reason(org, agents[2])).toBe('revoked');
  });

  it('is refused at use if a grant in the database is broader than its parent', async () => {
    const org = await newOrganization();
    const [a, b] = [await org.client.createAgent(), await org.client.createAgent()];
    const root = await issue(org, a);
    const id = randomUUID();
    await withOrganization(db, org.organizationId, (tx) =>
      tx
        .insertInto('access.permission_grant')
        .values({
          id,
          organization_id: org.organizationId,
          parent_id: root.id,
          path: [root.id, id],
          holder_organization_id: org.organizationId,
          holder_agent_id: b.id,
          actions: ['document.read', 'document.delete'],
          resources: ['document:'],
          limits: '{}',
          delegations_left: 0,
          expires_at: new Date(Date.now() + 60_000),
          issued_by_type: 'agent',
          issued_by_id: a.id,
        })
        .execute(),
    );
    expect(await reason(org, b, { action: { name: 'document.delete' } })).toBe('not_covered');
    expect(await reason(org, b)).toBe('broken_chain');
  });

  it('stops while any agent in the chain is suspended', async () => {
    const { org, agents } = await chain();
    await org.client.post(`/v1/agents/${agents[0].id}/suspend`).expect(200);
    expect(await reason(org, agents[2])).toBe('holder_inactive');
    await org.client.post(`/v1/agents/${agents[0].id}/resume`).expect(200);
    expect(await reason(org, agents[2])).toBe('granted');
  });

  it('lets an agent take back what it passed on, but not what it was given from above', async () => {
    const { org, agents, root, last } = await chain();
    const path = (g: Grant) => `/v1/organizations/${org.organizationId}/grants/${g.id}/revoke`;
    expect((await as(agents[2], 'POST', path(root), { reason: 'x' })).status).toBe(404);
    expect((await as(agents[0], 'POST', path(last), { reason: 'x' })).status).toBe(204);
    expect(await reason(org, agents[2])).toBe('no_grant');
    expect((await as(agents[0], 'POST', path(root), { reason: 'Done' })).status).toBe(204);
    expect(await reason(org, agents[0])).toBe('no_grant');
  });

  it('waits for a revocation that has started, and is then refused', async () => {
    const org = await newOrganization();
    const [a, b] = [await org.client.createAgent(), await org.client.createAgent()];
    const root = await issue(org, a);
    let attempt: ReturnType<typeof delegate> | undefined;
    await withOrganization(db, org.organizationId, async (tx) => {
      await tx
        .updateTable('access.permission_grant')
        .set({ revoked_at: new Date() })
        .where('id', '=', root.id)
        .execute();
      attempt = delegate(a, root, b);
      await new Promise((done) => setTimeout(done, 500));
    });
    expect((await attempt)?.status).toBe(409);
  });

  it('is limited in number, and ends when the organization is suspended', async () => {
    const [org, partner] = [await newOrganization(), await newOrganization()];
    const agent = await partner.client.createAgent();
    const root = await issue(org, agent);
    // Its own organization cannot use the grant for resources of its own.
    expect(await reason(partner, agent)).toBe('no_grant');
    await withOrganization(db, org.organizationId, (tx) =>
      tx
        .insertInto('access.permission_grant')
        .values(
          Array.from({ length: 998 }, () => {
            const id = randomUUID();
            return {
              id,
              organization_id: org.organizationId,
              parent_id: root.id,
              path: [root.id, id],
              holder_organization_id: partner.organizationId,
              holder_agent_id: agent.id,
              actions: ['document.read'],
              resources: ['document:reports/'],
              limits: '{}',
              delegations_left: 0,
              expires_at: new Date(soon),
              issued_by_type: 'agent' as const,
              issued_by_id: agent.id,
            };
          }),
        )
        .execute(),
    );
    expect((await delegate(agent, root, agent)).status).toBe(201);
    const full = await delegate(agent, root, agent);
    expect(full.status).toBe(409);
    expect(full.text).toContain('Too many');
    await organizations.setOrganizationStatus(org.organizationId, 'suspended');
    const suspended = await delegate(agent, root, agent);
    expect(suspended.status).toBe(409);
    expect(suspended.text).toContain('suspended');
  });

  it('cannot slip through while its parent is being revoked', async () => {
    const org = await newOrganization();
    const [a, b] = [await org.client.createAgent(), await org.client.createAgent()];
    for (let i = 0; i < 6; i++) {
      const root = await issue(org, a);
      await Promise.all([
        delegate(a, root, b),
        org.client.post(`/v1/grants/${root.id}/revoke`, { reason: 'x' }).expect(204),
        delegate(a, root, b),
      ]);
    }
    const { body }: { body: unknown } = await org.client.get('/v1/grants?live=true').expect(200);
    expect(body).toEqual({ items: [] });
  });
});

describe('policies and decisions', () => {
  const rule = 'forbid (principal, action == Action::"document.write", resource);';

  it('can only take rights away, from the next decision on', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    await issue(org, agent);
    const write = { action: { name: 'document.write' } };
    expect(await reason(org, agent, write)).toBe('granted');
    await org.client.put('/v1/policy', { policy: rule, basedOn: 0 }).expect(200);
    expect(await reason(org, agent, write)).toBe('policy');
    expect(await reason(org, agent)).toBe('granted');
    await org.client
      .put('/v1/policy', { policy: 'permit (principal, action, resource);', basedOn: 1 })
      .expect(400);
    const other = await newOrganization();
    const theirs = await other.client.createAgent();
    await issue(other, theirs);
    expect(await reason(other, theirs, write)).toBe('granted');

    // A rule that fails for some requests refuses those.
    const failing =
      'forbid (principal, action == Action::"document.write", resource) when { context.input.x > 1 };';
    await org.client.put('/v1/policy', { policy: failing, basedOn: 1 }).expect(200);
    expect(await reason(org, agent, write)).toBe('policy_error');
    expect(await reason(org, agent, { ...write, context: { x: 1 } })).toBe('granted');
    await org.client.put('/v1/policy', { policy: '', basedOn: 2 }).expect(200);
    expect(await reason(org, agent, write)).toBe('granted');
    const { body }: { body: unknown } = await org.client.get('/v1/policy/versions').expect(200);
    expect((body as { items: { number: number }[] }).items.map((v) => v.number)).toEqual([3, 2, 1]);
  });

  it('are changed only by owners, and never overwritten by accident', async () => {
    const org = await newOrganization();
    const admin = await member(org, 'admin');
    await admin.put('/v1/policy', { policy: rule, basedOn: 0 }).expect(403);
    const both = await Promise.all(
      [1, 2].map(() => org.client.put('/v1/policy', { policy: rule, basedOn: 0 })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await org.client.put('/v1/policy', { policy: rule, basedOn: 7 }).expect(409);
    await org.client.put('/v1/policy', { policy: 'nonsense', basedOn: 1 }).expect(400, /line 1/);
    const deep = `forbid (principal, action, resource) when { ${'('.repeat(5_000)}true${')'.repeat(5_000)} };`;
    await org.client.put('/v1/policy', { policy: deep, basedOn: 1 }).expect(400);
  });

  it('records every decision with the grants and the policy it used', async () => {
    const org = await newOrganization();
    const service = await member(org, 'member');
    const agent = await org.client.createAgent();
    const grant = await issue(org, agent);
    await org.client.put('/v1/policy', { policy: rule, basedOn: 0 }).expect(200);
    // A service with the smallest role can ask, but not read the log.
    const yes = await service.post('/access/v1/evaluation', question(agent)).expect(200);
    await service.get('/v1/decisions').expect(403);
    await ask(org, agent, { action: { name: 'document.write' }, context: { note: 'x' } });
    const log = async (query = '') =>
      ((await org.client.get(`/v1/decisions?${query}`).expect(200)).body as { items: object[] })
        .items;
    const items = await log();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      allowed: false,
      reason: 'policy',
      input: { note: 'x' },
      policy_number: 1,
    });
    expect(items[1]).toMatchObject({
      id: (yes.body as Decision).context.decision_id,
      subject: agent.uri,
      resource: 'document:reports/2026',
      allowed: true,
      grant_path: [grant.id],
      policy_number: 1,
    });
    expect(await log('allowed=true')).toHaveLength(1);
    expect(
      ((await (await newOrganization()).client.get('/v1/decisions')).body as { items: object[] })
        .items,
    ).toEqual([]);
    await expect(
      withOrganization(db, org.organizationId, (tx) =>
        tx.updateTable('access.decision').set({ allowed: true }).execute(),
      ),
    ).rejects.toThrow('permission denied');
  });
});

describe('AuthZEN 1.0 format', () => {
  it('answers several questions, with defaults and all three ways to stop', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    await issue(org, agent);
    const path = '/access/v1/evaluations';
    const yes = {};
    const no = { action: { name: 'document.delete' } };
    const run = async (evaluations: object[], semantic?: string) => {
      const options = semantic ? { evaluations_semantic: semantic } : undefined;
      const { body }: { body: unknown } = await org.client
        .post(path, { ...question(agent), evaluations, options })
        .expect(200);
      return (body as { evaluations: Decision[] }).evaluations.map((e) => e.decision);
    };
    expect(await run([yes, no, yes])).toEqual([true, false, true]);
    expect(await run([yes, no, yes], 'deny_on_first_deny')).toEqual([true, false]);
    expect(await run([no, yes, no], 'permit_on_first_permit')).toEqual([false, true]);
    // Without a list it behaves like a single question.
    await org.client.post(path, question(agent)).expect(200, /"decision":true/);
    await org.client
      .post(path, { evaluations: [{ subject: { type: 'agent', id: 'x' } }] })
      .expect(400);
  });

  it('returns the request ID, ignores unknown fields and publishes its addresses', async () => {
    const org = await newOrganization();
    const agent = await org.client.createAgent();
    const send = (id: string) =>
      org.client
        .post('/access/v1/evaluation', { ...question(agent), extra: 1 })
        .set('x-request-id', id)
        .expect(200);
    expect((await send('abc-123')).headers['x-request-id']).toBe('abc-123');
    expect((await send('has space')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    await new Client(app).post('/access/v1/evaluation', question(agent)).expect(401);
    const { body }: { body: unknown } = await new Client(app)
      .get('/.well-known/authzen-configuration')
      .expect(200);
    expect(body).toMatchObject({ policy_decision_point: PUBLIC_URL });
  });
});
