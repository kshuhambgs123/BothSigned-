import { withOrganization, type Db, type Tx } from '../platform/database.js';
import type { DomainEvent } from './outbox.js';

export interface EventHandler {
  /** Permanent. Renaming it would make old events run again. */
  readonly name: string;
  readonly type: string;
  /** Must do its database work through `tx`, so that it commits together with the marker. */
  handle(event: DomainEvent, tx: Tx): Promise<void>;
}

/** Runs each matching handler once per event, even if the event is delivered again. */
export async function processEvent(
  db: Db,
  handlers: readonly EventHandler[],
  event: DomainEvent,
): Promise<void> {
  for (const handler of handlers) {
    if (handler.type !== event.type) continue;
    await withOrganization(db, event.organizationId, async (tx) => {
      const claimed = await tx
        .insertInto('core.processed_event')
        .values({ event_id: event.id, handler: handler.name })
        .onConflict((c) => c.doNothing())
        .returning('event_id')
        .executeTakeFirst();
      if (claimed) await handler.handle(event, tx);
    });
  }
}
