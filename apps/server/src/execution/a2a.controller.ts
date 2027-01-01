import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
  UseFilters,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import type { Response } from 'express';
import { once } from 'node:events';
import { z } from 'zod';
import { AgentOnly, Caller, type AgentPrincipal } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { ValidationError } from '../platform/errors.js';
import { uuid, Valid } from '../platform/validation.js';
import { a2aError, A2aErrorFilter, A2aVersionGuard } from './a2a-errors.js';
import {
  A2A_MEDIA_TYPE,
  a2aTask,
  closesStream,
  fromA2aState,
  listQuery,
  pushConfig,
  pushConfigView,
  sendMessage,
  streamResponse,
  taskQuery,
  toTask,
  toUpdate,
  type PushConfig,
  type SendMessage,
} from './a2a.js';
import { TaskError } from './task-log.js';
import { TasksService, type Snapshot } from './tasks.service.js';
import { WebhooksService } from './webhooks.service.js';

/**
 * How long a blocking request waits. A2A wants it to last until the task ends, but tasks can take
 * days, and proxies between us and the client usually give up after a minute.
 */
const BLOCKING_MS = 50_000;
const PING_MS = 15_000;

const media = { type: A2A_MEDIA_TYPE, error: a2aError };
const configList = z.strictObject({ configs: z.array(pushConfigView), nextPageToken: z.string() });

/** The A2A 1.0 interface of an agent, in the HTTP+JSON binding. The caller is the client. */
@AgentOnly()
@UseFilters(A2aErrorFilter)
@UseGuards(A2aVersionGuard)
@Controller({ path: 'a2a/:agentId', version: VERSION_NEUTRAL })
export class A2aController {
  constructor(
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(WebhooksService) private readonly webhooks: WebhooksService,
  ) {}

  @Post('message\\:send')
  @HttpCode(200)
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('Give this agent a task, or answer its question', z.strictObject({ task: a2aTask }), {
    media,
  })
  async send(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Body(new Valid(sendMessage)) body: SendMessage,
    @Res({ passthrough: true }) response: Response,
  ) {
    const id = await this.tasks.send(caller, agentId, body);
    const { returnImmediately, historyLength } = body.configuration ?? {};
    const { task, events } = returnImmediately
      ? await this.tasks.get(caller, agentId, id)
      : await this.tasks.settled(caller, agentId, id, BLOCKING_MS, closed(response));
    return { task: toTask(task, events, { historyLength, artifacts: true }) };
  }

  @Post('message\\:stream')
  @HttpCode(200)
  @Documented('Like message:send, and then follow the task', null, {
    media: { ...media, stream: streamResponse },
  })
  async stream(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Body(new Valid(sendMessage)) body: SendMessage,
    @Res() response: Response,
  ): Promise<void> {
    const signal = closed(response);
    const id = await this.tasks.send(caller, agentId, body);
    await write(
      response,
      this.tasks.follow(caller, agentId, id, signal, { mustBeOpen: false }),
      body.configuration?.historyLength,
    );
  }

  // The definition of A2A says GET, its text says POST, and its JavaScript SDK sends POST.
  @Get('tasks/:id\\:subscribe')
  @Documented('Follow a task that has not ended', null, {
    media: { ...media, stream: streamResponse },
  })
  subscribe(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Res() response: Response,
  ): Promise<void> {
    return write(
      response,
      this.tasks.follow(caller, agentId, id, closed(response), { mustBeOpen: true }),
    );
  }

  @Post('tasks/:id\\:subscribe')
  @HttpCode(200)
  @Documented('The same as with GET', null, { media: { ...media, stream: streamResponse } })
  subscribeByPost(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Res() response: Response,
  ): Promise<void> {
    return this.subscribe(caller, agentId, id, response);
  }

  @Post('tasks/:id\\:cancel')
  @HttpCode(200)
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('Cancel a task', a2aTask, { media })
  async cancel(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
  ) {
    return complete(await this.tasks.cancel(caller, agentId, id));
  }

  @Get('tasks/:id')
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('A task you gave this agent', a2aTask, { media })
  async get(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Query(new Valid(taskQuery)) query: z.output<typeof taskQuery>,
  ) {
    return complete(await this.tasks.get(caller, agentId, id), query.historyLength);
  }

  @Get('tasks')
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented(
    'Tasks you gave this agent, the last changed first',
    z.strictObject({
      tasks: z.array(a2aTask),
      nextPageToken: z.string(),
      pageSize: z.int(),
      totalSize: z.int(),
    }),
    { media },
  )
  async list(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Query(new Valid(listQuery)) query: z.output<typeof listQuery>,
  ) {
    const { includeArtifacts: artifacts = false, historyLength = 0 } = query;
    const page = await this.tasks.list(caller, agentId, {
      contextId: query.contextId,
      state: query.status && fromA2aState(query.status),
      changedAfter: query.statusTimestampAfter ? new Date(query.statusTimestampAfter) : undefined,
      before: query.pageToken ? readPageToken(query.pageToken) : undefined,
      limit: query.pageSize ?? 50,
      complete: artifacts || historyLength > 0,
    });
    return {
      tasks: page.items.map((s) => toTask(s.task, s.events, { historyLength, artifacts })),
      nextPageToken: page.next ? pageToken(page.next) : '',
      pageSize: page.items.length,
      totalSize: page.total,
    };
  }

  @Post('tasks/:id/pushNotificationConfigs')
  @HttpCode(200)
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('Send the events of a task to a webhook', pushConfigView, { media })
  async addWebhook(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Body(new Valid(pushConfig)) body: PushConfig,
  ) {
    return toConfig(id, await this.webhooks.add(caller, agentId, id, body));
  }

  @Get('tasks/:id/pushNotificationConfigs')
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('The webhooks of a task', configList, { media })
  async webhooksOf(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
  ) {
    const found = await this.webhooks.list(caller, agentId, id);
    return { configs: found.map((w) => toConfig(id, w)), nextPageToken: '' };
  }

  @Get('tasks/:id/pushNotificationConfigs/:configId')
  @Header('content-type', A2A_MEDIA_TYPE)
  @Documented('One webhook. Its secrets are never returned', pushConfigView, { media })
  async webhook(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Param('configId') configId: string,
  ) {
    return toConfig(id, await this.webhooks.get(caller, agentId, id, configId));
  }

  @Delete('tasks/:id/pushNotificationConfigs/:configId')
  @HttpCode(204)
  @Documented('Remove a webhook', null, { media })
  removeWebhook(
    @Caller() caller: AgentPrincipal,
    @Param('agentId', uuid) agentId: string,
    @Param('id', uuid) id: string,
    @Param('configId') configId: string,
  ) {
    return this.webhooks.remove(caller, agentId, id, configId);
  }

  @Get('extendedAgentCard')
  @Documented('Not supported. Agent Cards are in the registry', null, { media })
  extendedCard(@Param('agentId', uuid) agentId: string): never {
    throw new TaskError('unsupported', `Agent ${agentId} has no extended card`);
  }
}

const complete = ({ task, events }: Snapshot, historyLength?: number) =>
  toTask(task, events, { historyLength, artifacts: true });

const toConfig = (taskId: string, w: { id: string; url: string; scheme?: string | undefined }) => ({
  id: w.id,
  taskId,
  url: w.url,
  ...(w.scheme ? { authentication: { scheme: w.scheme } } : {}),
});

/** Aborts when the client goes away, so that nobody waits on its behalf. */
export function closed(response: Response): AbortSignal {
  const controller = new AbortController();
  response.once('close', () => {
    controller.abort();
  });
  return controller.signal;
}

/** Server-sent events. Errors before the first event still get a normal error response. */
async function write(
  response: Response,
  snapshots: AsyncGenerator<Snapshot | null>,
  historyLength?: number,
): Promise<void> {
  const send = async (text: string) => {
    lastSent = Date.now();
    // Waits for slow readers instead of collecting everything in memory.
    if (!response.write(text) && !response.destroyed) {
      await Promise.race([once(response, 'drain'), once(response, 'close')]);
    }
  };
  let lastSent = Date.now();
  let started = false;
  for await (const snapshot of snapshots) {
    if (response.destroyed) return;
    if (!started && snapshot) {
      started = true;
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        // Stops nginx from holding events back.
        'x-accel-buffering': 'no',
      });
      await send(event({ task: complete(snapshot, historyLength) }));
      continue;
    }
    if (!snapshot) {
      if (Date.now() - lastSent >= PING_MS) await send(': still here\n\n');
      continue;
    }
    for (const item of snapshot.events) {
      const update = toUpdate(snapshot.task, item);
      if (update) await send(event(update));
      if (closesStream(item)) {
        response.end();
        return;
      }
    }
  }
  response.end();
}
const event = (data: object) => `data: ${JSON.stringify(data)}\n\n`;

const pageToken = (next: { at: Date; id: string }) =>
  Buffer.from(`${next.at.toISOString()} ${next.id}`).toString('base64url');
function readPageToken(token: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(token, 'base64url').toString().split(' ');
  const read = z.tuple([z.iso.datetime(), z.uuid()]).safeParse([at, id]);
  if (!read.success) {
    throw new ValidationError([{ field: 'pageToken', message: 'was not issued by this server' }]);
  }
  return { at: new Date(read.data[0]), id: read.data[1] };
}
