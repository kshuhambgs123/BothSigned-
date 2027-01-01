import { VersioningType, type Type, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { ServerConfig } from './config.js';
import { NestLogger } from './logger.js';
import { ProblemFilter } from './problem.filter.js';

export const BINARY = 'application/octet-stream';
/** The only route that accepts large bodies. */
const UPLOAD = /^\/v1\/agent\/records\/[0-9a-f-]{36}\/contents\/[0-9a-f]{64}$/i;

/** Builds an app without listening, so tests use exactly what production uses. */
export async function createHttpApp(
  module: Type | DynamicModule,
  logger: Logger,
): Promise<NestExpressApplication> {
  // NestJS documents plain objects here, although it declares the options type as a class.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create<NestExpressApplication>(module, {
    logger: new NestLogger(logger),
    bodyParser: false,
    abortOnError: false,
  });
  app.disable('x-powered-by');
  app.use(
    pinoHttp({
      logger,
      // Always generated here. A caller's own ID could be used to forge log entries.
      genReqId: (_req, res) => {
        const id = randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/health/') ?? false },
      serializers: {
        // Query strings are left out because they can contain secrets.
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.useBodyParser('json', {
    limit: '100kb',
    type: ['application/json', 'application/a2a+json'],
  });
  app.useBodyParser('urlencoded', { limit: '20kb', extended: false });
  app.useBodyParser('raw', {
    limit: '1mb',
    type: (request) =>
      request.method === 'PUT' &&
      request.headers['content-type'] === BINARY &&
      UPLOAD.test(request.url?.split('?')[0] ?? ''),
  });
  app.enableVersioning({ type: VersioningType.URI });
  app.useGlobalFilters(new ProblemFilter(logger));
  app.enableShutdownHooks();
  return app;
}

export async function listen(app: NestExpressApplication, config: ServerConfig): Promise<void> {
  const server = await app.listen(config.PORT, config.HTTP_HOST);
  // Limits how long a slow client can hold a connection open.
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
}
