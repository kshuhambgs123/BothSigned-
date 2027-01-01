import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebhookKeys } from '../src/execution/webhook-keys.js';
import { postWebhook } from '../src/execution/webhook-request.js';
import { ExecutionWorker } from '../src/execution/execution.worker.js';
import { result, silent, status, taskWorld } from './task-world.js';

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}
let world: Awaited<ReturnType<typeof taskWorld>>;
let receiver: Server;
let url: string;
let received: Received[] = [];
let answer: (n: number) => number | 'silence' | Promise<number> = () => 200;

beforeAll(async () => {
  world = await taskWorld(15);
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      void Promise.resolve(answer(received.push({ headers: req.headers, body }))).then((status) => {
        if (status === 'silence') return;
        res.writeHead(status, { location: url }).end('ignored');
      });
    });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});
afterAll(async () => {
  receiver.closeAllConnections();
  receiver.close();
  await world.stop();
});
afterEach(() => {
  received = [];
  answer = () => 200;
});

const hook = (change: object = {}) => ({ taskPushNotificationConfig: { url, ...change } });
const statusOf = (r: Received) => {
  const body = JSON.parse(r.body) as {
    statusUpdate?: { status: { state: string } };
    artifactUpdate?: object;
  };
  return body.statusUpdate?.status.state ?? (body.artifactUpdate ? 'artifact' : 'other');
};
/** Runs the worker until every delivery that is due has been made. */
async function deliver(worker = world.worker) {
  for (;;) {
    await worker.startDeliveries();
    await worker.deliveriesDone();
    const { rows } = await world.admin.query(
      `select 1 from execution.webhook
       where stopped_at is null and next_attempt_at <= now() limit 1`,
    );
    if (rows.length === 0) return;
  }
}
const state = async (taskId: string) =>
  (
    await world.admin.query<{
      id: string;
      attempts: number;
      wait: number | null;
      stopped_at: Date | null;
      last_error: string | null;
      sent_sequence: number;
    }>(
      `select id, attempts, extract(epoch from next_attempt_at - now())::float as wait, stopped_at,
              last_error, sent_sequence from execution.webhook where task_id = $1`,
      [taskId],
    )
  ).rows[0]!;
const due = (taskId: string) =>
  world.admin.query('update execution.webhook set next_attempt_at = now() where task_id = $1', [
    taskId,
  ]);

describe('a webhook', () => {
  it('gets every event in order, signed, with the credentials the requester chose', async () => {
    const p = await world.pair();
    await p.start(
      {},
      hook({ token: 'my-token', authentication: { scheme: 'Bearer', credentials: 'abc' } }),
    );
    const work = await p.claimOne();
    for (const text of ['one', 'two']) await p.report(work, result(text));
    await p.report(work, status('COMPLETED', 'Done'));
    await deliver();

    expect(received.map(statusOf)).toEqual([
      'TASK_STATE_WORKING',
      'artifact',
      'artifact',
      'TASK_STATE_COMPLETED',
    ]);
    const ids = received.map((r) => r.headers['webhook-id']);
    expect(new Set(ids).size).toBe(4);
    const { keys } = (await request(world.app.getHttpServer()).get('/v1/webhook-keys').expect(200))
      .body as { keys: JsonWebKey[] };
    const key = createPublicKey({ key: keys[0]!, format: 'jwk' });
    for (const { headers, body } of received) {
      expect(headers).toMatchObject({
        'content-type': 'application/a2a+json',
        authorization: 'Bearer abc',
        'x-a2a-notification-token': 'my-token',
      });
      const signature = String(headers['webhook-signature']).replace(/^v1a,/, '');
      const check = (text: string) =>
        verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64'));
      const signed = `${String(headers['webhook-id'])}.${String(headers['webhook-timestamp'])}`;
      expect(check(`${signed}.${body}`)).toBe(true);
      expect(check(`${signed}.${body} `)).toBe(false);
      expect(Math.abs(Date.now() / 1000 - Number(headers['webhook-timestamp']))).toBeLessThan(20);
    }
    // Nothing is left to do, and nothing is sent twice.
    await world.worker.startDeliveries();
    expect(await state(work.task.id)).toMatchObject({ wait: null, attempts: 0 });
    expect(received).toHaveLength(4);
  });

  it('tries again later with the same ID, and then continues in order', async () => {
    const p = await world.pair();
    const { id } = await p.start({}, hook());
    const work = await p.claimOne();
    await p.report(work, status('COMPLETED'));
    answer = (n) => (n === 1 ? 500 : 200);
    await deliver();
    expect(received.map(statusOf)).toEqual(['TASK_STATE_WORKING']);
    const waiting = await state(id);
    expect(waiting).toMatchObject({
      attempts: 1,
      last_error: 'The server answered with status 500',
    });
    expect(waiting.wait).toBeGreaterThan(5);
    await due(id);
    await deliver();
    expect(received.map(statusOf)).toEqual([
      'TASK_STATE_WORKING',
      'TASK_STATE_WORKING',
      'TASK_STATE_COMPLETED',
    ]);
    expect(received[0]?.headers['webhook-id']).toBe(received[1]?.headers['webhook-id']);
    expect(await state(id)).toMatchObject({ attempts: 0, wait: null, last_error: null });
  });

  it('stops after too many failures, and continues without a gap when resumed', async () => {
    const p = await world.pair();
    const { id } = await p.start({}, hook());
    const work = await p.claimOne();
    answer = () => 503;
    for (let n = 0; n < 8; n++) {
      await due(id);
      await deliver();
    }
    const stopped = await state(id);
    expect(stopped).toMatchObject({ attempts: 8, wait: null });
    expect(stopped.stopped_at).not.toBeNull();
    // More events do not start it again.
    await p.report(work, status('COMPLETED'));
    await deliver();
    expect(received).toHaveLength(8);

    const { body } = await p.buyers.client.get('/v1/webhooks?stopped=true').expect(200);
    expect(body).toMatchObject({ items: [{ id: stopped.id, task_id: id }] });
    // The provider knows nothing about the requester's webhooks.
    expect((await p.sellers.client.get('/v1/webhooks').expect(200)).body).toEqual({ items: [] });
    await p.sellers.client.post(`/v1/webhooks/${stopped.id}/resume`).expect(404);

    answer = () => 200;
    received = [];
    await p.buyers.client.post(`/v1/webhooks/${stopped.id}/resume`).expect(200);
    await p.buyers.client.post(`/v1/webhooks/${stopped.id}/resume`).expect(409);
    await deliver();
    expect(received.map(statusOf)).toEqual(['TASK_STATE_WORKING', 'TASK_STATE_COMPLETED']);
  });

  it('is not delivered twice by two workers, nor lost when an event arrives meanwhile', async () => {
    const p = await world.pair();
    const other = new ExecutionWorker(world.workerDb, world.webhookKeys, true, silent);
    await p.start({}, hook());
    const work = await p.claimOne();
    const sending = (async () => {
      for (let n = 0; n < 30; n++) await p.report(work, result(`${n}`));
      await p.report(work, status('COMPLETED'));
    })();
    await vi.waitFor(
      async () => {
        await Promise.all([world.worker.startDeliveries(), other.startDeliveries()]);
        expect(received.some((r) => statusOf(r) === 'TASK_STATE_COMPLETED')).toBe(true);
      },
      { timeout: 15_000, interval: 5 },
    );
    await sending;
    await deliver();
    const texts = received.flatMap((r) => /"text":"(\d+)"/.exec(r.body)?.[1] ?? []);
    expect(texts).toEqual(Array.from({ length: 30 }, (_, n) => String(n)));
    expect(received).toHaveLength(32);
  });

  it('gets a backlog without waiting between events', async () => {
    const p = await world.pair();
    await p.start({}, hook());
    const work = await p.claimOne();
    for (let n = 0; n < 60; n++) await p.report(work, result(`${n}`));
    // One look for work is enough for the first 50 events, of which one is the message itself.
    await world.worker.startDeliveries();
    await world.worker.deliveriesDone();
    expect(received).toHaveLength(49);
    await deliver();
    expect(received).toHaveLength(61);
  });

  it('with a slow receiver does not hold up other organizations', async () => {
    const [slow, other] = await Promise.all([world.pair(), world.pair()]);
    for (let n = 0; n < 7; n++) {
      await slow.start({}, hook({ token: 'slow' }));
      await slow.claimOne();
    }
    await other.start({}, hook({ token: 'other' }));
    await other.claimOne();
    const later = Promise.withResolvers<number>();
    answer = () => later.promise;
    await world.worker.startDeliveries();
    await vi.waitFor(() => {
      expect(received.map((r) => r.headers['x-a2a-notification-token']).sort()).toEqual([
        'other',
        ...Array.from({ length: 5 }, () => 'slow'),
      ]);
    });
    later.resolve(200);
    await deliver();
    expect(received).toHaveLength(8);
  });

  it('that is replaced during a delivery starts afresh', async () => {
    const p = await world.pair();
    const { id } = await p.start({}, hook({ id: 'w', token: 'old' }));
    await p.claimOne();
    const later = Promise.withResolvers<number>();
    answer = () => later.promise;
    await world.worker.startDeliveries();
    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });
    const path = `${p.base}/tasks/${id}/pushNotificationConfigs`;
    expect((await world.as(p.buyer, 'post', path, { id: 'w', url, token: 'new' })).status).toBe(
      200,
    );
    // The old delivery fails, which says nothing about the new settings.
    later.resolve(500);
    await world.worker.deliveriesDone();
    expect(await state(id)).toMatchObject({ attempts: 0, last_error: null });
    answer = () => 200;
    await deliver();
    expect(received.map((r) => r.headers['x-a2a-notification-token'])).toEqual(['old', 'new']);
  });

  it('keeps its secrets encrypted, and tied to their task', async () => {
    const p = await world.pair();
    const { id } = await p.start({}, hook({ token: 'very-secret' }));
    const { rows } = await world.admin.query<{ secrets: Buffer }>(
      'select secrets from execution.webhook where task_id = $1',
      [id],
    );
    const { secrets } = rows[0]!;
    expect(secrets.toString('latin1')).not.toContain('very-secret');
    expect(world.webhookKeys.read(secrets, id)).toEqual({ token: 'very-secret' });
    expect(() => world.webhookKeys.read(secrets, p.buyer.id)).toThrow();
    // A worker with another key reports a failure instead of sending without credentials.
    const stranger = new WebhookKeys(Buffer.alloc(32, 9));
    await p.claimOne();
    await deliver(new ExecutionWorker(world.workerDb, stranger, true, silent));
    expect(received).toEqual([]);
    expect((await state(id)).last_error).toContain('cannot be read');
  });

  it('can be replaced, is limited in number, and must have a sensible address', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const path = `${p.base}/tasks/${id}/pushNotificationConfigs`;
    const add = (body: object) => world.as(p.buyer, 'post', path, body);
    for (const n of [1, 2, 3, 4, 5, 5, 5]) {
      expect((await add({ id: `w${n}`, url })).status).toBe(200);
    }
    expect((await add({ url })).status).toBe(400);
    for (const bad of [
      '',
      'nope',
      'ftp://example.com',
      'https://user:pw@example.com',
      'file:///x',
    ]) {
      expect((await add({ id: 'w1', url: bad })).status, bad).toBe(400);
    }
    for (const change of [
      { token: 'a\r\nx-evil: 1' },
      { authentication: { scheme: 'Bearer\n', credentials: 'x' } },
      { authentication: { scheme: 'Bearer', credentials: 'ü' } },
    ]) {
      expect((await add({ id: 'w1', url, ...change })).status).toBe(400);
    }
    for (let n = 0; n < 2; n++) {
      expect((await world.as(p.buyer, 'delete', `${path}/w1`)).status).toBe(204);
    }
    await p.cancel(id);
    expect((await add({ id: 'late', url })).status).toBe(400);
  });
});

describe('one webhook request', () => {
  const send = (address: string, options: { allowPrivate: boolean; timeoutMs?: number }) =>
    postWebhook(address, {}, '{}', options);

  it('never follows a redirect', async () => {
    answer = () => 307;
    await expect(send(url, { allowPrivate: true })).rejects.toThrow('status 307');
    expect(received).toHaveLength(1);
  });

  it('gives up on a server that does not answer', async () => {
    answer = () => 'silence';
    await expect(send(url, { allowPrivate: true, timeoutMs: 200 })).rejects.toThrow('in time');
  });

  it('never reaches a private address, by number or by name', async () => {
    const { port } = new URL(url);
    for (const host of [
      '127.0.0.1',
      '[::1]',
      '169.254.169.254',
      '0x7f.1',
      '2130706433',
      '[::ffff:127.0.0.1]',
    ]) {
      await expect(send(`https://${host}:${port}`, { allowPrivate: false })).rejects.toThrow(
        'must be a public address',
      );
    }
    await expect(send(url, { allowPrivate: false })).rejects.toThrow('must start with https');
    // A name passes the first check, and is refused when it is looked up for the connection.
    const byName = send(`https://localhost:${port}`, { allowPrivate: false });
    await expect(byName).rejects.toMatchObject({
      message: 'The connection failed',
      cause: { message: 'the address is not public' },
    });
    expect(received).toEqual([]);
  });
});
