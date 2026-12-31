import { Module, type DynamicModule } from '@nestjs/common';
import { Resolver } from 'node:dns/promises';
import type { Config } from '../platform/config.js';
import { AccessGuard } from './access.guard.js';
import { AgentIdentityController, AgentsController, OAuthController } from './agent.controllers.js';
import { AgentsService } from './agents.service.js';
import {
  ApiKeysController,
  DevelopersController,
  DomainsController,
  OrganizationController,
} from './organization.controllers.js';
import { DomainsService } from './domains.service.js';
import { OrganizationsService } from './organizations.service.js';
import { ReplayService } from './replay.service.js';
import { ServerKeysService } from './server-keys.service.js';
import { TokensService } from './tokens.service.js';
import { DNS_RESOLVER, ENCRYPTION_KEY, PUBLIC_URL } from './tokens.js';

@Module({})
export class IdentityModule {
  static forRoot(
    config: Pick<Config<'api'>, 'PUBLIC_URL' | 'KEY_ENCRYPTION_KEY' | 'DNS_SERVERS'>,
  ): DynamicModule {
    const resolver = new Resolver({ timeout: 2_000, tries: 2 });
    if (config.DNS_SERVERS.length > 0) resolver.setServers(config.DNS_SERVERS);
    return {
      module: IdentityModule,
      controllers: [
        OrganizationController,
        DevelopersController,
        ApiKeysController,
        DomainsController,
        AgentsController,
        AgentIdentityController,
        OAuthController,
      ],
      providers: [
        { provide: PUBLIC_URL, useValue: config.PUBLIC_URL },
        { provide: ENCRYPTION_KEY, useValue: Buffer.from(config.KEY_ENCRYPTION_KEY, 'hex') },
        { provide: DNS_RESOLVER, useValue: resolver },
        DomainsService,
        OrganizationsService,
        AgentsService,
        ServerKeysService,
        ReplayService,
        TokensService,
        AccessGuard,
      ],
      exports: [AccessGuard, AgentsService, PUBLIC_URL],
    };
  }
}
