import { Module, type DynamicModule } from '@nestjs/common';
import type { Logger } from 'pino';
import { AccessModule } from './access/access.module.js';
import { EvidenceModule, EvidenceWorkerModule } from './evidence/evidence.module.js';
import { EventsModule } from './events/events.module.js';
import { ExecutionModule, ExecutionWorkerModule } from './execution/execution.module.js';
import { HealthModule } from './health/health.module.js';
import { InfoModule } from './info/info.module.js';
import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './identity/access.guard.js';
import { IdentityModule } from './identity/identity.module.js';
import { OpenApiModule } from './openapi/openapi.module.js';
import type { Config } from './platform/config.js';
import { PlatformModule } from './platform/platform.module.js';
import { RateLimitGuard } from './platform/rate-limit.js';
import { RegistryModule } from './registry/registry.module.js';
import { VerificationWorkerModule } from './verification/verification.module.js';
import { RATE_LIMIT } from './platform/tokens.js';

@Module({})
export class ApiModule {
  static forRoot(config: Config<'api'>, logger: Logger): DynamicModule {
    const identity = IdentityModule.forRoot(config);
    const access = AccessModule.forRoot(identity);
    const evidence = EvidenceModule.forRoot(identity, access);
    return {
      module: ApiModule,
      imports: [
        PlatformModule.forRoot(config, logger),
        identity,
        RegistryModule.forRoot(identity),
        access,
        evidence,
        ExecutionModule.forRoot(config, identity, access, evidence),
        HealthModule,
        InfoModule,
        OpenApiModule.forRoot(config.PUBLIC_URL),
      ],
      providers: [
        { provide: RATE_LIMIT, useValue: config.RATE_LIMIT_PER_MINUTE },
        // Order matters: limit the rate first, then check who is calling.
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useExisting: AccessGuard },
      ],
    };
  }
}

@Module({})
export class WorkerModule {
  static forRoot(config: Config<'worker'>, logger: Logger): DynamicModule {
    const evidence = EvidenceWorkerModule.forRoot(config);
    return {
      module: WorkerModule,
      imports: [
        PlatformModule.forRoot(config, logger),
        HealthModule,
        EventsModule,
        ExecutionWorkerModule.forRoot(config),
        evidence,
        VerificationWorkerModule.forRoot(evidence),
      ],
    };
  }
}
