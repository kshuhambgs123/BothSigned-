import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { ServerConfig } from './config.js';
import { createDatabase, type Db } from './database.js';

export const CONFIG = Symbol('config');
export const LOGGER = Symbol('logger');
export const DATABASE = Symbol('database');
export const VALKEY = Symbol('valkey');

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
        { provide: CONFIG, useValue: config },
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
      exports: [CONFIG, LOGGER, DATABASE, VALKEY],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    this.valkey.disconnect();
    await this.db.destroy();
  }
}
