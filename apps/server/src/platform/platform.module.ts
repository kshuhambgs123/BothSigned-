import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { ServerConfig } from './config.js';
import { createDatabase, type Db } from './database.js';
import { DATABASE, LOGGER, VALKEY } from './tokens.js';

/** Shared connections. They close last, after the modules that use them have stopped. */
@Module({})
export class PlatformModule implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(VALKEY) private readonly valkey: Redis,
  ) {}

  static forRoot(config: ServerConfig, logger: Logger): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      providers: [
        { provide: LOGGER, useValue: logger },
        {
          provide: DATABASE,
          useFactory: () =>
            createDatabase(config.DATABASE_URL, (err) => {
              logger.error({ err }, 'Idle database connection failed');
            }),
        },
        {
          provide: VALKEY,
          useFactory: () => {
            // `null` is required by BullMQ workers. Callers that must fail fast add a timeout.
            const client = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: null });
            client.on('error', (err: Error) => {
              logger.error({ err }, 'Valkey connection failed');
            });
            return client;
          },
        },
      ],
      exports: [LOGGER, DATABASE, VALKEY],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    this.valkey.disconnect();
    await this.db.destroy();
  }
}
