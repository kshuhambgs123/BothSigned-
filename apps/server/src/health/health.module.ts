import { Controller, Get, HttpStatus, Inject, Module, Res, VERSION_NEUTRAL } from '@nestjs/common';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Db } from '../platform/database.js';
import { DATABASE, LOGGER, VALKEY } from '../platform/platform.module.js';

const CHECK_TIMEOUT_MS = 2_000;

async function withTimeout(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Health check timed out'));
    }, CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** The process is running. It does not look at dependencies, so an outage causes no restarts. */
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** The process can do useful work now. */
  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response) {
    const [database, valkey] = await Promise.all([
      this.check('database', () => sql`select 1`.execute(this.db)),
      this.check('valkey', () => this.valkey.ping()),
    ]);
    const ok = database === 'up' && valkey === 'up';
    response.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? 'ok' : 'unavailable', checks: { database, valkey } };
  }

  private async check(name: string, probe: () => Promise<unknown>): Promise<'up' | 'down'> {
    try {
      await withTimeout(probe());
      return 'up';
    } catch (err) {
      this.logger.warn({ err, dependency: name }, 'Dependency is not ready');
      return 'down';
    }
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
