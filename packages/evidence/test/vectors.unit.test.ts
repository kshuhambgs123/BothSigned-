import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  bundleSchema,
  checkpointSchema,
  checkSchema,
  openingSchema,
  statementSchema,
  TaskRecord,
  verifyBundle,
  type Bundle,
  type TrustedKey,
} from '../src/index.js';
import {
  at,
  completed,
  delivered,
  results,
  TASK_ID,
  termsFor,
  trustFor,
  vectorCast,
  withLog,
} from './fixtures.js';

interface Vector {
  name: string;
  bundle: Bundle;
  trustedKeys: TrustedKey[];
  expected: ReturnType<typeof verifyBundle>;
}
/** Compares a published file with what the code produces now. */
function published(name: string, value: unknown) {
  const file = new URL(`../${name}`, import.meta.url);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env['UPDATE_VECTORS'] === '1') writeFileSync(file, text);
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

async function build(): Promise<Vector[]> {
  const cast = vectorCast();
  const trustedKeys = trustFor(cast);
  const good = await withLog((await completed(cast)).toBundle(), cast.witness);

  const failed = await delivered(cast);
  await failed.verdict(results('pass', 'fail'), cast.verifier, at(2));

  const proposed = await TaskRecord.propose(TASK_ID, termsFor(cast), cast.requester, at(0));

  const erased = structuredClone(good);
  erased.contents = [];

  const missing = structuredClone(good);
  missing.envelopes.splice(1, 1);

  const forged = structuredClone(good);
  forged.envelopes[2]!.signatures = structuredClone(good.envelopes[1]!.signatures);

  const renamed = structuredClone(good);
  renamed.contents[0]!.name = 'something-else';

  const moved = structuredClone(good);
  moved.log!.entries[0]!.index += 1;

  const cases: [string, Bundle, TrustedKey[]][] = [
    ['complete record, passed and accepted', good, trustedKeys],
    ['same record, no trusted keys', good, []],
    [
      'same record, only the witness is trusted',
      good,
      [{ organization: 'org-w', keyId: cast.witness.keyId }],
    ],
    ['same record after its contents were erased', erased, trustedKeys],
    ['signed correctly, but the work failed its checks', failed.toBundle(), trustedKeys],
    ['only the requester signed the agreement', proposed.toBundle(), trustedKeys],
    ['a statement was removed', missing, trustedKeys],
    ['delivery carries a signature of another statement', forged, trustedKeys],
    ['a content was renamed', renamed, trustedKeys],
    ['a log entry is at another position', moved, trustedKeys],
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
  published('vectors/v0.json', vectors);
  // Stated by hand, so regenerating the file cannot hide a wrong expectation.
  expect(
    vectors.map(({ expected: e }) =>
      [
        e.integrity.ok ? 'intact' : 'damaged',
        e.authenticity.ok ? 'authentic' : 'forged',
        e.log.status,
        e.keyTrust.status,
        e.correctness.status,
      ].join(' '),
    ),
  ).toEqual([
    'intact authentic included trusted passed',
    'intact authentic included untrusted passed',
    'intact authentic included vouched passed',
    'intact authentic included trusted passed',
    'intact authentic none trusted failed',
    'intact authentic none trusted not-checked',
    'damaged authentic invalid trusted unavailable',
    'intact forged included trusted unavailable',
    'damaged authentic included trusted unavailable',
    'intact authentic invalid trusted passed',
  ]);
});

it('matches the published JSON Schema', () => {
  const schemas = {
    bundle: bundleSchema,
    statement: statementSchema,
    opening: openingSchema,
    check: checkSchema,
    checkpoint: checkpointSchema,
  };
  published('schema/v0.json', {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'BothSigned task record, format version 0 (unstable)',
    $ref: '#/$defs/bundle',
    $defs: Object.fromEntries(
      Object.entries(schemas).map(([name, type]) => {
        const schema: Record<string, unknown> = { ...z.toJSONSchema(type, { io: 'input' }) };
        delete schema['$schema'];
        return [name, schema];
      }),
    ),
  });
});
