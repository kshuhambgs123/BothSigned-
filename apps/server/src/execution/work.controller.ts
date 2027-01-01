import { Body, Controller, Get, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { agentUri } from '../identity/agent-uri.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import { AgentOnly, Caller, type AgentPrincipal } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { uuid, Valid } from '../platform/validation.js';
import { closed } from './a2a.controller.js';
import { a2aTask, report, toTask, type Report } from './a2a.js';
import type { Task } from './task-log.js';
import { TasksService, type Snapshot } from './tasks.service.js';

const time = z.iso.datetime();
const claim = z.strictObject({
  waitSeconds: z.int().min(0).max(30).default(0).describe('How long to wait for a task'),
});
const leaseOnly = z.strictObject({ lease: z.uuid() });
const workState = z.strictObject({
  state: z.string(),
  attempt: z.int(),
  max_attempts: z.int(),
  lease_expires_at: time.nullable().describe('Report or renew before this time'),
  deadline_at: time,
  last_sequence: z.int().describe('Changes when the requester sends another message'),
});
const workItem = workState.extend({ requester: z.string(), task: a2aTask });

/** For an agent that receives tasks. A2A does not define how an agent gets work from a server. */
@AgentOnly()
@Controller({ path: 'agent/tasks', version: '1' })
export class WorkController {
  constructor(
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  @Post('claim')
  @HttpCode(200)
  @Documented(
    'Take the oldest waiting task, for a limited time',
    z.strictObject({
      work: workItem.extend({ lease: z.uuid() }).nullable().describe('Null if nothing is waiting'),
    }),
  )
  async claim(
    @Caller() caller: AgentPrincipal,
    @Body(new Valid(claim)) body: z.output<typeof claim>,
    @Res({ passthrough: true }) response: Response,
  ) {
    const found = await this.tasks.claim(caller, body.waitSeconds * 1000, closed(response));
    return { work: found && { ...this.view(found), lease: found.task.lease } };
  }

  @Get(':id')
  @Documented('A task you were given', workItem)
  async get(@Caller() caller: AgentPrincipal, @Param('id', uuid) id: string) {
    return this.view(await this.tasks.work(caller, id));
  }

  @Post(':id/reports')
  @HttpCode(200)
  @Documented('Report progress, a result or the end of a task you hold', workState)
  async report(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(report)) body: Report,
  ) {
    return toState(await this.tasks.report(caller, id, body));
  }

  @Post(':id/renew')
  @HttpCode(200)
  @Documented('Keep a task for longer', workState)
  async renew(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(leaseOnly)) body: z.output<typeof leaseOnly>,
  ) {
    return toState(await this.tasks.renew(caller, id, body.lease));
  }

  @Post(':id/release')
  @HttpCode(200)
  @Documented('Give up this attempt, so that another one can follow', workState)
  async release(
    @Caller() caller: AgentPrincipal,
    @Param('id', uuid) id: string,
    @Body(new Valid(leaseOnly)) body: z.output<typeof leaseOnly>,
  ) {
    return toState(await this.tasks.release(caller, id, body.lease));
  }

  private view({ task, events }: Snapshot) {
    return {
      ...toState(task),
      requester: agentUri(this.publicUrl, task.requester_organization_id, task.requester_agent_id),
      task: toTask(task, events, { artifacts: true }),
    };
  }
}

const toState = (task: Task) => ({
  state: task.state,
  attempt: task.attempt,
  max_attempts: task.max_attempts,
  lease_expires_at: task.lease_expires_at,
  deadline_at: task.deadline_at,
  last_sequence: task.last_sequence,
});
