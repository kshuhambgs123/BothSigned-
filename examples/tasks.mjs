// One agent gives another one a task over A2A 1.0, and follows it until the result arrives.
//
//   BOTHSIGNED_API_KEY=bsk_... node examples/tasks.mjs [server address]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TextDecoderStream } from 'node:stream/web';
import { asAgent, manage, register, signIn } from './client.mjs';

async function newAgent(name) {
  const agent = await manage('v1/agents', { name });
  const key = await register(agent);
  const { access_token: token } = await signIn(agent, key);
  return { ...agent, call: (path, body) => asAgent(key, token, path, body) };
}
async function ok(response) {
  const text = await response.text();
  assert.ok(response.ok, `${response.status} ${text}`);
  return JSON.parse(text);
}

const buyer = await newAgent('Buyer');
const translator = await newAgent('Translator');
await manage(`v1/agents/${translator.id}/inbox`, { maxAttempts: 3, attemptSeconds: 60 }, 'PUT');

const message = { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'Good morning' }] };
const send = (method) => buyer.call(`a2a/${translator.id}/message:${method}`, { message });
assert.equal((await send('stream')).status, 403);
console.log('Before       the buyer may not send tasks to the translator');

await manage('v1/grants', {
  holder: buyer.uri,
  actions: ['task.send'],
  resources: [`agent:${translator.id}`],
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});
const stream = await send('stream');
assert.equal(stream.status, 200);
console.log('Sent         the buyer has a grant now, and follows the task');

/** What the translator's own program does. It needs no public address. */
async function translate() {
  const { work } = await ok(await translator.call('v1/agent/tasks/claim', { waitSeconds: 20 }));
  const text = work.task.history[0].parts[0].text;
  const report = (content) =>
    translator.call(`v1/agent/tasks/${work.task.id}/reports`, {
      id: randomUUID(),
      lease: work.lease,
      ...content,
    });
  const artifact = { artifactId: 'translation', parts: [{ text: `Guten Morgen (${text})` }] };
  await ok(await report({ artifactUpdate: { artifact } }));
  await ok(await report({ statusUpdate: { status: { state: 'TASK_STATE_COMPLETED' } } }));
}
const working = translate();

let taskId;
const seen = [];
let waiting = '';
for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
  const events = (waiting + chunk).split('\n\n');
  waiting = events.pop();
  for (const event of events.filter((e) => e.startsWith('data: '))) {
    const { task, statusUpdate, artifactUpdate } = JSON.parse(event.slice('data: '.length));
    taskId ??= task?.id;
    seen.push((task ?? statusUpdate)?.status.state ?? artifactUpdate.artifact.parts[0].text);
    console.log(`Event        ${seen.at(-1)}`);
  }
}
await working;
assert.deepEqual(seen, [
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'Guten Morgen (Good morning)',
  'TASK_STATE_COMPLETED',
]);

const { task } = await ok(await send('send'));
assert.equal(task.id, taskId);
assert.equal(await ok(await translator.call('v1/agent/tasks/claim', {})).then((r) => r.work), null);
console.log('Repeated     sending the same message again created no second task');

const { items } = await manage(`v1/tasks/${taskId}/events`, undefined, 'GET');
assert.deepEqual(
  items.map((e) => e.type),
  ['message', 'status', 'artifact', 'status'],
);
console.log('History      kept: message, status, artifact, status');
