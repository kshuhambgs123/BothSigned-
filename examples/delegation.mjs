// Gives an agent a right, lets it pass part of it on, and takes it back.
//
//   BOTHSIGNED_API_KEY=bsk_... node examples/delegation.mjs [server address]
import assert from 'node:assert/strict';
import { asAgent, manage, register, signIn } from './client.mjs';

async function newAgent(name) {
  const agent = await manage('v1/agents', { name });
  const key = await register(agent);
  const { access_token: token } = await signIn(agent, key);
  return { uri: agent.uri, call: (path, body) => asAgent(key, token, path, body) };
}
const inMinutes = (n) => new Date(Date.now() + n * 60_000).toISOString();

/** What a service asks before it does something for an agent that it has authenticated. */
async function mayPay(agent, invoice, amount) {
  const { decision, context } = await manage('access/v1/evaluation', {
    subject: { type: 'agent', id: agent.uri },
    action: { name: 'invoice.pay' },
    resource: { type: 'invoice', id: invoice },
    context: { amount },
  });
  return decision ? 'yes' : `no, ${context.reason}`;
}

const manager = await newAgent('Manager');
const helper = await newAgent('Helper');
assert.equal(await mayPay(manager, '2026/7', 100), 'no, no_grant');
console.log('Before       nothing is allowed');

const grant = await manage('v1/grants', {
  holder: manager.uri,
  actions: ['invoice.pay'],
  resources: ['invoice:2026/'],
  limits: { amount: 500 },
  maxDelegations: 1,
  expiresAt: inMinutes(60),
});
assert.equal(await mayPay(manager, '2026/7', 500), 'yes');
assert.equal(await mayPay(manager, '2026/7', 501), 'no, limit');
assert.equal(await mayPay(manager, '2025/7', 100), 'no, no_grant');
console.log('Granted      the manager may pay invoices of 2026, up to 500 each');

const passOn = (amount) =>
  manager.call(`v1/organizations/${grant.organization_id}/grants/${grant.id}/delegations`, {
    holder: helper.uri,
    actions: ['invoice.pay'],
    resources: ['invoice:2026/'],
    limits: { amount },
    expiresAt: inMinutes(30),
  });
assert.equal((await passOn(501)).status, 403);
assert.equal((await passOn(50)).status, 201);
assert.equal(await mayPay(helper, '2026/7', 50), 'yes');
assert.equal(await mayPay(helper, '2026/7', 51), 'no, limit');
console.log('Passed on    the helper may pay up to 50. More than the manager has was refused');

const before = await manage('v1/policy', undefined, 'GET');
const rule = `forbid (principal == Agent::"${helper.uri}", action, resource) when { context.input.amount > 20 };`;
const { number } = await manage(
  'v1/policy',
  { policy: `${before.policy}\n${rule}`, basedOn: before.number },
  'PUT',
);
assert.equal(await mayPay(helper, '2026/7', 21), 'no, policy');
assert.equal(await mayPay(helper, '2026/7', 20), 'yes');
await manage('v1/policy', { policy: before.policy, basedOn: number }, 'PUT');
console.log('Policy       a rule of the organization lowered this to 20, and was removed again');

await manage(`v1/grants/${grant.id}/revoke`, { reason: 'End of the example' });
assert.equal(await mayPay(manager, '2026/7', 1), 'no, no_grant');
assert.equal(await mayPay(helper, '2026/7', 1), 'no, no_grant');
console.log('Revoked      both lost the right at once');
