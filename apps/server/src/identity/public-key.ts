import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import { keyIdOf, publicJwkSchema, type PublicJwk } from '@bothsigned/evidence';

export interface ParsedKey {
  jwk: PublicJwk;
  keyId: string;
  key: KeyObject;
  /** Taken from the key itself, never from the message being checked. */
  algorithms: string[];
}

/**
 * Reads an untrusted public key. Exporting it again gives one standard spelling, so the same key
 * cannot be registered twice under two IDs. Throws if the key is private, invalid or unsupported.
 */
export function parsePublicKey(value: unknown): ParsedKey {
  if (typeof value !== 'object' || value === null || 'd' in value) {
    throw new TypeError('Not a public key');
  }
  const key = createPublicKey({ key: value as JsonWebKey, format: 'jwk' });
  const jwk = publicJwkSchema.parse(key.export({ format: 'jwk' }));
  return {
    jwk,
    keyId: keyIdOf(jwk),
    key,
    // `EdDSA` is the older name for the same Ed25519 signature.
    algorithms: jwk.kty === 'OKP' ? ['Ed25519', 'EdDSA'] : ['ES256'],
  };
}
