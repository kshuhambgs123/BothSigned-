import {
  Inject,
  Injectable,
  Module,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Db } from '../platform/database.js';
import { DATABASE, LOGGER, VALKEY } from '../platform/platform.module.js';
import { processEvent, type EventHandler } from './handlers.js';
import { EVENT_QUEUE, publishPending, type DomainEvent } from './outbox.js';

export const EVENT_HANDLERS = Symbol('event-handlers');
const POLL_MS = 500;

@Injectable()
export class EventWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private queue?: Queue;
  private worker?: Worker<DomainEvent>;
  private timer?: NodeJS.Timeout;
  private polling: Promise<void> = Promise.resolve();
  private stopping = false;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(EVENT_HANDLERS) private readonly handlers: readonly EventHandler[],
  ) {}

  onApplicationBootstrap(): void {
    const onError = (err: Error) => {
      this.logger.error({ err }, 'Event queue error');
    };
    this.queue = new Queue(EVENT_QUEUE, { connection: this.valkey });
    this.queue.on('error', onError);
    this.worker = new Worker<DomainEvent>(
      EVENT_QUEUE,
      (job) => processEvent(this.db, this.handlers, job.data),
      { connection: this.valkey, concurrency: 10 },
    );
    this.worker.on('error', onError);
    this.worker.on('failed', (job, err) => {
      this.logger.error(
        { err, eventId: job?.id, eventType: job?.name, attempt: job?.attemptsMade },
        'Event handler failed',
      );
    });
    this.schedule(0);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.polling;
    await this.worker?.close();
    await this.queue?.close();
  }

  private schedule(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.polling = this.poll();
    }, delay);
  }

  private async poll(): Promise<void> {
    let published = 0;
    try {
      if (this.queue) published = await publishPending(this.db, this.queue);
    } catch (err) {
      this.logger.error({ err }, 'Publishing events failed and will be retried');
    }
    // A full batch probably means more is waiting.
    this.schedule(published === 100 ? 0 : POLL_MS);
  }
}

/** No feature handles events yet. Phase 2 onward adds handlers to this list. */
@Module({ providers: [EventWorker, { provide: EVENT_HANDLERS, useValue: [] }] })
export class EventsModule {}
