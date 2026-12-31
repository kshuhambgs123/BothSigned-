import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { canonicalBytes, sha256Hex } from './canonical.js';

const base64Url = z.string().regex(/^[A-Za-z0-9_-]+$/);

/** Only public members are allowed, so a private key can never be put in a bundle. */
export const publicJwkSchema = z.discriminatedUnion('kty', [
  z.strictObject({ kty: z.literal('OKP'), crv: z.literal('Ed25519'), x: base64Url }),
  z.strictObject({ kty: z.literal('EC'), crv: z.literal('P-256'), x: base64Url, y: base64Url }),
]);
export type PublicJwk = z.infer<typeof publicJwkSchema>;
export type KeyAlgorithm = 'Ed25519' | 'ES256';

export interface Signer {
  readonly keyId: string;
  readonly publicJwk: PublicJwk;
  /** Async so that a KMS can implement it. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** The algorithm follows from the key. It is never read from the message being verified. */
export function algorithmOf(jwk: PublicJwk): KeyAlgorithm {
  return jwk.kty === 'OKP' ? 'Ed25519' : 'ES256';
}

/** RFC 7638 thumbprint, in hex. The ID is derived from the key, so an ID cannot be reassigned. */
export function keyIdOf(jwk: PublicJwk): string {
  return sha256Hex(canonicalBytes(jwk));
}

export function verifySignature(
  jwk: PublicJwk,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    const key = createPublicKey({ key: { ...jwk }, format: 'jwk' });
    return algorithmOf(jwk) === 'Ed25519'
      ? verify(null, message, key, signature)
      : verify('sha256', message, { key, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    // A malformed key or signature is not a valid signature.
    return false;
  }
}

export function signerFromPrivateKey(privateKey: KeyObject): Signer {
  // Parsing the exported JWK drops nothing silently: unsupported key types throw here.
  const publicJwk = publicJwkSchema.parse(createPublicKey(privateKey).export({ format: 'jwk' }));
  const ed25519 = algorithmOf(publicJwk) === 'Ed25519';
  return {
    keyId: keyIdOf(publicJwk),
    publicJwk,
    sign: (message) =>
      Promise.resolve(
        ed25519
          ? sign(null, message, privateKey)
          : sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
      ),
  };
}

/** Creates an in-memory key. Persisting it safely is the caller's responsibility. */
export function generateSigner(algorithm: KeyAlgorithm = 'Ed25519'): Signer {
  const { privateKey } =
    algorithm === 'Ed25519'
      ? generateKeyPairSync('ed25519')
      : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return signerFromPrivateKey(privateKey);
}
