import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypts a secret for storage (AES-256-GCM). `context`, such as the row's ID, is authenticated
 * too, so that encrypted values cannot be swapped between rows in the database.
 */
export function seal(plain: Uint8Array, context: string, secret: Uint8Array): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function unseal(data: Buffer, context: string, secret: Uint8Array): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12), {
    authTagLength: 16,
  })
    .setAAD(Buffer.from(context))
    .setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
}
