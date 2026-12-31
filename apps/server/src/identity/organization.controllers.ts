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
import { pageQuery, uuid, Valid, type PageQuery } from '../platform/validation.js';
import { OrganizationsService } from './organizations.service.js';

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
  get(@Caller() caller: DeveloperPrincipal) {
    return this.service.getOrganization(caller);
  }

  @Get('audit-events')
  @Allow('audit:read')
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
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.service.listDevelopers(caller, page) };
  }

  @Post()
  @Allow('developers:manage')
  create(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newDeveloper)) body: z.infer<typeof newDeveloper>,
  ) {
    return this.service.createDeveloper(caller, body);
  }

  @Post(':id/disable')
  @HttpCode(204)
  @Allow('developers:manage')
  disable(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.service.disableDeveloper(caller, id);
  }
}

@Controller({ path: 'api-keys', version: '1' })
export class ApiKeysController {
  constructor(@Inject(OrganizationsService) private readonly service: OrganizationsService) {}

  @Get()
  @Allow('organization:read')
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.service.listApiKeys(caller, page, managesAll(caller)) };
  }

  @Post()
  @Allow('organization:read')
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
  revoke(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.service.revokeApiKey(caller, id, managesAll(caller));
  }
}

const managesAll = (caller: DeveloperPrincipal) => hasPermission(caller.role, 'developers:manage');
