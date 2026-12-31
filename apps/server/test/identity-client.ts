import type { NestExpressApplication } from '@nestjs/platform-express';
import { exportJWK, generateKeyPair, CompactSign, SignJWT, type CryptoKey, type JWK } from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import request, { type Response, type Test } from 'supertest';

export const PUBLIC_URL = 'https://bothsigned.test';

export interface Keys {
  privateKey: CryptoKey;
  jwk: JWK;
  alg: 'Ed25519' | 'ES256';
}
export async function newKeys(alg: Keys['alg'] = 'Ed25519'): Promise<Keys> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  return { privateKey, jwk: await exportJWK(publicKey), alg };
}

type Json = Record<string, unknown>;
const now = () => Math.floor(Date.now() / 1000);

export function dpop(
  keys: Keys,
  method: string,
  path: string,
  token?: string,
  change: { claims?: Json; header?: Json } = {},
) {
  return new SignJWT({
    htm: method,
    htu: `${PUBLIC_URL}${path}`,
    iat: now(),
    jti: randomUUID(),
    ...(token ? { ath: createHash('sha256').update(token).digest('base64url') } : {}),
    ...change.claims,
  })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: keys.alg, jwk: keys.jwk, ...change.header })
    .sign(keys.privateKey);
}

export interface TestAgent {
  id: string;
  uri: string;
  keyId: string;
  keys: Keys;
}

export function assertion(
  agent: Pick<TestAgent, 'uri' | 'keyId' | 'keys'>,
  change: { claims?: Json; header?: Json } = {},
) {
  return new SignJWT({
    iss: agent.uri,
    sub: agent.uri,
    aud: PUBLIC_URL,
    iat: now(),
    exp: now() + 60,
    jti: randomUUID(),
    ...change.claims,
  })
    .setProtectedHeader({
      typ: 'client-authentication+jwt',
      alg: agent.keys.alg,
      kid: agent.keyId,
      ...change.header,
    })
    .sign(agent.keys.privateKey);
}

/** Talks to the API the way a separate program would. */
export class Client {
  constructor(
    private readonly app: NestExpressApplication,
    private readonly apiKey?: string,
  ) {}

  private with(test: Test) {
    return this.apiKey ? test.set('authorization', `Bearer ${this.apiKey}`) : test;
  }
  get(path: string) {
    return this.with(request(this.app.getHttpServer()).get(path));
  }
  post(path: string, body: object = {}) {
    return this.with(request(this.app.getHttpServer()).post(path)).send(body);
  }
  put(path: string, body: object) {
    return this.with(request(this.app.getHttpServer()).put(path)).send(body);
  }
  delete(path: string) {
    return this.with(request(this.app.getHttpServer()).delete(path));
  }

  async createAgent(alg?: Keys['alg']): Promise<TestAgent> {
    const { body }: { body: unknown } = await this.post('/v1/agents', {
      name: 'Test agent',
    }).expect(201);
    const agent = body as { id: string; uri: string };
    const keys = await newKeys(alg);
    const added = await this.addKey(agent.id, keys);
    if (added.status !== 201) throw new Error(added.text);
    return { ...agent, keys, keyId: (added.body as { key_id: string }).key_id };
  }

  async prove(agentId: string, keys: Keys) {
    const { body }: { body: unknown } = await this.post(
      `/v1/agents/${agentId}/key-challenges`,
    ).expect(201);
    const { challenge, payload, type } = body as Record<string, string>;
    const proof = await new CompactSign(new TextEncoder().encode(payload))
      .setProtectedHeader({ alg: keys.alg, typ: type! })
      .sign(keys.privateKey);
    return { publicKey: keys.jwk, challenge, proof };
  }

  async addKey(agentId: string, keys: Keys, extra: object = {}): Promise<Response> {
    return this.post(`/v1/agents/${agentId}/keys`, {
      ...(await this.prove(agentId, keys)),
      ...extra,
    });
  }

  requestToken(clientAssertion: string, proof?: string) {
    const test = request(this.app.getHttpServer()).post('/oauth/token').type('form');
    if (proof) test.set('dpop', proof);
    return test.send({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: clientAssertion,
    });
  }

  async signIn(agent: TestAgent, dpopKeys = agent.keys): Promise<string> {
    const res = await this.requestToken(
      await assertion(agent),
      await dpop(dpopKeys, 'POST', '/oauth/token'),
    );
    if (res.status !== 200) throw new Error(res.text);
    return (res.body as { access_token: string }).access_token;
  }

  whoAmI(token: string, proof?: string, scheme = 'DPoP') {
    const test = request(this.app.getHttpServer())
      .get('/v1/agent')
      .set('authorization', `${scheme} ${token}`);
    return proof ? test.set('dpop', proof) : test;
  }
}
