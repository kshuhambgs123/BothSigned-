import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { keyIdOf, publicJwkSchema, type PublicJwk } from '@bothsigned/evidence';
import { sql } from 'kysely';
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import type { Db, Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { ENCRYPTION_KEY } from './tokens.js';

const LOCK_ID = 727_002;
/** Also how long another process may go on accepting a key that was withdrawn. */
const REFRESH_MS = 5_000;
/** Longer than any access token lives, so tokens signed before a rotation stay valid. */
const RETIRE_AFTER_MS = 15 * 60_000;

interface ServerKey {
  kid: string;
  publicJwk: PublicJwk;
  publicKey: KeyObject;
  privateKey: KeyObject;
}

/** AES-256-GCM. The key ID is authenticated too, so rows cannot be swapped in the database. */
export function encryptPrivateKey(key: KeyObject, kid: string, secret: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv).setAAD(Buffer.from(kid));
  const plain = key.export({ type: 'pkcs8', format: 'der' });
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptPrivateKey(data: Buffer, kid: string, secret: Buffer): KeyObject {
  const decipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12), {
    authTagLength: 16,
  })
    .setAAD(Buffer.from(kid))
    .setAuthTag(data.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  return createPrivateKey({ key: plain, format: 'der', type: 'pkcs8' });
}

/** The keys this deployment signs access tokens with. */
@Injectable()
export class ServerKeysService implements OnApplicationBootstrap {
  private keys: ServerKey[] = [];
  private loadedAt = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ENCRYPTION_KEY) private readonly secret: Buffer,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.load();
      if (this.keys.length === 0) await this.rotate({ onlyIfNone: true });
    } catch (cause) {
      // A database outage at startup is reported by the readiness check, and loading is retried.
      if (cause instanceof WrongEncryptionKey) throw cause;
    }
  }

  async signingKey(): Promise<ServerKey> {
    await this.refresh(REFRESH_MS);
    const [newest] = this.keys;
    if (newest) return newest;
    await this.rotate({ onlyIfNone: true });
    if (!this.keys[0]) throw new Error('No server signing key is available');
    return this.keys[0];
  }

  /** Looks again when a key is unknown, because another process may have rotated. */
  async findPublicKey(kid: string): Promise<KeyObject | null> {
    const find = () => this.keys.find((k) => k.kid === kid)?.publicKey ?? null;
    await this.refresh(REFRESH_MS);
    if (find()) return find();
    await this.refresh(1_000);
    return find();
  }

  async publicKeys(): Promise<PublicJwk[]> {
    await this.signingKey();
    return this.keys.map((k) => k.publicJwk);
  }

  /**
   * Adds a new signing key. The old ones stay valid for a while, unless `withdrawOld` is set
   * because they may have leaked. Old keys are never decrypted here, so withdrawing them also
   * allows KEY_ENCRYPTION_KEY to be changed.
   */
  async rotate({ onlyIfNone = false, withdrawOld = false } = {}): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(${LOCK_ID})`.execute(tx);
      if (onlyIfNone && (await activeKeys(tx)).length > 0) return;
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const jwk = publicJwkSchema.parse(publicKey.export({ format: 'jwk' }));
      const kid = keyIdOf(jwk);
      await tx
        .updateTable('identity.server_key')
        .set({ retire_at: new Date(Date.now() + (withdrawOld ? 0 : RETIRE_AFTER_MS)) })
        .where((w) =>
          withdrawOld
            ? w.or([w('retire_at', 'is', null), w('retire_at', '>', new Date())])
            : w('retire_at', 'is', null),
        )
        .execute();
      await tx
        .insertInto('identity.server_key')
        .values({
          kid,
          public_jwk: JSON.stringify(jwk),
          encrypted_private_key: encryptPrivateKey(privateKey, kid, this.secret),
        })
        .execute();
    });
    await this.load();
  }

  private async refresh(maxAgeMs: number): Promise<void> {
    if (Date.now() - this.loadedAt > maxAgeMs) await this.load();
  }

  private async load(): Promise<void> {
    const rows = await activeKeys(this.db);
    this.keys = rows.map((row) => {
      try {
        return {
          kid: row.kid,
          publicJwk: row.public_jwk,
          publicKey: createPublicKey({ key: { ...row.public_jwk }, format: 'jwk' }),
          privateKey: decryptPrivateKey(row.encrypted_private_key, row.kid, this.secret),
        };
      } catch {
        throw new WrongEncryptionKey(
          'KEY_ENCRYPTION_KEY does not match the keys stored in the database',
        );
      }
    });
    this.loadedAt = Date.now();
  }
}

export class WrongEncryptionKey extends Error {}

const activeKeys = (db: Db | Tx) =>
  db
    .selectFrom('identity.server_key')
    .select(['kid', 'public_jwk', 'encrypted_private_key'])
    .where((w) => w.or([w('retire_at', 'is', null), w('retire_at', '>', new Date())]))
    // The key without an end date is the one that signs.
    .orderBy(sql`retire_at is null`, 'desc')
    .orderBy('created_at', 'desc')
    .execute();
