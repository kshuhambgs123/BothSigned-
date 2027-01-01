import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Caller, Public, type DeveloperPrincipal } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { pageQuery, uuid, Valid } from '../platform/validation.js';
import { OverviewService } from './overview.service.js';
import { WebhookKeys } from './webhook-keys.js';
import { WebhooksService } from './webhooks.service.js';

const time = z.iso.datetime();
const list = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item) });
const before = { limit: pageQuery.shape.limit, before: z.uuid().optional() };

const inbox = z.strictObject({
  url: z.string().describe('The address of the A2A interface, for the Agent Card'),
  accepting: z.boolean(),
  max_attempts: z.int(),
  attempt_seconds: z.int(),
  task_seconds: z.int(),
});
const inboxSettings = z.strictObject({
  accepting: z.boolean().default(true),
  maxAttempts: z.int().min(1).max(10).default(3),
  attemptSeconds: z
    .int()
    .min(10)
    .max(3_600)
    .default(300)
    .describe('How long the agent can be silent before the attempt counts as failed'),
  taskSeconds: z
    .int()
    .min(10)
    .max(2_592_000)
    .default(86_400)
    .describe('How long a task can take in total'),
});

@Controller({ path: 'agents/:id/inbox', version: '1' })
export class InboxController {
  constructor(@Inject(OverviewService) private readonly overview: OverviewService) {}

  @Get()
  @Allow('organization:read')
  @Documented('How an agent receives tasks', inbox)
  get(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.overview.getInbox(caller, id);
  }

  @Put()
  @Allow('agents:manage')
  @Documented('Let an agent receive tasks, or stop it from getting new ones', inbox)
  set(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(inboxSettings)) body: z.output<typeof inboxSettings>,
  ) {
    return this.overview.setInbox(caller, id, body);
  }
}

const state = z.enum([
  'submitted',
  'working',
  'input_required',
  'auth_required',
  'completed',
  'failed',
  'canceled',
  'rejected',
]);
const failure = z.enum(['attempts', 'deadline']);
const task = z.strictObject({
  id: z.uuid(),
  requester: z.string(),
  provider: z.string(),
  context_id: z.string(),
  record_id: z.uuid().nullable().describe('The signed record of this task'),
  state,
  failure: failure.nullable().describe('Why BothSigned ended it, if it did'),
  attempt: z.int(),
  max_attempts: z.int(),
  deadline_at: time,
  last_sequence: z.int(),
  created_at: time,
  state_changed_at: time,
});
const taskQuery = z.strictObject({
  ...before,
  agentId: z.uuid().optional(),
  state: state.optional(),
  failure: failure.optional(),
});
const eventQuery = z.strictObject({
  limit: pageQuery.shape.limit,
  after: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Allow('tasks:manage')
@Controller({ path: 'tasks', version: '1' })
export class TasksController {
  constructor(@Inject(OverviewService) private readonly overview: OverviewService) {}

  @Get()
  @Documented('Tasks your agents requested or received, newest first', list(task))
  async list(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(taskQuery)) query: z.output<typeof taskQuery>,
  ) {
    return { items: await this.overview.list(caller, query) };
  }

  @Get(':id')
  @Documented('One task', task)
  get(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.overview.get(caller, id);
  }

  @Get(':id/events')
  @Documented(
    'Everything that happened to a task, in order',
    list(
      z.strictObject({
        sequence: z.int(),
        type: z.enum(['message', 'status', 'artifact']),
        data: z.record(z.string(), z.unknown()),
        attempt: z.int(),
        sender_agent_id: z.uuid().nullable().describe('Null if no agent sent it'),
        created_at: time,
      }),
    ),
  )
  async events(
    @Caller() caller: DeveloperPrincipal,
    @Param('id', uuid) id: string,
    @Query(new Valid(eventQuery)) query: z.output<typeof eventQuery>,
  ) {
    return { items: await this.overview.events(caller, id, query) };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Documented('Cancel a task that one of your agents requested', task)
  cancel(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.overview.cancel(caller, id);
  }
}

const webhook = z.strictObject({
  id: z.uuid(),
  task_id: z.uuid(),
  url: z.string(),
  sent_sequence: z.int().describe('The last event that was delivered'),
  attempts: z.int().describe('Failed attempts since then'),
  next_attempt_at: time.nullable(),
  stopped_at: time.nullable().describe('Set when delivery was given up'),
  last_error: z.string().nullable(),
  created_at: time,
});
const webhookQuery = z.strictObject({
  ...before,
  stopped: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

@Controller({ version: '1' })
export class WebhooksController {
  constructor(
    @Inject(WebhooksService) private readonly webhooks: WebhooksService,
    @Inject(WebhookKeys) private readonly keys: WebhookKeys,
  ) {}

  @Get('webhooks')
  @Allow('tasks:manage')
  @Documented('The webhooks your agents registered, newest first', list(webhook))
  async list(
    @Caller() caller: DeveloperPrincipal,
    @Query(new Valid(webhookQuery)) query: z.output<typeof webhookQuery>,
  ) {
    return { items: await this.webhooks.listAll(caller, query) };
  }

  @Post('webhooks/:id/resume')
  @HttpCode(200)
  @Allow('tasks:manage')
  @Documented('Continue with a webhook that was stopped after too many failures', webhook)
  resume(@Caller() caller: DeveloperPrincipal, @Param('id', uuid) id: string) {
    return this.webhooks.resume(caller, id);
  }

  @Get('webhook-keys')
  @Public()
  @Documented(
    'The public key that webhooks are signed with (JWK Set)',
    z.strictObject({
      keys: z.array(
        z.strictObject({
          kty: z.literal('OKP'),
          crv: z.literal('Ed25519'),
          x: z.string(),
          kid: z.string(),
          use: z.literal('sig'),
        }),
      ),
    }),
  )
  publicKeys() {
    return { keys: [this.keys.publicJwk] };
  }
}
