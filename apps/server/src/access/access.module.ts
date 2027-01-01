import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
  type DynamicModule,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { PUBLIC_URL } from '../identity/tokens.js';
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
import { pageQuery, uuid, Valid, type PageQuery } from '../platform/validation.js';
import { DecisionsService, type Question } from './decisions.service.js';
import { GrantsService } from './grants.service.js';
import { PolicyEngine } from './policy-engine.js';
import { actionName, grantTerms, inputName, resourceName } from './terms.js';

const time = z.iso.datetime();
const list = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item) });
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

const grant = z.strictObject({
  id: z.uuid(),
  organization_id: z.uuid().describe('The organization whose resources these are'),
  parent_id: z.uuid().nullable(),
  holder: z.string(),
  actions: z.array(z.string()),
  resources: z.array(z.string()),
  limits: z.record(z.string(), z.int()),
  max_delegations: z.int(),
  expires_at: time,
  issued_by: z.strictObject({ type: z.enum(['developer', 'agent']), id: z.uuid() }),
  status: z.enum(['active', 'expired', 'revoked']),
  created_at: time,
  revoked_at: time.nullable(),
  revocation_reason: z.string().nullable(),
});
const newGrant = grantTerms.extend({
  holder: z.string().max(500).describe('The ID of the agent that gets the rights'),
});
type NewGrant = z.output<typeof newGrant>;
const revocation = z.strictObject({ reason: z.string().trim().min(1).max(500) });
const grantQuery = pageQuery.extend({
  holder: z.string().max(500).optional(),
  live: flag.optional().describe('true: only grants that are neither revoked nor expired'),
});

@Controller({ path: 'grants', version: '1' })
export class GrantsController {
  constructor(@Inject(GrantsService) private readonly grants: GrantsService) {}

  @Post()
  @Allow('grants:manage')
  @Documented('Give an agent rights over your resources', grant)
  issue(@Caller() caller: DeveloperPrincipal, @Body(new Valid(newGrant)) body: NewGrant) {
    const { holder, ...terms } = body;
    return this.grants.issue(caller, holder, terms);
  }

  @Get()
  @Allow('organization:read')
  @Documented('Grants over your resources, including delegated ones, newest first', list(grant))
  async list(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(grantQuery)) query: z.output<typeof grantQuery>,
  ) {
    return { items: await this.grants.list(caller, query) };
  }

  @Get(':id')
  @Allow('organization:read')
  @Documented('One grant', grant)
  get(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.grants.get(caller, caller.organizationId, id);
  }

  @Post(':id/revoke')
  @HttpCode(204)
  @Allow('grants:manage')
  @Documented('Revoke a grant and everything made from it', null)
  revoke(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(revocation)) body: z.output<typeof revocation>,
  ) {
    return this.grants.revoke(caller, caller.organizationId, id, body.reason);
  }
}

/** For agents. The address names the organization whose resources the grant is about. */
@AgentOnly()
@Controller({ version: '1' })
export class AgentGrantsController {
  constructor(@Inject(GrantsService) private readonly grants: GrantsService) {}

  @Get('agent/grants')
  @Documented('Valid grants you hold, from any organization, newest first', list(grant))
  async held(@Caller() caller: AgentPrincipal, @Query(new Valid(pageQuery)) page: PageQuery) {
    return { items: await this.grants.listHeld(caller, page) };
  }

  @Get('organizations/:organizationId/grants/:id')
  @Documented('A grant you hold, or one made from it', grant)
  get(
    @Caller() caller: AgentPrincipal,
    @Param('organizationId', uuid) organizationId: string,
    @Param('id', uuid) id: string,
  ) {
    return this.grants.get(caller, organizationId, id);
  }

  @Post('organizations/:organizationId/grants/:id/delegations')
  @StricterRateLimit(5)
  @Documented('Pass on part of a grant you hold to another agent', grant)
  delegate(
    @Caller() caller: AgentPrincipal,
    @Param('organizationId', uuid) organizationId: string,
    @Param('id', uuid) id: string,
    @Body(new Valid(newGrant)) body: NewGrant,
  ) {
    const { holder, ...terms } = body;
    return this.grants.delegate(caller, organizationId, id, holder, terms);
  }

  @Post('organizations/:organizationId/grants/:id/revoke')
  @HttpCode(204)
  @Documented('Give up a grant you hold, or revoke one made from it', null)
  revoke(
    @Caller() caller: AgentPrincipal,
    @Param('organizationId', uuid) organizationId: string,
    @Param('id', uuid) id: string,
    @Body(new Valid(revocation)) body: z.output<typeof revocation>,
  ) {
    return this.grants.revoke(caller, organizationId, id, body.reason);
  }
}

const policy = z.strictObject({
  number: z.int().describe('0 if there is no policy yet'),
  policy: z.string(),
  created_by: z.uuid().nullable(),
  created_at: time.nullable(),
});
const newPolicy = z.strictObject({
  policy: z.string().max(16_384).describe('Cedar "forbid" rules. Empty for none'),
  basedOn: z.int().min(0).describe('The number of the version you changed. 0 for the first'),
});
const policyQuery = z.strictObject({
  limit: pageQuery.shape.limit,
  before: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
});
const decisionQuery = z.strictObject({
  limit: pageQuery.shape.limit,
  before: z.uuid().optional(),
  subject: z.string().max(500).optional(),
  allowed: flag.optional(),
});
const input = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

@Controller({ version: '1' })
export class PoliciesController {
  constructor(@Inject(DecisionsService) private readonly decisions: DecisionsService) {}

  @Get('policy')
  @Allow('organization:read')
  @Documented('The policy of your organization', policy)
  current(@Caller() caller: DeveloperPrincipal) {
    return this.decisions.getPolicy(caller);
  }

  @Put('policy')
  @Allow('policies:manage')
  @StricterRateLimit(20)
  @Documented('Replace the policy. It applies from the next decision', policy)
  setPolicy(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(newPolicy)) body: z.output<typeof newPolicy>,
  ) {
    return this.decisions.setPolicy(caller, body.policy.trim(), body.basedOn);
  }

  @Get('policy/versions')
  @Allow('organization:read')
  @Documented('Every version of the policy, newest first', list(policy))
  async versions(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(policyQuery)) query: z.output<typeof policyQuery>,
  ) {
    return { items: await this.decisions.listPolicies(caller, query) };
  }

  @Get('decisions')
  @Allow('audit:read')
  @Documented(
    'Every access decision, newest first',
    list(
      z.strictObject({
        id: z.uuid(),
        asked_by: z.uuid(),
        subject: z.string(),
        action: z.string(),
        resource: z.string(),
        input,
        allowed: z.boolean(),
        reason: z.string(),
        grant_path: z.array(z.uuid()).nullable(),
        policy_number: z.int().nullable(),
        created_at: time,
      }),
    ),
  )
  async log(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(decisionQuery)) query: z.output<typeof decisionQuery>,
  ) {
    return { items: await this.decisions.listDecisions(caller, query) };
  }
}

// AuthZEN Authorization API 1.0. Unknown fields are allowed there, so these objects are not strict.
const part = z.string().min(1).max(500);
const properties = z.record(z.string(), z.unknown()).optional();
const subject = z.object({ type: part, id: part, properties });
const action = z.object({ name: actionName, properties });
const resource = z
  .object({ type: part, id: part, properties })
  .refine((r) => resourceName.safeParse(`${r.type}:${r.id}`).success, {
    error: 'type and id must form a valid resource, see docs/ACCESS.md',
  });
const context = z
  .record(inputName, z.union([z.string().max(500), z.boolean(), z.int()]))
  .refine((v) => Object.keys(v).length <= 20, 'at most 20 values');
const evaluation = z.object({ subject, action, resource, context: context.optional() });
const batch = z.object({
  subject: subject.optional(),
  action: action.optional(),
  resource: resource.optional(),
  context: context.optional(),
  evaluations: z.array(evaluation.partial()).max(50).optional(),
  options: z
    .object({
      evaluations_semantic: z
        .enum(['execute_all', 'deny_on_first_deny', 'permit_on_first_permit'])
        .default('execute_all'),
    })
    .optional(),
});
const complete = new Valid(evaluation);
const decision = z.strictObject({
  decision: z.boolean(),
  context: z.strictObject({
    reason: z.string(),
    decision_id: z.uuid(),
    grant_id: z.uuid().nullable(),
  }),
});
const asker = (caller: DeveloperPrincipal) => ({
  organizationId: caller.organizationId,
  askedBy: caller.developerId,
});
const toQuestion = (e: z.output<typeof evaluation>): Question => ({
  subjectType: e.subject.type,
  subjectId: e.subject.id,
  action: e.action.name,
  resource: `${e.resource.type}:${e.resource.id}`,
  input: e.context ?? {},
});

@Controller({ path: 'access/v1', version: VERSION_NEUTRAL })
export class EvaluationController {
  constructor(@Inject(DecisionsService) private readonly decisions: DecisionsService) {}

  @Post('evaluation')
  @HttpCode(200)
  @Allow('access:evaluate')
  @Documented('May this agent do this? (AuthZEN 1.0)', decision)
  async one(
    @Caller() caller: DeveloperPrincipal,
    @Body(complete) body: z.output<typeof evaluation>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const answer = await this.decisions.decide(asker(caller), toQuestion(body));
    returnRequestId(request, response);
    return answer;
  }

  @Post('evaluations')
  @HttpCode(200)
  @Allow('access:evaluate')
  @Documented(
    'Up to 50 questions at once (AuthZEN 1.0)',
    z.union([decision, z.strictObject({ evaluations: z.array(decision) })]),
  )
  async many(
    @Caller() caller: DeveloperPrincipal,
    @Body(new Valid(batch)) body: z.output<typeof batch>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { evaluations = [], options, ...defaults } = body;
    returnRequestId(request, response);
    if (evaluations.length === 0) {
      return this.decisions.decide(asker(caller), toQuestion(complete.transform(defaults)));
    }
    // All are checked before the first is decided, so a mistake does not leave half a result.
    const questions = evaluations.map((e) => toQuestion(complete.transform({ ...defaults, ...e })));
    const answers: Awaited<ReturnType<DecisionsService['decide']>>[] = [];
    for (const question of questions) {
      const answer = await this.decisions.decide(asker(caller), question);
      answers.push(answer);
      const semantic = options?.evaluations_semantic;
      if (semantic === 'deny_on_first_deny' && !answer.decision) break;
      if (semantic === 'permit_on_first_permit' && answer.decision) break;
    }
    return { evaluations: answers };
  }
}

/** AuthZEN 10.1.3 asks for the caller's ID to be returned. The logs still use the server's own. */
function returnRequestId(request: Request, response: Response): void {
  const id = request.headers['x-request-id'];
  if (typeof id === 'string' && /^[\x21-\x7e]{1,200}$/.test(id)) {
    response.setHeader('x-request-id', id);
  }
}

@Controller({ path: '.well-known/authzen-configuration', version: VERSION_NEUTRAL })
export class AuthzenMetadataController {
  constructor(@Inject(PUBLIC_URL) private readonly publicUrl: string) {}

  @Get()
  @Public()
  @Documented(
    'AuthZEN server details',
    z.strictObject({
      policy_decision_point: z.string(),
      access_evaluation_endpoint: z.string(),
      access_evaluations_endpoint: z.string(),
    }),
  )
  metadata() {
    return {
      policy_decision_point: this.publicUrl,
      access_evaluation_endpoint: `${this.publicUrl}/access/v1/evaluation`,
      access_evaluations_endpoint: `${this.publicUrl}/access/v1/evaluations`,
    };
  }
}

@Module({})
export class AccessModule {
  static forRoot(identity: DynamicModule): DynamicModule {
    return {
      module: AccessModule,
      imports: [identity],
      controllers: [
        GrantsController,
        AgentGrantsController,
        PoliciesController,
        EvaluationController,
        AuthzenMetadataController,
      ],
      providers: [GrantsService, DecisionsService, PolicyEngine],
      exports: [DecisionsService, GrantsService],
    };
  }
}
