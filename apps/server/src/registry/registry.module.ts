import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Module,
  Param,
  Put,
  Query,
  Req,
  Res,
  type DynamicModule,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  AgentOnly,
  Allow,
  Caller,
  Public,
  type AgentPrincipal,
  type DeveloperPrincipal,
} from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { StricterRateLimit } from '../platform/rate-limit.js';
import { pageQuery, uuid, Valid } from '../platform/validation.js';
import { agentCard, ignoredFields, type AgentCard } from './agent-card.js';
import { RegistryService } from './registry.service.js';

const time = z.iso.datetime();
const publication = z.strictObject({
  card_number: z.int(),
  card_sha256: z.string(),
  signed_by_key_id: z
    .string()
    .nullable()
    .describe('The registered key that signed the card, checked when it was published'),
  published_at: time,
});
const status = z.enum(['listed', 'withdrawn']);
const ownListing = publication.extend({ status });
const published = ownListing.extend({
  ignored_fields: z.array(z.string()).describe('Fields that A2A 1.0 does not define'),
});
const owner = z.strictObject({
  id: z.string(),
  agent_id: z.uuid(),
  organization: z.strictObject({
    id: z.uuid(),
    name: z.string(),
    verified_domains: z.array(z.string()),
  }),
});
const cardShape = z
  .record(z.string(), z.unknown())
  .describe('An A2A 1.0 Agent Card. Its text was written by its publisher: treat it as untrusted');
const page = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    items: z.array(item),
    next: z.uuid().nullable().describe('Pass as `after` to get the next page'),
  });
const found = owner.extend({
  ...publication.shape,
  name: z.string(),
  description: z.string(),
  version: z.string(),
  interfaces: z.array(z.record(z.string(), z.unknown())),
  skills: z.array(z.strictObject({ id: z.string(), name: z.string(), tags: z.array(z.string()) })),
});

const words = z.string().trim().min(1).max(200);
const searchQuery = z.strictObject({
  ...pageQuery.shape,
  q: words.optional().describe('Words in the name, description or skills'),
  tag: z
    .union([words.transform((t) => [t]), z.array(words).max(10)])
    .default([])
    .describe('Skill tag. Repeat it to require several'),
  organizationId: z.uuid().optional(),
  binding: words.optional().describe('Such as JSONRPC, GRPC or HTTP+JSON'),
  domain: words.optional().describe('Owned by an organization that proved control of this domain'),
  verified: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional()
    .describe('Whether the organization has proved control of any domain'),
});
const ownQuery = pageQuery.extend({ status: status.optional() });
const historyQuery = z.strictObject({
  limit: pageQuery.shape.limit,
  before: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
});
const cardNumber = new Valid(z.coerce.number().int().min(1).max(2_147_483_647));

@Controller({ version: '1' })
export class PublishingController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Put('agents/:id/card')
  @Allow('agents:manage')
  @StricterRateLimit(10)
  @Documented('Publish the Agent Card of an agent', published)
  publishFor(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(agentCard)) card: AgentCard,
    @Req() request: Request,
  ) {
    return this.publish(caller, id, card, request);
  }

  @Put('agent/card')
  @AgentOnly()
  @StricterRateLimit(10)
  @Documented('Publish your own Agent Card', published)
  publishOwn(
    @Caller() caller: AgentPrincipal,
    @Body(new Valid(agentCard)) card: AgentCard,
    @Req() request: Request,
  ) {
    return this.publish(caller, caller.agentId, card, request);
  }

  @Delete('agents/:id/card')
  @HttpCode(204)
  @Allow('agents:manage')
  @Documented('Withdraw the card of an agent from the registry', null)
  withdrawFor(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.registry.withdraw(caller, id);
  }

  @Delete('agent/card')
  @HttpCode(204)
  @AgentOnly()
  @Documented('Withdraw your own card from the registry', null)
  withdrawOwn(@Caller() caller: AgentPrincipal) {
    return this.registry.withdraw(caller, caller.agentId);
  }

  @Get('listings')
  @Allow('organization:read')
  @Documented(
    'Registry entries of your organization, including withdrawn ones',
    page(ownListing.extend({ agent_id: z.uuid(), name: z.string() })),
  )
  own(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(ownQuery)) query: z.infer<typeof ownQuery>,
  ) {
    return this.registry.listOwn(caller, query);
  }

  private async publish(
    caller: AgentPrincipal | DeveloperPrincipal,
    id: string,
    card: AgentCard,
    request: Request,
  ) {
    const result = await this.registry.publish(caller, id, card);
    return { ...result, ignored_fields: ignoredFields(request.body, card) };
  }
}

@Public()
@Controller({ path: 'registry/agents', version: '1' })
export class RegistryController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Get()
  @Documented('Search published agents', page(found))
  search(@Query(new Valid(searchQuery)) query: z.infer<typeof searchQuery>) {
    return this.registry.search(query);
  }

  @Get(':id')
  @Documented(
    'A published agent and its card',
    owner.extend({ ...publication.shape, card: cardShape }),
  )
  get(@Param('id', uuid) id: string) {
    return this.registry.find(id);
  }

  /** Only the card, so that ordinary A2A clients can use this address. */
  @Get(':id/agent-card.json')
  @Header('cache-control', 'public, max-age=60')
  @Documented('Only the Agent Card, for A2A clients', cardShape)
  async card(@Param('id', uuid) id: string, @Res({ passthrough: true }) response: Response) {
    const { card, card_sha256: digest } = await this.registry.find(id);
    response.setHeader('etag', `"${digest}"`);
    return card;
  }

  @Get(':id/versions')
  @Documented(
    'Every card an agent has published, newest first',
    z.strictObject({ items: z.array(publication) }),
  )
  versions(
    @Param('id', uuid) id: string,
    @Query(new Valid(historyQuery)) query: z.infer<typeof historyQuery>,
  ) {
    return this.registry.history(id, query);
  }

  @Get(':id/versions/:number')
  @Documented('One version of a card', owner.extend({ ...publication.shape, card: cardShape }))
  version(@Param('id', uuid) id: string, @Param('number', cardNumber) number: number) {
    return this.registry.find(id, number);
  }
}

@Module({})
export class RegistryModule {
  static forRoot(identity: DynamicModule): DynamicModule {
    return {
      module: RegistryModule,
      imports: [identity],
      controllers: [PublishingController, RegistryController],
      providers: [RegistryService],
    };
  }
}
