import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  compareCheckpoints,
  consistencyRanges,
  generateSigner,
  inclusionRanges,
  type Envelope,
} from '../src/index.js';
import { includes } from '../src/log.js';
import { checkpoint, treeOf } from './fixtures.js';

const sha = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest();
const leaf = (data: Buffer) => sha(Buffer.of(0), data);
const some = (n: number) => Array.from({ length: n }, (_, i) => leaf(Buffer.from(`entry ${i}`)));

/** The definition of the tree hash in RFC 9162, section 2.1.1, word for word. */
function definition(leaves: Buffer[]): Buffer {
  if (leaves.length === 0) return sha();
  if (leaves.length === 1) return leaves[0]!;
  let k = 1;
  while (k * 2 < leaves.length) k *= 2;
  return sha(Buffer.of(1), definition(leaves.slice(0, k)), definition(leaves.slice(k)));
}

it('computes the roots published with Certificate Transparency', () => {
  const inputs = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657'];
  inputs.push('606162636465666768696a6b6c6d6e6f');
  const leaves = inputs.map((h) => leaf(Buffer.from(h, 'hex')));
  expect(treeOf(leaves.slice(0, 1)).root).toBe(
    '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d',
  );
  expect(treeOf(leaves).root).toBe(
    '5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328',
  );
});

it('gives the root of the definition for every size up to 70', () => {
  for (let n = 0; n <= 70; n++) {
    expect(treeOf(some(n)).root, `size ${n}`).toBe(definition(some(n)).toString('hex'));
  }
});

it('proves every entry of every tree up to 40, and only at its own position', () => {
  for (let n = 1; n <= 40; n++) {
    const leaves = some(n);
    const tree = treeOf(leaves);
    for (let i = 0; i < n; i++) {
      const path = inclusionRanges(i, n).map((r) => tree.hashOf(r));
      expect(includes(leaves[i]!, i, n, path, tree.root), `${i} of ${n}`).toBe(true);
      for (let j = 0; j <= n; j++) {
        if (j !== i) expect(includes(leaves[i]!, j, n, path, tree.root)).toBe(false);
      }
    }
  }
});

describe('comparing checkpoints', () => {
  const witness = generateSigner();
  const proofOf = (first: number, second: number) => ({
    first,
    second,
    path: consistencyRanges(first, second).map((r) => treeOf(some(second)).hashOf(r)),
  });
  const compare = (a: Envelope, b: Envelope, proof: ReturnType<typeof proofOf>) =>
    compareCheckpoints(a, b, proof, witness.publicJwk, witness.keyId);
  const at = (n: number) => checkpoint(treeOf(some(n)), witness);

  it('confirms that a log only grew, for all sizes up to 24', async () => {
    const points = await Promise.all(Array.from({ length: 25 }, (_, n) => at(n)));
    for (let m = 0; m <= 24; m++) {
      for (let n = m; n <= 24; n++) {
        expect(compare(points[m]!, points[n]!, proofOf(m, n)), `${m} to ${n}`).toEqual({
          result: m === n ? 'same' : 'extended',
          added: n - m,
        });
      }
    }
  });

  it('exposes a log that was rewritten, with any entry and any sizes', async () => {
    for (let m = 1; m <= 9; m++) {
      for (let n = m; n <= 12; n++) {
        for (let changed = 0; changed < m; changed++) {
          const leaves = some(n);
          leaves[changed] = leaf(Buffer.from('something else'));
          const tree = treeOf(leaves);
          const path = consistencyRanges(m, n).map((r) => tree.hashOf(r));
          const later = await checkpoint(tree, witness);
          const answer = compare(await at(m), later, { first: m, second: n, path });
          expect(answer.result, `${m} to ${n}, entry ${changed}`).toBe('rewritten');
        }
      }
    }
  });

  it('exposes a log that became shorter', async () => {
    const proof = { first: 5, second: 3, path: [] };
    expect(compare(await at(5), await at(3), proof).result).toBe('rewritten');
  });

  it('refuses checkpoints of others, of another server, or with another proof', async () => {
    const other = await checkpoint(treeOf(some(3)), generateSigner());
    expect(compare(other, await at(5), proofOf(3, 5)).result).toBe('unreadable');
    expect(compare(await at(3), other, proofOf(3, 5)).result).toBe('unreadable');
    const elsewhere = await checkpoint(treeOf(some(5)), witness, 'https://other.test');
    expect(compare(await at(3), elsewhere, proofOf(3, 5)).result).toBe('unreadable');
    expect(compare(await at(3), await at(5), proofOf(4, 5)).result).toBe('unreadable');
  });
});
