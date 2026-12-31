import { Module, type DynamicModule } from '@nestjs/common';
import type { Config } from '../platform/config.js';
import { AccessGuard } from './access.guard.js';
import { AgentIdentityController, AgentsController, OAuthController } from './agent.controllers.js';
import { AgentsService } from './agents.service.js';
import {
  ApiKeysController,
  DevelopersController,
  OrganizationController,
} from './organization.controllers.js';
import { OrganizationsService } from './organizations.service.js';
import { ReplayService } from './replay.service.js';
import { ServerKeysService } from './server-keys.service.js';
import { TokensService } from './tokens.service.js';
import { ENCRYPTION_KEY, PUBLIC_URL } from './tokens.js';

@Module({})
export class IdentityModule {
  static forRoot(config: Pick<Config<'api'>, 'PUBLIC_URL' | 'KEY_ENCRYPTION_KEY'>): DynamicModule {
    return {
      module: IdentityModule,
      controllers: [
        OrganizationController,
        DevelopersController,
        ApiKeysController,
        AgentsController,
        AgentIdentityController,
        OAuthController,
      ],
      providers: [
        { provide: PUBLIC_URL, useValue: config.PUBLIC_URL },
        { provide: ENCRYPTION_KEY, useValue: Buffer.from(config.KEY_ENCRYPTION_KEY, 'hex') },
        OrganizationsService,
        AgentsService,
        ServerKeysService,
        ReplayService,
        TokensService,
        AccessGuard,
      ],
      exports: [AccessGuard],
    };
  }
}
