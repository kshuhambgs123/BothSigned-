import { Controller, Get, HttpStatus, Inject, Module, Res, VERSION_NEUTRAL } from '@nestjs/common';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import { z } from 'zod';
import { Public } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import type { Db } from '../platform/database.js';
import { withTimeout } from '../platform/timeout.js';
import { DATABASE, LOGGER, VALKEY } from '../platform/tokens.js';

const CHECK_TIMEOUT_MS = 2_000;
const state = z.enum(['up', 'down']);
const readiness = z.strictObject({
  status: z.enum(['ok', 'unavailable']),
  checks: z.strictObject({ database: state, valkey: state }),
});

@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** The process is running. It does not look at dependencies, so an outage causes no restarts. */
  @Get('live')
  @Documented('The process is running', z.strictObject({ status: z.literal('ok') }))
  live() {
    return { status: 'ok' };
  }

  /** The process can do useful work now. */
  @Get('ready')
  @Documented('The process can do useful work', readiness, { alsoStatus: 503 })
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
      await withTimeout(probe(), CHECK_TIMEOUT_MS);
      return 'up';
    } catch (err) {
      this.logger.warn({ err, dependency: name }, 'Dependency is not ready');
      return 'down';
    }
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
