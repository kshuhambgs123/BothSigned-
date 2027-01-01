import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { canonicalBytes, decodeBase64, sha256Hex } from './canonical.js';

const hex = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex characters');
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => v.isWellFormed() && !v.includes('\0'), 'contains invalid characters');

/**
 * Describes one content, such as a file, a criterion or a comment. Statements contain only its
 * commitment: the SHA-256 of this object as canonical JSON. Without the random salt, nobody can
 * find out from a commitment what the content was, so deleting this object is enough to erase it.
 */
export const openingSchema = z.strictObject({
  name: text(200),
  mediaType: z
    .string()
    .max(200)
    .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/, 'must be a media type without parameters'),
  size: z.int().nonnegative(),
  sha256: hex,
  salt: hex.describe('32 random bytes, different for every content'),
  /** Where the content can be found, if not here. Nobody opens it automatically. */
  location: text(2_000).optional(),
});
export type Opening = z.infer<typeof openingSchema>;

/** A content in a bundle. `data` is missing if it is kept somewhere else. */
export const contentSchema = openingSchema.extend({ data: z.base64().optional() });
export type Content = z.infer<typeof contentSchema>;

export const commitmentOf = (opening: Opening): string => sha256Hex(canonicalBytes(opening));

export interface PreparedContent {
  commitment: string;
  opening: Opening;
  content: Content;
}

/** Hashes and salts a content, ready to be named in a statement. */
export function prepareContent(
  bytes: Uint8Array,
  about: { name: string; mediaType: string; location?: string },
  salt: Uint8Array = randomBytes(32),
): PreparedContent {
  const opening = openingSchema.parse({
    ...about,
    size: bytes.byteLength,
    sha256: sha256Hex(bytes),
    salt: Buffer.from(salt).toString('hex'),
  });
  return {
    commitment: commitmentOf(opening),
    opening,
    content: { ...opening, data: Buffer.from(bytes).toString('base64') },
  };
}

/** Separates the description from the data. Throws if the data does not match it. */
export function readContent({ data, ...opening }: Content): {
  commitment: string;
  opening: Opening;
  data: Buffer | undefined;
} {
  const bytes = data === undefined ? undefined : decodeBase64(data);
  if (bytes && !matches(opening, bytes)) throw new TypeError('The data does not match its hash');
  return { commitment: commitmentOf(opening), opening, data: bytes };
}

export const matches = (opening: Pick<Opening, 'size' | 'sha256'>, bytes: Uint8Array): boolean =>
  bytes.byteLength === opening.size && sha256Hex(bytes) === opening.sha256;
