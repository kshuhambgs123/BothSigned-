import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Allow, Caller, hasPermission, type DeveloperPrincipal } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { StricterRateLimit } from '../platform/rate-limit.js';
import { pageQuery, uuid, Valid, type PageQuery } from '../platform/validation.js';
import { DomainsService, normalDomain } from './domains.service.js';
import { OrganizationsService } from './organizations.service.js';
import * as shape from './responses.js';

const name = z.string().trim().min(1).max(200);
const newDeveloper = z.strictObject({
  email: z.email().max(254),
  name,
  role: z.enum(['owner', 'admin', 'member']),
});
const newApiKey = z.strictObject({
  name,
  /** Leave out to create a key for yourself. */
  developerId: z.uuid().optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
const newDomain = z.strictObject({
  domain: z
    .string()
    .max(253)
    .refine((v) => normalDomain(v) !== null, 'must be a domain name such as example.com'),
});
const auditQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** The ID of the last event on the previous page. Newest events come first. */
  before: z.uuid().optional(),
});

@Controller({ path: 'organization', version: '1' })
export class OrganizationController {
  constructor(@Inject(OrganizationsService) private readonly service: OrganizationsService) {}

  @Get()
  @Allow('organization:read')
  @Documented('Your organization', shape.organization)
  get(@Caller() caller: DeveloperPrincipal) {
    return this.service.getOrganization(caller);
  }

  @Get('audit-events')
  @Allow('audit:read')
  @Documented('Changes in your organization, newest first', shape.items(shape.auditEvent))
  async audit(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(auditQuery)) query: z.infer<typeof auditQuery>,
  ) {
    return { items: await this.service.listAuditEvents(caller, query) };
  }
}

@Controller({ path: 'developers', version: '1' })
export class DevelopersController {
  constructor(@Inject(OrganizationsService) private readonly service: OrganizationsService) {}

  @Get()
  @Allow('organization:read')
  @Documented('List developers', shape.items(shape.developer))
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.service.listDevelopers(caller, page) };
  }

  @Post()
  @Allow('developers:manage')
  @Documented('Add a developer', shape.developer)
  create(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newDeveloper)) body: z.infer<typeof newDeveloper>,
  ) {
    return this.service.createDeveloper(caller, body);
  }

  @Post(':id/disable')
  @HttpCode(204)
  @Allow('developers:manage')
  @Documented('Disable a developer', null)
  disable(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.service.disableDeveloper(caller, id);
  }
}

@Controller({ path: 'api-keys', version: '1' })
export class ApiKeysController {
  constructor(@Inject(OrganizationsService) private readonly service: OrganizationsService) {}

  @Get()
  @Allow('organization:read')
  @Documented('List API keys: your own, or all of them for an owner', shape.items(shape.apiKey))
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.service.listApiKeys(caller, page, managesAll(caller)) };
  }

  @Post()
  @Allow('organization:read')
  @Documented('Create an API key', shape.createdApiKey)
  create(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newApiKey)) body: z.infer<typeof newApiKey>,
  ) {
    const developerId = body.developerId ?? caller.developerId;
    if (developerId !== caller.developerId && !managesAll(caller)) {
      throw new ForbiddenException('You can only create keys for yourself');
    }
    return this.service.createApiKey(caller, {
      developerId,
      name: body.name,
      expiresAt: body.expiresAt === undefined ? null : new Date(body.expiresAt),
    });
  }

  @Delete(':id')
  @HttpCode(204)
  @Allow('organization:read')
  @Documented('Revoke an API key', null)
  revoke(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.service.revokeApiKey(caller, id, managesAll(caller));
  }
}

@Controller({ path: 'domains', version: '1' })
export class DomainsController {
  constructor(@Inject(DomainsService) private readonly domains: DomainsService) {}

  @Get()
  @Allow('organization:read')
  @Documented('List domains', shape.items(shape.domain))
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.domains.list(caller, page) };
  }

  @Post()
  @Allow('domains:manage')
  @Documented('Add a domain. It counts only after verification', shape.domain)
  add(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newDomain)) body: z.infer<typeof newDomain>,
  ) {
    return this.domains.add(caller, normalDomain(body.domain) ?? '');
  }

  @Post(':id/verify')
  @HttpCode(200)
  @Allow('domains:manage')
  @StricterRateLimit(20)
  @Documented('Check the DNS record. Valid for 90 days, then verify again', shape.domain)
  verifyDomain(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.domains.verify(caller, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Allow('domains:manage')
  @Documented('Remove a domain', null)
  remove(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.domains.remove(caller, id);
  }
}

const managesAll = (caller: DeveloperPrincipal) => hasPermission(caller.role, 'developers:manage');
