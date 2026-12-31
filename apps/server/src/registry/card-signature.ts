import { canonicalBytes } from '@bothsigned/evidence';
import { decodeProtectedHeader, flattenedVerify } from 'jose';
import type { ParsedKey } from '../identity/public-key.js';
import type { AgentCard } from './agent-card.js';

/** The bytes a card signature covers (A2A 8.4.1). Validation already removed default values. */
export function signedBytes(card: AgentCard): Buffer {
  // JSON leaves out a field that is undefined.
  return canonicalBytes({ ...card, signatures: undefined });
}

export type CardSignature =
  { state: 'verified'; keyId: string } | { state: 'invalid' } | { state: 'none' };

/**
 * Checks signatures made with one of the agent's registered keys. Signatures by other keys are
 * kept but not judged. A `jku` address is ignored, because whoever wrote the card chose it.
 */
export async function checkSignatures(
  card: AgentCard,
  findKey: (keyId: string) => Promise<ParsedKey | null>,
): Promise<CardSignature> {
  const payload = signedBytes(card).toString('base64url');
  let verified: CardSignature = { state: 'none' };
  for (const { protected: header, signature } of card.signatures ?? []) {
    let keyId: string | undefined;
    try {
      keyId = decodeProtectedHeader({ protected: header, signature, payload }).kid;
    } catch {
      return { state: 'invalid' };
    }
    const key = keyId !== undefined && /^[0-9a-f]{64}$/.test(keyId) ? await findKey(keyId) : null;
    if (!key || keyId === undefined) continue;
    try {
      await flattenedVerify({ protected: header, signature, payload }, key.key, {
        algorithms: key.algorithms,
      });
      verified = { state: 'verified', keyId };
    } catch {
      return { state: 'invalid' };
    }
  }
  return verified;
}
