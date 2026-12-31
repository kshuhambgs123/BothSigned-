import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { keyIdOf } from '@bothsigned/evidence';
import type { Request } from 'express';
import type { Logger } from 'pino';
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
import { OAuthError } from '../platform/errors.js';
import { StricterRateLimit } from '../platform/rate-limit.js';
import { LOGGER } from '../platform/tokens.js';
import { pageQuery, uuid, Valid, type PageQuery } from '../platform/validation.js';
import { AgentsService } from './agents.service.js';
import * as shape from './responses.js';
import { ServerKeysService } from './server-keys.service.js';
import { RejectedCredential, TOKEN_SECONDS, TokensService } from './tokens.service.js';
import { PUBLIC_URL } from './tokens.js';

const keyId = z.string().regex(/^[0-9a-f]{64}$/, 'must be a key ID');
const newAgent = z.strictObject({ name: z.string().trim().min(1).max(200) });
const newKey = z.strictObject({
  publicKey: z.record(z.string(), z.unknown()),
  challenge: z.string().min(1).max(100),
  proof: z.string().min(1).max(2_000),
  /** Rotation: the old key keeps working for this long, up to seven days. */
  replaces: z
    .strictObject({ keyId, overlapSeconds: z.number().int().min(0).max(604_800) })
    .optional(),
});
const revocation = z.strictObject({ reason: z.string().trim().min(1).max(500) });

@Controller({ path: 'agents', version: '1' })
export class AgentsController {
  constructor(@Inject(AgentsService) private readonly agents: AgentsService) {}

  @Post()
  @Allow('agents:manage')
  @Documented('Create an agent', shape.agent)
  create(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newAgent)) body: z.infer<typeof newAgent>,
  ) {
    return this.agents.create(caller, body.name);
  }

  @Get()
  @Allow('organization:read')
  @Documented('List agents', shape.items(shape.agent))
  async list(@Caller() caller: DeveloperPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.agents.list(caller, page) };
  }

  @Get(':id')
  @Allow('organization:read')
  @Documented('An agent and its keys', shape.agentDetails)
  get(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.agents.get(caller, id);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @Allow('agents:manage')
  @Documented('Suspend an agent', shape.agent)
  suspend(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.agents.setStatus(caller, id, 'suspended');
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Allow('agents:manage')
  @Documented('Resume a suspended agent', shape.agent)
  resume(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.agents.setStatus(caller, id, 'active');
  }

  /** Permanent. */
  @Post(':id/revoke')
  @HttpCode(200)
  @Allow('agents:manage')
  @Documented('Revoke an agent permanently', shape.agent)
  revoke(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.agents.setStatus(caller, id, 'revoked');
  }

  @Post(':id/key-challenges')
  @Allow('agents:manage')
  @Documented('Get a value to sign, before registering a key', shape.challenge)
  challenge(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.agents.createChallenge(caller, id);
  }

  @Post(':id/keys')
  @Allow('agents:manage')
  @Documented('Register a key, or replace one', shape.agentKey)
  addKey(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(newKey)) body: z.infer<typeof newKey>,
  ) {
    return this.agents.registerKey(caller, id, body);
  }

  @Post(':id/keys/:keyId/revoke')
  @HttpCode(204)
  @Allow('agents:manage')
  @Documented('Revoke a key permanently', null)
  revokeKey(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Param('keyId', new Valid(keyId)) key: string,
    @Body(new Valid(revocation)) body: z.infer<typeof revocation>,
  ) {
    return this.agents.revokeKey(caller, id, key, body.reason);
  }
}

@Controller({ version: '1' })
export class AgentIdentityController {
  constructor(@Inject(AgentsService) private readonly agents: AgentsService) {}

  /** This address is also the agent's ID, so anyone who has the ID can look up its keys. */
  @Get('organizations/:organizationId/agents/:agentId')
  @Public()
  @Documented('Public identity of an agent', shape.publicIdentity)
  identity(
    @Param('organizationId', uuid) organizationId: string,
    @Param('agentId', uuid) agentId: string,
  ) {
    return this.agents.publicIdentity(organizationId, agentId);
  }

  /** Lets an agent confirm who the server thinks it is. */
  @Get('agent')
  @AgentOnly()
  @Documented('The agent that is calling', shape.publicIdentity)
  self(@Caller() caller: AgentPrincipal) {
    return this.agents.publicIdentity(caller.organizationId, caller.agentId);
  }
}

const text = z.string().min(1).max(4_096);
const tokenRequest = z.object({
  grant_type: text,
  client_assertion_type: text,
  client_assertion: text,
});

@Controller({ version: VERSION_NEUTRAL })
export class OAuthController {
  constructor(
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(ServerKeysService) private readonly serverKeys: ServerKeysService,
    @Inject(PUBLIC_URL) private readonly issuer: string,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post('oauth/token')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @StricterRateLimit(5)
  @Public()
  @Documented('Sign in as an agent', shape.accessToken, { form: tokenRequest })
  async token(@Req() request: Request, @Body() body: unknown) {
    if (!request.is('application/x-www-form-urlencoded')) {
      throw new OAuthError('invalid_request', 'Send the request as a form');
    }
    const input = tokenRequest.safeParse(body);
    if (!input.success) {
      throw new OAuthError('invalid_request', 'A parameter is missing, repeated or too long');
    }
    if (input.data.grant_type !== 'client_credentials') {
      throw new OAuthError('unsupported_grant_type', 'Only client_credentials is supported');
    }
    if (
      input.data.client_assertion_type !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
    ) {
      throw new OAuthError('invalid_request', 'Unsupported client_assertion_type');
    }
    const proof = request.headers['dpop'];
    // The proof is checked first, so that a mistake in it does not use up the assertion.
    const thumbprint = await this.orRefuse(request, 'invalid_dpop_proof', () =>
      this.tokens.checkProof(typeof proof === 'string' ? proof : undefined, {
        method: 'POST',
        path: '/oauth/token',
      }),
    );
    const agent = await this.orRefuse(request, 'invalid_client', () =>
      this.tokens.authenticateClient(input.data.client_assertion),
    );
    return {
      access_token: await this.tokens.issue(agent, thumbprint),
      token_type: 'DPoP',
      expires_in: TOKEN_SECONDS,
    };
  }

  @Get('.well-known/oauth-authorization-server')
  @Public()
  @Documented('OAuth server details (RFC 8414)', shape.serverMetadata)
  metadata() {
    const algorithms = ['Ed25519', 'EdDSA', 'ES256'];
    return {
      issuer: this.issuer,
      token_endpoint: `${this.issuer}/oauth/token`,
      jwks_uri: `${this.issuer}/.well-known/jwks.json`,
      grant_types_supported: ['client_credentials'],
      response_types_supported: [],
      token_endpoint_auth_methods_supported: ['private_key_jwt'],
      token_endpoint_auth_signing_alg_values_supported: algorithms,
      dpop_signing_alg_values_supported: algorithms,
    };
  }

  @Get('.well-known/jwks.json')
  @Public()
  @Documented('Public keys that verify access tokens', shape.keySet)
  async jwks() {
    const keys = await this.serverKeys.publicKeys();
    return { keys: keys.map((k) => ({ ...k, kid: keyIdOf(k), use: 'sig', alg: 'Ed25519' })) };
  }

  private async orRefuse<T>(
    request: Request,
    code: 'invalid_client' | 'invalid_dpop_proof',
    check: () => Promise<T>,
  ): Promise<T> {
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof RejectedCredential)) throw error;
      this.logger.warn({ reason: error.message, requestId: request.id }, 'Token request refused');
      throw new OAuthError(
        code,
        code === 'invalid_client' ? 'Client authentication failed' : 'The DPoP proof is not valid',
      );
    }
  }
}
