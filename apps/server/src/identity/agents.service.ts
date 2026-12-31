import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { compactVerify } from 'jose';
import { createHash, randomBytes } from 'node:crypto';
import type { DeveloperPrincipal } from '../platform/access.js';
import {
  isUniqueViolation,
  withOrganization,
  type AgentStatus,
  type Db,
  type Tx,
} from '../platform/database.js';
import { ConfigError } from '../platform/config.js';
import type { PageQuery } from '../platform/validation.js';
import { DATABASE } from '../platform/tokens.js';
import { agentUri } from './agent-uri.js';
import { audit } from './audit.js';
import { parsePublicKey, type ParsedKey } from './public-key.js';
import { PUBLIC_URL } from './tokens.js';

const CHALLENGE_MS = 5 * 60_000;
const MAX_USABLE_KEYS = 5;
export const KEY_PROOF_TYPE = 'bothsigned-key-proof+jws';

const AGENT = ['id', 'name', 'status', 'created_at'] as const;
const KEY = [
  'key_id',
  'public_jwk',
  'valid_from',
  'expires_at',
  'revoked_at',
  'revocation_reason',
] as const;
const nonceHash = (nonce: string) => createHash('sha256').update(nonce).digest();

export interface RegisterKeyInput {
  publicKey: unknown;
  challenge: string;
  proof: string;
  replaces?: { keyId: string; overlapSeconds: number } | undefined;
}

@Injectable()
export class AgentsService implements OnApplicationBootstrap {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.checkPublicUrl(this.db);
    } catch (error) {
      // During a database outage the server still starts. Creating an agent checks again.
      if (error instanceof ConfigError) throw error;
    }
  }

  /** The address is part of every agent's ID, so changing it would break all of them. */
  private async checkPublicUrl(db: Db | Tx): Promise<void> {
    const saved = await db
      .selectFrom('identity.deployment')
      .select('public_url')
      .executeTakeFirst();
    if (saved && saved.public_url !== this.publicUrl) {
      throw new ConfigError(
        `PUBLIC_URL is ${this.publicUrl}, but agents were already registered under ` +
          `${saved.public_url}. Changing it would break their IDs. Set it back to that address.`,
      );
    }
  }

  create(caller: DeveloperPrincipal, name: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      // Fixed by the first agent, so the address can still be changed before that.
      await tx
        .insertInto('identity.deployment')
        .values({ public_url: this.publicUrl })
        .onConflict((c) => c.doNothing())
        .execute();
      await this.checkPublicUrl(tx);
      const agent = await tx
        .insertInto('identity.agent')
        .values({ organization_id: caller.organizationId, name })
        .returning(AGENT)
        .executeTakeFirstOrThrow();
      await audit(tx, caller, 'agent.created', agent.id);
      return this.present(caller.organizationId, agent);
    });
  }

  async list(caller: DeveloperPrincipal, page: PageQuery) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.agent')
        .select(AGENT)
        .$if(page.after !== undefined, (q) => q.where('id', '>', page.after ?? ''))
        .orderBy('id')
        .limit(page.limit)
        .execute(),
    );
    return rows.map((a) => this.present(caller.organizationId, a));
  }

  get(caller: { organizationId: string }, agentId: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => ({
      ...this.present(caller.organizationId, await findAgent(tx, agentId)),
      keys: await tx
        .selectFrom('identity.agent_key')
        .select(KEY)
        .where('agent_id', '=', agentId)
        .orderBy('valid_from')
        .execute(),
    }));
  }

  /**
   * What anyone may see: enough to check who an agent is and whether a key was valid at some time.
   * Internal names and revocation reasons are left out.
   */
  async publicIdentity(organizationId: string, agentId: string) {
    return withOrganization(this.db, organizationId, async (tx) => {
      const agent = await findAgent(tx, agentId);
      const organization = await tx
        .selectFrom('identity.organization')
        .select(['id', 'name', 'status'])
        .executeTakeFirstOrThrow();
      const domains = await tx
        .selectFrom('identity.verified_domain')
        .select('domain')
        .where('organization_id', '=', organizationId)
        .orderBy('domain')
        .execute();
      const keys = await tx
        .selectFrom('identity.agent_key')
        .select(['key_id', 'public_jwk', 'valid_from', 'expires_at', 'revoked_at'])
        .where('agent_id', '=', agentId)
        .orderBy('valid_from')
        .execute();
      return {
        id: agentUri(this.publicUrl, organizationId, agentId),
        status: organization.status === 'active' ? agent.status : 'suspended',
        // The operator of this deployment entered the name. Only the domains have been checked.
        organization: {
          id: organization.id,
          name: organization.name,
          verified_domains: domains.map((d) => d.domain),
        },
        keys,
      };
    });
  }

  /** Part of a caller's transaction. Changes to one agent then happen one after another. */
  async lockForChange(tx: Tx, agentId: string): Promise<void> {
    const agent = await findAgent(tx, agentId, true);
    if (agent.status === 'revoked') throw new ConflictException('This agent is revoked');
  }

  async setStatus(caller: DeveloperPrincipal, agentId: string, status: AgentStatus) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const agent = await findAgent(tx, agentId, true);
      if (agent.status === 'revoked') {
        throw new ConflictException('A revoked agent cannot be changed');
      }
      await tx.updateTable('identity.agent').set({ status }).where('id', '=', agentId).execute();
      await audit(tx, caller, `agent.${status}`, agentId);
      return this.present(caller.organizationId, { ...agent, status });
    });
  }

  /** The caller must sign this value with the new key, to prove it holds the private half. */
  async createChallenge(caller: DeveloperPrincipal, agentId: string) {
    const challenge = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + CHALLENGE_MS);
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const agent = await findAgent(tx, agentId, true);
      if (agent.status === 'revoked') throw new ConflictException('This agent is revoked');
      await tx
        .deleteFrom('identity.key_challenge')
        .where('agent_id', '=', agentId)
        .where('expires_at', '<', new Date())
        .execute();
      await tx
        .insertInto('identity.key_challenge')
        .values({
          organization_id: caller.organizationId,
          agent_id: agentId,
          nonce_hash: nonceHash(challenge),
          expires_at: expiresAt,
        })
        .execute();
      return {
        challenge,
        expiresAt,
        // Naming the agent stops a proof made for one agent from being used for another.
        payload: this.proofPayload(caller.organizationId, agentId, challenge),
        type: KEY_PROOF_TYPE,
      };
    });
  }

  async registerKey(caller: DeveloperPrincipal, agentId: string, input: RegisterKeyInput) {
    const key = readKey(input.publicKey);
    const payload = this.proofPayload(caller.organizationId, agentId, input.challenge);
    if (!(await isValidProof(key, input.proof, payload))) {
      throw new BadRequestException('The proof is not a valid signature by this key');
    }
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        const agent = await findAgent(tx, agentId, true);
        if (agent.status === 'revoked') throw new ConflictException('This agent is revoked');
        // Deleting makes the challenge single-use, even for simultaneous requests.
        const used = await tx
          .deleteFrom('identity.key_challenge')
          .where('agent_id', '=', agentId)
          .where('nonce_hash', '=', nonceHash(input.challenge))
          .where('expires_at', '>', new Date())
          .returning('id')
          .executeTakeFirst();
        if (!used) throw new BadRequestException('The challenge is unknown, used or expired');

        if (input.replaces) await retireKey(tx, agentId, input.replaces);
        const usable = await tx
          .selectFrom('identity.agent_key')
          .select('id')
          .where('agent_id', '=', agentId)
          .where('revoked_at', 'is', null)
          .where((w) => w.or([w('expires_at', 'is', null), w('expires_at', '>', new Date())]))
          .execute();
        if (usable.length >= MAX_USABLE_KEYS) {
          throw new ConflictException(`An agent can have at most ${MAX_USABLE_KEYS} usable keys`);
        }
        const row = await tx
          .insertInto('identity.agent_key')
          .values({
            organization_id: caller.organizationId,
            agent_id: agentId,
            key_id: key.keyId,
            public_jwk: JSON.stringify(key.jwk),
          })
          .returning(KEY)
          .executeTakeFirstOrThrow();
        await audit(tx, caller, input.replaces ? 'agent_key.rotated' : 'agent_key.added', agentId, {
          keyId: key.keyId,
          ...(input.replaces ? { replaces: input.replaces.keyId } : {}),
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('This key has already been registered. Create a new one');
      }
      throw error;
    }
  }

  /** Permanent and immediate. Access tokens obtained with the key stop working too. */
  async revokeKey(caller: DeveloperPrincipal, agentId: string, keyId: string, reason: string) {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const revoked = await tx
        .updateTable('identity.agent_key')
        .set({ revoked_at: new Date(), revocation_reason: reason })
        .where('agent_id', '=', agentId)
        .where('key_id', '=', keyId)
        .where('revoked_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!revoked) throw new NotFoundException('Key not found or already revoked');
      await audit(tx, caller, 'agent_key.revoked', agentId, { keyId });
    });
  }

  /** Returns the key only if the key, its agent and its organization can all be used now. */
  async findUsableKey(
    organizationId: string,
    agentId: string,
    keyId: string,
  ): Promise<ParsedKey | null> {
    const now = new Date();
    const row = await withOrganization(this.db, organizationId, (tx) =>
      tx
        .selectFrom('identity.agent_key as k')
        .innerJoin('identity.agent as a', 'a.id', 'k.agent_id')
        .innerJoin('identity.organization as o', 'o.id', 'k.organization_id')
        .select('k.public_jwk')
        .where('k.agent_id', '=', agentId)
        .where('k.key_id', '=', keyId)
        .where('k.revoked_at', 'is', null)
        .where((w) => w.or([w('k.expires_at', 'is', null), w('k.expires_at', '>', now)]))
        .where('a.status', '=', 'active')
        .where('o.status', '=', 'active')
        .executeTakeFirst(),
    );
    return row ? parsePublicKey(row.public_jwk) : null;
  }

  private proofPayload(organizationId: string, agentId: string, challenge: string): string {
    return `${agentUri(this.publicUrl, organizationId, agentId)}\n${challenge}`;
  }

  private present(
    organizationId: string,
    agent: { id: string; name: string; status: AgentStatus; created_at: Date },
  ) {
    return { ...agent, uri: agentUri(this.publicUrl, organizationId, agent.id) };
  }
}

async function findAgent(tx: Tx, agentId: string, lock = false) {
  const agent = await tx
    .selectFrom('identity.agent')
    .select(AGENT)
    .where('id', '=', agentId)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  // The same answer for "does not exist" and "belongs to someone else".
  if (!agent) throw new NotFoundException('Agent not found');
  return agent;
}

async function retireKey(
  tx: Tx,
  agentId: string,
  { keyId, overlapSeconds }: { keyId: string; overlapSeconds: number },
): Promise<void> {
  const now = Date.now();
  const end = new Date(now + overlapSeconds * 1000);
  const old = await tx
    .selectFrom('identity.agent_key')
    .select(['id', 'expires_at'])
    .where('agent_id', '=', agentId)
    .where('key_id', '=', keyId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  if (!old || (old.expires_at && old.expires_at.getTime() <= now)) {
    throw new BadRequestException('The key to replace is not in use');
  }
  // Rotating again must not extend a key that is already ending.
  if (old.expires_at && old.expires_at <= end) return;
  await tx
    .updateTable('identity.agent_key')
    .set({ expires_at: end })
    .where('id', '=', old.id)
    .execute();
}

function readKey(value: unknown): ParsedKey {
  try {
    return parsePublicKey(value);
  } catch {
    throw new BadRequestException('publicKey must be a public Ed25519 or P-256 key in JWK format');
  }
}

async function isValidProof(key: ParsedKey, proof: string, payload: string): Promise<boolean> {
  try {
    const result = await compactVerify(proof, key.key, { algorithms: key.algorithms });
    return (
      result.protectedHeader.typ === KEY_PROOF_TYPE &&
      Buffer.from(result.payload).equals(Buffer.from(payload))
    );
  } catch {
    return false;
  }
}
