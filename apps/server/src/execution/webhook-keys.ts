import { Buffer } from 'node:buffer';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import { seal, unseal } from '../platform/sealed.js';

/** What the requester wants to see in each webhook request. */
export interface WebhookSecrets {
  token?: string | undefined;
  authentication?: { scheme: string; credentials?: string | undefined } | undefined;
}
// An Ed25519 private key in PKCS #8 is this prefix and 32 bytes (RFC 8410).
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Both keys come from WEBHOOK_KEY. The signing key is separate from the one for access tokens, so
 * nobody who gets hold of the worker can sign in as an agent.
 */
export class WebhookKeys {
  private readonly signingKey: KeyObject;
  private readonly storageKey: Buffer;
  readonly publicJwk: { kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string; use: 'sig' };

  constructor(secret: Buffer) {
    const derive = (use: string) =>
      Buffer.from(hkdfSync('sha256', secret, '', `bothsigned webhook ${use}`, 32));
    this.storageKey = derive('storage');
    this.signingKey = createPrivateKey({
      key: Buffer.concat([PKCS8, derive('signature')]),
      format: 'der',
      type: 'pkcs8',
    });
    const x = createPublicKey(this.signingKey).export({ format: 'jwk' }).x ?? '';
    // The key ID is the key's thumbprint (RFC 7638).
    const kid = createHash('sha256')
      .update(JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x }))
      .digest('base64url');
    this.publicJwk = { kty: 'OKP', crv: 'Ed25519', x, kid, use: 'sig' };
  }

  /** The headers of Standard Webhooks, with its Ed25519 signature `v1a`. */
  headers(id: string, body: string, now = new Date()): Record<string, string> {
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const signature = sign(null, Buffer.from(`${id}.${timestamp}.${body}`), this.signingKey);
    return {
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1a,${signature.toString('base64')}`,
    };
  }

  /** `taskId` ties the secrets to their task. */
  store(secrets: WebhookSecrets, taskId: string): Buffer {
    return seal(Buffer.from(JSON.stringify(secrets)), taskId, this.storageKey);
  }
  read(data: Buffer, taskId: string): WebhookSecrets {
    return JSON.parse(unseal(data, taskId, this.storageKey).toString()) as WebhookSecrets;
  }
}
