import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ChangesService } from '../src/execution/changes.service.js';
import { createDatabase, withOrganization } from '../src/platform/database.js';
import { Client } from './identity-client.js';
import {
  message,
  reasonOf,
  result,
  silent,
  status,
  taskWorld,
  type A2aTask,
  type Work,
} from './task-world.js';

let world: Awaited<ReturnType<typeof taskWorld>>;
beforeAll(async () => {
  world = await taskWorld(13);
});
afterAll(() => world.stop());

interface Event {
  sequence: number;
  type: string;
  data: Record<string, unknown>;
  attempt: number;
  sender_agent_id: string | null;
}
const historyOf = async (org: { client: Client }, id: string) =>
  ((await org.client.get(`/v1/tasks/${id}/events`).expect(200)).body as { items: Event[] }).items;
const statesOf = (events: Event[]) =>
  events.filter((e) => e.type === 'status').map((e) => e.data['state']);

describe('a task', () => {
  it('goes from one organization to another and back, and its history is kept', async () => {
    const p = await world.pair();
    const sent = await p.start(
      { metadata: { language: 'de' } },
      { acceptedOutputModes: ['text/plain'] },
    );
    expect(sent.status.state).toBe('TASK_STATE_SUBMITTED');

    const work = await p.claimOne();
    expect(work).toMatchObject({ attempt: 1, requester: p.buyer.uri, state: 'working' });
    expect(work.task).toMatchObject({ id: sent.id, contextId: sent.contextId });
    expect(work.task.history).toMatchObject([
      { role: 'ROLE_USER', parts: [{ text: 'Translate this' }], metadata: { language: 'de' } },
    ]);
    // Nobody else gets it meanwhile.
    expect(await p.claim()).toBeNull();

    expect((await p.report(work, status('WORKING', 'Halfway'))).status).toBe(200);
    expect((await p.report(work, result('Über'))).status).toBe(200);
    expect((await p.report(work, result('setzt', { append: true, lastChunk: true }))).status).toBe(
      200,
    );
    const done = await p.report(work, status('COMPLETED', 'Done'));
    expect(done.body).toMatchObject({ state: 'completed', lease_expires_at: null });

    const task = await p.read(sent.id);
    expect(task.status).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      message: { role: 'ROLE_AGENT', parts: [{ text: 'Done' }], taskId: sent.id },
    });
    expect(task.artifacts).toEqual([
      { artifactId: 'result', parts: [{ text: 'Über' }, { text: 'setzt' }] },
    ]);
    expect(task.history).toHaveLength(3);

    const events = await historyOf(p.sellers, sent.id);
    expect(events.map((e) => [e.sequence, e.type])).toEqual([
      [1, 'message'],
      [2, 'status'],
      [3, 'status'],
      [4, 'artifact'],
      [5, 'artifact'],
      [6, 'status'],
    ]);
    expect(events[0]).toMatchObject({
      sender_agent_id: p.buyer.id,
      data: { acceptedOutputModes: ['text/plain'] },
    });
    expect(await historyOf(p.buyers, sent.id)).toEqual(events);
  });

  it('can ask the requester a question and continue with the answer', async () => {
    const p = await world.pair({ maxAttempts: 1 });
    const { id, contextId } = await p.start();
    const first = await p.claimOne();
    await p.report(first, status('INPUT_REQUIRED', 'Which language?'));
    // While it waits, nobody can take it, and the old lease is worthless.
    expect(await p.claim()).toBeNull();
    expect((await p.report(first, status('COMPLETED'))).status).toBe(409);

    const answer = { taskId: id, parts: [{ text: 'German' }] };
    const wrong = await p.send({ ...answer, contextId: 'another' });
    expect(wrong.status).toBe(400);
    const answered = await p.start({ ...answer, contextId });
    expect(answered).toMatchObject({ id, status: { state: 'TASK_STATE_SUBMITTED' } });

    // The only allowed attempt is available again, because the first one did not fail.
    const second = await p.claimOne();
    expect(second.attempt).toBe(1);
    expect(second.lease).not.toBe(first.lease);
    expect(second.task.history?.map((m) => m.role)).toEqual([
      'ROLE_USER',
      'ROLE_AGENT',
      'ROLE_USER',
    ]);
    expect((await p.report(second, status('COMPLETED'))).status).toBe(200);
  });

  it('shows an agent that the requester wrote while it was working', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const work = await p.claimOne();
    await p.start({ taskId: id, parts: [{ text: 'And please hurry' }] });
    const renewed = await world.as(p.seller, 'post', `/v1/agent/tasks/${id}/renew`, {
      lease: work.lease,
    });
    expect((renewed.body as Work).last_sequence).toBeGreaterThan(work.last_sequence);
    const now = (await world.as(p.seller, 'get', `/v1/agent/tasks/${id}`)).body as Work;
    expect(now.state).toBe('working');
    expect(now.task.history).toHaveLength(2);
  });

  it('never changes after it ended', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const work = await p.claimOne();
    await p.report(work, status('REJECTED', 'Not my job'));
    const more = await p.send({ taskId: id });
    expect([more.status, reasonOf(more)]).toEqual([400, 'UNSUPPORTED_OPERATION']);
    const canceled = await p.cancel(id);
    expect([canceled.status, reasonOf(canceled)]).toEqual([400, 'TASK_NOT_CANCELABLE']);
    for (const body of [status('COMPLETED'), result('late')]) {
      expect((await p.report(work, body)).status).toBe(409);
    }
    // Not even if the API had a bug.
    await expect(
      withOrganization(world.db, p.sellers.organizationId, (tx) =>
        tx.updateTable('execution.task').set({ state: 'submitted' }).where('id', '=', id).execute(),
      ),
    ).rejects.toThrow('finished task cannot be changed');
  });

  it('is handed to the agent that asked first, oldest task first', async () => {
    const p = await world.pair();
    const ids: string[] = [];
    for (let n = 0; n < 4; n++) ids.push((await p.start()).id);
    const taken: string[] = [];
    for (let n = 0; n < 4; n++) taken.push((await p.claimOne()).task.id);
    expect(taken).toEqual(ids);
  });
});

describe('sending the same thing twice', () => {
  it('creates one task, also at the same moment', async () => {
    const p = await world.pair();
    const same = message();
    const all = await Promise.all(Array.from({ length: 12 }, () => p.start(same)));
    expect(new Set(all.map((t) => t.id)).size).toBe(1);
    expect(await p.claim()).not.toBeNull();
    expect(await p.claim()).toBeNull();
    // A new request that reuses the ID by mistake must not look like a success.
    const other = await p.send({ ...same, parts: [{ text: 'Something else' }] });
    expect(other.status).toBe(409);
  });

  it('means nothing to another sender or receiver', async () => {
    const [a, b] = await Promise.all([world.pair(), world.pair()]);
    await world.allow(b.sellers, a.buyer, b.seller);
    const same = message();
    const [x, y] = [await a.start(same), await b.start(same)];
    const z = await world.as(a.buyer, 'post', `${b.base}/message:send`, {
      message: same,
      configuration: { returnImmediately: true },
    });
    expect(new Set([x.id, y.id, (z.body as { task: A2aTask }).task.id]).size).toBe(3);
  });

  it('adds a follow-up message once', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.report(await p.claimOne(), status('INPUT_REQUIRED'));
    const answer = message({ taskId: id });
    await Promise.all([p.start(answer), p.start(answer), p.start(answer)]);
    expect((await p.read(id)).history).toHaveLength(2);
    // Still accepted as a repeat after the task moved on.
    await p.report(await p.claimOne(), status('COMPLETED'));
    expect((await p.start(answer)).status.state).toBe('TASK_STATE_COMPLETED');
  });

  it('counts a report once, even when it ended the task', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const work = await p.claimOne();
    const chunk = { id: 'chunk-1', ...result('a') };
    const end = { id: 'end', ...status('COMPLETED') };
    for (const body of [chunk, chunk, end, end]) {
      expect((await p.report(work, body)).status).toBe(200);
    }
    expect((await p.read(id)).artifacts?.[0]?.parts).toHaveLength(1);
    expect((await historyOf(p.buyers, id)).length).toBe(4);
    expect((await p.report(work, { ...end, ...status('FAILED') })).status).toBe(409);
  });
});

describe('an attempt without a result', () => {
  it('is followed by another one, and the late first agent is refused', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const lost = await p.claimOne();
    await world.expireLease(id);
    // Refused at once, even before the worker noticed.
    expect((await p.report(lost, status('COMPLETED'))).status).toBe(409);
    await world.worker.endOverdue();
    expect((await p.read(id)).status.state).toBe('TASK_STATE_SUBMITTED');
    // Not immediately, so a broken agent does not run in circles.
    expect(await p.claim()).toBeNull();
    await world.skipRetryDelay(id);
    const second = await p.claimOne();
    expect(second).toMatchObject({ attempt: 2, task: { id } });
    expect((await p.report(lost, status('COMPLETED'))).status).toBe(409);
    expect((await p.report(second, status('COMPLETED'))).status).toBe(200);
    expect(statesOf(await historyOf(p.buyers, id))).toEqual([
      'working',
      'submitted',
      'working',
      'completed',
    ]);
  });

  it('fails the task after the last one, where both organizations can find it', async () => {
    const p = await world.pair({ maxAttempts: 2 });
    const { id } = await p.start();
    for (let n = 1; n <= 2; n++) {
      const work = await p.claimOne();
      const released = await world.as(p.seller, 'post', `/v1/agent/tasks/${id}/release`, {
        lease: work.lease,
      });
      expect(released.status).toBe(200);
      if (n === 1) await world.skipRetryDelay(id);
    }
    expect(await p.read(id)).toMatchObject({
      status: { state: 'TASK_STATE_FAILED' },
      metadata: { bothsigned: { attempt: 2, failure: 'attempts' } },
    });
    for (const org of [p.buyers, p.sellers]) {
      const { body } = await org.client.get('/v1/tasks?failure=attempts').expect(200);
      expect(body).toMatchObject({ items: [{ id, failure: 'attempts', attempt: 2 }] });
    }
    // The requester can try again with a new task that refers to this one.
    const again = await p.start({ referenceTaskIds: [id] });
    expect(again.id).not.toBe(id);
  });

  it('does not end while the agent reports or renews', async () => {
    const p = await world.pair({ attemptSeconds: 10 });
    const { id } = await p.start();
    const work = await p.claimOne();
    const leaseEnd = async () =>
      (
        await world.admin.query<{ left: number }>(
          'select extract(epoch from lease_expires_at - now())::float as left from execution.task where id = $1',
          [id],
        )
      ).rows[0]!.left;
    const nearlyOver = () =>
      world.admin.query(
        `update execution.task set lease_expires_at = now() + interval '3 seconds' where id = $1`,
        [id],
      );
    const keepers = [
      () => p.report(work, result('x')),
      () => p.report(work, status('WORKING')),
      () => world.as(p.seller, 'post', `/v1/agent/tasks/${id}/renew`, { lease: work.lease }),
    ];
    for (const keep of keepers) {
      await nearlyOver();
      expect((await keep()).status).toBe(200);
      expect(await leaseEnd()).toBeGreaterThan(8);
    }
    await world.worker.endOverdue();
    expect((await p.read(id)).status.state).toBe('TASK_STATE_WORKING');
  });

  it('is not taken from an agent that reports at the very last moment', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.claimOne();
    await world.expireLease(id);
    const reporting = await world.admin.connect();
    await reporting.query('begin');
    await reporting.query(
      `update execution.task set lease_expires_at = now() + interval '1 minute' where id = $1`,
      [id],
    );
    // The worker sees the old lease, and has to wait for the change that is under way.
    const ending = world.worker.endOverdue();
    await new Promise((r) => setTimeout(r, 200));
    await reporting.query('commit');
    reporting.release();
    await ending;
    expect((await p.read(id)).status.state).toBe('TASK_STATE_WORKING');
  });

  it('ends once, although several workers look at the same time', async () => {
    const p = await world.pair();
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) {
      ids.push((await p.start()).id);
      await p.claimOne();
    }
    await Promise.all(ids.map((id) => world.expireLease(id)));
    await Promise.all([1, 2, 3].map(() => world.worker.endOverdue()));
    for (const id of ids) {
      expect(statesOf(await historyOf(p.buyers, id))).toEqual(['working', 'submitted']);
    }
  });
});

describe('a deadline', () => {
  it('ends a task in every open state, and nothing counts afterwards', async () => {
    const p = await world.pair();
    const [working, paused, waiting] = [await p.start(), await p.start(), await p.start()];
    const work = await p.claimOne();
    await p.report(await p.claimOne(), status('INPUT_REQUIRED'));
    for (const { id } of [working, paused, waiting]) await world.passDeadline(id);
    // Not handed out and not accepted, even before the worker noticed.
    expect(await p.claim()).toBeNull();
    expect((await p.report(work, status('COMPLETED'))).status).toBe(409);
    await world.worker.endOverdue();
    for (const { id } of [working, paused, waiting]) {
      expect(await p.read(id)).toMatchObject({
        status: { state: 'TASK_STATE_FAILED' },
        metadata: { bothsigned: { failure: 'deadline' } },
      });
    }
  });
});

describe('canceling', () => {
  it('takes effect at once, can be repeated, and stops the agent', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const work = await p.claimOne();
    const canceled = await p.cancel(id);
    expect(canceled.body).toMatchObject({ id, status: { state: 'TASK_STATE_CANCELED' } });
    expect((await p.cancel(id)).status).toBe(200);
    expect((await p.report(work, status('COMPLETED'))).status).toBe(409);
    expect(
      (await world.as(p.seller, 'post', `/v1/agent/tasks/${id}/renew`, { lease: work.lease }))
        .status,
    ).toBe(409);
    expect(statesOf(await historyOf(p.sellers, id))).toEqual(['working', 'canceled']);
  });

  it('and completing at the same moment leaves one outcome', async () => {
    const p = await world.pair();
    for (let n = 0; n < 8; n++) {
      const { id } = await p.start();
      const work = await p.claimOne();
      const [c, r] = await Promise.all([p.cancel(id), p.report(work, status('COMPLETED'))]);
      expect([c.status === 200, r.status === 200].filter(Boolean)).toHaveLength(1);
      const states = statesOf(await historyOf(p.buyers, id));
      expect(states).toEqual(['working', c.status === 200 ? 'canceled' : 'completed']);
    }
  });

  it('is open to developers of the requester only', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.sellers.client.post(`/v1/tasks/${id}/cancel`).expect(403);
    await (await world.newOrganization()).client.post(`/v1/tasks/${id}/cancel`).expect(404);
    const { body } = await p.buyers.client.post(`/v1/tasks/${id}/cancel`).expect(200);
    expect(body).toMatchObject({ state: 'canceled' });
  });
});

describe('who may do what', () => {
  it('sending needs a grant from the receiving organization, also within one organization', async () => {
    const p = await world.pair();
    const colleague = await p.sellers.client.createAgent();
    const stranger = await p.buyers.client.createAgent();
    const post = (agent: typeof stranger, path = p.base) =>
      world.as(agent, 'post', `${path}/message:send`, {
        message: message(),
        configuration: { returnImmediately: true },
      });
    const refused = await post(stranger);
    expect(refused.status).toBe(403);
    expect((await post(colleague)).status).toBe(403);
    // An agent that does not exist gives the same answer.
    const unknown = await post(stranger, `/a2a/${randomUUID()}`);
    expect(unknown.status).toBe(403);
    expect((unknown.body as { error: { message: string } }).error.message).toBe(
      (refused.body as { error: { message: string } }).error.message,
    );
    await world.allow(p.sellers, colleague, p.seller);
    expect((await post(colleague)).status).toBe(200);
  });

  it('a revoked grant stops new messages, also to an existing task', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.sellers.client.post(`/v1/grants/${p.grant.id}/revoke`, { reason: 'x' }).expect(204);
    expect((await p.send()).status).toBe(403);
    expect((await p.send({ taskId: id })).status).toBe(403);
    // What was already sent can still be read and canceled.
    expect((await p.cancel(id)).status).toBe(200);
  });

  it('a policy of the receiving organization can forbid it', async () => {
    const p = await world.pair();
    const policy = 'forbid (principal, action == Action::"task.send", resource);';
    await p.sellers.client.put('/v1/policy', { policy, basedOn: 0 }).expect(200);
    expect((await p.send()).status).toBe(403);
    const { body } = await p.sellers.client.get('/v1/decisions').expect(200);
    expect(body).toMatchObject({
      items: [
        { action: 'task.send', subject: p.buyer.uri, reason: 'policy', asked_by: p.seller.id },
      ],
    });
  });

  it('an agent without an open inbox receives nothing, but repeats still work', async () => {
    const p = await world.pair();
    const same = message();
    const { id } = await p.start(same);
    await world.openInbox(p.sellers, p.seller, { accepting: false });
    const refused = await p.send();
    expect([refused.status, reasonOf(refused)]).toEqual([400, 'UNSUPPORTED_OPERATION']);
    expect((await p.start(same)).id).toBe(id);
    // Work that was accepted earlier is still handed out.
    expect((await p.claimOne()).task.id).toBe(id);
  });

  it('a task does not exist for anyone else', async () => {
    const [p, q] = await Promise.all([world.pair(), world.pair()]);
    await p.start();
    const colleagues = [await p.buyers.client.createAgent(), await p.sellers.client.createAgent()];
    for (const agent of [...colleagues, q.buyer, q.seller, p.buyer]) {
      const claimed = await world.as(agent, 'post', '/v1/agent/tasks/claim', {});
      expect(claimed.body).toEqual({ work: null });
    }
    const work = await p.claimOne();
    const { id } = work.task;
    for (const agent of [...colleagues, q.buyer, q.seller, p.seller]) {
      for (const [method, path] of [
        ['get', `/tasks/${id}`],
        ['post', `/tasks/${id}:cancel`],
        ['get', `/tasks/${id}:subscribe`],
        ['get', `/tasks/${id}/pushNotificationConfigs`],
        ['delete', `/tasks/${id}/pushNotificationConfigs/x`],
      ] as const) {
        const res = await world.as(agent, method, `${p.base}${path}`);
        expect([res.status, reasonOf(res)], path).toEqual([404, 'TASK_NOT_FOUND']);
      }
      const added = await world.as(agent, 'post', `${p.base}/tasks/${id}/pushNotificationConfigs`, {
        url: 'https://example.com',
      });
      expect(added.status).toBe(404);
      const { body } = await world.as(agent, 'get', `${p.base}/tasks`);
      expect(body).toMatchObject({ tasks: [], totalSize: 0 });
    }
    // Knowing the lease does not help an agent that was not given the task.
    for (const agent of [...colleagues, q.buyer, q.seller, p.buyer]) {
      const base = `/v1/agent/tasks/${id}`;
      const reported = await world.as(agent, 'post', `${base}/reports`, {
        id: 'x',
        lease: work.lease,
        ...status('COMPLETED'),
      });
      expect(reported.status).toBe(404);
      expect((await world.as(agent, 'post', `${base}/renew`, { lease: work.lease })).status).toBe(
        404,
      );
      expect((await world.as(agent, 'post', `${base}/release`, { lease: work.lease })).status).toBe(
        404,
      );
      expect((await world.as(agent, 'get', base)).status).toBe(404);
    }
    // The task is real, but not at the address of another agent.
    expect((await world.as(p.buyer, 'get', `${q.base}/tasks/${id}`)).status).toBe(404);
    for (const path of [`/v1/tasks/${id}`, `/v1/tasks/${id}/events`]) {
      await q.buyers.client.get(path).expect(404);
    }
    expect((await q.buyers.client.get('/v1/tasks').expect(200)).body).toEqual({ items: [] });
    expect((await p.read(id)).status.state).toBe('TASK_STATE_WORKING');
  });

  it('developers need the right role', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const { body: dev }: { body: unknown } = await p.sellers.client
      .post('/v1/developers', { email: `${randomUUID()}@example.com`, name: 'M', role: 'member' })
      .expect(201);
    const { body: key }: { body: unknown } = await p.sellers.client
      .post('/v1/api-keys', { name: 'k', developerId: (dev as { id: string }).id })
      .expect(201);
    const member = new Client(world.app, (key as { apiKey: string }).apiKey);
    for (const path of ['/v1/tasks', `/v1/tasks/${id}/events`, '/v1/webhooks']) {
      await member.get(path).expect(403);
    }
    await member.put(`/v1/agents/${p.seller.id}/inbox`, {}).expect(403);
    await member.get(`/v1/agents/${p.seller.id}/inbox`).expect(200);
    await p.buyers.client.put(`/v1/agents/${p.seller.id}/inbox`, {}).expect(404);
  });

  it('nobody works for an agent that was suspended after it sent a task', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.buyers.client.post(`/v1/agents/${p.buyer.id}/suspend`).expect(200);
    expect(await p.claim()).toBeNull();
    await p.buyers.client.post(`/v1/agents/${p.buyer.id}/resume`).expect(200);
    expect((await p.claimOne()).task.id).toBe(id);
  });

  it('the database itself keeps tasks apart', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const outsider = await world.newOrganization();
    const inside = (org: string) =>
      withOrganization(world.db, org, async (tx) => [
        (await tx.selectFrom('execution.task').select('id').where('id', '=', id).execute()).length,
        (
          await tx
            .selectFrom('execution.task_event')
            .select('sequence')
            .where('task_id', '=', id)
            .execute()
        ).length,
      ]);
    expect(await inside(p.buyers.organizationId)).toEqual([1, 1]);
    expect(await inside(p.sellers.organizationId)).toEqual([1, 1]);
    expect(await inside(outsider.organizationId)).toEqual([0, 0]);
    const event = {
      task_id: id,
      sequence: 99,
      type: 'status' as const,
      data: '{}',
      attempt: 0,
    };
    await expect(
      withOrganization(world.db, outsider.organizationId, (tx) =>
        tx.insertInto('execution.task_event').values(event).execute(),
      ),
    ).rejects.toThrow('row-level security');
    // Nobody can create a task in the name of another organization, move one or edit history.
    await expect(
      withOrganization(world.db, p.sellers.organizationId, (tx) =>
        tx
          .insertInto('execution.task')
          .values({
            id: randomUUID(),
            requester_organization_id: p.buyers.organizationId,
            requester_agent_id: p.buyer.id,
            provider_organization_id: p.sellers.organizationId,
            provider_agent_id: p.seller.id,
            context_id: 'x',
            max_attempts: 1,
            attempt_seconds: 10,
            deadline_at: new Date(),
          })
          .execute(),
      ),
    ).rejects.toThrow('row-level security');
    for (const change of [
      { requester_organization_id: outsider.organizationId },
      { deadline_at: new Date() },
    ]) {
      await expect(
        withOrganization(world.db, p.sellers.organizationId, (tx) =>
          tx.updateTable('execution.task').set(change).where('id', '=', id).execute(),
        ),
      ).rejects.toThrow('permission denied');
    }
    for (const db of [world.db, createDatabase(inject('worker'), () => undefined)]) {
      await expect(
        withOrganization(db, p.sellers.organizationId, (tx) =>
          tx.deleteFrom('execution.task_event').where('task_id', '=', id).execute(),
        ),
      ).rejects.toThrow('permission denied');
      if (db !== world.db) await db.destroy();
    }
  });
});

describe('input', () => {
  it('that is not valid is refused in the format of A2A', async () => {
    const p = await world.pair();
    let deep: unknown = 1;
    for (let n = 0; n < 40; n++) deep = [deep];
    for (const [name, change] of Object.entries({
      'no parts': { parts: [] },
      'empty part': { parts: [{}] },
      'two contents': { parts: [{ text: 'a', url: 'b' }] },
      'bad base64': { parts: [{ raw: '%%%' }] },
      'wrong role': { role: 'ROLE_AGENT' },
      'no id': { messageId: '' },
      'bad task': { taskId: 'nope' },
      'too deep': { parts: [{ data: deep }] },
      'lone surrogate': { parts: [{ text: '\ud800' }] },
      'lone surrogate in a name': { metadata: { '\udc00': 1 } },
      'null character': { parts: [{ text: 'a\0b' }] },
    })) {
      const res = await p.send(change);
      expect(res.status, name).toBe(400);
      expect(res.headers['content-type']).toContain('application/a2a+json');
      expect(res.body, name).toMatchObject({
        error: { code: 400, details: [{ fieldViolations: [{}] }, {}] },
      });
    }
    const unknownTask = await p.send({ taskId: randomUUID() });
    expect([unknownTask.status, reasonOf(unknownTask)]).toEqual([404, 'TASK_NOT_FOUND']);
    // As A2A asks, a field we do not know is ignored.
    const { id } = await p.start({ somethingNew: 1, parts: [{ data: null }, { raw: 'aGk=' }] });
    expect((await p.read(id)).history?.[0]).not.toHaveProperty('somethingNew');
  });

  it('must name the supported version, and callers must sign in', async () => {
    const p = await world.pair();
    const path = `${p.base}/tasks`;
    const headers = await world.headersFor(p.buyer, 'GET', path);
    const get = async (change: object, query = '') =>
      fetch(`${world.origin}${path}${query}`, {
        headers: {
          ...headers,
          ...change,
          dpop: (await world.headersFor(p.buyer, 'GET', path)).dpop,
        },
      });
    for (const version of ['', '0.3', '1.0.1', '2.0']) {
      const res = await get({ 'a2a-version': version });
      expect([res.status, reasonOf({ body: await res.json() })]).toEqual([
        400,
        'VERSION_NOT_SUPPORTED',
      ]);
    }
    const viaQuery = await fetch(`${world.origin}${path}?A2A-Version=1.0`, {
      headers: {
        authorization: headers.authorization,
        dpop: (await world.headersFor(p.buyer, 'GET', path)).dpop,
      },
    });
    expect(viaQuery.status).toBe(200);
    const unsigned = await get({ authorization: 'Bearer x' });
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get('www-authenticate')).toContain('DPoP');
    expect(await unsigned.json()).toMatchObject({
      error: { code: 401, status: 'UNAUTHENTICATED' },
    });
  });

  it('cannot fill the history without end, but a task can always be ended', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const work = await p.claimOne();
    await world.admin.query('update execution.task set bytes = 5242000 where id = $1', [id]);
    expect((await p.report(work, result('x'.repeat(2_000)))).status).toBe(413);
    expect((await p.send({ taskId: id, parts: [{ text: 'x'.repeat(2_000) }] })).status).toBe(413);
    expect((await p.report(work, status('COMPLETED', 'y'.repeat(2_000)))).status).toBe(200);
  });

  it('refuses to append to a result that does not exist', async () => {
    const p = await world.pair();
    await p.start();
    expect((await p.report(await p.claimOne(), result('b', { append: true }))).status).toBe(400);
  });

  it('from one requester cannot fill the whole inbox', async () => {
    const p = await world.pair();
    const other = await p.buyers.client.createAgent();
    await world.allow(p.sellers, other, p.seller);
    await world.admin.query(
      `insert into execution.task (id, requester_organization_id, requester_agent_id,
         provider_organization_id, provider_agent_id, context_id, max_attempts, attempt_seconds, deadline_at)
       select uuidv7(), $1, $2, $3, $4, 'x', 1, 10, now() + interval '1 day' from generate_series(1, 100)`,
      [p.buyers.organizationId, p.buyer.id, p.sellers.organizationId, p.seller.id],
    );
    expect((await p.send()).status).toBe(429);
    const fromOther = await world.as(other, 'post', `${p.base}/message:send`, {
      message: message(),
      configuration: { returnImmediately: true },
    });
    expect(fromOther.status).toBe(200);
  });
});

describe('lists', () => {
  it('give every task once, in order, with filters', async () => {
    const p = await world.pair();
    const contextId = 'project-7';
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) ids.push((await p.start(n < 3 ? { contextId } : {})).id);
    await p.cancel(ids[1]!);
    interface Page {
      tasks: A2aTask[];
      nextPageToken: string;
      totalSize: number;
      pageSize: number;
    }
    const list = async (query: string) =>
      (await world.as(p.buyer, 'get', `${p.base}/tasks?${query}`)).body as Page;

    const seen: string[] = [];
    let token = '';
    do {
      const page = await list(`pageSize=2${token ? `&pageToken=${token}` : ''}`);
      expect(page.totalSize).toBe(5);
      expect(page.tasks[0]).not.toHaveProperty('artifacts');
      seen.push(...page.tasks.map((t) => t.id));
      token = page.nextPageToken;
    } while (token);
    expect(seen).toEqual([ids[1], ids[4], ids[3], ids[2], ids[0]]);

    expect((await list(`contextId=${contextId}`)).totalSize).toBe(3);
    const canceled = await list('status=TASK_STATE_CANCELED&includeArtifacts=true&historyLength=1');
    expect(canceled.tasks).toMatchObject([{ id: ids[1], artifacts: [], history: [{}] }]);
    const { timestamp } = canceled.tasks[0]!.status;
    expect((await list(`statusTimestampAfter=${timestamp}`)).tasks.map((t) => t.id)).toEqual([
      ids[1],
    ]);
    const bad = await world.as(p.buyer, 'get', `${p.base}/tasks?pageToken=bm9wZQ`);
    expect(bad.status).toBe(400);
  });

  it('return the requested amount of history', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    await p.start({ taskId: id, parts: [{ text: 'two' }] });
    const at = async (n: number) =>
      ((await world.as(p.buyer, 'get', `${p.base}/tasks/${id}?historyLength=${n}`)).body as A2aTask)
        .history;
    expect(await at(0)).toBeUndefined();
    expect(await at(1)).toMatchObject([{ parts: [{ text: 'two' }] }]);
    expect(await at(9)).toHaveLength(2);
  });
});

describe('waiting', () => {
  it('for a task ends as soon as one arrives', async () => {
    const p = await world.pair();
    const started = Date.now();
    const waiting = p.claim(20);
    await new Promise((r) => setTimeout(r, 300));
    const { id } = await p.start();
    expect((await waiting)?.task.id).toBe(id);
    expect(Date.now() - started).toBeLessThan(1_900);
  });

  it('for the result is the default of message:send', async () => {
    const p = await world.pair();
    const sending = p.start({}, { returnImmediately: false });
    const work = await p.claimOne(5);
    await p.report(work, result('fertig'));
    await p.report(work, status('COMPLETED'));
    expect(await sending).toMatchObject({
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ parts: [{ text: 'fertig' }] }],
    });
  });

  it('with a stream ends when the agent is suspended', async () => {
    const p = await world.pair();
    const { id } = await p.start();
    const path = `${p.base}/tasks/${id}:subscribe`;
    const stream = await fetch(`${world.origin}${path}`, {
      headers: await world.headersFor(p.buyer, 'GET', path),
    });
    expect(stream.headers.get('content-type')).toBe('text/event-stream');
    await p.buyers.client.post(`/v1/agents/${p.buyer.id}/suspend`).expect(200);
    await world.admin.query(`select pg_notify('execution_task', $1)`, [id]);
    // Reading to the end succeeds only because the server closes the stream.
    expect((await stream.text()).match(/^data: /gm)).toHaveLength(1);
  });

  it('works again after the connection to the database was lost', async () => {
    const url = new URL(inject('app'));
    url.searchParams.set('application_name', 'listener-test');
    const changes = new ChangesService(url.href, silent);
    await changes.onApplicationBootstrap();
    const watch = changes.watch('some-key', 'some-agent', new AbortController().signal);
    const noticed = async (act: () => Promise<unknown>) => {
      const started = Date.now();
      const changed = watch.changed(4_000);
      await act();
      await changed;
      return Date.now() - started;
    };
    const announce = () => world.admin.query(`select pg_notify('execution_task', 'some-key')`);
    expect(await noticed(announce)).toBeLessThan(2_000);
    await world.admin.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'listener-test'`,
    );
    // Everyone is told to look again after the connection is back.
    expect(await noticed(() => Promise.resolve())).toBeLessThan(3_500);
    expect(await noticed(announce)).toBeLessThan(2_000);
    watch.close();
    await changes.beforeApplicationShutdown();
  });

  it('is limited for each agent', async () => {
    const p = await world.pair();
    const controller = new AbortController();
    const path = '/v1/agent/tasks/claim';
    const wait = async () =>
      fetch(`${world.origin}${path}`, {
        method: 'POST',
        headers: {
          ...(await world.headersFor(p.seller, 'POST', path)),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ waitSeconds: 30 }),
        signal: controller.signal,
      }).then(
        (r) => r.status,
        () => 'aborted',
      );
    const open = Array.from({ length: 20 }, wait);
    await new Promise((r) => setTimeout(r, 700));
    expect(await wait()).toBe(429);
    controller.abort();
    expect(new Set(await Promise.all(open))).toEqual(new Set(['aborted']));
    // Closed connections are forgotten.
    await new Promise((r) => setTimeout(r, 300));
    expect(await p.claim()).toBeNull();
  });
});
