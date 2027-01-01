import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { audit } from '../identity/audit.js';
import type { AgentPrincipal, DeveloperPrincipal } from '../platform/access.js';
import { withOrganization, type Db, type Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import type { PushConfig } from './a2a.js';
import { secretsOf } from './a2a.js';
import { after, hasEnded, lockTask, TaskError, type Task } from './task-log.js';
import { ALLOW_PRIVATE_WEBHOOKS } from './tokens.js';
import { WebhookKeys } from './webhook-keys.js';
import { webhookUrlProblem } from './webhook-url.js';

const MAX_PER_TASK = 5;
const VIEW = [
  'id',
  'task_id',
  'url',
  'sent_sequence',
  'attempts',
  'next_attempt_at',
  'stopped_at',
  'last_error',
  'created_at',
] as const;

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WebhookKeys) private readonly keys: WebhookKeys,
    @Inject(ALLOW_PRIVATE_WEBHOOKS) private readonly allowPrivate: boolean,
  ) {}

  check(config: PushConfig): void {
    const problem = webhookUrlProblem(config.url, this.allowPrivate);
    if (problem) throw new TaskError('invalid', `The url of the webhook ${problem}`);
  }

  /** Delivers every event after this moment. A webhook with the same ID is replaced. */
  async save(tx: Tx, caller: AgentPrincipal, task: Task, config: PushConfig) {
    const id = config.id ? config.id : randomUUID();
    const existing = await tx
      .selectFrom('execution.webhook')
      .select('config_id')
      .where('task_id', '=', task.id)
      .execute();
    if (existing.length >= MAX_PER_TASK && !existing.some((w) => w.config_id === id)) {
      throw new TaskError('unsupported', `A task can have at most ${MAX_PER_TASK} webhooks`);
    }
    const values = {
      url: config.url,
      secrets: this.keys.store(secretsOf(config), task.id),
      attempts: 0,
      stopped_at: null,
      last_error: null,
    };
    await tx
      .insertInto('execution.webhook')
      .values({
        ...values,
        organization_id: caller.organizationId,
        task_id: task.id,
        config_id: id,
        sent_sequence: task.last_sequence,
      })
      .onConflict((c) =>
        c.columns(['task_id', 'config_id']).doUpdateSet({ ...values, next_attempt_at: after(0) }),
      )
      .execute();
    return { id, url: config.url, scheme: config.authentication?.scheme };
  }

  add(caller: AgentPrincipal, providerId: string, taskId: string, config: PushConfig) {
    this.check(config);
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await lockTask(tx, taskId);
      if (!owns(task, caller, providerId)) throw new TaskError('not_found');
      if (hasEnded(task.state)) {
        throw new TaskError('unsupported', 'The task has ended, so nothing would ever be sent');
      }
      return this.save(tx, caller, task, config);
    });
  }

  list(caller: AgentPrincipal, providerId: string, taskId: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      await this.find(tx, caller, providerId, taskId);
      const rows = await tx
        .selectFrom('execution.webhook')
        .select(['config_id', 'url', 'secrets'])
        .where('task_id', '=', taskId)
        .orderBy('id')
        .execute();
      return rows.map((row) => ({
        id: row.config_id,
        url: row.url,
        scheme: this.keys.read(row.secrets, taskId).authentication?.scheme,
      }));
    });
  }

  async get(caller: AgentPrincipal, providerId: string, taskId: string, id: string) {
    const found = (await this.list(caller, providerId, taskId)).find((w) => w.id === id);
    if (!found) throw new TaskError('not_found', 'Webhook not found');
    return found;
  }

  /** Deleting one that does not exist succeeds, so it is safe to repeat. */
  async remove(caller: AgentPrincipal, providerId: string, taskId: string, id: string) {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      await this.find(tx, caller, providerId, taskId);
      await tx
        .deleteFrom('execution.webhook')
        .where('task_id', '=', taskId)
        .where('config_id', '=', id)
        .execute();
    });
  }

  private async find(tx: Tx, caller: AgentPrincipal, providerId: string, taskId: string) {
    const task = await tx
      .selectFrom('execution.task')
      .select(['requester_agent_id', 'provider_agent_id'])
      .where('id', '=', taskId)
      .executeTakeFirst();
    if (!owns(task, caller, providerId)) throw new TaskError('not_found');
  }

  // ---- For developers ----

  listAll(
    caller: DeveloperPrincipal,
    page: { limit: number; before?: string | undefined; stopped?: boolean | undefined },
  ) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('execution.webhook')
        .select(VIEW)
        .$if(page.stopped !== undefined, (q) =>
          q.where('stopped_at', page.stopped ? 'is not' : 'is', null),
        )
        .$if(page.before !== undefined, (q) => q.where('id', '<', page.before ?? ''))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
  }

  /** Continues with the first event that was not delivered, so none is lost. */
  async resume(caller: DeveloperPrincipal, id: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const webhook = await tx
        .selectFrom('execution.webhook')
        .select(VIEW)
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!webhook) throw new NotFoundException('Webhook not found');
      if (!webhook.stopped_at) throw new ConflictException('This webhook has not stopped');
      const resumed = await tx
        .updateTable('execution.webhook')
        .set({ stopped_at: null, attempts: 0, next_attempt_at: after(0) })
        .where('id', '=', id)
        .returning(VIEW)
        .executeTakeFirstOrThrow();
      await audit(tx, caller, 'webhook.resumed', id, { task: webhook.task_id });
      return resumed;
    });
  }
}

type Parties = Pick<Task, 'requester_agent_id' | 'provider_agent_id'>;
const owns = <T extends Parties>(
  task: T | undefined,
  caller: AgentPrincipal,
  providerId: string,
): task is T =>
  task?.requester_agent_id === caller.agentId && task.provider_agent_id === providerId;
