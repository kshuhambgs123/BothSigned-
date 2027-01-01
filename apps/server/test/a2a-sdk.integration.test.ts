import {
  AgentCard,
  SendMessageRequest,
  TaskState,
  type StreamResponse,
  type Task,
} from '@a2a-js/sdk';
import { ClientFactory, ClientFactoryOptions, RestTransportFactory } from '@a2a-js/sdk/client';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { card } from './agent-card.js';
import { message, result, status, taskWorld } from './task-world.js';

/** The official A2A client, version 1.3.0, talks to a running server over real HTTP. */
let world: Awaited<ReturnType<typeof taskWorld>>;
beforeAll(async () => {
  world = await taskWorld(14);
});
afterAll(() => world.stop());

async function connected() {
  const p = await world.pair();
  // The client finds the address in the registry, as another organization would.
  const supportedInterfaces = [
    { url: `${world.origin}${p.base}`, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
  ];
  await p.sellers.client
    .put(
      `/v1/agents/${p.seller.id}/card`,
      card({ supportedInterfaces, capabilities: { streaming: true, pushNotifications: true } }),
    )
    .expect(200);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const { authorization, dpop } = await world.headersFor(
      p.buyer,
      init?.method ?? 'GET',
      url.pathname,
    );
    const headers = new Headers(init?.headers);
    headers.set('authorization', authorization);
    headers.set('dpop', dpop);
    return fetch(url, { ...init, headers });
  };
  const factory = new ClientFactory(
    ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- as documented
      transports: [new RestTransportFactory({ fetchImpl })],
    }),
  );
  const client = await factory.createFromUrl(
    `${world.origin}/v1/registry/agents/${p.seller.id}/agent-card.json`,
    '',
  );
  return { p, client };
}
const request = (change: object = {}, configuration: object = {}) =>
  SendMessageRequest.fromJSON({ message: message(change), configuration });
const isTask = (value: object): value is Task => 'status' in value;
const nameOf = (e: StreamResponse) => {
  const { payload } = e;
  if (payload?.$case === 'statusUpdate') return TaskState[payload.value.status!.state];
  return payload?.$case;
};

it('sends, reads, lists and cancels tasks', async () => {
  const { p, client } = await connected();
  const sent = await client.sendMessage(request({}, { returnImmediately: true }));
  if (!isTask(sent)) throw new Error('Expected a task');
  expect(sent.status?.state).toBe(TaskState.TASK_STATE_SUBMITTED);
  const read = await client.getTask({ tenant: '', id: sent.id, historyLength: 5 });
  expect(read.history[0]?.parts[0]?.content).toEqual({ $case: 'text', value: 'Translate this' });
  const listed = await client.listTasks({
    tenant: '',
    contextId: sent.contextId,
    status: TaskState.TASK_STATE_SUBMITTED,
    pageToken: '',
    statusTimestampAfter: undefined,
  });
  expect(listed).toMatchObject({ totalSize: 1, nextPageToken: '', tasks: [{ id: sent.id }] });
  const canceled = await client.cancelTask({ tenant: '', id: sent.id, metadata: undefined });
  expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
  expect(await p.claim()).toBeNull();
});

it('waits for the result of a blocking request', async () => {
  const { p, client } = await connected();
  const sending = client.sendMessage(request());
  const work = await p.claimOne(5);
  await p.report(work, result('fertig'));
  await p.report(work, status('COMPLETED'));
  const done = await sending;
  if (!isTask(done)) throw new Error('Expected a task');
  expect(done.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
  expect(done.artifacts[0]?.parts[0]?.content).toEqual({ $case: 'text', value: 'fertig' });
});

it('streams every event once and in order, to several readers, until the end', async () => {
  const { p, client } = await connected();
  const first: string[] = [];
  let id = '';
  const reading = (async () => {
    for await (const e of client.sendMessageStream(request())) {
      if (e.payload?.$case === 'task') id = e.payload.value.id;
      first.push(nameOf(e) ?? '');
    }
  })();
  const work = await p.claimOne(5);
  const second: string[] = [];
  const alsoReading = (async () => {
    for await (const e of client.resubscribeTask({ tenant: '', id })) second.push(nameOf(e) ?? '');
  })();
  await new Promise((r) => setTimeout(r, 300));
  for (let n = 0; n < 20; n++) await p.report(work, result(`${n} `, { append: n > 0 }));
  await p.report(work, status('COMPLETED', 'Done'));
  await Promise.all([reading, alsoReading]);
  const rest = [...Array.from({ length: 20 }, () => 'artifactUpdate'), 'TASK_STATE_COMPLETED'];
  expect(first).toEqual(['task', 'TASK_STATE_WORKING', ...rest]);
  expect(second).toEqual(['task', ...rest]);
});

it('ends the stream when the agent needs something, and continues after the answer', async () => {
  const { p, client } = await connected();
  const collect = async (change: object) => {
    const seen: string[] = [];
    for await (const e of client.sendMessageStream(request(change))) seen.push(nameOf(e) ?? '');
    return seen;
  };
  const asking = collect({});
  const work = await p.claimOne(5);
  await p.report(work, status('INPUT_REQUIRED', 'Which language?'));
  expect(await asking).toEqual(['task', 'TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED']);
  const answering = collect({ taskId: work.task.id, parts: [{ text: 'German' }] });
  await p.report(await p.claimOne(5), status('COMPLETED'));
  expect(await answering).toEqual(['task', 'TASK_STATE_WORKING', 'TASK_STATE_COMPLETED']);
});

it('registers, lists and removes webhooks', async () => {
  const { client } = await connected();
  const receiver = createServer((_req, res) => res.end());
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  const sent = await client.sendMessage(request({}, { returnImmediately: true }));
  if (!isTask(sent)) throw new Error('Expected a task');
  const ids = { tenant: '', taskId: sent.id, id: 'mine' };
  const added = await client.createTaskPushNotificationConfig({
    ...ids,
    url,
    token: 'secret-token',
    authentication: { scheme: 'Bearer', credentials: 'secret-credential' },
  });
  expect(added).toMatchObject({ id: 'mine', taskId: sent.id, url });
  // Secrets never come back.
  expect(JSON.stringify(added)).not.toContain('secret-');
  const one = await client.getTaskPushNotificationConfig(ids);
  expect(one.authentication?.scheme).toBe('Bearer');
  const all = await client.listTaskPushNotificationConfig({
    tenant: '',
    taskId: sent.id,
    pageSize: 0,
    pageToken: '',
  });
  expect(all.configs).toHaveLength(1);
  await client.deleteTaskPushNotificationConfig(ids);
  await expect(client.getTaskPushNotificationConfig(ids)).rejects.toThrow('Webhook not found');
  receiver.close();
});

it('recognizes our errors by their A2A type', async () => {
  const { client } = await connected();
  const none = '00000000-0000-4000-8000-000000000000';
  await expect(
    client.getTask({ tenant: '', id: none, historyLength: undefined }),
  ).rejects.toMatchObject({ name: 'TaskNotFoundError' });
  const sent = await client.sendMessage(request({}, { returnImmediately: true }));
  if (!isTask(sent)) throw new Error('Expected a task');
  await client.cancelTask({ tenant: '', id: sent.id, metadata: undefined });
  await expect(client.sendMessage(request({ taskId: sent.id }))).rejects.toMatchObject({
    name: 'UnsupportedOperationError',
  });
  const stream = client.resubscribeTask({ tenant: '', id: sent.id });
  await expect(stream.next()).rejects.toMatchObject({ name: 'UnsupportedOperationError' });
  expect(AgentCard.toJSON(await client.getAgentCard())).toMatchObject({ name: 'Route planner' });
});
