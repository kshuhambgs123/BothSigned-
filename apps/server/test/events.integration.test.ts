import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { EventWorker } from '../src/events/events.module.js';
import { processEvent, type EventHandler } from '../src/events/handlers.js';
import {
  EVENT_QUEUE,
  publishPending,
  recordEvent,
  type DomainEvent,
} from '../src/events/outbox.js';
import { createDatabase, withOrganization, type Db } from '../src/platform/database.js';
import { createLogger } from '../src/platform/logger.js';

let app: Db;
let worker: Db;
let valkey: Redis;
let queue: Queue;
const organizationId = randomUUID();
const save = (type: string) =>
  withOrganization(app, organizationId, (tx) =>
    recordEvent(tx, { organizationId, type, payload: { n: 1 } }),
  );
const eventOf = (type: string): DomainEvent => ({
  id: randomUUID(),
  organizationId,
  type,
  payload: {},
});

beforeAll(() => {
  app = createDatabase(inject('app'), () => undefined);
  worker = createDatabase(inject('worker'), () => undefined);
  // A separate Valkey database, so other test files cannot take these jobs.
  valkey = new Redis(`${inject('valkey')}/5`, { maxRetriesPerRequest: null });
  queue = new Queue(EVENT_QUEUE, { connection: valkey });
});
afterAll(async () => {
  await queue.close();
  valkey.disconnect();
  await Promise.all([app.destroy(), worker.destroy()]);
});

it('does not save an event when the change it belongs to is rolled back', async () => {
  const type = `rolled.back.${randomUUID()}`;
  await expect(
    withOrganization(app, organizationId, async (tx) => {
      await recordEvent(tx, { organizationId, type, payload: {} });
      throw new Error('change failed');
    }),
  ).rejects.toThrow('change failed');
  const rows = await worker
    .selectFrom('core.outbox_event')
    .select('id')
    .where('type', '=', type)
    .execute();
  expect(rows).toEqual([]);
});

it('keeps an event for later when the queue is unavailable', async () => {
  const id = await save('queue.down');
  const broken = { addBulk: () => Promise.reject(new Error('queue down')) } as unknown as Queue;
  await expect(publishPending(worker, broken)).rejects.toThrow('queue down');
  const row = await worker
    .selectFrom('core.outbox_event')
    .select('published_at')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  expect(row.published_at).toBeNull();
});

it('runs a handler once when the same event arrives many times at once', async () => {
  const handle = vi.fn(() => Promise.resolve());
  const event = eventOf('dup');
  const handlers: EventHandler[] = [{ name: 'dup-handler', type: 'dup', handle }];
  await Promise.all(Array.from({ length: 8 }, () => processEvent(worker, handlers, event)));
  expect(handle).toHaveBeenCalledTimes(1);
});

it('runs a handler again when it failed before', async () => {
  const handle = vi
    .fn<EventHandler['handle']>()
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValue();
  const handlers: EventHandler[] = [{ name: 'retry-handler', type: 'retry', handle }];
  const event = eventOf('retry');
  await expect(processEvent(worker, handlers, event)).rejects.toThrow('temporary');
  await processEvent(worker, handlers, event);
  await processEvent(worker, handlers, event);
  expect(handle).toHaveBeenCalledTimes(2);
});

it('carries an event from the database through Valkey to its handler, with a retry', async () => {
  const type = `end.to.end.${randomUUID()}`;
  const seen: DomainEvent[] = [];
  let failures = 0;
  const handler: EventHandler = {
    name: 'e2e',
    type,
    handle: (event) => {
      if (failures++ === 0) return Promise.reject(new Error('first try fails'));
      seen.push(event);
      return Promise.resolve();
    },
  };
  const service = new EventWorker(worker, valkey, createLogger('silent', 'test'), [handler]);
  service.onApplicationBootstrap();
  try {
    const id = await save(type);
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 15_000, interval: 50 });
    expect(seen[0]).toEqual({ id, organizationId, type, payload: { n: 1 } });
  } finally {
    await service.beforeApplicationShutdown();
  }
});
