import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import type { Config } from '../platform/config.js';
import { A2aController } from './a2a.controller.js';
import { ChangesService } from './changes.service.js';
import { ExecutionWorker } from './execution.worker.js';
import { InboxController, TasksController, WebhooksController } from './overview.controllers.js';
import { OverviewService } from './overview.service.js';
import { TasksService } from './tasks.service.js';
import { ALLOW_PRIVATE_WEBHOOKS, LISTEN_URL } from './tokens.js';
import { WebhookKeys } from './webhook-keys.js';
import { WebhooksService } from './webhooks.service.js';
import { WorkController } from './work.controller.js';

type Settings = Pick<Config<'worker'>, 'WEBHOOK_KEY' | 'ALLOW_PRIVATE_WEBHOOKS'>;
const shared = (config: Settings): Provider[] => [
  { provide: WebhookKeys, useValue: new WebhookKeys(Buffer.from(config.WEBHOOK_KEY, 'hex')) },
  { provide: ALLOW_PRIVATE_WEBHOOKS, useValue: config.ALLOW_PRIVATE_WEBHOOKS },
];

/** For the API process. */
@Module({})
export class ExecutionModule {
  static forRoot(
    config: Settings & Pick<Config<'api'>, 'DATABASE_URL'>,
    identity: DynamicModule,
    access: DynamicModule,
    evidence: DynamicModule,
  ): DynamicModule {
    return {
      module: ExecutionModule,
      imports: [identity, access, evidence],
      controllers: [
        A2aController,
        WorkController,
        InboxController,
        TasksController,
        WebhooksController,
      ],
      providers: [
        ...shared(config),
        { provide: LISTEN_URL, useValue: config.DATABASE_URL },
        ChangesService,
        TasksService,
        WebhooksService,
        OverviewService,
      ],
    };
  }
}

/** For the worker process. */
@Module({})
export class ExecutionWorkerModule {
  static forRoot(config: Settings): DynamicModule {
    return { module: ExecutionWorkerModule, providers: [...shared(config), ExecutionWorker] };
  }
}
