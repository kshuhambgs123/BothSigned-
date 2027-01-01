import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalBytes, decodeBase64 } from './canonical.js';
import { envelopeSchema, preAuthEncoding, type Envelope } from './dsse.js';
import { verifySignature, type PublicJwk } from './keys.js';

/**
 * A Merkle tree as in RFC 9162, section 2.1. Each entry is one signature the server accepted. Short
 * proofs show that an entry is in the tree, and that a later tree only added to an earlier one.
 */
export interface LogEntry {
  /** SHA-256 of the signed statement. */
  statement: string;
  keyId: string;
}
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const path = z.array(digest).max(64);
const count = z.int().nonnegative();

const hash = (...parts: Uint8Array[]) => {
  const h = createHash('sha256');
  for (const part of parts) h.update(part);
  return h.digest();
};
const LEAF = Buffer.of(0);
const NODE = Buffer.of(1);
export const leafHash = ({ statement, keyId }: LogEntry): Buffer =>
  hash(LEAF, canonicalBytes({ keyId, statement }));
export const nodeHash = (left: Uint8Array, right: Uint8Array): Buffer => hash(NODE, left, right);
export const EMPTY_ROOT = hash();

/** The subtree of 2^level entries that starts at entry index * 2^level. */
export interface NodeId {
  level: number;
  index: number;
}

/** The complete subtrees that cover `size` entries from `start`, from left to right. */
export function rangeNodes(start: number, size: number): NodeId[] {
  const nodes: NodeId[] = [];
  let [at, left] = [start, size];
  while (left > 0) {
    const level = Math.floor(Math.log2(left));
    nodes.push({ level, index: at / 2 ** level });
    at += 2 ** level;
    left -= 2 ** level;
  }
  return nodes;
}
/** The hash of a range, from the hashes of `rangeNodes`. */
export const foldRange = (hashes: readonly Uint8Array[]): Buffer =>
  hashes.length === 0
    ? EMPTY_ROOT
    : Buffer.from(hashes.reduceRight((right, left) => nodeHash(left, right)));

/** The largest power of two below `size`. */
const splitOf = (size: number) => 2 ** Math.ceil(Math.log2(size) - 1);

/** The ranges whose hashes prove that entry `index` is in the tree of `size` entries. */
export function inclusionRanges(index: number, size: number): NodeId[][] {
  const build = (at: number, start: number, n: number): NodeId[][] => {
    if (n <= 1) return [];
    const k = splitOf(n);
    return at < k
      ? [...build(at, start, k), rangeNodes(start + k, n - k)]
      : [...build(at - k, start + k, n - k), rangeNodes(start, k)];
  };
  return build(index, 0, size);
}

/** The ranges whose hashes prove that the tree of `second` entries extends the one of `first`. */
export function consistencyRanges(first: number, second: number): NodeId[][] {
  const build = (m: number, start: number, n: number, whole: boolean): NodeId[][] => {
    if (m === n) return whole ? [] : [rangeNodes(start, n)];
    const k = splitOf(n);
    return m <= k
      ? [...build(m, start, k, whole), rangeNodes(start + k, n - k)]
      : [...build(m - k, start + k, n - k, false), rangeNodes(start, k)];
  };
  return first === 0 ? [] : build(first, 0, second, true);
}

const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const half = (n: number) => Math.floor(n / 2);
const odd = (n: number) => n % 2 === 1;

/** RFC 9162, section 2.1.3.2. */
export function includes(
  leaf: Uint8Array,
  index: number,
  size: number,
  proof: readonly string[],
  root: string,
): boolean {
  if (index >= size) return false;
  let [fn, sn] = [index, size - 1];
  let r = leaf;
  for (const p of proof) {
    if (sn === 0) return false;
    const sibling = Buffer.from(p, 'hex');
    if (odd(fn) || fn === sn) {
      r = nodeHash(sibling, r);
      while (!odd(fn) && fn !== 0) [fn, sn] = [half(fn), half(sn)];
    } else {
      r = nodeHash(r, sibling);
    }
    [fn, sn] = [half(fn), half(sn)];
  }
  return sn === 0 && hexOf(r) === root;
}

/** RFC 9162, section 2.1.4.2. */
function extendsTree(
  first: { size: number; root: string },
  second: { size: number; root: string },
  proof: readonly string[],
): boolean {
  if (first.size > second.size) return false;
  if (first.size === second.size) return proof.length === 0 && first.root === second.root;
  if (first.size === 0) return proof.length === 0 && first.root === EMPTY_ROOT.toString('hex');
  const nodes = [...proof];
  // A tree whose size is a power of two is itself the first node.
  if (Number.isInteger(Math.log2(first.size))) nodes.unshift(first.root);
  const start = nodes.shift();
  if (start === undefined) return false;
  let [fn, sn] = [first.size - 1, second.size - 1];
  while (odd(fn)) [fn, sn] = [half(fn), half(sn)];
  let fr: Uint8Array = Buffer.from(start, 'hex');
  let sr = fr;
  for (const node of nodes) {
    if (sn === 0) return false;
    const c = Buffer.from(node, 'hex');
    if (odd(fn) || fn === sn) {
      fr = nodeHash(c, fr);
      sr = nodeHash(c, sr);
      while (!odd(fn) && fn !== 0) [fn, sn] = [half(fn), half(sn)];
    } else {
      sr = nodeHash(sr, c);
    }
    [fn, sn] = [half(fn), half(sn)];
  }
  return sn === 0 && hexOf(fr) === first.root && hexOf(sr) === second.root;
}

export const CHECKPOINT_TYPE = 'application/vnd.bothsigned.checkpoint+json';
export const checkpointSchema = z.strictObject({
  /** The address of the server whose log this is. */
  origin: z.string().min(1).max(300),
  size: count,
  root: digest,
  issuedAt: z.iso.datetime(),
});
export type Checkpoint = z.infer<typeof checkpointSchema>;

/** The checkpoint in an envelope, or null unless it is signed by this key. */
export function openCheckpoint(envelope: unknown, key: PublicJwk, keyId: string) {
  try {
    const { payloadType, payload, signatures } = envelopeSchema.parse(envelope);
    if (payloadType !== CHECKPOINT_TYPE) return null;
    const bytes = decodeBase64(payload);
    const message = preAuthEncoding(payloadType, bytes);
    const signed = signatures.some(
      (s) => s.keyid === keyId && verifySignature(key, message, decodeBase64(s.sig)),
    );
    const json: unknown = JSON.parse(bytes.toString('utf8'));
    return signed && canonicalBytes(json).equals(bytes) ? checkpointSchema.parse(json) : null;
  } catch {
    return null;
  }
}

/** Where the signatures of a record are in the log, as part of a bundle. */
export const logProofSchema = z.strictObject({
  checkpoint: envelopeSchema,
  entries: z
    .array(z.strictObject({ statement: digest, keyId: digest, index: count, path }))
    .max(2_000),
});
export type LogProof = z.infer<typeof logProofSchema>;

export const consistencySchema = z.strictObject({ first: count, second: count, path });
export type Consistency = z.infer<typeof consistencySchema>;

export type LogComparison =
  | { result: 'extended' | 'same'; added: number }
  | { result: 'rewritten' | 'unreadable'; reason: string };

/**
 * Compares a checkpoint you kept with a later one. `rewritten` means that the server changed or
 * removed something it had confirmed before, or that the proof belongs to other checkpoints.
 */
export function compareCheckpoints(
  earlier: Envelope,
  later: Envelope,
  proof: Consistency,
  key: PublicJwk,
  keyId: string,
): LogComparison {
  const first = openCheckpoint(earlier, key, keyId);
  const second = openCheckpoint(later, key, keyId);
  if (!first || !second) {
    const which = first ? 'later' : 'earlier';
    return { result: 'unreadable', reason: `The ${which} checkpoint is not signed by this key` };
  }
  if (first.origin !== second.origin) {
    return { result: 'unreadable', reason: 'The checkpoints are from different servers' };
  }
  if (proof.first !== first.size || proof.second !== second.size) {
    return { result: 'unreadable', reason: 'The proof is for other checkpoints' };
  }
  if (first.size > second.size) return { result: 'rewritten', reason: 'The log became shorter' };
  if (!extendsTree(first, second, proof.path)) {
    return { result: 'rewritten', reason: 'The later log does not contain the earlier one' };
  }
  const added = second.size - first.size;
  return { result: added === 0 ? 'same' : 'extended', added };
}
