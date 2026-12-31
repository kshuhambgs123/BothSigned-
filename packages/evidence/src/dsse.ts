import { z } from 'zod';
import { decodeBase64 } from './canonical.js';
import type { Signer } from './keys.js';

export const envelopeSchema = z.strictObject({
  payloadType: z.string().min(1).max(200),
  payload: z.string(),
  signatures: z
    .array(z.strictObject({ keyid: z.string().regex(/^[0-9a-f]{64}$/), sig: z.string().min(1) }))
    .min(1)
    .max(16),
});
export type Envelope = z.infer<typeof envelopeSchema>;

/** DSSE v1 pre-authentication encoding: the exact bytes that get signed. */
export function preAuthEncoding(payloadType: string, payload: Uint8Array): Buffer {
  const header = `DSSEv1 ${Buffer.byteLength(payloadType)} ${payloadType} ${payload.byteLength} `;
  return Buffer.concat([Buffer.from(header, 'utf8'), payload]);
}

export async function signEnvelope(
  payloadType: string,
  payload: Uint8Array,
  signer: Signer,
): Promise<Envelope> {
  const signature = await signer.sign(preAuthEncoding(payloadType, payload));
  return {
    payloadType,
    payload: Buffer.from(payload).toString('base64'),
    signatures: [{ keyid: signer.keyId, sig: Buffer.from(signature).toString('base64') }],
  };
}

/** Adds a signature over the same bytes. The caller must have checked the content first. */
export async function countersignEnvelope(envelope: Envelope, signer: Signer): Promise<Envelope> {
  if (envelope.signatures.some((s) => s.keyid === signer.keyId)) {
    throw new Error('This key has already signed the envelope');
  }
  const message = preAuthEncoding(envelope.payloadType, decodeBase64(envelope.payload));
  const signature = await signer.sign(message);
  return {
    ...envelope,
    signatures: [
      ...envelope.signatures,
      { keyid: signer.keyId, sig: Buffer.from(signature).toString('base64') },
    ],
  };
}
