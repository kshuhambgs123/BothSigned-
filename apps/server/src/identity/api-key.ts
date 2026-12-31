import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const PATTERN = /^bsk_([0-9a-f]{32})_([0-9a-f]{32})_([0-9a-f]{64})$/;
const compact = (uuid: string) => uuid.replaceAll('-', '');
const expand = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** The secret has 256 random bits, so a fast hash is enough. Slow hashes are for passwords. */
export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest();
export const newSecret = () => randomBytes(32).toString('hex');
export const sameHash = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export const formatApiKey = (organizationId: string, id: string, secret: string) =>
  `bsk_${compact(organizationId)}_${compact(id)}_${secret}`;

/** The organization inside the key only says where to look. The secret is what proves access. */
export function parseApiKey(text: string) {
  const match = PATTERN.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { organizationId: expand(match[1]), id: expand(match[2]), secret: match[3] };
}
