import type { Queue } from 'bullmq';
import type { Db, Tx } from '../platform/database.js';

export const EVENT_QUEUE = 'domain-events';

export interface DomainEvent {
  id: string;
  organizationId: string;
  type: string;
  payload: Record<string, unknown>;
}

/** Saves an event in the caller's transaction, so it exists only if the change does. */
export async function recordEvent(tx: Tx, event: Omit<DomainEvent, 'id'>): Promise<string> {
  const { id } = await tx
    .insertInto('core.outbox_event')
    .values({
      organization_id: event.organizationId,
      type: event.type,
      payload: JSON.stringify(event.payload),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

/**
 * Moves saved events to the queue. If the process stops after queueing but before the commit, the
 * event is queued again, which is safe because handlers run once per event.
 */
export async function publishPending(db: Db, queue: Queue, limit = 100): Promise<number> {
  return db.transaction().execute(async (tx) => {
    const rows = await tx
      .selectFrom('core.outbox_event')
      .select(['id', 'organization_id', 'type', 'payload'])
      .where('published_at', 'is', null)
      .orderBy('created_at')
      .orderBy('id')
      .limit(limit)
      .forUpdate()
      // Lets several workers share the work without waiting for each other.
      .skipLocked()
      .execute();
    if (rows.length === 0) return 0;
    await queue.addBulk(
      rows.map((r) => ({
        name: r.type,
        data: {
          id: r.id,
          organizationId: r.organization_id,
          type: r.type,
          payload: r.payload,
        } satisfies DomainEvent,
        opts: {
          jobId: r.id,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1_000, jitter: 0.5 },
          removeOnComplete: { age: 3_600, count: 1_000 },
          // Failed jobs stay so an operator can inspect them.
          removeOnFail: false,
        },
      })),
    );
    await tx
      .updateTable('core.outbox_event')
      .set({ published_at: new Date() })
      .where(
        'id',
        'in',
        rows.map((r) => r.id),
      )
      .execute();
    return rows.length;
  });
}
