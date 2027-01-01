// What a client in any language has to do to talk to BothSigned. Uses only Node.js.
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

export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, jwk: publicKey.export({ format: 'jwk' }) };
}

/** Calls the API as a developer. */
export async function manage(path, body, method = 'POST') {
  const response = await fetch(`${server}/${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  assert.ok(response.ok, `${path}: ${response.status} ${text}`);
  return text === '' ? null : JSON.parse(text);
}

/** Registers a public key. The private key never leaves this program. */
export async function register(agent, replaces) {
  const key = newKey();
  const { payload, type, challenge } = await manage(`v1/agents/${agent.id}/key-challenges`);
  const proof = signed(key, { typ: type }, payload);
  const stored = await manage(`v1/agents/${agent.id}/keys`, {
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

export async function signIn(agent, key) {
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

/** A request signed by an agent. */
export function asAgent(key, token, path, body) {
  const url = `${server}/${path}`;
  const method = body ? 'POST' : 'GET';
  return fetch(url, {
    method,
    headers: {
      authorization: `DPoP ${token}`,
      dpop: dpop(key, method, url, token),
      'content-type': 'application/json',
      // Needed by the addresses below /a2a. The others ignore it.
      'a2a-version': '1.0',
    },
    body: body && JSON.stringify(body),
  });
}
