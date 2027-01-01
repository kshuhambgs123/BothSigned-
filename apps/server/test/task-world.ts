import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { expect, inject } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { ExecutionWorker } from '../src/execution/execution.worker.js';
import { WebhookKeys } from '../src/execution/webhook-keys.js';
import { OrganizationsService } from '../src/identity/organizations.service.js';
import { loadConfig } from '../src/platform/config.js';
import { createDatabase } from '../src/platform/database.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { checkResponses } from './check-responses.js';
import { Client, dpop, PUBLIC_URL, type TestAgent } from './identity-client.js';

export const WEBHOOK_KEY = 'cd'.repeat(32);
export const silent = createLogger('silent', 'test');

export interface A2aTask {
  id: string;
  contextId: string;
  status: { state: string; message?: { parts: { text?: string }[] }; timestamp: string };
  artifacts?: { artifactId: string; parts: { text?: string }[] }[];
  history?: { messageId: string; role: string; taskId: string }[];
  metadata: { bothsigned: { attempt: number; failure?: string } };
}
export interface Work {
  lease: string;
  lease_expires_at: string;
  attempt: number;
  requester: string;
  last_sequence: number;
  state: string;
  task: A2aTask;
}
/** An answer of the API. */
export interface Answer {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  text: string;
}
type Method = 'get' | 'post' | 'put' | 'delete';

/** A running API with two organizations, and a worker whose clock the test controls. */
export async function taskWorld(valkeyNumber: number, database = 'bothsigned') {
  const at = (role: 'app' | 'worker' | 'admin') => {
    const url = new URL(inject(role));
    url.pathname = `/${database}`;
    return url.href;
  };
  const db = createDatabase(at('app'), () => undefined);
  const workerDb = createDatabase(at('worker'), () => undefined);
  const organizations = new OrganizationsService(db);
  const config = loadConfig('api', {
    APP_DATABASE_URL: at('app'),
    VALKEY_URL: `${inject('valkey')}/${valkeyNumber}`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
    WEBHOOK_KEY,
    ALLOW_PRIVATE_WEBHOOKS: 'true',
    RATE_LIMIT_PER_MINUTE: '100000',
  });
  const app: NestExpressApplication = await createHttpApp(
    ApiModule.forRoot(config, silent),
    silent,
  );
  app.useGlobalInterceptors(checkResponses);
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const webhookKeys = new WebhookKeys(Buffer.from(WEBHOOK_KEY, 'hex'));
  const worker = new ExecutionWorker(workerDb, webhookKeys, true, silent);
  const admin = new pg.Pool({ connectionString: at('admin'), max: 3 });

  const tokens = new Map<string, string>();
  async function tokenOf(agent: TestAgent) {
    const token = tokens.get(agent.id) ?? (await new Client(app).signIn(agent));
    tokens.set(agent.id, token);
    return token;
  }
  async function headersFor(agent: TestAgent, method: string, path: string) {
    const token = await tokenOf(agent);
    return {
      authorization: `DPoP ${token}`,
      dpop: await dpop(agent.keys, method.toUpperCase(), path.split('?')[0]!, token),
      'a2a-version': '1.0',
    };
  }
  /** A signed request by an agent. */
  async function as(
    agent: TestAgent,
    method: Method,
    path: string,
    body?: object,
  ): Promise<Answer> {
    const server = request(app.getHttpServer());
    const test = server[method](path).set(await headersFor(agent, method, path));
    return body ? test.send(body) : test;
  }

  async function newOrganization() {
    const created = await organizations.createOrganization({
      name: 'Acme',
      ownerName: 'Olga',
      ownerEmail: `${randomUUID()}@example.com`,
    });
    return { ...created, client: new Client(app, created.apiKey) };
  }
  type Organization = Awaited<ReturnType<typeof newOrganization>>;
  const allow = async (org: Organization, holder: TestAgent, agent: TestAgent) =>
    (
      await org.client
        .post('/v1/grants', {
          holder: holder.uri,
          actions: ['task.send'],
          resources: [`agent:${agent.id}`],
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        })
        .expect(201)
    ).body as { id: string };
  const openInbox = async (org: Organization, agent: TestAgent, settings: object = {}) => {
    await org.client.put(`/v1/agents/${agent.id}/inbox`, settings).expect(200);
  };

  /** An agent that may send tasks to an agent of another organization. */
  async function pair(settings: object = {}) {
    const [buyers, sellers] = await Promise.all([newOrganization(), newOrganization()]);
    const [buyer, seller] = await Promise.all([
      buyers.client.createAgent(),
      sellers.client.createAgent(),
    ]);
    const grant = await allow(sellers, buyer, seller);
    await openInbox(sellers, seller, settings);
    const base = `/a2a/${seller.id}`;
    const send = async (change: object = {}, configuration: object = {}) =>
      as(buyer, 'post', `${base}/message:send`, {
        message: message(change),
        configuration: { returnImmediately: true, ...configuration },
      });
    return {
      buyers,
      sellers,
      buyer,
      seller,
      grant,
      base,
      send,
      async start(change: object = {}, configuration: object = {}) {
        const res = await send(change, configuration);
        expect(res.status, res.text).toBe(200);
        return (res.body as { task: A2aTask }).task;
      },
      async claim(waitSeconds = 0) {
        const res = await as(seller, 'post', '/v1/agent/tasks/claim', { waitSeconds });
        expect(res.status, res.text).toBe(200);
        return (res.body as { work: Work | null }).work;
      },
      async claimOne(waitSeconds = 0) {
        const work = await this.claim(waitSeconds);
        if (!work) throw new Error('No task is waiting');
        return work;
      },
      report: (work: Pick<Work, 'lease' | 'task'>, body: object) =>
        as(seller, 'post', `/v1/agent/tasks/${work.task.id}/reports`, {
          id: randomUUID(),
          lease: work.lease,
          ...body,
        }),
      read: async (id: string) => (await as(buyer, 'get', `${base}/tasks/${id}`)).body as A2aTask,
      cancel: (id: string) => as(buyer, 'post', `${base}/tasks/${id}:cancel`),
    };
  }

  return {
    app,
    db,
    workerDb,
    worker,
    webhookKeys,
    admin,
    origin,
    as,
    headersFor,
    newOrganization,
    allow,
    openInbox,
    pair,
    /** Pretends that time has passed for one task. */
    async expireLease(id: string) {
      await admin.query(
        `update execution.task set lease_expires_at = now() - interval '1 second' where id = $1`,
        [id],
      );
    },
    async skipRetryDelay(id: string) {
      await admin.query('update execution.task set available_at = now() where id = $1', [id]);
    },
    async passDeadline(id: string) {
      await admin.query(
        `update execution.task set deadline_at = now() - interval '1 second' where id = $1`,
        [id],
      );
    },
    async stop() {
      await app.close();
      await Promise.all([db.destroy(), workerDb.destroy(), admin.end()]);
    },
  };
}

export const message = (change: object = {}) => ({
  messageId: randomUUID(),
  role: 'ROLE_USER',
  parts: [{ text: 'Translate this' }],
  ...change,
});
export const status = (state: string, text?: string) => ({
  statusUpdate: {
    status: {
      state: `TASK_STATE_${state}`,
      ...(text ? { message: { messageId: randomUUID(), parts: [{ text }] } } : {}),
    },
  },
});
export const result = (text: string, change: object = {}) => ({
  artifactUpdate: { artifact: { artifactId: 'result', parts: [{ text }] }, ...change },
});
export const reasonOf = (res: { body: unknown }) =>
  (res.body as { error: { details: { reason?: string }[] } }).error.details.find((d) => d.reason)
    ?.reason;
