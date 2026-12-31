import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentUri, parseAgentUri } from '../src/identity/agent-uri.js';
import { formatApiKey, newSecret, parseApiKey } from '../src/identity/api-key.js';
import { parsePublicKey } from '../src/identity/public-key.js';
import { decryptPrivateKey, encryptPrivateKey } from '../src/identity/server-keys.service.js';
import { hasPermission } from '../src/platform/access.js';

describe('agent IDs', () => {
  const [org, agent] = [randomUUID(), randomUUID()];
  const base = 'https://a.example';
  it('can be read back', () => {
    expect(parseAgentUri(base, agentUri(base, org, agent))).toEqual({
      organizationId: org,
      agentId: agent,
    });
  });
  it.each([
    agentUri('https://b.example', org, agent),
    agentUri('https://a.example.evil.test', org, agent),
    `${agentUri(base, org, agent)}/x`,
    `${agentUri(base, org, agent)}?x`,
    agentUri(base, org, agent).toUpperCase(),
    agentUri(base, org, '../../x'),
    '',
  ])('refuses %s', (uri) => {
    expect(parseAgentUri(base, uri)).toBeNull();
  });
});

describe('API key format', () => {
  it('can be read back, and accepts nothing around it', () => {
    const [org, id, secret] = [randomUUID(), randomUUID(), newSecret()];
    const text = formatApiKey(org, id, secret);
    expect(parseApiKey(text)).toEqual({ organizationId: org, id, secret });
    for (const bad of [`${text}0`, ` ${text}`, `${text}\n`, text.toUpperCase(), 'bsk___', '']) {
      expect(parseApiKey(bad)).toBeNull();
    }
  });
});

describe('public keys', () => {
  it('gives the same ID whatever extra fields the sender adds', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const jwk = publicKey.export({ format: 'jwk' });
    const plain = parsePublicKey(jwk);
    const extra = parsePublicKey({ ...jwk, kid: 'admin', alg: 'none', use: 'enc' });
    expect(extra.keyId).toBe(plain.keyId);
    expect(extra.jwk).toEqual(plain.jwk);
  });
  it.each([
    ['private', generateKeyPairSync('ed25519').privateKey],
    ['RSA', generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey],
    ['P-384', generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey],
    ['X25519', generateKeyPairSync('x25519').publicKey],
  ])('refuses a key that is %s', (_name, key) => {
    expect(() => parsePublicKey(key.export({ format: 'jwk' }))).toThrow();
  });
});

describe('encryption of server keys', () => {
  const secret = randomBytes(32);
  const { privateKey } = generateKeyPairSync('ed25519');
  const stored = encryptPrivateKey(privateKey, 'key-1', secret);
  it('can be reversed only with the same secret, key ID and data', () => {
    expect(decryptPrivateKey(stored, 'key-1', secret).equals(privateKey)).toBe(true);
    expect(() => decryptPrivateKey(stored, 'key-2', secret)).toThrow();
    expect(() => decryptPrivateKey(stored, 'key-1', randomBytes(32))).toThrow();
    for (let i = 0; i < stored.length; i++) {
      const changed = Buffer.from(stored);
      changed[i]! ^= 1;
      expect(() => decryptPrivateKey(changed, 'key-1', secret)).toThrow();
    }
  });
});

it('gives rights by role', () => {
  const rights = (role: 'owner' | 'admin' | 'member') =>
    (['organization:read', 'agents:manage', 'audit:read', 'developers:manage'] as const).filter(
      (p) => hasPermission(role, p),
    ).length;
  expect([rights('owner'), rights('admin'), rights('member')]).toEqual([4, 3, 1]);
});
