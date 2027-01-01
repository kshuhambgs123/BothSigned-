import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApiModule, WorkerModule } from '../src/app.modules.js';
import { loadConfig } from '../src/platform/config.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { EVIDENCE_KEY } from './evidence-world.js';
import { PUBLIC_URL } from './identity-client.js';

const lines: string[] = [];
const logger = createLogger('info', 'test', { write: (line) => void lines.push(line) });
const identitySettings = {
  // The same address as in the other files, because they share a database.
  PUBLIC_URL,
  KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
  WEBHOOK_KEY: 'cd'.repeat(32),
  EVIDENCE_KEYS: EVIDENCE_KEY,
};
const env = () => ({
  APP_DATABASE_URL: inject('app'),
  WORKER_DATABASE_URL: inject('worker'),
  VALKEY_URL: `${inject('valkey')}/6`,
  ...identitySettings,
});
const http = (app: NestExpressApplication) => request(app.getHttpServer());

describe('API', () => {
  let app: NestExpressApplication;
  beforeAll(async () => {
    app = await createHttpApp(ApiModule.forRoot(loadConfig('api', env()), logger), logger);
    await app.init();
  });
  afterAll(() => app.close());

  it('is live and ready with real dependencies', async () => {
    await http(app).get('/health/live').expect(200, { status: 'ok' });
    await http(app)
      .get('/health/ready')
      .expect(200, { status: 'ok', checks: { database: 'up', valkey: 'up' } });
  });

  it('serves versioned routes only under their version', async () => {
    await http(app).get('/v1/info').expect(200, { apiVersion: 'v1', stage: 'pre-release' });
    await http(app).get('/info').expect(404);
    await http(app).get('/v2/info').expect(404);
  });

  it('returns errors as problem details with a server-made request ID', async () => {
    const res = await http(app).get('/v1/nothing').set('x-request-id', 'forged').expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.headers['x-powered-by']).toBeUndefined();
    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(res.text)).toMatchObject({ status: 404, title: 'Not Found', requestId: id });
  });

  it('rejects bodies that are too large or not valid JSON', async () => {
    const post = (body: string) =>
      http(app).post('/v1/info').set('content-type', 'application/json').send(body);
    await post(JSON.stringify('x'.repeat(200_000))).expect(413);
    await post('{').expect(400);
  });

  it('keeps query strings and credentials out of the logs', async () => {
    await http(app).get('/v1/info?token=hunter2').set('authorization', 'Bearer hunter3');
    const log = lines.join('');
    expect(log).toContain('/v1/info');
    expect(log).not.toContain('hunter');
  });
});

describe('when dependencies are down', () => {
  it('stays live, reports 503 and does not reveal why', async () => {
    const config = loadConfig('api', {
      APP_DATABASE_URL: 'postgres://bothsigned_app:s3cret@127.0.0.1:1/bothsigned',
      VALKEY_URL: 'redis://127.0.0.1:1',
      ...identitySettings,
    });
    const silent = createLogger('silent', 'test');
    const app = await createHttpApp(ApiModule.forRoot(config, silent), silent);
    await app.init();
    try {
      await http(app).get('/health/live').expect(200);
      const res = await http(app).get('/health/ready').expect(503);
      expect(res.body).toEqual({
        status: 'unavailable',
        checks: { database: 'down', valkey: 'down' },
      });
    } finally {
      await app.close();
    }
  });
});

it('starts and stops the worker cleanly', async () => {
  const config = loadConfig('worker', env());
  const app = await createHttpApp(WorkerModule.forRoot(config, logger), logger);
  await app.init();
  await http(app).get('/health/ready').expect(200);
  await http(app).get('/v1/info').expect(404);
  await app.close();
});
