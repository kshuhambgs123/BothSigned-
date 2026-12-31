import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { verifyBundle, type Bundle, type TrustedKey } from '../src/index.js';
import { agreed, artifacts, at, completed, results, trustFor, vectorCast } from './fixtures.js';

interface Vector {
  name: string;
  bundle: Bundle;
  trustedKeys: TrustedKey[];
  expected: ReturnType<typeof verifyBundle>;
}
const file = new URL('../vectors/v0.json', import.meta.url);

async function build(): Promise<Vector[]> {
  const cast = vectorCast();
  const trustedKeys = trustFor(cast);
  const good = (await completed(cast)).toBundle();

  const failed = await agreed(cast);
  await failed.deliver(artifacts(), cast.provider, at(1));
  await failed.verdict(results('pass', 'fail'), cast.verifier, at(2));

  const missing = structuredClone(good);
  missing.envelopes.splice(1, 1);

  const forged = structuredClone(good);
  forged.envelopes[1]!.signatures = structuredClone(good.envelopes[3]!.signatures);

  const cases: [string, Bundle, TrustedKey[]][] = [
    ['complete record, passed and accepted', good, trustedKeys],
    ['same record, no trusted keys', good, []],
    ['signed correctly, but the work failed its checks', failed.toBundle(), trustedKeys],
    ['delivery removed', missing, trustedKeys],
    ['delivery carries a signature from another record', forged, trustedKeys],
  ];
  return cases.map(([name, bundle, keys]) => ({
    name,
    bundle,
    trustedKeys: keys,
    expected: verifyBundle(bundle, { trustedKeys: keys }),
  }));
}

it('matches the published test vectors byte for byte', async () => {
  const vectors = await build();
  if (process.env['UPDATE_VECTORS'] === '1') {
    writeFileSync(file, `${JSON.stringify(vectors, null, 2)}\n`);
  }
  expect(vectors).toEqual(JSON.parse(readFileSync(file, 'utf8')));
  // Stated by hand, so regenerating the file cannot hide a wrong expectation.
  expect(vectors.map((v) => [v.expected.integrity.ok, v.expected.authenticity.ok])).toEqual([
    [true, true],
    [true, true],
    [true, true],
    [false, true],
    [true, false],
  ]);
  expect(vectors.map((v) => v.expected.correctness.status)).toEqual([
    'passed',
    'passed',
    'failed',
    'unavailable',
    'unavailable',
  ]);
});
