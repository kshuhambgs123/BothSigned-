import type { NestExpressApplication } from '@nestjs/platform-express';
import { Validator } from '@seriousme/openapi-schema-validator';
import request from 'supertest';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { ApiModule } from '../src/app.modules.js';
import { loadConfig } from '../src/platform/config.js';
import { createHttpApp } from '../src/platform/http-app.js';
import { createLogger } from '../src/platform/logger.js';
import { PUBLIC_URL } from './identity-client.js';

type Operation = Record<string, unknown> & { security: object[]; responses: object };
interface Document {
  paths: Record<string, Record<string, Operation>>;
}
let app: NestExpressApplication;
let document: Document;

beforeAll(async () => {
  const silent = createLogger('silent', 'test');
  const config = loadConfig('api', {
    APP_DATABASE_URL: inject('app'),
    VALKEY_URL: `${inject('valkey')}/10`,
    PUBLIC_URL,
    KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
    WEBHOOK_KEY: 'cd'.repeat(32),
  });
  app = await createHttpApp(ApiModule.forRoot(config, silent), silent);
  await app.init();
  document = (await request(app.getHttpServer()).get('/v1/openapi.json').expect(200))
    .body as Document;
});
afterAll(() => app.close());

it('is a valid OpenAPI 3.1 document', async () => {
  const result = await new Validator().validate({ ...document });
  expect(result.errors ?? []).toEqual([]);
  expect(result.valid).toBe(true);
});

it('lists exactly the routes that the web server really has', () => {
  interface Layer {
    route?: { path: string; methods: Record<string, boolean> };
  }
  const { stack } = (
    app.getHttpAdapter().getInstance() as unknown as { router: { stack: Layer[] } }
  ).router;
  const real = stack.flatMap(({ route }) =>
    route
      ? Object.keys(route.methods).map(
          (m) => `${m} ${route.path.replace(/(?<!\\):(\w+)/g, '{$1}').replaceAll('\\:', ':')}`,
        )
      : [],
  );
  const listed = Object.entries(document.paths).flatMap(([path, operations]) =>
    Object.keys(operations).map((method) => `${method} ${path}`),
  );
  expect(real.length).toBeGreaterThan(20);
  expect(listed.sort()).toEqual(real.sort());
});

it('describes who may call, what to send and what comes back', () => {
  const { paths } = document;
  expect(paths['/v1/info']?.['get']?.security).toEqual([]);
  expect(paths['/v1/agent']?.['get']?.security).toEqual([{ agentToken: [], dpopProof: [] }]);
  expect(paths['/v1/agents']?.['post']).toMatchObject({
    description: 'Needs the permission `agents:manage`.',
    security: [{ apiKey: [] }],
    requestBody: {
      content: {
        'application/json': { schema: { required: ['name'], additionalProperties: false } },
      },
    },
    responses: { 201: { content: { 'application/json': { schema: { type: 'object' } } } } },
  });
  expect(paths['/v1/agents']?.['get']?.['parameters']).toMatchObject([
    { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 100, default: 50 } },
    { name: 'after', in: 'query', schema: { format: 'uuid' } },
  ]);
  expect(paths['/v1/api-keys/{id}']?.['delete']?.responses).toHaveProperty('204');
  expect(paths['/oauth/token']?.['post']).toMatchObject({
    requestBody: { content: { 'application/x-www-form-urlencoded': {} } },
    responses: { 200: {} },
  });
});
