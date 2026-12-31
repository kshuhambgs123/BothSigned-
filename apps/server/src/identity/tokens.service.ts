import { Inject, Injectable } from '@nestjs/common';
import {
  calculateJwkThumbprint,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
  SignJWT,
  type JWTPayload,
} from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import type { AgentPrincipal } from '../platform/access.js';
import { agentUri, parseAgentUri } from './agent-uri.js';
import { AgentsService } from './agents.service.js';
import { parsePublicKey } from './public-key.js';
import { ReplayService } from './replay.service.js';
import { ServerKeysService } from './server-keys.service.js';
import { PUBLIC_URL } from './tokens.js';

export const TOKEN_SECONDS = 300;
const ASSERTION_MAX_SECONDS = 300;
const PROOF_WINDOW_SECONDS = 60;
const CLOCK_SKEW_SECONDS = 5;
const MAX_JWT_LENGTH = 4_096;

/** The message is for the log. Callers only learn that authentication failed. */
export class RejectedCredential extends Error {}
function reject(reason: string): never {
  throw new RejectedCredential(reason);
}

export interface ProofTarget {
  method: string;
  /** The path that was requested, without the query. */
  path: string;
}

@Injectable()
export class TokensService {
  constructor(
    @Inject(PUBLIC_URL) private readonly issuer: string,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ServerKeysService) private readonly serverKeys: ServerKeysService,
    @Inject(ReplayService) private readonly replay: ReplayService,
  ) {}

  /** Checks a client assertion (RFC 7523, as updated by RFC 10070). */
  async authenticateClient(assertion: string): Promise<AgentPrincipal> {
    const { kid } = guard(() => decodeProtectedHeader(limited(assertion)));
    const { sub } = guard(() => decodeJwt(assertion));
    const agent = typeof sub === 'string' ? parseAgentUri(this.issuer, sub) : null;
    if (!agent || typeof kid !== 'string') return reject('assertion names no agent or key');
    const key = await this.agents.findUsableKey(agent.organizationId, agent.agentId, kid);
    if (!key) return reject('key is unknown, expired or revoked, or its agent is not active');

    const payload = await verified(assertion, key.key, {
      algorithms: key.algorithms,
      typ: 'client-authentication+jwt',
      issuer: sub as string,
      subject: sub as string,
      audience: this.issuer,
      requiredClaims: ['exp', 'iat', 'jti'],
      maxTokenAge: ASSERTION_MAX_SECONDS,
    });
    // The audience must be this server alone, or another server could reuse the assertion here.
    if (payload.aud !== this.issuer) return reject('assertion has more than one audience');
    const remaining = (payload.exp ?? 0) - nowSeconds();
    if (remaining > ASSERTION_MAX_SECONDS) return reject('assertion lives too long');
    await this.useOnce(`assertion:${kid}`, payload.jti, remaining + 2 * CLOCK_SKEW_SECONDS + 1);
    return { kind: 'agent', ...agent, keyId: kid };
  }

  /** Issues a token that only works together with the key that signed the DPoP proof. */
  async issue(agent: AgentPrincipal, proofKeyThumbprint: string): Promise<string> {
    const { kid, privateKey } = await this.serverKeys.signingKey();
    const uri = agentUri(this.issuer, agent.organizationId, agent.agentId);
    return new SignJWT({
      client_id: uri,
      key_id: agent.keyId,
      cnf: { jkt: proofKeyThumbprint },
    })
      .setProtectedHeader({ alg: 'Ed25519', typ: 'at+jwt', kid })
      .setIssuer(this.issuer)
      .setSubject(uri)
      .setAudience(this.issuer)
      .setIssuedAt()
      .setExpirationTime(`${TOKEN_SECONDS}s`)
      .setJti(randomUUID())
      .sign(privateKey);
  }

  /** Checks an access token and its proof, then that the agent's key is still usable now. */
  async authenticateToken(
    token: string,
    proof: string | undefined,
    target: ProofTarget,
  ): Promise<AgentPrincipal> {
    const { kid } = guard(() => decodeProtectedHeader(limited(token)));
    const publicKey = typeof kid === 'string' ? await this.serverKeys.findPublicKey(kid) : null;
    if (!publicKey) return reject('token was not signed by a current server key');
    const payload = await verified(token, publicKey, {
      algorithms: ['Ed25519'],
      typ: 'at+jwt',
      issuer: this.issuer,
      audience: this.issuer,
      requiredClaims: ['exp', 'sub', 'cnf', 'key_id'],
    });
    const thumbprint = await this.checkProof(proof, target, token);
    const { cnf, key_id: keyId } = payload as { cnf?: { jkt?: unknown }; key_id?: unknown };
    if (cnf?.jkt !== thumbprint) return reject('token is bound to a different key');

    const agent = parseAgentUri(this.issuer, payload.sub ?? '');
    if (!agent || typeof keyId !== 'string') return reject('token names no agent or key');
    if (!(await this.agents.findUsableKey(agent.organizationId, agent.agentId, keyId))) {
      return reject('key was revoked or expired after the token was issued');
    }
    return { kind: 'agent', ...agent, keyId };
  }

  /** Follows the checklist in RFC 9449 section 4.3. Returns the thumbprint of the proof's key. */
  async checkProof(
    proof: string | undefined,
    target: ProofTarget,
    accessToken?: string,
  ): Promise<string> {
    if (!proof) return reject('DPoP proof is missing');
    const { jwk } = guard(() => decodeProtectedHeader(limited(proof)));
    const key = guard(() => parsePublicKey(jwk));
    const payload = await verified(proof, key.key, {
      algorithms: key.algorithms,
      typ: 'dpop+jwt',
      requiredClaims: ['iat', 'jti', 'htm', 'htu'],
    });
    if (Math.abs(nowSeconds() - (payload.iat ?? 0)) > PROOF_WINDOW_SECONDS) {
      return reject('DPoP proof is too old or from the future');
    }
    if (payload['htm'] !== target.method) return reject('DPoP proof is for another method');
    if (withoutQuery(payload['htu']) !== withoutQuery(`${this.issuer}${target.path}`)) {
      return reject('DPoP proof is for another address');
    }
    if (accessToken !== undefined) {
      const hash = createHash('sha256').update(accessToken).digest('base64url');
      if (payload['ath'] !== hash) return reject('DPoP proof is for another token');
    }
    const thumbprint = await calculateJwkThumbprint(key.jwk);
    await this.useOnce(`dpop:${thumbprint}`, payload.jti, 2 * PROOF_WINDOW_SECONDS + 1);
    return thumbprint;
  }

  private async useOnce(scope: string, jti: unknown, seconds: number): Promise<void> {
    if (typeof jti !== 'string' || jti === '') return reject('jti is not usable');
    if (!(await this.replay.firstUse(scope, jti, seconds))) reject('message was used before');
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function limited(jwt: string): string {
  return jwt.length <= MAX_JWT_LENGTH ? jwt : reject('credential is too long');
}

/** Normal form of an address. Returns null for anything that is not a plain address. */
function withoutQuery(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.username || url.password ? null : `${url.origin}${url.pathname}`;
}

function guard<T>(read: () => T): T {
  try {
    return read();
  } catch {
    return reject('credential cannot be read');
  }
}

async function verified(
  jwt: string,
  key: Parameters<typeof jwtVerify>[1],
  options: NonNullable<Parameters<typeof jwtVerify>[2]>,
): Promise<JWTPayload> {
  try {
    return (await jwtVerify(jwt, key, { clockTolerance: CLOCK_SKEW_SECONDS, ...options })).payload;
  } catch (error) {
    return reject(error instanceof Error ? error.message : 'invalid');
  }
}
