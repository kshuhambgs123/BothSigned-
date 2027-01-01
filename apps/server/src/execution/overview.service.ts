import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { agentUri } from '../identity/agent-uri.js';
import { AgentsService } from '../identity/agents.service.js';
import { audit } from '../identity/audit.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { DeveloperPrincipal } from '../platform/access.js';
import { withOrganization, type Db, type TaskState } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { hasEnded, lockTask, setState, TaskError, type Task } from './task-log.js';
import { readTask } from './tasks.service.js';

export interface InboxSettings {
  accepting: boolean;
  maxAttempts: number;
  attemptSeconds: number;
  taskSeconds: number;
}
const INBOX = ['accepting', 'max_attempts', 'attempt_seconds', 'task_seconds'] as const;

/** What developers see and control: the inboxes of their agents, and all tasks they are part of. */
@Injectable()
export class OverviewService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  async getInbox(caller: DeveloperPrincipal, agentId: string) {
    await this.agents.get(caller, agentId);
    const row = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('execution.inbox')
        .select(INBOX)
        .where('agent_id', '=', agentId)
        .executeTakeFirst(),
    );
    if (!row) throw new NotFoundException('This agent has no inbox');
    return { ...row, url: this.inboxUrl(agentId) };
  }

  /** Changes apply to tasks that arrive afterwards. */
  async setInbox(caller: DeveloperPrincipal, agentId: string, settings: InboxSettings) {
    await this.agents.get(caller, agentId);
    const values = {
      accepting: settings.accepting,
      max_attempts: settings.maxAttempts,
      attempt_seconds: settings.attemptSeconds,
      task_seconds: settings.taskSeconds,
      updated_at: new Date(),
    };
    const row = await withOrganization(this.db, caller.organizationId, async (tx) => {
      const saved = await tx
        .insertInto('execution.inbox')
        .values({ agent_id: agentId, organization_id: caller.organizationId, ...values })
        .onConflict((c) => c.column('agent_id').doUpdateSet(values))
        .returning(INBOX)
        .executeTakeFirstOrThrow();
      await audit(tx, caller, 'inbox.changed', agentId, { ...saved });
      return saved;
    });
    return { ...row, url: this.inboxUrl(agentId) };
  }

  private readonly inboxUrl = (agentId: string) => `${this.publicUrl}/a2a/${agentId}`;

  async list(
    caller: DeveloperPrincipal,
    page: {
      limit: number;
      before?: string | undefined;
      agentId?: string | undefined;
      state?: TaskState | undefined;
      failure?: 'attempts' | 'deadline' | undefined;
    },
  ) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('execution.task')
        .selectAll()
        .$if(page.before !== undefined, (q) => q.where('id', '<', page.before ?? ''))
        .$if(page.agentId !== undefined, (q) =>
          q.where((e) =>
            e.or([
              e('requester_agent_id', '=', page.agentId ?? ''),
              e('provider_agent_id', '=', page.agentId ?? ''),
            ]),
          ),
        )
        .$if(page.state !== undefined, (q) => q.where('state', '=', page.state ?? 'failed'))
        .$if(page.failure !== undefined, (q) => q.where('failure', '=', page.failure ?? 'deadline'))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
    return rows.map((row) => this.view(row));
  }

  async get(caller: DeveloperPrincipal, id: string) {
    const row = await withOrganization(this.db, caller.organizationId, (tx) => readTask(tx, id));
    if (!row) throw new TaskError('not_found');
    return this.view(row);
  }

  events(caller: DeveloperPrincipal, id: string, page: { limit: number; after: number }) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      if (!(await readTask(tx, id))) throw new TaskError('not_found');
      return tx
        .selectFrom('execution.task_event')
        .select(['sequence', 'type', 'data', 'attempt', 'sender_agent_id', 'created_at'])
        .where('task_id', '=', id)
        .where('sequence', '>', page.after)
        .orderBy('sequence')
        .limit(page.limit)
        .execute();
    });
  }

  cancel(caller: DeveloperPrincipal, id: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const task = await lockTask(tx, id);
      if (!task) throw new TaskError('not_found');
      if (task.requester_organization_id !== caller.organizationId) {
        throw new ForbiddenException('Only the organization that requested a task can cancel it');
      }
      if (task.state === 'canceled') return this.view(task);
      if (hasEnded(task.state)) throw new TaskError('not_cancelable');
      await audit(tx, caller, 'task.canceled', id);
      return this.view(await setState(tx, task, 'canceled', { data: { by: 'developer' } }));
    });
  }

  private view(task: Task) {
    return {
      id: task.id,
      requester: agentUri(this.publicUrl, task.requester_organization_id, task.requester_agent_id),
      provider: agentUri(this.publicUrl, task.provider_organization_id, task.provider_agent_id),
      context_id: task.context_id,
      record_id: task.record_id,
      state: task.state,
      failure: task.failure,
      attempt: task.attempt,
      max_attempts: task.max_attempts,
      deadline_at: task.deadline_at,
      last_sequence: task.last_sequence,
      created_at: task.created_at,
      state_changed_at: task.state_changed_at,
    };
  }
}
