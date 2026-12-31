// Registers an agent, signs in, rotates its key and revokes it.
// Uses only Node.js, to show exactly what a client in any language has to do.
//
//   BOTHSIGNED_API_KEY=bsk_... node examples/agent-sign-in.mjs [server address]
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const server = process.argv[2] ?? 'http://127.0.0.1:3000';
const apiKey = process.env.BOTHSIGNED_API_KEY;
if (!apiKey) throw new Error('Set BOTHSIGNED_API_KEY');

const encode = (value) => Buffer.from(value).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

/** A signed message (compact JWS). */
function signed(key, header, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const input = `${encode(JSON.stringify({ alg: 'Ed25519', ...header }))}.${encode(text)}`;
  return `${input}.${sign(null, Buffer.from(input), key.privateKey).toString('base64url')}`;
}

function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, jwk: publicKey.export({ format: 'jwk' }) };
}

/** Calls the API as a developer. */
async function manage(path, body) {
  const response = await fetch(`${server}/v1/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  assert.ok(response.ok, `${path}: ${response.status} ${text}`);
  return text === '' ? null : JSON.parse(text);
}

/** Registers a public key. The private key never leaves this program. */
async function register(agent, replaces) {
  const key = newKey();
  const { payload, type, challenge } = await manage(`agents/${agent.id}/key-challenges`);
  const proof = signed(key, { typ: type }, payload);
  const stored = await manage(`agents/${agent.id}/keys`, {
    publicKey: key.jwk,
    challenge,
    proof,
    replaces,
  });
  return { ...key, id: stored.key_id };
}

/** Shows that the sender of this one request holds the key. */
function dpop(key, method, url, token) {
  const claims = { htm: method, htu: url, iat: now(), jti: randomUUID() };
  if (token) claims.ath = createHash('sha256').update(token).digest('base64url');
  return signed(key, { typ: 'dpop+jwt', jwk: key.jwk }, claims);
}

async function signIn(agent, key) {
  const { issuer, token_endpoint: url } = await (
    await fetch(`${server}/.well-known/oauth-authorization-server`)
  ).json();
  const assertion = signed(
    key,
    { typ: 'client-authentication+jwt', kid: key.id },
    { iss: agent.uri, sub: agent.uri, aud: issuer, iat: now(), exp: now() + 60, jti: randomUUID() },
  );
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      dpop: dpop(key, 'POST', url),
    },
    body: `grant_type=client_credentials&client_assertion_type=${encodeURIComponent(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    )}&client_assertion=${assertion}`,
  });
  return { status: response.status, ...(await response.json()) };
}

async function whoAmI(key, token) {
  const url = `${server}/v1/agent`;
  return fetch(url, {
    headers: { authorization: `DPoP ${token}`, dpop: dpop(key, 'GET', url, token) },
  });
}

const agent = await manage('agents', { name: 'Example agent' });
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

await manage(`agents/${agent.id}/keys/${second.id}/revoke`, { reason: 'End of the example' });
assert.equal((await whoAmI(second, renewed.access_token)).status, 401);
assert.equal((await signIn(agent, second)).status, 401);
console.log('Revoked      the existing token stopped working at once');
