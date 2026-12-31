// Registers an agent, signs in, rotates its key and revokes it. The signing is in client.mjs.
//
//   BOTHSIGNED_API_KEY=bsk_... node examples/agent-sign-in.mjs [server address]
import assert from 'node:assert/strict';
import { asAgent, manage, newKey, register, signIn } from './client.mjs';

const whoAmI = (key, token) => asAgent(key, token, 'v1/agent');

const agent = await manage('v1/agents', { name: 'Example agent' });
const first = await register(agent);
console.log(`Registered   ${agent.uri}`);

const session = await signIn(agent, first);
assert.equal(session.status, 200, JSON.stringify(session));
const me = await (await whoAmI(first, session.access_token)).json();
assert.equal(me.id, agent.uri);
console.log('Signed in    the server recognizes the agent');

assert.equal((await whoAmI(newKey(), session.access_token)).status, 401);
console.log('Stolen token refused, because the thief does not have the key');

const second = await register(agent, { keyId: first.id, overlapSeconds: 0 });
assert.equal((await signIn(agent, first)).status, 401);
const renewed = await signIn(agent, second);
assert.equal(renewed.status, 200);
console.log('Rotated      only the new key can sign in');

await manage(`v1/agents/${agent.id}/keys/${second.id}/revoke`, { reason: 'End of the example' });
assert.equal((await whoAmI(second, renewed.access_token)).status, 401);
assert.equal((await signIn(agent, second)).status, 401);
console.log('Revoked      the existing token stopped working at once');
