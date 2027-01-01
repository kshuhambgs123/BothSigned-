import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { Database, Db } from '../platform/database.js';
import { DATABASE, LOGGER } from '../platform/tokens.js';
import { A2A_MEDIA_TYPE, toUpdate } from './a2a.js';
import { after, attemptFailed, lockTask, OPEN, setState } from './task-log.js';
import { readTask } from './tasks.service.js';
import { ALLOW_PRIVATE_WEBHOOKS } from './tokens.js';
import { WebhookKeys } from './webhook-keys.js';
import { postWebhook, WebhookFailed } from './webhook-request.js';

const POLL_MS = 500;
const BATCH = 100;
const MAX_DELIVERIES = 20;
/** So that one organization with slow receivers cannot hold up everyone else. */
const MAX_PER_ORGANIZATION = 5;
const MAX_ATTEMPTS = 8;
/** Longer than a request can take. After a crash, the delivery is repeated after this time. */
const DELIVERY_SECONDS = 60;

/** After this many events, others get a turn. */
const MAX_IN_A_ROW = 50;

type Webhook = Selectable<Database['execution.webhook']>;

/** 10 s, 30 s, 90 s and so on, about 3 hours in total, varied by a quarter. */
export const webhookDelay = (attempt: number, random = Math.random()): number =>
  10 * 3 ** (attempt - 1) * (0.75 + random / 2);

/** Everything about tasks that happens because time passes. Several workers can run at once. */
@Injectable()
export class ExecutionWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private running: Promise<void> = Promise.resolve();
  private stopping = false;
  private readonly deliveries = new Map<Promise<void>, string>();

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WebhookKeys) private readonly keys: WebhookKeys,
    @Inject(ALLOW_PRIVATE_WEBHOOKS) private readonly allowPrivate: boolean,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.running;
    await this.deliveriesDone();
  }

  async deliveriesDone(): Promise<void> {
    await Promise.all(this.deliveries.keys());
  }

  private schedule(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().then((more) => {
        this.schedule(more ? 0 : POLL_MS);
      });
    }, delay);
  }

  private async tick(): Promise<boolean> {
    try {
      const overdue = await this.endOverdue();
      await this.startDeliveries();
      return overdue === BATCH;
    } catch (err) {
      this.logger.error({ err }, 'Checking tasks failed and will be retried');
      return false;
    }
  }

  /** Ends tasks past their deadline and attempts that ran out. Returns how many were found. */
  async endOverdue(): Promise<number> {
    const late = await this.db
      .selectFrom('execution.task')
      .select('id')
      .where((e) =>
        e.or([
          e.and([e('deadline_at', '<=', sql<Date>`now()`), e('state', 'in', OPEN)]),
          e('lease_expires_at', '<=', sql<Date>`now()`),
        ]),
      )
      .limit(BATCH)
      .execute();
    for (const { id } of late) {
      try {
        await this.endOne(id);
      } catch (err) {
        // One task that cannot be changed must not keep the others waiting.
        this.logger.error({ err, taskId: id }, 'Ending an overdue task failed');
      }
    }
    return late.length;
  }

  private async endOne(id: string): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const task = await lockTask(tx, id);
      if (!task || !(OPEN as readonly string[]).includes(task.state)) return;
      // Looked up again under the lock: the agent may have reported in the meantime.
      const { rows } = await sql<{ now: Date }>`select clock_timestamp() as now`.execute(tx);
      const now = rows[0]?.now ?? new Date(0);
      if (task.deadline_at <= now) {
        await setState(tx, task, 'failed', {
          data: { failure: 'deadline' },
          change: { failure: 'deadline' },
        });
      } else if (task.lease_expires_at && task.lease_expires_at <= now) {
        await attemptFailed(tx, task);
      }
    });
  }

  /** Starts as many deliveries as allowed, without waiting for them. */
  async startDeliveries(): Promise<void> {
    while (this.deliveries.size < MAX_DELIVERIES && !this.stopping) {
      const webhook = await this.nextWebhook();
      if (!webhook) return;
      const delivery = this.deliver(webhook)
        .catch((err: unknown) => {
          this.logger.error({ err, webhookId: webhook.id }, 'Delivering a webhook failed');
        })
        .finally(() => this.deliveries.delete(delivery));
      this.deliveries.set(delivery, webhook.organization_id);
    }
  }

  /** Reserves a webhook by moving its next attempt into the future. */
  private nextWebhook(): Promise<Webhook | undefined> {
    const counts = new Map<string, number>();
    for (const id of this.deliveries.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
    const busy = [...counts].filter(([, n]) => n >= MAX_PER_ORGANIZATION).map(([id]) => id);
    return this.db
      .updateTable('execution.webhook')
      .set((e) => ({ next_attempt_at: after(DELIVERY_SECONDS), attempts: e('attempts', '+', 1) }))
      .where('id', '=', (e) =>
        e
          .selectFrom('execution.webhook')
          .select('id')
          .where('stopped_at', 'is', null)
          .where('next_attempt_at', '<=', sql<Date>`now()`)
          .$if(busy.length > 0, (q) => q.where('organization_id', 'not in', busy))
          .orderBy('next_attempt_at')
          .limit(1)
          .forUpdate()
          .skipLocked(),
      )
      .returningAll()
      .executeTakeFirst();
  }

  private async deliver(webhook: Webhook): Promise<void> {
    let current: Webhook | undefined = webhook;
    for (let n = 1; current; n++) {
      current = await this.deliverNext(current, n < MAX_IN_A_ROW && !this.stopping);
    }
  }

  /** Delivers one event. Returns the webhook, still reserved, if `goOn` and there are more. */
  private async deliverNext(webhook: Webhook, goOn: boolean): Promise<Webhook | undefined> {
    const event = await this.db
      .selectFrom('execution.task_event')
      .selectAll()
      .where('task_id', '=', webhook.task_id)
      .where('sequence', '>', webhook.sent_sequence)
      .orderBy('sequence')
      .limit(1)
      .executeTakeFirst();
    // The requester knows its own messages.
    if (!event || event.type === 'message') {
      return this.finish(webhook, { sent: event?.sequence ?? webhook.sent_sequence }, goOn);
    }
    try {
      const task = await this.db.transaction().execute((tx) => readTask(tx, webhook.task_id));
      const update = task && toUpdate(task, event);
      if (!update) throw new Error('The event cannot be presented');
      const body = JSON.stringify(update);
      const { token, authentication } = this.readSecrets(webhook);
      await postWebhook(
        webhook.url,
        {
          'content-type': A2A_MEDIA_TYPE,
          'user-agent': 'BothSigned-Webhook',
          // The same for every attempt, so that the receiver can recognize repeats.
          ...this.keys.headers(`${webhook.id}.${event.sequence}`, body),
          ...(token ? { 'x-a2a-notification-token': token } : {}),
          ...(authentication
            ? {
                authorization:
                  `${authentication.scheme} ${authentication.credentials ?? ''}`.trim(),
              }
            : {}),
        },
        body,
        { allowPrivate: this.allowPrivate },
      );
    } catch (error) {
      if (!(error instanceof WebhookFailed)) throw error;
      this.logger.warn({ err: error, webhookId: webhook.id }, 'Webhook not delivered');
      return this.finish(webhook, { failed: error.message }, false);
    }
    return this.finish(webhook, { sent: event.sequence }, goOn);
  }

  private readSecrets(webhook: Webhook) {
    try {
      return this.keys.read(webhook.secrets, webhook.task_id);
    } catch {
      throw new WebhookFailed('The stored credentials cannot be read. Register the webhook again');
    }
  }

  /** `sent` is the last event that is done. */
  private async finish(
    webhook: Webhook,
    result: { sent: number } | { failed: string },
    goOn: boolean,
  ): Promise<Webhook | undefined> {
    return this.db.transaction().execute(async (tx) => {
      const current = await tx
        .selectFrom('execution.webhook')
        .select(['attempts', 'next_attempt_at'])
        .where('id', '=', webhook.id)
        .forUpdate()
        .executeTakeFirst();
      // Someone replaced the webhook, or another worker took over after a long delay.
      const ours =
        current?.attempts === webhook.attempts &&
        current.next_attempt_at?.getTime() === webhook.next_attempt_at?.getTime();
      if (!ours) return undefined;
      if ('failed' in result) {
        const last = webhook.attempts >= MAX_ATTEMPTS;
        await tx
          .updateTable('execution.webhook')
          .set({
            last_error: result.failed,
            next_attempt_at: last ? null : after(webhookDelay(webhook.attempts)),
            stopped_at: last ? sql<Date>`now()` : null,
          })
          .where('id', '=', webhook.id)
          .execute();
        return undefined;
      }
      // Read after locking the webhook. A later event either is visible here or wakes it again.
      const task = await readTask(tx, webhook.task_id);
      const more = (task?.last_sequence ?? 0) > result.sent;
      const updated = await tx
        .updateTable('execution.webhook')
        .set({
          sent_sequence: result.sent,
          attempts: more && goOn ? 1 : 0,
          last_error: null,
          next_attempt_at: more ? after(goOn ? DELIVERY_SECONDS : 0) : null,
        })
        .where('id', '=', webhook.id)
        .returningAll()
        .executeTakeFirst();
      return more && goOn ? updated : undefined;
    });
  }
}
