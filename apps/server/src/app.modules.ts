import { Module, type DynamicModule } from '@nestjs/common';
import type { Logger } from 'pino';
import { EventsModule } from './events/events.module.js';
import { HealthModule } from './health/health.module.js';
import { InfoModule } from './info/info.module.js';
import type { ServerConfig } from './platform/config.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({})
export class ApiModule {
  static forRoot(config: ServerConfig, logger: Logger): DynamicModule {
    return {
      module: ApiModule,
      imports: [PlatformModule.forRoot(config, logger), HealthModule, InfoModule],
    };
  }
}

@Module({})
export class WorkerModule {
  static forRoot(config: ServerConfig, logger: Logger): DynamicModule {
    return {
      module: WorkerModule,
      imports: [PlatformModule.forRoot(config, logger), HealthModule, EventsModule],
    };
  }
}
