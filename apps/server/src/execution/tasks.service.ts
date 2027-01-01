import { Inject, Injectable } from '@nestjs/common';
import { sql, type SqlBool } from 'kysely';
import { randomUUID } from 'node:crypto';
import { DecisionsService } from '../access/decisions.service.js';
import { RecordsService } from '../evidence/records.service.js';
import { agentUri } from '../identity/agent-uri.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { AgentPrincipal } from '../platform/access.js';
import {
  isUniqueViolation,
  withOrganization,
  type Db,
  type TaskState,
  type Tx,
} from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { fromA2aState, recordIn, type PushConfig, type Report, type SendMessage } from './a2a.js';
import { ChangesService } from './changes.service.js';
import {
  addEvent,
  after,
  attemptFailed,
  findRepeat,
  hasEnded,
  isPaused,
  lockTask,
  OPEN,
  sent,
  setState,
  TaskError,
  type Sent,
  type Task,
  type TaskEvent,
} from './task-log.js';
import { WebhooksService } from './webhooks.service.js';

const MAX_OPEN = 1_000;
const MAX_OPEN_PER_REQUESTER = 100;
/** A list stops early rather than returning more than this. */
const MAX_LIST_BYTES = 10 * 1024 * 1024;

export interface Snapshot {
  task: Task;
  events: TaskEvent[];
}
export interface ListFilter {
  contextId?: string | undefined;
  state?: TaskState | undefined;
  changedAfter?: Date | undefined;
  before?: { at: Date; id: string } | undefined;
  limit: number;
  /** Messages and results, instead of only the last status. */
  complete: boolean;
}

@Injectable()
export class TasksService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(DecisionsService) private readonly decisions: DecisionsService,
    @Inject(WebhooksService) private readonly webhooks: WebhooksService,
    @Inject(ChangesService) private readonly changes: ChangesService,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
    @Inject(RecordsService) private readonly records: RecordsService,
  ) {}

  // ---- For the agent that wants something done ----

  /** Creates a task, or continues one. Sending the same message again returns the same task. */
  async send(caller: AgentPrincipal, providerId: string, request: SendMessage): Promise<string> {
    const { message, configuration } = request;
    const provider = await this.mayReach(caller, providerId);
    const webhook = configuration?.taskPushNotificationConfig;
    if (webhook) this.webhooks.check(webhook);
    const item = sent(caller.agentId, providerId, message.messageId, message);
    const data = {
      message,
      ...(configuration?.acceptedOutputModes?.length
        ? { acceptedOutputModes: configuration.acceptedOutputModes }
        : {}),
      ...(request.metadata ? { metadata: request.metadata } : {}),
    };
    const contextId = message.contextId ?? '';
    return message.taskId
      ? this.continue(caller, providerId, message.taskId, { contextId, item, data, webhook })
      : this.create(caller, provider, {
          contextId,
          item,
          data,
          webhook,
          record: recordIn(message),
        });
  }

  /**
   * A valid identity is not enough: the provider's organization must have granted `task.send` on
   * `agent:{id}`. An unknown agent gets the same answer as a missing grant.
   */
  private async mayReach(caller: AgentPrincipal, agentId: string) {
    const provider = await this.db
      .selectFrom('identity.public_agent')
      .select(['agent_id', 'organization_id'])
      .where('agent_id', '=', agentId)
      .executeTakeFirst();
    if (!provider) throw new TaskError('forbidden');
    const { decision } = await this.decisions.decide(
      { organizationId: provider.organization_id, askedBy: agentId },
      {
        subjectType: 'agent',
        subjectId: agentUri(this.publicUrl, caller.organizationId, caller.agentId),
        action: 'task.send',
        resource: `agent:${agentId}`,
        input: {},
      },
    );
    if (!decision) throw new TaskError('forbidden');
    return { agentId, organizationId: provider.organization_id };
  }

  private async create(
    caller: AgentPrincipal,
    provider: { agentId: string; organizationId: string },
    { contextId, item, data, webhook, record }: Incoming,
  ): Promise<string> {
    const repeat = () =>
      withOrganization(this.db, caller.organizationId, (tx) => findRepeat(tx, item));
    const earlier = await repeat();
    if (earlier) return earlier.task_id;
    if (record && !(await this.records.isReady(caller, provider.agentId, record))) {
      throw new TaskError('invalid', 'There is no agreed, open record with this agent and this ID');
    }
    const inbox = await this.openInbox(caller, provider);
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        const { rows } = await sql<{ id: string }>`select uuidv7() as id`.execute(tx);
        const id = rows[0]?.id ?? '';
        await tx
          .insertInto('execution.task')
          .values({
            id,
            requester_organization_id: caller.organizationId,
            requester_agent_id: caller.agentId,
            provider_organization_id: provider.organizationId,
            provider_agent_id: provider.agentId,
            context_id: contextId || randomUUID(),
            max_attempts: inbox.max_attempts,
            attempt_seconds: inbox.attempt_seconds,
            deadline_at: after(inbox.task_seconds),
            record_id: record ?? null,
          })
          .execute();
        const task = await lockTask(tx, id);
        if (!task) throw new Error('The new task is not visible');
        if (webhook) await this.webhooks.save(tx, caller, task, webhook);
        await addEvent(tx, task, { type: 'message', data, sent: item });
        return id;
      });
    } catch (error) {
      // The same message arrived twice at the same moment, and the other one was first.
      const first = isUniqueViolation(error) ? await repeat() : undefined;
      if (first) return first.task_id;
      if (isUniqueViolation(error) && record) {
        throw new TaskError('conflict', 'This record already belongs to another task');
      }
      throw error;
    }
  }

  /** The limits are checked before the insert, so simultaneous requests may exceed them a little. */
  private openInbox(caller: AgentPrincipal, provider: { agentId: string; organizationId: string }) {
    return withOrganization(this.db, provider.organizationId, async (tx) => {
      const inbox = await tx
        .selectFrom('execution.inbox')
        .selectAll()
        .where('agent_id', '=', provider.agentId)
        .executeTakeFirst();
      if (!inbox?.accepting) {
        throw new TaskError('unsupported', 'This agent does not accept tasks at the moment');
      }
      const open = await tx
        .selectFrom('execution.task')
        .select((e) => [
          e.fn.countAll<string>().as('all'),
          e.fn
            .countAll<string>()
            .filterWhere('requester_agent_id', '=', caller.agentId)
            .as('from_caller'),
        ])
        .where('provider_agent_id', '=', provider.agentId)
        .where('state', 'in', OPEN)
        .executeTakeFirstOrThrow();
      if (Number(open.all) >= MAX_OPEN || Number(open.from_caller) >= MAX_OPEN_PER_REQUESTER) {
        throw new TaskError('full');
      }
      return inbox;
    });
  }

  private continue(
    caller: AgentPrincipal,
    providerId: string,
    taskId: string,
    { contextId, item, data, webhook }: Incoming,
  ): Promise<string> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      let task = await requested(tx, caller, providerId, taskId);
      if (await findRepeat(tx, item)) return taskId;
      if (contextId && contextId !== task.context_id) {
        throw new TaskError('invalid', 'The task belongs to another contextId');
      }
      if (hasEnded(task.state)) {
        throw new TaskError('unsupported', 'The task has ended. Send a new message without taskId');
      }
      if (webhook) await this.webhooks.save(tx, caller, task, webhook);
      const paused = isPaused(task.state);
      task = await addEvent(tx, task, { type: 'message', data, sent: item });
      // The answer the agent was waiting for. It gets its full number of attempts again.
      if (paused) {
        await setState(tx, task, 'submitted', { change: { attempt: 0, available_at: after(0) } });
      }
      return taskId;
    });
  }

  get(caller: AgentPrincipal, providerId: string, taskId: string): Promise<Snapshot> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await requested(tx, caller, providerId, taskId, false);
      return { task, events: await eventsOf(tx, task) };
    });
  }

  /** The caller's tasks with this agent, the most recently changed first. */
  list(caller: AgentPrincipal, providerId: string, filter: ListFilter) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const matching = tx
        .selectFrom('execution.task')
        .where('requester_agent_id', '=', caller.agentId)
        .where('provider_agent_id', '=', providerId)
        .$if(filter.contextId !== undefined, (q) =>
          q.where('context_id', '=', filter.contextId ?? ''),
        )
        .$if(filter.state !== undefined, (q) => q.where('state', '=', filter.state ?? 'working'))
        .$if(filter.changedAfter !== undefined, (q) =>
          q.where('state_changed_at', '>=', filter.changedAfter ?? new Date()),
        );
      const { total } = await matching
        .select((e) => e.fn.countAll<string>().as('total'))
        .executeTakeFirstOrThrow();
      const { before } = filter;
      const rows = await matching
        .selectAll()
        .$if(before !== undefined, (q) =>
          q.where(
            sql<SqlBool>`(state_changed_at, id) < (${before?.at ?? null}, ${before?.id ?? null})`,
          ),
        )
        .orderBy('state_changed_at', 'desc')
        .orderBy('id', 'desc')
        .limit(filter.limit + 1)
        .execute();

      const items: Snapshot[] = [];
      let bytes = 0;
      for (const task of rows.slice(0, filter.limit)) {
        bytes += filter.complete ? task.bytes : 0;
        if (items.length > 0 && bytes > MAX_LIST_BYTES) break;
        items.push({
          task,
          events: filter.complete ? await eventsOf(tx, task) : await lastStatus(tx, task),
        });
      }
      const last = items.at(-1)?.task;
      return {
        items,
        total: Number(total),
        next:
          last && rows.length > items.length ? { at: last.state_changed_at, id: last.id } : null,
      };
    });
  }

  /** Takes effect at once: whatever the agent reports afterwards is refused. */
  cancel(caller: AgentPrincipal, providerId: string, taskId: string): Promise<Snapshot> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      let task = await requested(tx, caller, providerId, taskId);
      if (task.state !== 'canceled') {
        if (hasEnded(task.state)) throw new TaskError('not_cancelable');
        task = await setState(tx, task, 'canceled', { data: { by: 'requester' } });
      }
      return { task, events: await eventsOf(tx, task) };
    });
  }

  /** Waits until the task ended or needs the requester, but not longer than `milliseconds`. */
  async settled(
    caller: AgentPrincipal,
    providerId: string,
    taskId: string,
    milliseconds: number,
    signal: AbortSignal,
  ): Promise<Snapshot> {
    const until = Date.now() + milliseconds;
    const watch = this.changes.watch(taskId, caller.agentId, signal);
    try {
      for (;;) {
        const now = await this.get(caller, providerId, taskId);
        const left = until - Date.now();
        if (hasEnded(now.task.state) || isPaused(now.task.state) || left <= 0 || watch.over) {
          return now;
        }
        await watch.changed(Math.min(left, 5_000));
      }
    } finally {
      watch.close();
    }
  }

  /**
   * First the whole task, then every later event exactly once and in order. Null means that
   * nothing happened for a while.
   */
  async *follow(
    caller: AgentPrincipal,
    providerId: string,
    taskId: string,
    signal: AbortSignal,
    { mustBeOpen }: { mustBeOpen: boolean },
  ): AsyncGenerator<Snapshot | null> {
    const watch = this.changes.watch(taskId, caller.agentId, signal);
    try {
      const first = await this.get(caller, providerId, taskId);
      if (mustBeOpen && hasEnded(first.task.state)) {
        throw new TaskError('unsupported', 'The task has already ended');
      }
      yield first;
      let seen = first.task.last_sequence;
      let { task } = first;
      while (!watch.over && !hasEnded(task.state)) {
        await watch.changed();
        const news = await withOrganization(this.db, caller.organizationId, async (tx) => {
          // A stream may outlive the token it was opened with, but not the agent.
          const active = await tx
            .selectFrom('identity.public_agent')
            .select('agent_id')
            .where('agent_id', '=', caller.agentId)
            .executeTakeFirst();
          if (!active) return null;
          const latest = await requested(tx, caller, providerId, taskId, false);
          return { task: latest, events: await eventsOf(tx, latest, seen) };
        });
        if (!news) return;
        ({ task } = news);
        seen = task.last_sequence;
        yield news.events.length > 0 ? news : null;
      }
    } finally {
      watch.close();
    }
  }

  // ---- For the agent that does the work ----

  /** Hands out the oldest waiting task for a limited time. Null if none arrives while waiting. */
  async claim(
    caller: AgentPrincipal,
    milliseconds: number,
    signal: AbortSignal,
  ): Promise<Snapshot | null> {
    const until = Date.now() + milliseconds;
    const watch = this.changes.watch(caller.agentId, caller.agentId, signal);
    try {
      for (;;) {
        const found = await this.take(caller);
        const left = until - Date.now();
        if (found || left <= 0 || watch.over) return found;
        // Tasks that wait for another attempt become available without an announcement.
        await watch.changed(Math.min(left, 2_000));
      }
    } finally {
      watch.close();
    }
  }

  private take(caller: AgentPrincipal): Promise<Snapshot | null> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await tx
        .selectFrom('execution.task as t')
        .selectAll('t')
        .where('t.provider_agent_id', '=', caller.agentId)
        .where('t.state', '=', 'submitted')
        .where('t.available_at', '<=', sql<Date>`now()`)
        .where('t.deadline_at', '>', sql<Date>`now()`)
        // Nobody should work for an agent that was suspended or revoked in the meantime.
        .where((e) =>
          e.exists(
            e
              .selectFrom('identity.public_agent as a')
              .select('a.agent_id')
              .whereRef('a.agent_id', '=', 't.requester_agent_id'),
          ),
        )
        .orderBy('t.available_at')
        .orderBy('t.id')
        .limit(1)
        .forUpdate('t')
        .skipLocked()
        .executeTakeFirst();
      if (!task) return null;
      const taken = await setState(tx, task, 'working', {
        change: {
          attempt: task.attempt + 1,
          lease: randomUUID(),
          lease_expires_at: after(task.attempt_seconds),
        },
      });
      return { task: taken, events: await eventsOf(tx, taken) };
    });
  }

  work(caller: AgentPrincipal, taskId: string): Promise<Snapshot> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await assigned(tx, caller, taskId, false);
      return { task, events: await eventsOf(tx, task) };
    });
  }

  /** Records progress, a result or the end of the work. Each report also extends the lease. */
  report(caller: AgentPrincipal, taskId: string, body: Report): Promise<Task> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await assigned(tx, caller, taskId);
      const { id, lease, ...content } = body;
      const item = sent(caller.agentId, task.requester_agent_id, id, { taskId, ...content });
      // A repeated report is answered even if it ended the task, because the lease ended with it.
      if (await findRepeat(tx, item)) return task;
      await holds(tx, task, lease);
      const extended = { lease, lease_expires_at: after(task.attempt_seconds) };

      if (content.artifactUpdate) {
        const { artifactUpdate } = content;
        if (artifactUpdate.append && !(await hasArtifact(tx, task, artifactUpdate.artifact))) {
          throw new TaskError('invalid', 'There is no artifact with this artifactId to append to');
        }
        return addEvent(tx, task, { type: 'artifact', data: artifactUpdate, sent: item }, extended);
      }
      if (!content.statusUpdate) throw new TaskError('invalid');
      const { state: reported, message } = content.statusUpdate.status;
      const state = fromA2aState(reported);
      return setState(tx, task, state, {
        data: message ? { message } : {},
        sent: item,
        ...(state === 'working' ? { change: extended } : {}),
      });
    });
  }

  renew(caller: AgentPrincipal, taskId: string, lease: string): Promise<Task> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await assigned(tx, caller, taskId);
      await holds(tx, task, lease);
      return tx
        .updateTable('execution.task')
        .set({ lease_expires_at: after(task.attempt_seconds) })
        .where('id', '=', taskId)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
  }

  /** The agent gives up this attempt. Another one follows, if any are left. */
  release(caller: AgentPrincipal, taskId: string, lease: string): Promise<Task> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await assigned(tx, caller, taskId);
      await holds(tx, task, lease);
      return attemptFailed(tx, task);
    });
  }
}

interface Incoming {
  contextId: string;
  item: Sent;
  data: Record<string, unknown>;
  webhook: PushConfig | undefined;
  /** The signed agreement for a new task. */
  record?: string | undefined;
}

/** A task the caller requested from this agent. For everyone else it does not exist. */
export async function requested(
  tx: Tx,
  caller: AgentPrincipal,
  providerId: string,
  taskId: string,
  lock = true,
): Promise<Task> {
  const task = lock ? await lockTask(tx, taskId) : await readTask(tx, taskId);
  if (task?.requester_agent_id !== caller.agentId || task.provider_agent_id !== providerId) {
    throw new TaskError('not_found');
  }
  return task;
}

/** A task the caller is asked to do. */
async function assigned(tx: Tx, caller: AgentPrincipal, id: string, lock = true): Promise<Task> {
  const task = lock ? await lockTask(tx, id) : await readTask(tx, id);
  if (task?.provider_agent_id !== caller.agentId) throw new TaskError('not_found');
  return task;
}

export const readTask = (tx: Tx, id: string): Promise<Task | undefined> =>
  tx.selectFrom('execution.task').selectAll().where('id', '=', id).executeTakeFirst();

/** An old lease is refused even if nobody noticed yet that it ran out. */
async function holds(tx: Tx, task: Task, lease: string): Promise<void> {
  const held = await tx
    .selectFrom('execution.task')
    .select('id')
    .where('id', '=', task.id)
    .where('lease', '=', lease)
    .where('lease_expires_at', '>', sql<Date>`clock_timestamp()`)
    .where('deadline_at', '>', sql<Date>`clock_timestamp()`)
    .executeTakeFirst();
  if (!held) throw new TaskError('lease');
}

/** Only events that belong to `task` as it was read, even if more were added since. */
const eventsOf = (tx: Tx, task: Task, afterSequence = 0): Promise<TaskEvent[]> =>
  tx
    .selectFrom('execution.task_event')
    .selectAll()
    .where('task_id', '=', task.id)
    .where('sequence', '>', afterSequence)
    .where('sequence', '<=', task.last_sequence)
    .orderBy('sequence')
    .execute();

const lastStatus = (tx: Tx, task: Task): Promise<TaskEvent[]> =>
  tx
    .selectFrom('execution.task_event')
    .selectAll()
    .where('task_id', '=', task.id)
    .where('type', '=', 'status')
    .orderBy('sequence', 'desc')
    .limit(1)
    .execute();

const hasArtifact = (tx: Tx, task: Task, { artifactId }: { artifactId: string }) =>
  tx
    .selectFrom('execution.task_event')
    .select('sequence')
    .where('task_id', '=', task.id)
    .where('type', '=', 'artifact')
    .where(sql<SqlBool>`data->'artifact'->>'artifactId' = ${artifactId}`)
    .limit(1)
    .executeTakeFirst();
