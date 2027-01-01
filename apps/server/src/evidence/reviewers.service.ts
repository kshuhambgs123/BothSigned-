import { verifySignature } from '@bothsigned/evidence';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { developerUri, organizationUri } from '../identity/agent-uri.js';
import { audit } from '../identity/audit.js';
import { parsePublicKey, type ParsedKey } from '../identity/public-key.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { DeveloperPrincipal } from '../platform/access.js';
import { isUniqueViolation, withOrganization, type Db } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { RecordError } from './record-log.js';

const MAX_KEYS = 5;
const KEY = ['key_id', 'created_at', 'revoked_at'] as const;

/** Keys with which people sign verdicts. The private key stays with the person. */
@Injectable()
export class ReviewersService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  /** What a person signs to show that the key is theirs. It is useless anywhere else. */
  private proofText = (caller: DeveloperPrincipal, keyId: string) =>
    `BothSigned reviewer key\n${this.member(caller)}\n${keyId}`;
  private member = (caller: DeveloperPrincipal) =>
    developerUri(this.publicUrl, caller.organizationId, caller.developerId);

  async register(caller: DeveloperPrincipal, publicKey: unknown, proof: string) {
    let key: ParsedKey;
    try {
      key = parsePublicKey(publicKey);
    } catch {
      throw new BadRequestException('publicKey must be an Ed25519 or P-256 public key as JWK');
    }
    const text = this.proofText(caller, key.keyId);
    if (!verifySignature(key.jwk, Buffer.from(text), Buffer.from(proof, 'base64'))) {
      throw new BadRequestException(`The proof must be a signature of: ${JSON.stringify(text)}`);
    }
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        // Registrations of one person take turns, so that the limit holds.
        await tx
          .selectFrom('identity.developer')
          .select('id')
          .where('id', '=', caller.developerId)
          .forUpdate()
          .execute();
        const { active } = await tx
          .selectFrom('evidence.reviewer_key')
          .select(sql<number>`count(*)::int`.as('active'))
          .where('developer_id', '=', caller.developerId)
          .where('revoked_at', 'is', null)
          .executeTakeFirstOrThrow();
        if (active >= MAX_KEYS) throw new ConflictException('Revoke another key first');
        const row = await tx
          .insertInto('evidence.reviewer_key')
          .values({
            key_id: key.keyId,
            organization_id: caller.organizationId,
            developer_id: caller.developerId,
            public_jwk: JSON.stringify(key.jwk),
          })
          .returning(KEY)
          .executeTakeFirstOrThrow();
        await audit(tx, caller, 'reviewer_key.registered', caller.developerId, {
          keyId: key.keyId,
        });
        return this.present(caller, row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This key was already registered');
      throw error;
    }
  }

  async list(caller: DeveloperPrincipal) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('evidence.reviewer_key')
        .select(KEY)
        .where('developer_id', '=', caller.developerId)
        .orderBy('created_at', 'desc')
        .execute(),
    );
    return rows.map((r) => this.present(caller, r));
  }

  /** Permanent. Verdicts that were signed before stay valid. */
  async revoke(caller: DeveloperPrincipal, keyId: string): Promise<void> {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const { numUpdatedRows } = await tx
        .updateTable('evidence.reviewer_key')
        .set({ revoked_at: sql<Date>`now()` })
        .where('key_id', '=', keyId)
        .where('developer_id', '=', caller.developerId)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
      if (numUpdatedRows === 0n) throw new RecordError('not_found', 'You have no such active key');
      await audit(tx, caller, 'reviewer_key.revoked', caller.developerId, { keyId });
    });
  }

  /** `party` is how agreements name this person. */
  private present(
    caller: DeveloperPrincipal,
    row: { key_id: string; created_at: Date; revoked_at: Date | null },
  ) {
    return {
      party: {
        organization: organizationUri(this.publicUrl, caller.organizationId),
        member: this.member(caller),
        keyId: row.key_id,
      },
      created_at: row.created_at,
      revoked_at: row.revoked_at,
    };
  }
}
