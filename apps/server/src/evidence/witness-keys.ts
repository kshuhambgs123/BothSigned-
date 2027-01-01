import { signerFromPrivateKey, type Signer } from '@bothsigned/evidence';
import { createPrivateKey, hkdfSync } from 'node:crypto';
import { organizationUri } from '../identity/agent-uri.js';

// An Ed25519 private key in PKCS #8 is this prefix and 32 bytes (RFC 8410).
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * The keys with which this server signs as a witness. Only the worker has them. They are separate
 * from the keys for access tokens and webhooks.
 */
export class WitnessKeys {
  /** The newest key first. */
  readonly signers: readonly Signer[];

  constructor(secrets: readonly string[]) {
    this.signers = secrets.map((secret) => {
      const seed = hkdfSync('sha256', Buffer.from(secret, 'hex'), '', 'bothsigned witness', 32);
      return signerFromPrivateKey(
        createPrivateKey({
          key: Buffer.concat([PKCS8, Buffer.from(seed)]),
          format: 'der',
          type: 'pkcs8',
        }),
      );
    });
  }

  find(keyId: string): Signer | undefined {
    return this.signers.find((s) => s.keyId === keyId);
  }
}

/** How this server appears in agreements. It is an organization of its own. */
export const witnessParty = (publicUrl: string, keyId: string) => ({
  organization: organizationUri(publicUrl, 'witness'),
  member: `${publicUrl}/v1/witness`,
  keyId,
});
